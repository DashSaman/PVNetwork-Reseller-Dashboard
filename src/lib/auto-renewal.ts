import { db } from './db';
import { renewUserByJournal } from './accounting-ops';
import { getAllPanelInboundsFresh, getPrimaryPanel, type PanelBundle } from './panel-manager';
import { canonicalUsageByEmail, parseInboundRefs } from './reseller-helpers';
import { AUTO_RENEWAL_PREFIX, readAutoRenewal, readRenewalJournal, renewalCap } from './renewal-plan';
import { operationInstallation } from './operation-installation';
import { scopeBridgeBundles } from './bridge-snapshot';
import { updateMetadata } from './queued-update';

const active = ['PENDING', 'RUNNING', 'PARTIAL'];

export async function recoverCustomerRenewals() {
  const installation = operationInstallation();
  if (!installation) return;
  const pending = await db.operationJournal.findMany({
    where: { type: 'RESET', status: { in: active }, metadata: { contains: '"renewal":' } },
    select: { id: true, email: true, resellerId: true, userId: true, metadata: true },
  });
  const recovering = new Set(pending.map(row => row.userId));
  for (const row of pending) {
    const metadata = updateMetadata(row.metadata);
    if (metadata.operationInstallation !== installation || !readRenewalJournal(metadata.renewal)) continue;
    try { await renewUserByJournal(row.resellerId, row.email, { automatic: true, journalId: row.id }); }
    catch { console.warn('[customer-renewal] recovery attempt failed'); }
  }
  const rows = await db.setting.findMany({ where: { key: { startsWith: AUTO_RENEWAL_PREFIX } }, select: { key: true, value: true } });
  const ids = rows.flatMap(row => {
    const plan = readAutoRenewal(row.value, installation);
    return plan && !renewalCap(plan, 0) ? [row.key.slice(AUTO_RENEWAL_PREFIX.length)] : [];
  }).filter(id => !recovering.has(id));
  if (!ids.length) return;
  const candidates = await db.resellerUser.findMany({ where: { id: { in: ids }, reseller: { active: true } }, select: { id: true, resellerId: true, email: true, subId: true, trafficGB: true, inboundIds: true, panelId: true } });
  if (!candidates.length) return;
  const { ok, panels } = await getAllPanelInboundsFresh();
  if (!ok) return;
  const now = Date.now();
  const primary = candidates.some(user => !user.panelId) ? (await getPrimaryPanel())?.id || '' : '';
  const byEmail = new Map<string, typeof candidates>();
  for (const user of candidates) {
    const group = byEmail.get(user.email);
    if (group) group.push(user);
    else byEmail.set(user.email, [user]);
  }
  const batches: (typeof candidates)[] = [[]];
  for (const group of byEmail.values()) {
    if (group.length === 1) batches[0].push(group[0]);
    else for (const user of group) batches.push([user]);
  }

  function findReady(users: typeof candidates, snapshot: PanelBundle[]) {
    const identities = new Map(users.map(user => [user.email, {
      subId: user.subId, panelIds: new Set(parseInboundRefs(user.inboundIds, user.panelId || primary).map(ref => ref.panelId)),
    }]));
    const scoped = scopeBridgeBundles(snapshot, identities);
    const counters = canonicalUsageByEmail(scoped);
    const expired = new Set(scoped.flatMap(panel => panel.inbounds.flatMap(inbound =>
      inbound.clients.filter(client => (client.expiryTime || 0) > 0 && client.expiryTime! <= now).map(client => client.email))));
    return users.filter(customer =>
      (customer.trafficGB > 0 && (counters.get(customer.email)?.usedBytes ?? 0) >= customer.trafficGB * 1073741824)
      || expired.has(customer.email),
    );
  }
  const ready = batches.flatMap(batch => batch.length ? findReady(batch, panels) : []);
  for (const customer of ready) {
    try { await renewUserByJournal(customer.resellerId, customer.email, { automatic: true }); }
    catch { console.warn('[customer-renewal] candidate attempt failed'); }
  }
}

export function initializeCustomerRenewal() {
  const state = globalThis as { __pvnetRenewalStarted?: boolean };
  if (state.__pvnetRenewalStarted) return;
  state.__pvnetRenewalStarted = true;
  let scanning = false;
  const scan = async () => {
    if (scanning) return;
    scanning = true;
    try { await recoverCustomerRenewals(); }
    catch { console.warn('[customer-renewal] scan failed'); }
    finally { scanning = false; }
  };
  setTimeout(() => { void scan(); }, 5000).unref();
  setInterval(() => { void scan(); }, 60000).unref();
}
