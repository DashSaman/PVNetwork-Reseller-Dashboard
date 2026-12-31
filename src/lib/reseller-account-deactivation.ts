import { billingKey, parseMeter, meteredBalance } from './usage-billing';
import { randomUUID } from 'node:crypto';
import type { OperationJournal, ResellerUser } from '@prisma/client';
import { getRequiredUserPanelIds } from './accounting-ops';
import { CUSTOMER_ACTIVE, parseSetting } from './customer-management';
import { db } from './db';
import { inboundAvailable } from './inbound-availability';
import { logActivity } from './logger';
import { updateClient, disableNativeClients, getClientProfile, getInboundRuntimeHealth, getInbounds, type PanelAuth, type PanelClient } from './panel';
import { getPanelConnection } from './panel-manager';
import { withResellerLock, getResellerWithAccess, parseInboundRefs, validateInboundSelection } from './reseller-helpers';
import { poolHoldPrefix, isRenewalPaused, manualUserStatusKey, saveManualUserStatus } from './renewal-status';

type Subject = { key: string; email: string; subId: string; user?: ResellerUser; legacy?: OperationJournal };
type Planned = Subject & { panelIds: string[]; previous?: OperationJournal };
type Profile = PanelClient & { uuid?: string };
type Observation = { profile: Profile; usage?: number; linked: number[]; memberships: { id: number; on: boolean; nodeId?: number | null }[] };
type Readback = Observation | 'absent' | 'unknown';
type Result = { email: string; status: 'disabled' | 'pending' | 'absent'; reason?: string };
type StatusMetadata = { poolHold?: { subId: string; refs: string; credit: number }; kind?: string; enable?: boolean; identities?: Record<string, string>; subId?: string; uuid?: string };
const limit = 8;
const normalizeEmail = (email: string) => email.trim().toLowerCase();
const identity = (client: Profile) => client.uuid || client.id;
const validSubject = (email: string, subId: string) => !!email && email === email.trim() && !!subId && subId === subId.trim();
const unavailable = 'وضعیت حساب در همهٔ لوکیشن‌ها تأیید نشد';
const conflict = 'عملیات دیگری روی این حساب در جریان است';
const matchesIdentity = (profile: Profile, email: string, subId: string, id?: string) =>
  profile.email === email && profile.subId === subId && !!identity(profile) && (id === undefined || identity(profile) === id) && typeof profile.enable === 'boolean';

async function observe(auth: PanelAuth, subjects: Planned[], signal: AbortSignal): Promise<Map<string, Readback>> {
  const snapshot = await getInbounds(auth, { timeoutMs: 12000, signal });
  if (!snapshot.ok || !snapshot.data) return new Map(subjects.map(u => [u.key, 'unknown']));
  const matches = new Map<string, { client: Profile; id: number; nodeId?: number | null }[]>();
  const emails = new Set(subjects.map(u => normalizeEmail(u.email)));
  for (const inbound of snapshot.data) for (const client of inbound.clients) {
    const email = typeof client?.email === 'string' ? normalizeEmail(client.email) : '';
    if (!emails.has(email)) continue;
    const entries = matches.get(email) || [];
    entries.push({ client, id: inbound.id, nodeId: inbound.nodeId });
    matches.set(email, entries);
  }
  const found = new Map<string, Readback>();
  // Bound requests per endpoint while letting independently hosted panels respond concurrently.
  for (let offset = 0; offset < subjects.length; offset += 2) await Promise.all(subjects.slice(offset, offset + 2).map(async u => {
    const records = matches.get(normalizeEmail(u.email)) || [];
    const detail = await getClientProfile(auth, u.email, { timeoutMs: 6000, signal });
    const data = detail.data;
    const missing = /^(?:client )?(?:not found|does not exist)$|^obtain \(record not found\)$|^کلاینت یافت نشد[.!]?$/i.test(detail.msg?.trim() || '');
    if (!detail.ok || !data?.client || !matchesIdentity(data.client, u.email, u.subId) || !Array.isArray(data.inboundIds) || !data.inboundIds.every(Number.isSafeInteger) ||
        !records.every(r => matchesIdentity(r.client, u.email, u.subId, identity(data.client))) ||
        data.inboundIds.some(id => !records.some(r => r.id === id))) {
      found.set(u.key, missing && records.length === 0 ? 'absent' : 'unknown');
      return;
    }
    found.set(u.key, {
      profile: data.client, usage: Number.isFinite(data.usedTraffic) && data.usedTraffic >= 0 ? data.usedTraffic : undefined,
      linked: [...data.inboundIds].sort((a, b) => a - b),
      memberships: records.map(r => ({ id: r.id, on: r.client.enable, nodeId: r.nodeId })).sort((a, b) => a.id - b.id),
    });
  }));
  return found;
}

