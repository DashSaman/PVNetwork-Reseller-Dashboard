import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import ts from 'typescript';
import { createOnlineReader } from '../src/lib/online-snapshot.ts';
import { scopeBridgeBundles, indexScopedPanels } from '../src/lib/bridge-snapshot.ts';

function moduleWithMocks(file, imports) {
  const exports = {};
  const code = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  new Function('exports', 'require', code)(exports, name => {
    assert.ok(Object.hasOwn(imports, name), 'unexpected module ' + name);
    return imports[name];
  });
  return exports;
}

const owner = new Map([
  ['one', { subId: 's1', panelIds: new Set(['A', 'B']) }],
  ['two', { subId: 's2', panelIds: new Set(['A']) }],
]);

test('scope preserves duplicate order, rejects conflicting IDs, never mixes two owners or snapshots', () => {
  const one = { email: 'one', subId: 's1', id: 'key' };
  const two = { email: 'two', subId: 's2', password: 'pass' };
  const inbound = {
    id: 1, clients: [one, two, one],
    clientStats: [
      { email: 'two', up: 22, down: 0 }, { email: 'one', up: 5, down: 3 },
      { email: 'one', up: 3, down: 5 }, { email: 'one', up: 7, down: -1 },
      { email: 'one', subId: 'other', up: 10, down: 0 },
    ],
  };
  const panels = [
    { panelId: 'A', inbounds: [inbound, { ...inbound, id: 2, clients: [two, one, { ...one, id: 'conflict' }, one] }] },
    { panelId: 'B', inbounds: [inbound] },
    { panelId: 'detached', inbounds: [] },
  ];
  const before = structuredClone(panels);
  const index = indexScopedPanels(scopeBridgeBundles(panels, owner));
  const [a, b, detached] = index.get('one');
  assert.deepEqual(a.inbounds, [{ ...inbound, clients: [one, one], clientStats: inbound.clientStats.slice(1, 3) }]);
  assert.deepEqual(b.inbounds, a.inbounds);
  assert.deepEqual(detached, panels[2]);
  assert.deepEqual(index.get('two').map(p => p.inbounds.length), [2, 0, 0]);
  assert.ok(index.get('missing').every(p => p.inbounds.length === 0));
  assert.ok(indexScopedPanels(scopeBridgeBundles(panels, new Map())).get('one').every(p => !p.inbounds.length));
  assert.deepEqual(panels, before);
});

test('overlapping online reads share pending work only and preserve partial results and panel order', async () => {
  const read = createOnlineReader();
  const configs = Array.from({ length: 10 }, (_, n) =>
    ({ id: String(n), name: 'P' + n, updatedAt: new Date(100), active: n !== 9 }));
  let calls = 0, active = 0, peak = 0;
  async function load(id) {
    calls++;
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    if (id === '2') throw Error('private detail');
    if (id === '5') return { ok: false, msg: 'not ready' };
    return { ok: true, data: [id, 'same'] };
  }
  const [a, b] = await Promise.all([read(configs, 1, load), read(configs, 1, load)]);
  assert.deepEqual(a, b);
  assert.equal(peak, 4);
  assert.equal(calls, 9);
  assert.deepEqual(a.online, ['0', 'same', '1', '3', '4', '6', '7', '8']);
  assert.deepEqual(a.errors.map(e => e.panelName), ['P2', 'P5']);
  assert.equal(JSON.stringify(a).includes('private detail'), false);
  await read(configs, 1, load);
  assert.equal(calls, 18);
  const [p] = configs;
  await Promise.all([read([p], 1, load), read([p], 2, load), read([{...p,updatedAt:new Date(101)}], 2, load)]);
  assert.equal(calls, 21);
  assert.deepEqual(await read([], 2, load), { ok: false, online: [], errors: [] });
});

test('password verification yields, bounds concurrency and recovers capacity after errors', async () => {
  let active = 0, peak = 0, completed = 0;
  const crypto = { randomBytes, scryptSync, timingSafeEqual,
    scrypt(password, salt, length, done) {
      peak = Math.max(peak, ++active);
      setImmediate(() => {
        active--;
        completed++;
        if (password === 'overload') return done(Error('unavailable'));
        done(null, scryptSync(password, salt, length));
      });
    },
  };
  const api = moduleWithMocks('src/lib/crypto.ts', {
    crypto: { default: crypto }, '../../scripts/runtime-secret.cjs': { runtimeSecret: () => 'fixture' },
  });
  const hash = api.hashPassword('fixture');
  const batch = Array.from({ length: 19 }, (_, i) =>
    api.verifyPasswordAsync(i === 1 ? 'other' : i === 2 ? 'overload' : 'fixture', hash));
  assert.equal(completed, 0);
  const results = await Promise.all(batch);
  assert.equal(peak, 2);
  assert.equal(completed, 18);
  assert.equal(results[1], false);
  assert.equal(results[2], null);
  assert.equal(results[18], null);
  assert.equal(results.filter(x => x === true).length, 16);
  assert.equal(await api.verifyPasswordAsync('fixture', hash), true);
  assert.equal(await api.verifyPasswordAsync('fixture', 'invalid'), false);
});

test('chart uses the first profile in an inbound, highest counter per panel, and one status per person', async () => {
  const GB = 2 ** 30;
  const tracked = [...owner].map(([email, {subId, panelIds}]) => ({ email, subId, panelIds }));
  const clients = [
    { email: 'one', subId: 's1', totalGB: 6 * GB, enable: true },
    { email: 'one', subId: 's1', totalGB: GB, enable: false },
    { email: 'two', subId: 's2', totalGB: 10 * GB, enable: false },
  ];
  const inbound = (a,b) => ({ clients, tag: 'test', clientStats: [
    { email: 'one', up: 0, down: a * GB }, { email: 'two', up: 0, down: b * GB },
  ] });
  const panels = [
    { panelId: 'A', inbounds: [inbound(2, 1), inbound(3, 1)] },
    { panelId: 'B', inbounds: [inbound(2, 99)] },
  ];
  const api = moduleWithMocks('src/app/api/reseller/stats/route.ts', {
    'next/server': { NextResponse: { json: body => body } },
    '@/lib/db': { db: { resellerUser: { findMany: async () => tracked }, panelConfig: { findFirst: async () => null } } },
    '@/lib/session': { requireReseller: async () => ({ uid: 'r' }) },
    '@/lib/reseller-helpers': { getResellerWithAccess: async () => ({ id: 'r', inbounds: [] }),
      parseInboundRefs: value => JSON.parse(value) },
    '@/lib/bridge-snapshot': { scopeBridgeBundles },
    '@/lib/panel-manager': { getAllPanelInboundsForUi: async () => ({ ok: true, panels, errors: [] }) },
    '@/lib/reseller-presentation': { publicLocationLabel: tag => tag },
    '@/lib/admin-traffic-ledger': { getAdminTrafficLedger: async () => ({ resellers: [] }) },
  });
  for (const user of tracked) user.inboundIds = JSON.stringify([...user.panelIds].map(panelId => ({panelId})));
  const { stats, charts } = await api.GET();
  assert.deepEqual([stats.activeUsers, stats.expiredUsers, stats.disabledUsers], [1, 0, 1]);
  assert.equal(stats.totalUsedGB, 6);
  assert.equal(stats.totalQuotaGB, 16);
  assert.deepEqual(charts.topUsers.map(row => row.usedGB), [5, 1]);
  assert.deepEqual(charts.usersPerInbound.map(row => row.users), [2,2,1]);
});
