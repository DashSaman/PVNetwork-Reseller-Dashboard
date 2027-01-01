import { db } from './db';
import { decryptSecret, encryptSecret } from './crypto';
import { accountPrefix, bridge, connection, granted, type Connection, type Job, type Reading, type Location } from './openvpn-client';
import { openvpnMeterWasm } from './openvpn-meter-wasm';
import { billingKey, parseMeter, meteredBalance } from './usage-billing';
import { operationInstallation } from './operation-installation';
import { BYTES_PER_GIB } from './traffic-quota';
import { withResellerLock } from './reseller-helpers';

type Policy = {
  snapshot: (last: bigint, observed: bigint, sum: bigint) => bigint;
  transition: (enabled: number, paused: number, blocked: number, manual: number, eligible: number, fresh: number) => number;
};
let native: Policy;
function policy() {
  return native ??= new WebAssembly.Instance(new WebAssembly.Module(
    Buffer.from(openvpnMeterWasm, 'base64'))).exports as Policy;
}
export type Account = {
  request: string; owner: string; alias: string; remote: string; identity?: string;
  locations?: Location[]; deletion?: { since?: number; confirmed?: boolean; issued?: boolean };
  node: number; label: string; limit: number; expire: number; days: number; used: number;
  status: string; enabled: boolean; sampled: number; manual?: boolean; held?: boolean; drift?: boolean;
};
// Single-node records from the original release need no database migration.
export const locations = (a: Account): Location[] => a.locations ?? [{ id: a.node, name: a.label }];
export const permitted = (a: Account, allowed: Location[]) => locations(a).length > 0 &&
  locations(a).every(l => allowed.some(n => n.id === l.id && n.name === l.name));
export const receiptKey = (owner: string, request: string) => 'ov.deleted:' + owner + ':' + request;
export const accountKey = (a: Account) => accountPrefix(a.owner) + a.request;
export const hasAccounts = async (id: string) => !!await db.setting.findFirst({
  where: { key: { startsWith: accountPrefix(id) } }, select: { key: true },
});
export async function accounts(id: string): Promise<Account[]> {
  const rows = await db.setting.findMany({ where: { key: { startsWith: accountPrefix(id) } } });
  return rows.map(row => {
    const a: Account = JSON.parse(row.value);
    if (a.owner !== id || row.key !== accountKey(a) || !Number.isSafeInteger(a.used) || a.used < 0 ||
        !Number.isSafeInteger(a.limit) || a.limit <= 0) throw new Error('Invalid OV ledger');
    return a;
  });
}
export const summary = (rows: Account[]) => {
  let used = 0, sold = 0, complete = true;
  for (const a of rows) {
    used = Number(policy().snapshot(BigInt(a.used), BigInt(a.used), BigInt(used)));
    if (used < 0 || !Number.isSafeInteger(sold += a.limit)) throw new Error('OV counter overflow');
    if (a.drift || Date.now() - a.sampled > 45000) complete = false;
  }
  return { used, sold, complete };
};
export async function ovTotals(owner?: string) {
  const rows = await db.setting.findMany({ where: { key: { startsWith: owner ? accountPrefix(owner) : 'ov.account:' } } });
  const groups = new Map<string, Account[]>();
  for (const row of rows) {
    const a: Account = JSON.parse(row.value);
    if (row.key !== accountKey(a) || (owner && a.owner !== owner)) throw new Error('Invalid OV owner');
    const items = groups.get(a.owner) ?? [];
    items.push(a);
    groups.set(a.owner, items);
  }
  return new Map(Array.from(groups, ([id, items]) => [id, { ...summary(items), count: items.length,
    oldest: items.reduce((at, a) => a.drift || !Number.isSafeInteger(a.sampled) || a.sampled > Date.now() ? 0 : Math.min(at, a.sampled), Infinity),
    unused: items.reduce((sum, a) => sum + Math.max(0, a.limit - a.used), 0),
  }]));
}
export function details(a: Account) {
  return { request: a.request, alias: a.alias, locations: locations(a), label: a.label, node: a.node, days: a.days,
    expire: a.expire, used: a.used, limit: a.limit, manual: !!a.manual, enabled: a.enabled,
    status: a.deletion ? 'deleting' : !a.identity ? 'pending' : a.drift ? 'review' : a.held ? 'held' : a.status };
}
export function job(a: Account, op: Job['op'], enabled?: boolean): Job {
  const id = a.identity ? decryptSecret(a.identity) : '';
  if (a.identity && !id) throw new Error('OV identity unavailable');
  return { op, name: a.remote, id, locations: locations(a), node: a.node, label: a.label, limit: a.limit, expire: a.expire, enabled };
}
export function record(a: Account, r: Reading) {
  if (r.error || !r.id || !r.status || typeof r.enabled !== 'boolean' ||
      !Number.isSafeInteger(r.used) || r.used < 0) return false;
  if (policy().snapshot(BigInt(a.used), BigInt(r.used), BigInt(0)) < BigInt(0)) {
    a.drift = true;
    return false;
  }
  a.identity ||= encryptSecret(r.id);
  a.used = r.used;
  a.sampled = Date.now();
  a.status = r.status;
  a.enabled = r.enabled;
  a.drift = false;
  return true;
}
export async function save(a: Account) {
  // A concurrent sampler can commit a later reading while a remote job is in flight.
  return db.$transaction(async tx => {
    const where = { key: accountKey(a) };
    const row = await tx.setting.findUniqueOrThrow({ where });
    const prior: Account = JSON.parse(row.value);
    if (prior.used > a.used) {
      a.used = prior.used;
      if (a.deletion) delete a.deletion.since;
      a.drift = true;
    }
    if (prior.deletion && !a.deletion) throw new Error('OV removal in progress');
    return tx.setting.update({ where, data: { value: JSON.stringify(a) } });
  });
}