function isObserved(value: Readback | undefined): value is Observation {
  return typeof value === 'object' && value !== null;
}

function needsDisable(value: Readback | undefined) {
  return isObserved(value) && (value.profile.enable || value.memberships.some(m => m.on));
}

function verified(before: Readback | undefined, after: Readback | undefined, canonicalBefore: Observation, canonicalAfter: Observation, enable = false) {
  if (before === 'absent') return after === 'absent';
  if (!isObserved(before) || !isObserved(after)) return false;
  const a = before.profile, b = after.profile;
  const usage = before.usage;
  const usagePreserved = usage === undefined || after.usage !== undefined && after.usage >= usage ||
    before !== canonicalBefore && (canonicalBefore.usage ?? -1) >= usage && (canonicalAfter.usage ?? -1) >= usage;
  return b.enable === enable && after.memberships.every(m => m.on === enable)
    && identity(a) === identity(b) && a.subId === b.subId && a.totalGB === b.totalGB && a.expiryTime === b.expiryTime
    && a.limitIp === b.limitIp && a.flow === b.flow && a.password === b.password && a.tgId === b.tgId && a.reset === b.reset
    && before.linked.join(',') === after.linked.join(',')
    && before.memberships.map(m => m.id).join(',') === after.memberships.map(m => m.id).join(',')
    && usagePreserved;
}

async function observePanel(auth: PanelAuth, subjects: Planned[], signal: AbortSignal) {
  return Promise.all([auth, ...(auth.nodePeers || [])].map(target => observe(target, subjects, signal)));
}

