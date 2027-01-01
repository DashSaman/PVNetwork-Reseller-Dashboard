import { db } from './db';
import { getAllPanels, getPanelConnection, type AllPanelsResult } from './panel-manager';
import { getClientProfile, getInboundOptions } from './panel';
import type { InboundRef } from './reseller-helpers';

// Only for creation. The options API has no traffic counters and must never
// supply an accounting snapshot. Older controllers fall back to the full list.
export async function getCreationCatalog(refs: InboundRef[]): Promise<AllPanelsResult> {
  const results = await Promise.all([...new Set(refs.map(r => r.panelId))].map(async panelId => {
    const connection = await getPanelConnection(panelId);
    if (!connection.ok) return null;
    const result = await getInboundOptions(connection.conn);
    if (!result.ok || !result.data?.length) return null;
    return { panelId, panelName: connection.panel.name, inbounds: result.data };
  }));
  const panels = results.filter(p => p !== null);
  return { ok: panels.length > 0 && panels.length === results.length, panels, errors: [] };
}

// A metadata-only catalog cannot prove absence. Check the exact generated
// name across all active controllers, including those outside the selection.
export async function creationNameStatus(email: string, catalog: AllPanelsResult) {
  if (catalog.panels.some(p => p.inbounds.some(i =>
    i.clients.some(c => c.email === email) || i.clientStats.some(c => c.email === email)))) return 'taken';
  if (await db.resellerUser.findFirst({ where: { email }, select: { id: true } })) return 'taken';

  const active = (await getAllPanels()).filter(p => p.active);
  if (!active.length || catalog.panels.some(p => !active.some(a => a.id === p.panelId))) return 'unknown';
  const states = await Promise.all(active.map(async p => {
    const connection = await getPanelConnection(p.id);
    if (!connection.ok) return 'unknown';
    const result = await getClientProfile(connection.conn, email, { timeoutMs: 5000 });
    if (result.clientAbsent) return 'free';
    if (result.ok && result.data?.client?.email === email) return 'taken';
    return 'unknown';
  }));
  return states.includes('taken') ? 'taken' : states.every(s => s === 'free') ? 'free' : 'unknown';
}