// Out-of-band reads never hold a quota lock. A newer write invalidates a late sample.
export async function sampleOpenVPN() {
  const config = await connection();
  if (!config || config.installation !== operationInstallation()) return;
  const rows = await db.setting.findMany({ where: { key: { startsWith: 'ov.account:' } } });
  for (let i = 0; i < rows.length; i += 128) {
    const page = rows.slice(i, i + 128).filter(row => !JSON.parse(row.value).deletion);
    if (!page.length) continue;
    const users: Account[] = page.map(r => JSON.parse(r.value));
    const results = await bridge(config, users.map(a => job(a, 'get')));
    const updates: ReturnType<typeof db.setting.updateMany>[] = [];
    for (const [index, a] of users.entries()) {
      const row = page[index];
      if (accountKey(a) !== row.key) continue;
      const result = results[index];
      if (!record(a, result)) {
        if (result.error === 'http_404' && !a.identity) {
          // An absent provision has no known usage. Keep the allocation reserved
          // and the request retryable under its original generated identifier.
          a.sampled = Date.now();
        } else if (result.error === 'invalid' || a.drift) a.drift = true;
        else continue;
      }
      updates.push(db.setting.updateMany({ where: { key: row.key, value: row.value }, data: { value: JSON.stringify(a) } }));
    }
    if (updates.length) await db.$transaction(updates);
  }
}

// Never turn an intentional or externally disabled account back on after top-up.
export async function enforceOwner(owner: string, config: Connection, manual = false) {
  const items = await accounts(owner);
  if (!items.length) return [];
  const [seller, allowed, setting] = await Promise.all([
    db.reseller.findUnique({ where: { id: owner } }), granted(owner, config),
    db.setting.findUnique({ where: { key: billingKey(owner) } }),
  ]);
  const meter = parseMeter(setting?.value);
  const balance = seller && meter ? meteredBalance(seller.trafficPoolGB, seller.consumedGB, meter) : null;
  const changes: { account: Account; enable: boolean }[] = [];
  const pending: string[] = [];
  for (const a of items) {
    if (a.deletion) {
      const done = await advanceDeletion(a, config);
      if (!done && a.enabled) pending.push(a.alias);
      continue;
    }
    if ((manual || !seller?.active || !permitted(a, allowed)) && (!a.manual || a.held)) { a.manual = true; a.held = false; await save(a); }
    if (!a.identity) { pending.push(a.alias); continue; }
    const blocked = !!meter?.stopped || !!(balance?.known && balance.blocked);
    const eligible = a.expire + 86400 > Date.now() / 1000 && a.used < a.limit && !a.drift;
    const action = policy().transition(+a.enabled, Number(!!a.held), +blocked, Number(!!a.manual),
      +eligible, Number(!!balance?.known && Date.now() - a.sampled <= 45000));
    if (action === -1 && blocked && eligible && !a.manual) { a.held = true; await save(a); }
    if (action !== 0) changes.push({ account: a, enable: action === 1 });
  }
  for (let i = 0; i < changes.length; i += 128) {
    const page = changes.slice(i, i + 128);
    const results = await bridge(config, page.map(({ account, enable }) => job(account, 'status', enable)));
    for (const [index, { account, enable }] of page.entries()) {
      if (!record(account, results[index])) { pending.push(account.alias); continue; }
      if (enable) account.held = false;
      await save(account);
    }
  }
  return pending;
}

