import { db } from './db';
import { randomUUID } from 'node:crypto';
import { nextUsageObservation } from './customer-model';
import { CUSTOMER_ACTIVE, customerHistory, customerHistoryKey, parseSetting } from './customer-management';
import { canonicalUserUsage, withResellerLock } from './reseller-helpers';
import { getRequiredUserPanelIds, confirmQueuedUserUpdates, continuePendingDestructiveOperations } from './accounting-ops';
import { getAllPanelInboundsFresh } from './panel-manager';
import { sendThresholdAlerts, type ThresholdAlert } from './telegram';
import { isAdminManagedReseller } from './reseller-ownership';
import { confirmQueuedCreations } from './user-create';
import { reconcileInboundRevocations } from './inbound-revocation';
import { retainDetachedAccounting } from './retained-accounting';
import { scopeBridgeBundles } from './bridge-snapshot';

export async function loadAlertPreferences(resellerId: string) {
  const entry = await db.setting.findUnique({ where: { key: `customerAlertPreferences:${resellerId}` } });
  const value = parseSetting<{ usagePercent?: number; expiryDays?: number } | null>(entry?.value, null) || {};
  return { usagePercent: typeof value.usagePercent === 'number' && Number.isInteger(value.usagePercent) && value.usagePercent >= 1 && value.usagePercent <= 100 ? value.usagePercent : 80,
    expiryDays: typeof value.expiryDays === 'number' && Number.isInteger(value.expiryDays) && value.expiryDays >= 0 && value.expiryDays <= 30 ? value.expiryDays : 3 };
}

/** Collect observations and continue previously authorized lifecycle/membership
 * journals through their existing ownership and accounting guards. */
