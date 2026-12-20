import { db } from './db';
import { getAllPanels, getPanelConnection, type AllPanelsResult, type PanelBundle } from './panel-manager';
import { getInboundRuntimeHealth, getInboundOptions, getInbounds, INBOUND_CATALOG_TIMEOUT_MS, type PanelAuth, type PanelInbound } from './panel';
import { inboundAvailable, inboundRuntimeAvailability, matchesLocalInbound, type InboundRuntimeHealth } from './inbound-availability';
import { createDisplayCache, readDisplayEntry } from './display-cache';
import type { InboundRef } from './reseller-helpers';

type Catalog = { panels: PanelBundle[]; available: Set<string>; syncing: Set<string>; failedPanelIds: string[]; observedAt: number };
const key = (panelId: string, id: number) => `${panelId}::${id}`;
const UNAVAILABLE = 'بعضی لوکیشن‌های انتخابی حذف، غیرفعال یا از دسترس خارج شده‌اند؛ فهرست لوکیشن‌ها را بازخوانی و دوباره انتخاب کنید';

/** Operator quarantine is a selection restriction independent of ownership.
 * Keep grants and actual memberships intact for accounting and recovery. */
export const INBOUND_SELECTION_QUARANTINE_KEY = 'inboundSelectionQuarantine';
type QuarantinedNode = { panelId: string; nodeId: number };

async function readSelectionQuarantine(): Promise<ReadonlySet<string>> {
  const setting = await db.setting.findUnique({ where: { key: INBOUND_SELECTION_QUARANTINE_KEY } });
  if (!setting) return new Set();
  const nodes: unknown = JSON.parse(setting.value);
  if (!Array.isArray(nodes) || nodes.some(node => !node || typeof node.panelId !== 'string' || !node.panelId ||
      !Number.isSafeInteger(node.nodeId) || node.nodeId <= 0)) throw new Error('Invalid inbound selection quarantine');
  return new Set((nodes as QuarantinedNode[]).map(node => key(node.panelId, node.nodeId)).sort());
}

function isQuarantined(panelId: string, inbound: Pick<PanelInbound, 'nodeId'>, quarantine: ReadonlySet<string>): boolean {
  return typeof inbound.nodeId === 'number' && quarantine.has(key(panelId, inbound.nodeId));
}


/** Only independently provisioned, reachable node-local listeners can accept a
 * creation while the controller is synchronizing. A stale/ambiguous peer is
 * never enough to expose a location. This is read-only. */
async function verifiedSyncingInbounds(auth: PanelAuth, inbounds: PanelInbound[], health: InboundRuntimeHealth, signal?: AbortSignal): Promise<number[]> {
  const candidates = inbounds.filter(inbound => inboundRuntimeAvailability(inbound, health) === 'syncing');
  const results = await Promise.all((auth.nodePeers || []).map(async peer => {
    const targets = candidates.filter(inbound => inbound.nodeId === peer.nativeNodeId &&
      auth.nodePeers!.filter(candidate => candidate.nativeNodeId === peer.nativeNodeId).length === 1);
    if (!targets.length) return [];
    const direct = await getInboundOptions(peer, signal);
    const runtime = direct.ok ? await getInboundRuntimeHealth(peer, signal) : undefined;
    if (!direct.ok || !direct.data || runtime?.localRunning !== true) return [];
    return targets.filter(inbound => inboundRuntimeAvailability(inbound, health) === 'syncing' &&
      matchesLocalInbound(inbound, direct.data!)).map(inbound => inbound.id);
  }));
  return results.flat();
}

/** Direct, bounded reads. No DB fallback and no last-known-good availability. */
async function readCatalog(quarantine: ReadonlySet<string>, lightweight = false, signal?: AbortSignal, includeSyncing = false): Promise<Catalog> {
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
  const panels: PanelBundle[] = [], available = new Set<string>(), syncing = new Set<string>(), failedPanelIds: string[] = [];
  for (const r of observed) {
    if (r.failed) { failedPanelIds.push(r.panelId);continue; }
    panels.push({ panelId: r.panelId, panelName: r.panelName, inbounds: lightweight
      ? r.inbounds.map(inbound => ({ ...inbound, clients: [], clientStats: [], stream: null })) : r.inbounds });
    for (const inbound of r.inbounds) if (!isQuarantined(r.panelId, inbound, quarantine) && inboundAvailable(inbound, r.health)) available.add(key(r.panelId, inbound.id));
  }
  if (includeSyncing) {
    await Promise.all(observed.map(async r => {
      if (r.failed) return;
      for (const id of await verifiedSyncingInbounds(r.auth, r.inbounds.filter(i => !isQuarantined(r.panelId, i, quarantine)), r.health, signal)) syncing.add(key(r.panelId, id));
    }));
  }
  return { panels, available, syncing, failedPanelIds, observedAt: Date.now() };
}