export async function deactivateResellerAccounts(resellerId: string, username: string, actor: string, after: string, stoppedPolicy?: string) {
  return withResellerLock(resellerId, async () => {
    const reseller = await db.reseller.findUnique({ where: { id: resellerId }, select: { username: true, trafficPoolGB: true } });
    if (!reseller || reseller.username !== username) return null;
    if (stoppedPolicy !== undefined) {
      const { isAdminManagedReseller } = await import('./reseller-ownership');
      if (await isAdminManagedReseller(resellerId)) return null;
      const current = await db.setting.findUnique({ where: { key: billingKey(resellerId) } });
      if (current?.value !== stoppedPolicy || !parseMeter(current.value)?.stopped) return null;
    }
    const ovResults: Result[] = [];
    if (!after && stoppedPolicy === undefined) {
      const config = await (await import('./openvpn-client')).connection();
      if (config) {
        const { accounts, enforceOwner } = await import('./openvpn-ledger');
        const ov = await accounts(resellerId);
        const pending = await enforceOwner(resellerId, config, true).catch(() => ov.map(a => a.alias));
        for (const a of ov) ovResults.push({ email: 'OpenVPN / ' + a.alias, status: pending.includes(a.alias) ? 'pending' : 'disabled' });
      }
    }
    const [tracked, legacy] = await Promise.all([
      db.resellerUser.findMany({ where: { resellerId } }),
      db.operationJournal.findMany({ where: { resellerId, type: 'CREATE', status: 'NEEDS_REPAIR', accountingCommitted: false }, orderBy: { createdAt: 'asc' } }),
    ]);
    const subjects: Subject[] = tracked.map(user => ({ key: 'u-' + user.id, email: user.email, subId: user.subId || '', user }));
    const emails = new Set(tracked.map(u => normalizeEmail(u.email)));
    for (const journal of legacy) {
      const subId = parseSetting<StatusMetadata | null>(journal.metadata, null)?.subId;
      if (typeof subId !== 'string' || !validSubject(journal.email, subId) || emails.has(normalizeEmail(journal.email))) continue;
      emails.add(normalizeEmail(journal.email));
      subjects.push({ key: 'z-' + journal.id, email: journal.email, subId, legacy: journal });
    }
    const page = subjects.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0).filter(u => u.key > after).slice(0, limit + 1);
    const next = page.length > limit ? page[limit - 1].key : null;
    const batch = page.slice(0, limit);
    const results = new Map(batch.map<[string, Result]>(u => [u.key, { email: u.email, status: 'pending', reason: unavailable }]));
    if (!batch.length) return { results: ovResults, next };

    const [outside, journals] = await Promise.all([
      db.resellerUser.findMany({ where: { resellerId: { not: resellerId } }, select: { email: true, subId: true } }),
      db.operationJournal.findMany({ where: { resellerId, email: { in: batch.map(u => u.email) }, status: { in: CUSTOMER_ACTIVE } } }),
    ]);
    const plans: Planned[] = [];
    for (const u of batch) {
      if (!validSubject(u.email, u.subId) || outside.some(other => normalizeEmail(other.email) === normalizeEmail(u.email) || other.subId === u.subId)
          || tracked.some(other => other.id !== u.user?.id && (normalizeEmail(other.email) === normalizeEmail(u.email) || other.subId === u.subId))) continue;
      const previous = journals.filter(j => j.email === u.email && j.id !== u.legacy?.id);
      const resume = previous.length === 1 && previous[0].type === 'UPDATE' && previous[0].userId === u.user?.id
        && previous[0].reservedGB === 0 && !previous[0].accountingCommitted ? previous[0] : undefined;
      const metadata = parseSetting<StatusMetadata | null>(resume?.metadata, null);
      if (previous.length && !(resume && metadata?.kind === 'CUSTOMER_STATUS' && metadata.enable === false && metadata.identities)) {
        results.get(u.key)!.reason = conflict;
        continue;
      }
      const panels = u.user ? await getRequiredUserPanelIds(u.user) : { ok: true as const, panelIds: parseSetting<unknown>(u.legacy?.targetPanels, null) };
      if (!panels.ok || !Array.isArray(panels.panelIds) || !panels.panelIds.length || !panels.panelIds.every(id => typeof id === 'string' && id)) continue;
      const panelIds = [...new Set(panels.panelIds)].sort();
      const priorPanels = parseSetting<unknown>(resume?.targetPanels, null);
      if (resume && (!Array.isArray(priorPanels) || JSON.stringify(panelIds) !== JSON.stringify([...priorPanels].sort()))) continue;
      plans.push({ ...u, panelIds, previous: resume });
    }
    const signal = AbortSignal.timeout(70000);
    const groups = await Promise.all([...new Set(plans.flatMap(u => u.panelIds))].map(async id => {
      const connection = await getPanelConnection(id);
      if (!connection.ok) return null;
      const users = plans.filter(u => u.panelIds.includes(id));
      return { id, auth: connection.conn, before: await observePanel(connection.conn, users, signal) };
    }));
    const panels = groups.filter(group => group !== null);
    const eligible = plans.filter(u => {
      const relevant = panels.filter(p => u.panelIds.includes(p.id));
      if (relevant.length !== u.panelIds.length) return false;
      const previous = parseSetting<StatusMetadata | null>(u.previous?.metadata, null);
      const legacyMeta = parseSetting<StatusMetadata | null>(u.legacy?.metadata, null);
      let exists = false;
      for (const panel of relevant) {
        const master = panel.before[0].get(u.key);
        const peers = panel.before.slice(1).map(rows => rows.get(u.key));
        if (u.legacy && master === 'absent' && peers.every(p => p === 'absent')) continue;
        if (!isObserved(master) || previous?.identities && previous.identities[panel.id] !== identity(master.profile)
          || legacyMeta?.uuid && legacyMeta.uuid !== identity(master.profile)
          || !peers.every(p => p === 'absent' || isObserved(p) && identity(p.profile) === identity(master.profile))) return false;
        exists = true;
      }
      if (!exists) results.set(u.key, { email: u.email, status: 'absent' });
      return exists;
    });

    // A native status write is idempotent. Persist the original identities before
    // sending it so a lost response can be reconciled without reopening a quota operation.
    const requestId = randomUUID();
    const byKey = new Map<string, OperationJournal>();
    await db.$transaction(async tx => {
      for (const u of eligible) {
        if (!u.user) continue;
        const related = panels.filter(p => u.panelIds.includes(p.id));
        if (!u.previous && !related.some(p => p.before.some(target => needsDisable(target.get(u.key))))) continue;
        const interrupted = stoppedPolicy && !u.previous && !await isRenewalPaused(u.user) &&
          related.every(p => p.before.every((map, index) => {
            const before = map.get(u.key);
            return index > 0 && before === 'absent' || isObserved(before) && before.profile.enable === true &&
              before.memberships.every(m => m.on) && before.linked.length > 0 && withinPlan(before);
          }));
        const identities = Object.fromEntries(related.map(p => [p.id, identity((p.before[0].get(u.key) as Observation).profile)]));
        const journal = u.previous || await tx.operationJournal.create({ data: {
          resellerId, userId: u.user.id, email: u.email, type: 'UPDATE', status: 'PARTIAL',
          idempotencyKey: 'admin-disable:' + requestId + ':' + u.user.id, targetPanels: JSON.stringify(u.panelIds),
          metadata: JSON.stringify({ kind: 'CUSTOMER_STATUS', enable: false, identities, requestId,
            ...(interrupted ? { poolHold: { subId: u.subId, refs: u.user.inboundIds, credit: reseller.trafficPoolGB } } : {}) }),
        } });
        byKey.set(u.key, journal);
      }
    });
    const checks = await Promise.all(panels.map(async p => {
      const users = eligible.filter(u => u.panelIds.includes(p.id) && isObserved(p.before[0].get(u.key)));
      if (!users.length) return { id: p.id, done: new Set<string>() };
      const targets = [p.auth, ...(p.auth.nodePeers || [])];
      async function apply(target: PanelAuth, index: number) {
        const emails = users.filter(u => needsDisable(p.before[index].get(u.key))).map(u => u.email);
        if (emails.length && !signal.aborted) await disableNativeClients(target, emails, signal);
      }
      await apply(p.auth, 0);
      await Promise.all(targets.slice(1).map((target, i) => apply(target, i + 1)));
      const after = await observePanel(p.auth, users, signal);
      const health = await getInboundRuntimeHealth(p.auth, signal);
      const done = users.filter(u => {
        const beforeMaster = p.before[0].get(u.key), afterMaster = after[0].get(u.key);
        if (!isObserved(beforeMaster) || !isObserved(afterMaster)) return false;
        return after.every((target, i) => verified(p.before[i].get(u.key), target.get(u.key), beforeMaster, afterMaster)) &&
          afterMaster.memberships.every(m => inboundAvailable({ id: m.id, nodeId: m.nodeId, enable: true }, health));
      });
      return { id: p.id, done: new Set(done.map(u => u.key)) };
    }));

    await db.$transaction(async tx => {
      for (const u of eligible) {
        const allConfirmed = u.panelIds.every(id => checks.find(p => p.id === id)?.done.has(u.key)
          || (u.legacy && panels.find(p => p.id === id)?.before[0].get(u.key) === 'absent'));
        const journal = byKey.get(u.key);
        if (journal) {
          await tx.operationJournal.update({ where: { id: journal.id }, data: allConfirmed ? {
            status: 'SUCCESS', completedPanels: journal.targetPanels, failedPanels: '[]', lastError: null,
          } : { status: 'PARTIAL', lastError: unavailable } });
        }
        if (allConfirmed) {
          if (u.user) {
            const status = await tx.setting.findUnique({ where: { key: manualUserStatusKey(u.user.id) } });
            const hold = parseSetting<StatusMetadata | null>(journal?.metadata, null)?.poolHold;
            if (stoppedPolicy && journal && hold && status?.value !== 'disabled') {
              const key = manualUserStatusKey(u.user.id), value = poolHoldPrefix(resellerId) + journal.id;
              await tx.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
            } else if (!stoppedPolicy || !status?.value.startsWith(poolHoldPrefix(resellerId))) {
              if (status?.value !== 'disabled') await saveManualUserStatus(tx, u.user.id, false);
            }
          }
          results.set(u.key, { email: u.email, status: 'disabled' });
        }
      }
    });
    const disabled = [...results.values()].filter(r => r.status === 'disabled').length;
    if (disabled && !stoppedPolicy) await logActivity({ actorType: 'ADMIN', actorName: actor, resellerId, action: 'غیرفعال‌سازی تمام اکانت‌های نمایندگی', detail: 'حساب تأییدشده: ' + disabled });
    return { results: [...ovResults, ...results.values()], next };
  });
}


