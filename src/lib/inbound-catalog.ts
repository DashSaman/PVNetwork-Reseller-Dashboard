import { getAllPanels, getPanelConnection, type AllPanelsResult, type PanelBundle } from './panel-manager';
import { getInboundRuntimeHealth, getInboundOptions, getInbounds, INBOUND_CATALOG_TIMEOUT_MS } from './panel';
import { inboundAvailable } from './inbound-availability';
import { createDisplayCache, readDisplayEntry } from './display-cache';
import type { InboundRef } from './reseller-helpers';

type Catalog = { panels: PanelBundle[]; available: Set<string>; failedPanelIds: string[]; observedAt: number };
const key = (panelId: string, id: number) => `${panelId}::${id}`;
const UNAVAILABLE = 'بعضی لوکیشن‌های انتخابی حذف، غیرفعال یا از دسترس خارج شده‌اند؛ فهرست لوکیشن‌ها را بازخوانی و دوباره انتخاب کنید';

/** Direct, bounded reads. No DB fallback and no last-known-good availability. */
async function readCatalog(lightweight = false, signal?: AbortSignal): Promise<Catalog> {
  const configs = (await getAllPanels()).filter(p => p.active);
  const results = await Promise.all(configs.map(async p => {
    const connection = await getPanelConnection(p.id);
    if (!connection.ok) return { panelId: p.id, failed: true as const };
    const snapshot = lightweight ? await getInboundOptions(connection.conn, signal) : await getInbounds(connection.conn, { timeoutMs: INBOUND_CATALOG_TIMEOUT_MS, signal });
    if (!snapshot.ok || !snapshot.data) return { panelId: p.id, failed: true as const };
    return { panelId: p.id, panelName: p.name, inbounds: snapshot.data, auth: connection.conn, failed: false as const };
  }));
  // Refresh every successful panel after all large payloads finish. A slower
  // independent panel must not age a healthy panel's evidence out of the batch.
  const observed = await Promise.all(results.map(async r => r.failed ? r : { ...r, health: await getInboundRuntimeHealth(r.auth, signal) }));
  const panels: PanelBundle[] = [], available = new Set<string>(), failedPanelIds: string[] = [];
  for (const r of observed) {
    if (r.failed) { failedPanelIds.push(r.panelId);continue; }
    panels.push({ panelId: r.panelId, panelName: r.panelName, inbounds: lightweight
      ? r.inbounds.map(inbound => ({ ...inbound, clients: [], clientStats: [], stream: null })) : r.inbounds });
    for (const inbound of r.inbounds) if (inboundAvailable(inbound, r.health)) available.add(key(r.panelId, inbound.id));
  }
  return { panels, available, failedPanelIds, observedAt: Date.now() };
}

const flight: { current?: { started: number; promise: Promise<Catalog> } } = ((globalThis as { __pvnetInboundCatalog?: object }).__pvnetInboundCatalog ??= {});
export async function getSelectableInboundCatalog(): Promise<Catalog> {
  if (flight.current) return flight.current.promise;
  const promise = readCatalog();flight.current = { started: Date.now(), promise };
  try { return await promise; } finally { if (flight.current?.promise === promise) flight.current = undefined; }
}

// The selector can wait for a single background metadata fetch. Only a
// recent completed catalog exposes selectable refs; writes revalidate natively.
const uiCatalog = createDisplayCache<Catalog>();
export async function getSelectableInboundCatalogForUi(): Promise<Catalog & { pending: boolean }> {
  const configs = (await getAllPanels()).filter(p => p.active);
  const cacheKey = JSON.stringify(configs.map(p => [p.id, p.updatedAt.getTime()]));
  for (const [k, entry] of uiCatalog.entries) if (k !== cacheKey) {
    entry.controller?.abort();
    uiCatalog.entries.delete(k);
  }
  const result = await readDisplayEntry(uiCatalog, cacheKey, async signal => {
    const catalog = await readCatalog(true, signal);
    if (!catalog.panels.length && configs.length) throw Error(UNAVAILABLE);
    return catalog;
  }, { deadlineMs: 1000, freshMs: 8000, maxAgeMs: 10000, retryMs: 5000 });
  if (result.value && !result.stale) return { ...result.value, pending: result.pending };
  return { panels: [], available: new Set(), failedPanelIds: configs.map(p => p.id), observedAt: 0, pending: result.pending };
}

/** Call after the grant check, before any reservation or native write. */
export async function validateAvailableInboundSelection(refs: InboundRef[], snapshot: AllPanelsResult): Promise<{ ok: true } | { ok: false; status: number; msg: string }> {
  if (!refs.length) return { ok: true };
  if (snapshot.pending || snapshot.stale || !snapshot.ok) return { ok: false, status: 409, msg: UNAVAILABLE };
  const available = new Set<string>();
  await Promise.all([...new Set(refs.map(r => r.panelId))].map(async panelId => {
    const bundle = snapshot.panels.find(p => p.panelId === panelId);if (!bundle) return;
    const connection = await getPanelConnection(panelId);if (!connection.ok) return;
    const health = await getInboundRuntimeHealth(connection.conn);
    for (const inbound of bundle.inbounds) if (inboundAvailable(inbound, health)) available.add(key(panelId, inbound.id));
  }));
  return refs.every(r => available.has(key(r.panelId, r.inboundId))) ? { ok: true } : { ok: false, status: 409, msg: UNAVAILABLE };
}