export async function enforceOpenVPN() {
  const config = await connection();
  if (!config || config.installation !== operationInstallation()) return;
  const rows = await db.setting.findMany({ where: { key: { startsWith: 'ov.account:' } }, select: { key: true } });
  for (const owner of new Set(rows.map(r => r.key.split(':')[1]))) {
    await withResellerLock(owner, () => enforceOwner(owner, config)).catch(() => console.warn('[OV] retry scheduled'));
  }
}

// OV samples traffic independently (normally every minute). Freeze first, then
// wait through two collection periods. A newer counter restarts the window.
// All entry points hold the owner's lock. No network I/O runs inside SQLite.
const settlementDelay = 150_000;
export async function advanceDeletion(a: Account, config: Connection) {
  if (!a.identity || !a.deletion) return false;
  const state = a.deletion;
  const read = async (task: Job) => (await bridge(config, [task]).catch(() => []))[0];
  if (state.issued) {
    const check = await read(job(a, 'verify'));
    if (check?.absent) {
      await settleDeletion(a);
      return true;
    }
    if (state.confirmed) return false; // Wait for propagation. Never delete a replacement.
  }
  const previous = a.used, sampled = a.sampled;
  const r = await read(job(a, 'status', false));
  if (!r || !record(a, r) || !r.complete || a.enabled || a.status === 'active') {
    delete state.since;
    await save(a);
    return false;
  }
  state.issued = false;
  if (!state.since || previous !== a.used || a.sampled - sampled > 45_000) state.since = a.sampled;
  if (a.sampled - state.since < settlementDelay) {
    await save(a);
    return false;
  }
  // Keep an exact, durable final reading before the destructive request. If
  // the response is lost, verify this same random provider name on retry.
  state.issued = true;
  await save(a);
  const result = await read({ ...job(a, 'delete'), expectedUsed: a.used });
  if (result?.error === 'invalid' || result?.error === 'http_404') {
    delete state.since;
    state.issued = false;
    await save(a);
    return false;
  }
  if (!result || result.error || result.enabled !== false || result.used !== a.used ||
      result.id !== decryptSecret(a.identity)) return false;
  state.confirmed = true;
  await save(a);
  if (!(await read(job(a, 'verify')))?.absent) return false;
  await settleDeletion(a);
  return true;
}

async function settleDeletion(a: Account) {
  if (!a.deletion?.issued || a.enabled || a.drift || !a.identity) throw new Error('OV deletion unverified');
  await db.$transaction(async tx => {
    const removed = await tx.setting.deleteMany({ where: { key: accountKey(a), value: JSON.stringify(a) } });
    if (removed.count !== 1) throw new Error('OV deletion changed');
    // The active allocation disappears above. Only its used portion moves to
    // history. Never increase the purchased pool or increment the live meter.
    await tx.reseller.update({ where: { id: a.owner }, data: { consumedGB: { increment: a.used / BYTES_PER_GIB } } });
    const receipt = { request: a.request, deleted: true, used: a.used, limit: a.limit,
      unused: Math.max(0, a.limit - a.used), at: Date.now() };
    await tx.setting.create({ data: { key: receiptKey(a.owner, a.request), value: JSON.stringify(receipt) } });
  });
}
