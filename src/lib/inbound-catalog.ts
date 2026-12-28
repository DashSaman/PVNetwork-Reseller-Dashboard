import { db } from './db';
import { getAllPanels, getPanelConnection, type AllPanelsResult, type PanelBundle } from './panel-manager';
import { getInboundRuntimeHealth, getInboundOptions, getInbounds, INBOUND_CATALOG_TIMEOUT_MS, type PanelAuth, type PanelInbound } from './panel';
import { inboundAvailable, inboundRuntimeAvailability, matchesLocalInbound, type InboundRuntimeHealth } from './inbound-availability';
import { createDisplayCache, readDisplayEntry } from './display-cache';
import type { InboundRef } from './reseller-helpers';

type Catalog = { panels: PanelBundle[]; available: Set<string>; syncing: Set<string>; verifying?: Set<string>; failedPanelIds: string[]; observedAt: number };
const key = (panelId: string, id: number) => `${panelId}::${id}`;
const UNAVAILABLE = 'بعضی لوکیشن‌های انتخابی حذف، غیرفعال یا از دسترس خارج شده‌اند؛ فهرست لوکیشن‌ها را بازخوانی و دوباره انتخاب کنید';

/** Operator quarantine is a selection restriction independent of ownership.
 * Keep grants and actual memberships intact for accounting and recovery. */
export const INBOUND_SELECTION_QUARANTINE_KEY = 'inboundSelectionQuarantine';
type QuarantinedNode = { panelId: string; nodeId: number; allowedInboundIds?: number[] };
type SelectionQuarantine = ReadonlyMap<string, ReadonlySet<number>>;

async function readSelectionQuarantine(): Promise<SelectionQuarantine> {
  const setting = await db.setting.findUnique({ where: { key: INBOUND_SELECTION_QUARANTINE_KEY } });
  if (!setting) return new Map();
  const nodes: unknown = JSON.parse(setting.value);
  if (!Array.isArray(nodes) || nodes.some(node => !node || typeof node.panelId !== 'string' || !node.panelId ||
      !Number.isSafeInteger(node.nodeId) || node.nodeId <= 0 ||
      node.allowedInboundIds !== undefined && (!Array.isArray(node.allowedInboundIds) ||
        node.allowedInboundIds.some((id: unknown) => !Number.isSafeInteger(id) || Number(id) <= 0)))) {
    throw new Error('Invalid inbound selection quarantine');
  }
  const entries = (nodes as QuarantinedNode[]).map(node => [
    key(node.panelId, node.nodeId),
    new Set((node.allowedInboundIds || []).sort((a, b) => a - b)),
  ] as const).sort(([a], [b]) => a.localeCompare(b));
  if (new Set(entries.map(([scope]) => scope)).size !== entries.length) throw new Error('Duplicate inbound selection quarantine');
  return new Map(entries);
}

function quarantineCacheKey(quarantine: SelectionQuarantine) {
  return [...quarantine].map(([scope, ids]) => [scope, [...ids]]);
}

function nodeRestriction(panelId: string, inbound: Pick<PanelInbound, 'nodeId'>, quarantine: SelectionQuarantine): ReadonlySet<number> | undefined {
  return typeof inbound.nodeId === 'number' ? quarantine.get(key(panelId, inbound.nodeId)) : undefined;
}

function isQuarantined(panelId: string, inbound: Pick<PanelInbound, 'nodeId' | 'id'>, quarantine: SelectionQuarantine): boolean {
  const rule = nodeRestriction(panelId, inbound, quarantine);
  return rule !== undefined && !rule.has(inbound.id);
}

/** Read-only verification of the independently provisioned node-local listener.
 * Quarantine exceptions require a ready controller AND this direct proof. */
async function verifiedPeerInbounds(auth: PanelAuth, inbounds: PanelInbound[], health: InboundRuntimeHealth, readiness: 'ready' | 'syncing', signal?: AbortSignal): Promise<number[]> {
  const candidates = inbounds.filter(inbound => inboundRuntimeAvailability(inbound, health) === readiness);
  const results = await Promise.all((auth.nodePeers || []).map(async peer => {
    const targets = candidates.filter(inbound => inbound.nodeId === peer.nativeNodeId &&
      auth.nodePeers!.filter(candidate => candidate.nativeNodeId === peer.nativeNodeId).length === 1);
    if (!targets.length) return [];
    const [direct, runtime] = await Promise.all([getInboundOptions(peer, signal), getInboundRuntimeHealth(peer, signal)]);
    if (!direct.ok || !direct.data || runtime?.localRunning !== true) return [];
    return targets.filter(inbound => inboundRuntimeAvailability(inbound, health) === readiness &&
      matchesLocalInbound(inbound, direct.data!)).map(inbound => inbound.id);
  }));
  return results.flat();
}

