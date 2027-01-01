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
  const ov = [];
  const tracked = [...owner].map(([email, {subId, panelIds}]) => ({ email, subId, panelIds }));
  const clients = [
    { email: 'one', subId: 's1', totalGB: 6 * GB, enable: true },
    { email: 'one', subId: 's1', totalGB: GB, enable: false },
    { email: 'two', subId: 's2', totalGB: 10 * GB, enable: false },
  ];
  const inbound = (id,a,b) => ({ id, clients, tag: 'test', clientStats: [
    { email: 'one', up: 0, down: a * GB }, { email: 'two', up: 0, down: b * GB },
  ] });
  const panels = [
    { panelId: 'A', inbounds: [inbound(1, 2, 1), inbound(2, 3, 1)] },
    { panelId: 'B', inbounds: [inbound(1, 2, 99)] },
  ];
  const api = moduleWithMocks('src/app/api/reseller/stats/route.ts', {
    '@/lib/openvpn-ledger': { accounts: async () => ov,
      summary: rows => ({ used: rows.reduce((s,r)=>s+r.used,0), sold: rows.reduce((s,r)=>s+r.limit,0), complete:true }) },
    'next/server': { NextResponse: { json: body => body } },
    '@/lib/db': { db: { resellerUser: { findMany: async () => tracked }, panelConfig: { findFirst: async () => null } } },
    '@/lib/session': { requireReseller: async () => ({ uid: 'r' }) },
    '@/lib/reseller-helpers': { getResellerWithAccess: async () => ({ id: 'r', inbounds: [ref(1),ref(2),ref(1,'B')] }),
      parseInboundRefs: value => JSON.parse(value) },
    '@/lib/bridge-snapshot': { scopeBridgeBundles },
    '@/lib/panel-manager': { getAllPanelInboundsForUi: async () => ({ ok: true, panels, errors: [] }) },
    '@/lib/reseller-presentation': { publicLocationLabel: tag => tag },
    '@/lib/admin-traffic-ledger': { getAdminTrafficLedger: async () => ({ resellers: [] }) },
  });
  for (const user of tracked) user.inboundIds = JSON.stringify([...user.panelIds].flatMap(id => id==='A' ? [ref(1),ref(2)] : [ref(1,id)]));
  const { stats, charts } = await api.GET();
  assert.deepEqual([stats.activeUsers, stats.expiredUsers, stats.disabledUsers], [1, 0, 1]);
  assert.equal(stats.totalUsedGB, 6);
  assert.equal(stats.totalQuotaGB, 16);
  assert.deepEqual(charts.topUsers.map(row => row.usedGB), [5, 1]);
  assert.deepEqual(charts.usersPerInbound.map(row => row.users), [2,2,1]);
});

async function locationStats({tracked,panels,grants,stale=false,ov=[]}) {
  const api = moduleWithMocks('src/app/api/reseller/stats/route.ts', {
    '@/lib/openvpn-ledger': { accounts: async () => ov, locations: row => row.locations ?? [{ name: row.label, id: row.node }],
      summary: rows => ({ used: rows.reduce((s,r)=>s+r.used,0), sold: rows.reduce((s,r)=>s+r.limit,0), complete:true }) },
    'next/server': { NextResponse: { json: body => body } },
    '@/lib/db': { db: { resellerUser: { findMany: async () => tracked }, panelConfig: { findFirst: async () => ({ id:'A' }) } } },
    '@/lib/session': { requireReseller: async () => ({ uid:'r' }) },
    '@/lib/reseller-helpers': {
      getResellerWithAccess: async () => ({ id:'r', inbounds:grants }),
      parseInboundRefs: raw => JSON.parse(raw),
    },
    '@/lib/bridge-snapshot': { scopeBridgeBundles },
    '@/lib/panel-manager': { getAllPanelInboundsForUi: async () => ({ ok:true, panels, errors:[], stale }) },
    '@/lib/reseller-presentation': { publicLocationLabel: tag => tag },
    '@/lib/admin-traffic-ledger': { getAdminTrafficLedger: async () => ({ resellers:[{id:'r',usageKnownUsers:tracked.length+ov.length}] }) },
  });
  return api.GET();
}

