import { db } from './db';
import { randomUUID } from 'node:crypto';
import { nextUsageObservation } from './customer-model';
import { CUSTOMER_ACTIVE, customerHistory, customerHistoryKey, parseSetting } from './customer-management';
import { canonicalUserUsage, withResellerLock } from './reseller-helpers';
import { getRequiredUserPanelIds, confirmQueuedUserUpdates, continuePendingDestructiveOperations } from './accounting-ops';
import { getAllPanelInboundsFresh, getPrimaryPanel } from './panel-manager';
import { sendThresholdAlerts, type ThresholdAlert } from './telegram';
import { isAdminManagedReseller } from './reseller-ownership';
import { confirmQueuedCreations } from './user-create';
import { grantAuditIndex, needsGrantReconciliation, reconcileInboundRevocations } from './inbound-revocation';
import { retainDetachedAccounting } from './retained-accounting';
import { indexScopedPanels, scopeBridgeBundles } from './bridge-snapshot';

import { readMembershipPage } from './membership-state';
import { addWaiting, observationReason, readObservationHealth, recordIssue, type ObservationIssue, type observationStages } from './observation-health';

// A single SQLite statement checks the lease and writes the sample. No open
// interactive transaction while another worker waits for the SQLite writer.
export async function saveObservation(key: string, leaseValue: string, historyKey: string, value: string) {
  const expires = parseSetting<{ expires?: number } | null>(leaseValue, null)?.expires;
  if (!expires || !Number.isSafeInteger(expires)) return false;
  for (let attempt = 0; ; attempt++) {
    if (Date.now() >= expires) return false;
    try {
      const updated = await db.$executeRaw`
        INSERT INTO "Setting" ("key", "value", "updatedAt")
        SELECT ${historyKey}, ${value}, ${new Date()} FROM "Setting"
        WHERE "key" = ${key} AND "value" = ${leaseValue}
          AND ${expires} > CAST(strftime('%s','now') AS INTEGER) * 1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER)
        ON CONFLICT("key") DO UPDATE SET "value" = excluded."value", "updatedAt" = excluded."updatedAt"`;
      return updated === 1;
    } catch (error) {
      if (attempt >= 2 || !['busy', 'transaction'].includes(observationReason(error))) throw error;
      await new Promise(resolve => setTimeout(resolve, attempt === 0 ? 100 : 350));
    }
  }
}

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
  const issues: ObservationIssue[] = [], waiting: ObservationIssue[] = [];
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
    // One read-only membership scan per round, instead of two full controller
    // transfers per idle reseller. Keep a separate post-recovery usage reading.
    const primary = (await getPrimaryPanel())?.id ?? '';
    const discovery = grantAuditIndex((await getAllPanelInboundsFresh({ publishForDisplay: true })).panels);
    // All mutation recovery keeps its own fresh reads and durable guards.
    for await (const reseller of owners()) {
      if (!await renewLease()) return { busy: true, observed, skipped, registered, creationsConfirmed, failures };
      let stage: keyof typeof observationStages = 'recovery';
      try {
        await continuePendingDestructiveOperations(reseller.id);
        stage = 'locations';
        if (await needsGrantReconciliation(reseller.id, primary, discovery)) {
          await reconcileInboundRevocations(reseller.id, { schedule: true, budgetMs: 20000 });
        }
        await withResellerLock(reseller.id, async () => {
          stage = 'edits';
          await confirmQueuedUserUpdates(reseller.id, true);
          stage = 'creates';
          const creations = await confirmQueuedCreations(reseller.id, { locked: true, recoverUntracked: true });
          registered += creations.registered;
          creationsConfirmed += creations.confirmed;
        });
      } catch (error) {
        failures++;
        recordIssue(issues, reseller.username, stage, error);
      }
    }

    if (!await db.resellerUser.count()) return { busy: false, observed, skipped, registered, creationsConfirmed, failures };
    // Read one native inventory outside all financial locks. A later account
    // change invalidates that account's sample, so it is skipped until next run.
    if (!await renewLease()) return { busy: true, observed, skipped, registered, creationsConfirmed, failures };
    const sampledAt = Date.now();
    const snapshot = await getAllPanelInboundsFresh({ publishForDisplay: true });
    for await (const reseller of owners()) {
      if (!await renewLease()) return { busy: true, observed, skipped, registered, creationsConfirmed, failures };
      const alerts: ThresholdAlert[] = [];
      let stage: keyof typeof observationStages = 'preferences';
      try {
        const preferences = await loadAlertPreferences(reseller.id);
        let cursor: string | undefined;
        while (true) {
          stage = 'inventory';
          const users = await db.resellerUser.findMany({
            where: { resellerId: reseller.id }, orderBy: { id: 'asc' }, take: 200,
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
          });
          if (!users.length) break;
          cursor = users.at(-1)!.id;
          stage = 'accounting';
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
            const membership = await readMembershipPage([...currentRows.values()]);
            const skip = (reason: Parameters<typeof addWaiting>[2]) => {
              skipped++;
              addWaiting(waiting, reseller.username, reason);
            };
            const candidates = new Map<string, { user: typeof users[number]; panelIds: string[] }>();
            for (const user of users) {
              if (changed.has(user.email) || user.createdAt.getTime() >= sampledAt) { skip('changed'); continue; }
              const current = currentRows.get(user.id);
              if (!current || current.createdAt.getTime() !== user.createdAt.getTime() ||
                  current.email !== user.email || current.subId !== user.subId || current.inboundIds !== user.inboundIds ||
                  current.panelId !== user.panelId || current.trafficGB !== user.trafficGB) { skip('changed'); continue; }
              const required = await getRequiredUserPanelIds(current, membership);
              if (!required.ok) { skip('membership'); continue; }
              candidates.set(current.email, { user: current, panelIds: required.panelIds });
            }
            const scoped = scopeBridgeBundles(snapshot.panels, new Map([...candidates].map(([email, entry]) =>
              [email, { subId: entry.user.subId, panelIds: new Set(entry.panelIds) }])));
            const byAccount = indexScopedPanels(scoped);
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
              let panels = byAccount.get(current.email).filter(panel => panelIds.includes(panel.panelId));
              try { panels = await retainDetachedAccounting(panels, current, undefined, membership); }
              catch { skip('membership'); continue; }
              const stats = panels.flatMap(p => p.inbounds.flatMap(i => i.clientStats));
              if (!panelIds.every(id => panels.some(p => p.panelId === id && p.inbounds.some(i => i.clientStats.length))) || !stats.length) { skip('counters'); continue; }
              const usedGB = canonicalUserUsage(panels, current.email).usedBytes / 1073741824;
              const debit = resetTotals.get(current.id) || 0;
              let step: 'history' | 'write' = 'history';
              try {
                const previousHistory = await customerHistory(current.id);
                if (previousHistory && !Array.isArray(previousHistory.days)) throw Error('Invalid usage history');
                const history = nextUsageObservation(previousHistory, usedGB + debit, sampledAt);
                step = 'write';
                const written = await saveObservation(key, leaseValue, customerHistoryKey(current.id), JSON.stringify(history));
                if (!written) { skip('lease'); continue; }
              } catch (error) {
                failures++;
                recordIssue(issues, reseller.username, step, error);
                continue;
              }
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
        stage = 'alerts';
        if (reseller.active && !await isAdminManagedReseller(reseller.id)) void sendThresholdAlerts(reseller, alerts).catch(() => undefined);
      } catch (error) {
        failures++;
        recordIssue(issues, reseller.username, stage, error);
      }
    }
    const completedAt = Date.now();
    const healthKey = 'customerObservationHealth';
    const prior = await db.setting.findUnique({ where: { key: healthKey }, select: { value: true } });
    const incident = issues.length ? { at: completedAt, issues } : readObservationHealth(prior?.value)?.incident;
    const value = JSON.stringify({ observed, skipped, failures, completedAt, incident, waiting: waiting.length ? waiting : undefined });
    if (!await saveObservation(key, leaseValue, healthKey, value)) return { busy: true, observed, skipped, registered, creationsConfirmed, failures };
    return { busy: false, observed, skipped, registered, creationsConfirmed, failures };
  } finally {
    await db.setting.updateMany({ where: { key, value: leaseValue }, data: { value: '0' } });
  }
}