function withinPlan(record: Observation) {
  const { totalGB, expiryTime } = record.profile;
  return Number.isSafeInteger(expiryTime) && (expiryTime <= 0 || expiryTime > Date.now()) &&
    Number.isSafeInteger(totalGB) && totalGB >= 0 && Number.isSafeInteger(record.usage) &&
    (totalGB === 0 || record.usage! < totalGB);
}

/** Restore only a hold that is still the latest explicit status. Each status
 * mutation rechecks the owner, current credit, native identity and plan. */
export async function resumeFundedAccounts(resellerId: string, username: string, policy: string) {
  const prefix = poolHoldPrefix(resellerId);
  const holds = await db.setting.findMany({ where: {
    key: { startsWith: manualUserStatusKey('') }, value: { startsWith: prefix },
  }, select: { key: true, value: true } });
  let resumed = 0;
  for (const hold of holds) {
    await withResellerLock(resellerId, async () => {
      const meter = parseMeter(policy);
      const owner = await getResellerWithAccess(resellerId);
      if (!owner || owner.username !== username || !owner.active || !meter?.restoring || !owner.trafficPoolGB) return;
      const stillFunded = async () => {
        const current = await db.setting.findUnique({ where: { key: billingKey(resellerId) } });
        const status = await db.setting.findUnique({ where: { key: hold.key } });
        return current?.value === policy && status?.value === hold.value &&
          !meteredBalance(owner.trafficPoolGB, owner.consumedGB, meter).blocked;
      };
      if (!await stillFunded()) return;
      const journal = await db.operationJournal.findUnique({ where: { id: hold.value.slice(prefix.length) } });
      const meta = parseSetting<StatusMetadata | null>(journal?.metadata, null);
      const proof = meta?.poolHold;
      const user = await db.resellerUser.findUnique({ where: { id: hold.key.slice(manualUserStatusKey('').length) } });
      const finish = async (enable: boolean) => db.setting.updateMany({
        where: { key: hold.key, value: hold.value }, data: { value: enable ? 'enabled' : 'disabled' },
      });
      if (!user || user.resellerId !== resellerId || !user.subId || !proof || !journal ||
          journal.resellerId !== resellerId || journal.userId !== user.id || journal.email !== user.email ||
          journal.status !== 'SUCCESS' || journal.type !== 'UPDATE' || meta?.kind !== 'CUSTOMER_STATUS' ||
          meta.enable !== false || !meta.identities || proof.subId !== user.subId || proof.refs !== user.inboundIds ||
          !Number.isSafeInteger(proof.credit) || owner.trafficPoolGB <= proof.credit) {
        await finish(false);
        return;
      }
      const conflict = await db.operationJournal.count({ where: { resellerId, email: user.email, status: { in: CUSTOMER_ACTIVE } } });
      if (conflict || await db.resellerUser.count({ where: { id: { not: user.id }, OR: [
        { email: { equals: user.email } }, { subId: user.subId },
      ] } })) return;
      const required = await getRequiredUserPanelIds(user);
      if (!required.ok || JSON.stringify([...required.panelIds].sort()) !== journal.targetPanels) return;
      const refs = parseInboundRefs(user.inboundIds, user.panelId);
      if (!(await validateInboundSelection(owner, refs)).ok) return;
      const subject: Planned = { user, key: 'u-' + user.id, email: user.email, subId: user.subId, panelIds: required.panelIds };
      const signal = AbortSignal.timeout(20000);
      const targets: { auth: PanelAuth; before: Readback[]; master: Observation }[] = [];
      let used = 0;
      for (const id of required.panelIds) {
        const connection = await getPanelConnection(id);
        if (!connection.ok) return;
        const before = (await observePanel(connection.conn, [subject], signal)).map(m => m.get(subject.key) ?? 'unknown');
        const master = before[0];
        const ids = refs.filter(ref => ref.panelId === id).map(ref => ref.inboundId).sort((a,b) => a-b);
        if (!isObserved(master) || !ids.length || master.linked.join(',') !== ids.join(',') ||
            identity(master.profile) !== meta.identities[id] || before.some(r => r === 'unknown' ||
              isObserved(r) && (identity(r.profile) !== identity(master.profile) || r.usage === undefined))) return;
        const records = before.filter(isObserved);
        if (!records.every(withinPlan)) { await finish(false); return; }
        used += Math.max(...records.map(r => r.usage!));
        targets.push({ auth: connection.conn, before, master });
      }
      if (!Number.isSafeInteger(used) || user.trafficGB <= 0 || used >= user.trafficGB * 1073741824) {
        await finish(false);
        return;
      }
      for (const { auth, master, before } of targets) {
        const endpoints = [auth, ...(auth.nodePeers || [])];
        for (const [index, endpoint] of endpoints.entries()) {
          const record = before[index];
          if (!isObserved(record) || record.profile.enable && record.memberships.every(m => m.on)) continue;
          if (signal.aborted || !withinPlan(record) || !await stillFunded()) return;
          const result = await updateClient({ ...endpoint, nodePeers: [] }, user.email, '', { id: identity(record.profile), enable: true });
          if (!result.ok) return;
        }
        const after = await observePanel(auth, [subject], signal);
        const canonical = after[0].get(subject.key);
        if (!isObserved(canonical) || !after.every((map, i) =>
          verified(before[i], map.get(subject.key), master, canonical, true))) return;
      }
      if ((await finish(true)).count) resumed++;
    });
  }
  if (resumed) await logActivity({ actorType: 'ADMIN', actorName: 'usage-monitor', resellerId,
    action: 'فعال‌سازی پس از شارژ اعتبار مصرفی', detail: 'تعداد تأییدشده: ' + resumed });
  if (!await db.setting.count({ where: { key: { startsWith: manualUserStatusKey('') }, value: { startsWith: prefix } } })) {
    const meter = parseMeter(policy);
    if (meter?.restoring) await db.setting.updateMany({ where: { key: billingKey(resellerId), value: policy },
      data: { value: JSON.stringify({ ...meter, restoring: false }) } });
  }
}