/** A ready exception may enter a short sync window between opening the
 * selector and submitting the form. Recheck only live syncing targets; do not
 * relax readiness or retry offline, disabled or unknown targets. */
async function verifyEmergencySelection(auth: PanelAuth, inbounds: PanelInbound[], initialHealth: InboundRuntimeHealth): Promise<number[]> {
  if (!inbounds.length) return [];
  let health = initialHealth;
  const deadline = Date.now() + 12000;
  for (let attempt = 0; attempt < 6; attempt++) {
    const states = inbounds.map(inbound => inboundRuntimeAvailability(inbound, health));
    if (states.includes('unavailable')) return [];
    if (states.every(state => state === 'ready')) return verifiedPeerInbounds(auth, inbounds, health, 'ready');
    if (attempt === 5 || deadline - Date.now() < 1500) break;
    await new Promise(resolve => setTimeout(resolve, 1000));
    health = await getInboundRuntimeHealth(auth, AbortSignal.timeout(Math.max(1, deadline - Date.now())));
  }
  return [];
}

/** Direct, bounded reads. No DB fallback and no last-known-good availability. */
async function readCatalog(quarantine: SelectionQuarantine, lightweight = false, signal?: AbortSignal, includeSyncing = false): Promise<Catalog> {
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
    for (const inbound of r.inbounds) if (!nodeRestriction(r.panelId, inbound, quarantine) && inboundAvailable(inbound, r.health)) available.add(key(r.panelId, inbound.id));
  }
  const verifying = new Set<string>();
  await Promise.all(observed.map(async r => {
    if (r.failed) return;
    const exceptions = r.inbounds.filter(i => nodeRestriction(r.panelId, i, quarantine)?.has(i.id));
    const [readyIds, syncingIds, verifyingIds] = await Promise.all([
      verifiedPeerInbounds(r.auth, exceptions, r.health, 'ready', signal),
      includeSyncing
        ? verifiedPeerInbounds(r.auth, r.inbounds.filter(i => !nodeRestriction(r.panelId, i, quarantine)), r.health, 'syncing', signal)
        : Promise.resolve([]),
      // A verified, online exception currently reconciling stays visible as
      // disabled in the form only. Never expose it as ready to a write.
      lightweight && includeSyncing
        ? verifiedPeerInbounds(r.auth, exceptions, r.health, 'syncing', signal)
        : Promise.resolve([]),
    ]);
    for (const id of readyIds) available.add(key(r.panelId, id));
    for (const id of syncingIds) syncing.add(key(r.panelId, id));
    for (const id of verifyingIds) verifying.add(key(r.panelId, id));
  }));
  return { panels, available, syncing, verifying, failedPanelIds, observedAt: Date.now() };
}

const flights: Map<string, Promise<Catalog>> = ((globalThis as { __pvnetInboundCatalogFlights?: Map<string, Promise<Catalog>> }).__pvnetInboundCatalogFlights ??= new Map());
export async function getSelectableInboundCatalog(includeSyncing = false): Promise<Catalog> {
  const quarantine = await readSelectionQuarantine();
  const flightKey = JSON.stringify([includeSyncing, quarantineCacheKey(quarantine)]);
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
  const cacheKey = JSON.stringify([configs.map(p => [p.id, p.updatedAt.getTime()]), quarantineCacheKey(quarantine)]);
  for (const [k, entry] of uiCatalog.entries) if (k !== cacheKey) {
    entry.controller?.abort();
    uiCatalog.entries.delete(k);
  }
  const result = await readDisplayEntry(uiCatalog, cacheKey, async signal => {
    const catalog = await readCatalog(quarantine, true, signal, true);
    if (!catalog.panels.length && configs.length) throw Error(UNAVAILABLE);
    return catalog;
  }, { deadlineMs: 1500, freshMs: 5000, maxAgeMs: 10000, retryMs: 1800, awaitRefresh: true });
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
    const unrestricted = selected.filter(i => !nodeRestriction(panelId, i, quarantine));
    const exceptions = selected.filter(i => nodeRestriction(panelId, i, quarantine)?.has(i.id));
    for (const inbound of unrestricted) if (inboundAvailable(inbound, health)) available.add(key(panelId, inbound.id));
    const [readyIds, syncingIds] = await Promise.all([
      verifyEmergencySelection(connection.conn, exceptions, health),
      verifiedPeerInbounds(connection.conn, unrestricted, health, 'syncing'),
    ]);
    for (const id of readyIds) available.add(key(panelId, id));
    for (const id of syncingIds) syncing.add(key(panelId, id));
  }));
  return refs.every(r => available.has(key(r.panelId, r.inboundId)) || syncing.has(key(r.panelId, r.inboundId)))
    ? { ok: true, syncing } : { ok: false, status: 409, msg: UNAVAILABLE };
}