const ref = (inboundId,panelId='A') => ({inboundId,panelId});
const member = (email,...refs) => ({ email, subId:'id-'+email, inboundIds: JSON.stringify(refs) });
const inboundWith = (id, entries, tag='Loc-'+id) => ({
  id, tag, up:4000 * 2**30, down:5000 * 2**30,
  clients:entries.map(([email])=>({email,subId:'id-'+email,enable:true})),
  clientStats:entries.filter(([,gb])=>gb!=null).map(([email,gb,origin])=>({
    email, inboundId:origin, up:0, down:Math.round(gb*2**30),
  })),
});

test('one shared 702.01 GB counter on fourteen locations is reported once, never attributed by home ID', async()=>{
  const refs=Array.from({length:14},(_,i)=>ref(i+1));
  const result=await locationStats({
    tracked:[member('shared',...refs)], grants:refs,
    panels:[{panelId:'A',inbounds:refs.map(r=>inboundWith(r.inboundId,[['shared',702.01,1],['foreign',500]]))}],
  });
  assert.equal(result.stats.totalUsedGB,702.01);
  assert.deepEqual(result.charts.trafficByInbound,[]);
  assert.deepEqual(result.charts.locationCoverage,{unattributedGB:702.01,unattributedUsers:1});
  assert.equal(result.charts.usersPerInbound.length,14);
  assert.equal(result.charts.topUsers.length,1);
});

test('independent counters, duplicate rows, differing copies, revoked grants and partial memberships',async()=>{
  const a=ref(1), b=ref(2), c=ref(1,'B'), denied=ref(3);
  const input={
    tracked:[member('mixed',a,b,c),member('solo',a),member('equal',b),member('missing',a,b),
      member('revoked',denied),member('moved',a),member('home',a)],
    grants:[a,b,c],panels:[
      {panelId:'A',inbounds:[
        inboundWith(1,[['mixed',8],['solo',3],['solo',3],['missing',2],['moved',1],['home',2,3]]),
        inboundWith(2,[['mixed',9],['equal',3],['missing',null],['moved',null]]),
        inboundWith(3,[['revoked',4]],'private-location')]},
      {panelId:'B',inbounds:[inboundWith(1,[['mixed',5],['solo',88]],'Other')]},
    ],
  };
  const {charts,stats}=await locationStats(input);
  assert.equal(stats.totalUsedGB,29);
  assert.deepEqual(charts.trafficByInbound.map(({tag,usedGB})=>[tag,usedGB]),[['Loc-1',3],['Loc-2',3],['Other',5]]);
  assert.deepEqual(charts.locationCoverage,{unattributedGB:18,unattributedUsers:5});
  assert.ok(!JSON.stringify(charts).includes('private-location'));
  assert.equal(charts.usersPerInbound.find(r=>r.tag==='Loc-1').users,5);
  assert.equal((await locationStats({...input,stale:true})).stats.liveAvailable,false);
});

test('OV and 3x-ui use separate identities and a shared traffic total',async()=>{
  const result=await locationStats({tracked:[member('same',ref(1))],grants:[ref(1)],
    panels:[{panelId:'A',inbounds:[inboundWith(1,[['same',1]])]}],
    ov:[{request:'different',alias:'same',used:3*2**30,limit:5*2**30,status:'active',enabled:true,label:'Loc-1'}]});
  assert.equal(result.stats.usersCount,2);
  assert.equal(result.stats.totalUsedGB,4);
  assert.equal(result.stats.liveAvailable,true);
  assert.deepEqual(result.charts.trafficByInbound.map(r=>r.usedGB),[1,3]);
});

test('four OpenVPN profiles are one sale and one shared usage reading, never four traffic bars', async()=>{
  const result=await locationStats({tracked:[],grants:[],panels:[],ov:[{
    request:'four', alias:'test', used:3*2**30, limit:10*2**30, enabled:true,status:'active',
    locations:[1,2,3,4].map(id=>({id,name:'Test '+id})),
  }]});
  assert.equal(result.stats.usersCount,1);
  assert.equal(result.stats.totalUsedGB,3);
  assert.equal(result.stats.totalQuotaGB,10);
  assert.equal(result.charts.usersPerInbound.length,4);
  assert.deepEqual(result.charts.trafficByInbound,[]);
  assert.deepEqual(result.charts.locationCoverage,{unattributedGB:3,unattributedUsers:1});
});
