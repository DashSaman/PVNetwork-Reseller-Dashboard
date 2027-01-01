import { canSellOpenVPN } from './openvpn-client';
import { accounts, summary, sampleOpenVPN, enforceOpenVPN } from './openvpn-ledger';
import { readMembershipPage } from './membership-state';
import { deliverCreditAlerts } from './credit-alerts';
import { db } from './db';
import { rememberUsage } from './display-cache';
import { getAllPanelInboundsFresh, type AllPanelsResult } from './panel-manager';
import { getRequiredUserPanelIds } from './accounting-ops';
import { retainDetachedAccounting } from './retained-accounting';
import { indexScopedPanels, scopeBridgeBundles } from './bridge-snapshot';
import { canonicalUserUsage, withResellerLock } from './reseller-helpers';
import { isAdminManagedReseller } from './reseller-ownership';
import { deactivateResellerAccounts, resumeFundedAccounts } from './reseller-account-deactivation';
import { billingPrefix, billingKey, parseMeter, observeMeter } from './usage-billing';

async function measure(id: string, snapshot: AllPanelsResult, started: number) {
  return withResellerLock(id, async () => {
    const key = billingKey(id);
    const setting = await db.setting.findUnique({ where: { key } });
    const previous = parseMeter(setting?.value);
    const owner = await db.reseller.findUnique({ where: { id } });
    if (!setting || !previous || !owner || owner.trafficPoolGB <= 0 || await isAdminManagedReseller(id)) return;
    const stop = { username: owner.username, policy: setting.value };
    // Never combine a reading from the previous period with a newly booked reset or deletion.
    const changed = await db.operationJournal.findFirst({ where: { resellerId: id,
      updatedAt: { gte: new Date(started) }, type: { in: ['DELETE', 'RESET', 'CREATE', 'REVOKE', 'UPDATE'] } } });
    if (changed) return previous.stopped ? stop : undefined;
    let complete = snapshot.ok && !snapshot.stale && !snapshot.pending;
    const users = await db.resellerUser.findMany({ where: { resellerId: id } });
    const membership = await readMembershipPage(users);
    const identities = new Map<string, { subId: string; panelIds: Set<string> }>();
    for (const user of users) {
      const required = await getRequiredUserPanelIds(user, membership);
      if (!required.ok || !user.subId || identities.has(user.email) || user.createdAt.getTime() >= started) {
        complete = false;
        continue;
      }
      identities.set(user.email, { subId: user.subId, panelIds: new Set(required.panelIds) });
    }
    const scoped = scopeBridgeBundles(snapshot.stale || snapshot.pending ? [] : snapshot.panels, identities);
    const byAccount = indexScopedPanels(scoped);
    const ov = summary(await accounts(id));
    // An OpenVPN-only reseller may not have a controller or a first sale yet.
    if (!users.length && (ov.sold > 0 || (!complete && await canSellOpenVPN(id)))) complete = true;
    if (!ov.complete) complete = false;
    let activeBytes = ov.used;
    let enabled = false;
    for (const user of users) {
      const required = identities.get(user.email)?.panelIds;
      if (!required) continue;
      let panels = byAccount.get(user.email).filter(p => required.has(p.panelId));
      try { panels = await retainDetachedAccounting(panels, user, undefined, membership); }
      catch { complete = false; continue; }
      const valid = panels.filter(panel => {
        const stats = panel.inbounds.flatMap(i => i.clientStats.filter(row => row.email === user.email));
        return stats.length > 0 && stats.every(r => Number.isSafeInteger(r.up) && Number.isSafeInteger(r.down) && r.up >= 0 && r.down >= 0);
      });
      if (!valid.length || valid.length !== required.size) complete = false;
      if (valid.some(p => p.inbounds.some(i => i.clients.some(c => c.email === user.email && c.enable) ||
        i.clientStats.some(r => r.email === user.email && r.enable)))) enabled = true;
      const usedBytes = canonicalUserUsage(valid, user.email).usedBytes;
      activeBytes += usedBytes;
      if (valid.length > 0 && valid.length === required.size && snapshot.ok && !snapshot.stale && !snapshot.pending) {
        rememberUsage(user.id, { owner: id, usedGB: usedBytes / 1073741824, at: started });
      }
    }
    const meter = observeMeter(previous, owner.trafficPoolGB, owner.consumedGB, activeBytes, started);
    // Verified partial totals can prove exhaustion, never available credit.
    if (!complete) {
      if (!meter.stopped) return previous.stopped ? stop : undefined;
      meter.sampledAt = previous.sampledAt;
    }
    if (previous.stopped && meter.stopped && previous.confirmed && complete && !enabled && previous.bytes === meter.bytes) return;
    if (!meter.stopped && complete && (previous.stopped || previous.restoring)) meter.restoring = true;
    const value = JSON.stringify(meter);
    const saved = await db.setting.updateMany({ where: { key, value: setting.value }, data: { value } });
    if (saved.count && complete && owner.active) {
      // Telegram latency must never postpone a cutoff or a funded restore.
      void deliverCreditAlerts(owner, meter).catch(() => console.warn('[usage-pool] credit alert retry scheduled'));
    }
    if (saved.count && meter.restoring) return { username: owner.username, policy: value, restore: true };
    if (saved.count && meter.stopped) return { username: owner.username, policy: value };
  });
}