export async function collectCustomerObservations() {
  // A fresh installation must remain eligible for backup restore. Even a lease
  // Setting would make the empty-target check fail before any customer exists.
  if (!await db.resellerUser.count() && !await db.operationJournal.count({ where: { type: 'CREATE', status: { in: ['PARTIAL', 'NEEDS_REPAIR'] } } })) return { busy: false, observed: 0, skipped: 0 };
  const key = 'customerObservationLease', token = randomUUID(), now = Date.now();
  await db.setting.upsert({ where: { key }, create: { key, value: '0' }, update: {} });
  const lease = await db.setting.findUniqueOrThrow({ where: { key } });
  const previous = parseSetting<{ expires?: number } | null>(lease.value, null);
  if (previous?.expires && previous.expires > now) return { busy: true, observed: 0, skipped: 0 };
  const acquired = await db.setting.updateMany({ where: { key, value: lease.value }, data: { value: JSON.stringify({ token, expires: now + 20 * 60000 }) } });
  if (!acquired.count) return { busy: true, observed: 0, skipped: 0 };
  let observed = 0, skipped = 0, registered = 0, creationsConfirmed = 0, failures = 0;
  let leaseValue = JSON.stringify({ token, expires: now + 20 * 60000 });
  async function renewLease() {
    const current = parseSetting<{ expires?: number } | null>(leaseValue, null);
    if (!current?.expires || current.expires <= Date.now()) return false;
    const next = JSON.stringify({ token, expires: Date.now() + 20 * 60000 });
    const updated = await db.setting.updateMany({ where: { key, value: leaseValue }, data: { value: next } });
    if (updated.count !== 1) return false;
    leaseValue = next;
    return true;
  }
  async function* owners() {
    let cursor: string | undefined;
    while (true) {
      const rows = await db.reseller.findMany({ orderBy: { id: 'asc' }, take: 100, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
      if (!rows.length) return;
      for (const owner of rows) yield owner;
      cursor = rows.at(-1)!.id;
    }
  }

  try {
    // All mutation recovery keeps its own fresh reads and durable guards.
    for await (const reseller of owners()) {
      if (!await renewLease()) return { busy: true, observed, skipped, registered, creationsConfirmed, failures };
      try {
        await continuePendingDestructiveOperations(reseller.id);
        await reconcileInboundRevocations(reseller.id, { schedule: true, budgetMs: 20000 });
        await withResellerLock(reseller.id, async () => {
          await confirmQueuedUserUpdates(reseller.id, true);
          const creations = await confirmQueuedCreations(reseller.id, { locked: true, recoverUntracked: true });
          registered += creations.registered;
          creationsConfirmed += creations.confirmed;
        });
      } catch {
        failures++;
        console.warn('[customer-observations] owner reconciliation failed');
      }
    }

    if (!await db.resellerUser.count()) return { busy: false, observed, skipped, registered, creationsConfirmed, failures };
    // Read one native inventory outside all financial locks. A later account
    // change invalidates that account's sample, so it is skipped until next run.
    if (!await renewLease()) return { busy: true, observed, skipped, registered, creationsConfirmed, failures };
    const sampledAt = Date.now();
    const snapshot = await getAllPanelInboundsFresh();
    for await (const reseller of owners()) {
      if (!await renewLease()) return { busy: true, observed, skipped, registered, creationsConfirmed, failures };
      const alerts: ThresholdAlert[] = [];
      try {
        const preferences = await loadAlertPreferences(reseller.id);
        let cursor: string | undefined;
        while (true) {
          const users = await db.resellerUser.findMany({
            where: { resellerId: reseller.id }, orderBy: { id: 'asc' }, take: 200,
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
          });
          if (!users.length) break;
          cursor = users.at(-1)!.id;
          const pageAlerts = await withResellerLock(reseller.id, async () => {
            const list: ThresholdAlert[] = [];
            const changes = await db.operationJournal.findMany({
              where: { resellerId: reseller.id, OR: [{ status: { in: CUSTOMER_ACTIVE } }, { updatedAt: { gte: new Date(sampledAt) } }] },
              select: { email: true },
            });
            const changed = new Set(changes.map(row => row.email));
            const currentRows = new Map((await db.resellerUser.findMany({
              where: { id: { in: users.map(user => user.id) }, resellerId: reseller.id },
            })).map(user => [user.id, user]));
            const candidates = new Map<string, { user: typeof users[number]; panelIds: string[] }>();
            for (const user of users) {
              if (changed.has(user.email) || user.createdAt.getTime() >= sampledAt) { skipped++; continue; }
              const current = currentRows.get(user.id);
              if (!current || current.createdAt.getTime() !== user.createdAt.getTime() ||
                  current.email !== user.email || current.subId !== user.subId || current.inboundIds !== user.inboundIds ||
                  current.panelId !== user.panelId || current.trafficGB !== user.trafficGB) { skipped++; continue; }
              const required = await getRequiredUserPanelIds(current);
              if (!required.ok) { skipped++; continue; }
              candidates.set(current.email, { user: current, panelIds: required.panelIds });
            }
            const scoped = scopeBridgeBundles(snapshot.panels, new Map([...candidates].map(([email, entry]) =>
              [email, { subId: entry.user.subId, panelIds: new Set(entry.panelIds) }])));
            const resetTotals = new Map<string, number>();
            const resets = await db.operationJournal.findMany({
              where: { resellerId: reseller.id, userId: { in: [...candidates.values()].map(entry => entry.user.id) },
                type: 'RESET', accountingCommitted: true, status: 'SUCCESS' },
              select: { userId: true, usageSnapshotGB: true },
            });
            for (const reset of resets) if (reset.userId) {
              resetTotals.set(reset.userId, (resetTotals.get(reset.userId) || 0) + Math.max(0, reset.usageSnapshotGB || 0));
            }
            for (const { user: current, panelIds } of candidates.values()) {
              let panels = scoped.filter(panel => panelIds.includes(panel.panelId)).map(panel => ({
                ...panel, inbounds: panel.inbounds.map(inbound => ({ ...inbound,
                  clients: inbound.clients.filter(client => client.email === current.email),
                  clientStats: inbound.clientStats.filter(stat => stat.email === current.email),
                })),
              }));
              try { panels = await retainDetachedAccounting(panels, current); }
              catch { skipped++; continue; }
              const stats = panels.flatMap(p => p.inbounds.flatMap(i => i.clientStats));
              if (!panelIds.every(id => panels.some(p => p.panelId === id && p.inbounds.some(i => i.clientStats.length))) || !stats.length) { skipped++; continue; }
              const usedGB = canonicalUserUsage(panels, current.email).usedBytes / 1073741824;
              const debit = resetTotals.get(current.id) || 0;
              const history = nextUsageObservation(await customerHistory(current.id), usedGB + debit, sampledAt);
              const historyKey = customerHistoryKey(current.id), value = JSON.stringify(history);
              const written = await db.$transaction(async tx => {
                const holder = await tx.setting.findUnique({ where: { key } });
                if (holder?.value !== leaseValue || (parseSetting<{ expires?: number } | null>(leaseValue, null)?.expires ?? 0) <= Date.now()) return false;
                await tx.setting.upsert({ where: { key: historyKey }, create: { key: historyKey, value }, update: { value } });
                return true;
              });
              if (!written) { skipped++; continue; }
              observed++;
              const total = Math.max(...stats.map(s => s.total || 0)) / 1073741824;
              const pct = total > 0 ? Math.round(usedGB / total * 100) : 0;
              const expiry = Math.max(...stats.map(s => s.expiryTime || 0));
              const days = expiry > 0 ? Math.ceil((expiry - Date.now()) / 86400000) : -1;
              if (pct >= preferences.usagePercent) list.push({ email: current.email, name: current.name, type: 'usage', pct });
              if (days >= 0 && days <= preferences.expiryDays) list.push({ email: current.email, name: current.name, type: 'expiry', days });
            }
            return list;
          });
          alerts.push(...pageAlerts);
          if (!await renewLease()) return { busy: true, observed, skipped, registered, creationsConfirmed, failures };
        }
        if (reseller.active && !await isAdminManagedReseller(reseller.id)) void sendThresholdAlerts(reseller, alerts).catch(() => undefined);
      } catch {
        failures++;
        console.warn('[customer-observations] owner measurement failed');
      }
    }
    await db.setting.upsert({
      where: { key: 'customerObservationHealth' },
      create: { key: 'customerObservationHealth', value: JSON.stringify({ observed, skipped, failures, completedAt: Date.now() }) },
      update: { value: JSON.stringify({ observed, skipped, failures, completedAt: Date.now() }) },
    });
    return { busy: false, observed, skipped, registered, creationsConfirmed, failures };
  } finally {
    await db.setting.updateMany({ where: { key, value: leaseValue }, data: { value: '0' } });
  }
}