const flights: Map<string, Promise<Catalog>> = ((globalThis as { __pvnetInboundCatalogFlights?: Map<string, Promise<Catalog>> }).__pvnetInboundCatalogFlights ??= new Map());
export async function getSelectableInboundCatalog(includeSyncing = false): Promise<Catalog> {
  const quarantine = await readSelectionQuarantine();
  const flightKey = JSON.stringify([includeSyncing, [...quarantine]]);
  const running = flights.get(flightKey);
  if (running) return running;
  const promise = readCatalog(quarantine, false, undefined, includeSyncing);
  flights.set(flightKey, promise);
  try { return await promise; } finally { if (flights.get(flightKey) === promise) flights.delete(flightKey); }
}

// The selector can wait for a single background metadata fetch. Only a
// recent completed catalog exposes selectable refs; writes revalidate natively.
const uiCatalog = createDisplayCache<Catalog>();
export async function getSelectableInboundCatalogForUi(): Promise<Catalog & { pending: boolean }> {
  const [allConfigs, quarantine] = await Promise.all([getAllPanels(), readSelectionQuarantine()]);
  const configs = allConfigs.filter(p => p.active);
  const cacheKey = JSON.stringify([configs.map(p => [p.id, p.updatedAt.getTime()]), [...quarantine]]);
  for (const [k, entry] of uiCatalog.entries) if (k !== cacheKey) {
    entry.controller?.abort();
    uiCatalog.entries.delete(k);
  }
  const result = await readDisplayEntry(uiCatalog, cacheKey, async signal => {
    const catalog = await readCatalog(quarantine, true, signal, true);
    if (!catalog.panels.length && configs.length) throw Error(UNAVAILABLE);
    return catalog;
  }, { deadlineMs: 1000, freshMs: 8000, maxAgeMs: 10000, retryMs: 5000 });
  if (result.value && !result.stale) return { ...result.value, pending: result.pending };
  return { panels: [], available: new Set(), syncing: new Set(), failedPanelIds: configs.map(p => p.id), observedAt: 0, pending: result.pending };
}

/** Call after the grant check, before any reservation or native write. */
export async function validateSelectableInboundSelection(refs: InboundRef[], snapshot: AllPanelsResult): Promise<{ ok: true; syncing: Set<string> } | { ok: false; status: number; msg: string }> {
  const syncing = new Set<string>();
  if (!refs.length) return { ok: true, syncing };
  if (snapshot.pending || snapshot.stale || !snapshot.ok) return { ok: false, status: 409, msg: UNAVAILABLE };
  const quarantine = await readSelectionQuarantine();
  const quarantined = refs.some(ref => snapshot.panels.find(p => p.panelId === ref.panelId)?.inbounds.some(i => i.id === ref.inboundId && isQuarantined(ref.panelId, i, quarantine)));
  if (quarantined) return { ok: false, status: 409, msg: UNAVAILABLE };
  const available = new Set<string>();
  await Promise.all([...new Set(refs.map(r => r.panelId))].map(async panelId => {
    const bundle = snapshot.panels.find(p => p.panelId === panelId);if (!bundle) return;
    const connection = await getPanelConnection(panelId);if (!connection.ok) return;
    const health = await getInboundRuntimeHealth(connection.conn);
    const selected = bundle.inbounds.filter(inbound => refs.some(ref => ref.panelId === panelId && ref.inboundId === inbound.id));
    for (const inbound of selected) if (inboundAvailable(inbound, health)) available.add(key(panelId, inbound.id));
    for (const id of await verifiedSyncingInbounds(connection.conn, selected, health)) syncing.add(key(panelId, id));
  }));
  return refs.every(r => available.has(key(r.panelId, r.inboundId)) || syncing.has(key(r.panelId, r.inboundId)))
    ? { ok: true, syncing } : { ok: false, status: 409, msg: UNAVAILABLE };
}