// Use one controller snapshot per round. Each page rechecks ownership, quota
// mode and credit inside the same lock as admin top-ups and status writes.
export async function inspectUsagePools() {
  const policies = await db.setting.findMany({ where: { key: { startsWith: billingPrefix } }, select: { key: true } });
  if (!policies.length) return;
  const started = Date.now();
  const snapshot = await getAllPanelInboundsFresh({ publishForDisplay: true }).catch(() => ({ ok: false, panels: [], errors: [] }));
  await Promise.allSettled(policies.map(async ({ key }) => {
    const id = key.slice(billingPrefix.length);
    const stop = await measure(id, snapshot, started);
    if (!stop) return;
    if ('restore' in stop) {
      await resumeFundedAccounts(id, stop.username, stop.policy);
      return;
    }
    let confirmed = true;
    let after: string | null = '';
    do {
      const result = await deactivateResellerAccounts(id, stop.username, 'usage-monitor', after, stop.policy);
      if (!result || result.results.some(r => r.status === 'pending')) confirmed = false;
      after = result?.next ?? null;
    } while (after);
    if (confirmed) {
      const meter = parseMeter(stop.policy);
      if (meter?.stopped) await db.setting.updateMany({ where: { key, value: stop.policy },
        data: { value: JSON.stringify({ ...meter, confirmed: true }) } });
    }
  })).then(results => {
    if (results.some(r => r.status === 'rejected')) console.warn('[usage-pool] incomplete round, retry scheduled');
  });
}

export function initializePoolMonitor() {
  const runtime = globalThis as { __poolMonitor?: boolean };
  if (runtime.__poolMonitor) return;
  runtime.__poolMonitor = true;
  let running = false;
  async function check() {
    if (running) return;
    running = true;
    try { await inspectUsagePools(); }
    catch { console.warn('[usage-pool] unable to verify consumption'); }
    finally { running = false; }
  }
  // One independent, bounded OV round. A slow OV host cannot stall X-UI polling.
  let polling = false;
  async function poll() {
    if (polling) return;
    polling = true;
    try { await sampleOpenVPN(); }
    catch { console.warn('[OV] usage unavailable'); }
    try { await enforceOpenVPN(); }
    catch { console.warn('[OV] policy retry scheduled'); }
    finally { polling = false; }
  }
  setTimeout(poll, 1000).unref();
  setInterval(poll, 10000).unref();
  setTimeout(check, 2000).unref();
  setInterval(check, 10000).unref();
}
