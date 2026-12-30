import { selectSection } from './workspace-navigation.mjs';
// Real routes, journals and SQLite; isolated master + HTTPS unlinked node fixtures.
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, createWriteStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, '.local-dev', `node-sync-${Date.now()}`);
mkdirSync(dir, { recursive: true }); writeFileSync(path.join(dir, 'test.db'), '');
process.env.DATABASE_URL = `file:../.local-dev/${path.basename(dir)}/test.db`;
process.env.APP_SECRET = 'isolated-node-sync-test-key';
// Unattended isolated fixture, matching the other real-handler test runners.
process.env.CI = '1';process.env.__NEXT_AGENT_UPGRADE = 'security';
const { PrismaClient } = await import('@prisma/client');
const { encryptSecret, hashPassword, signAccountSession } = await import('../src/lib/crypto.ts');
let db, app, checks = 0; const servers = [];
const GB = 1073741824;
const check = (name, fn) => { fn(); checks++; console.log('PASS', name); };
const client = e => ({ email: e, id: `uuid-${e}`, uuid: `uuid-${e}`, subId: `sub-${e}`, totalGB: 10 * GB, expiryTime: 2000000000000, enable: false, limitIp: 0, reset: 7 });
const certPy = `from cryptography import x509
from cryptography.x509.oid import NameOID
from cryptography.hazmat.primitives import hashes,serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from datetime import datetime,timedelta,timezone
import pathlib,sys
p=pathlib.Path(sys.argv[1]);k=rsa.generate_private_key(public_exponent=65537,key_size=2048)
n=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'node.test')]);now=datetime.now(timezone.utc)
c=x509.CertificateBuilder().subject_name(n).issuer_name(n).public_key(k.public_key()).serial_number(x509.random_serial_number()).not_valid_before(now-timedelta(days=1)).not_valid_after(now+timedelta(days=2)).add_extension(x509.SubjectAlternativeName([x509.DNSName('node.test')]),critical=False).add_extension(x509.BasicConstraints(ca=True,path_length=None),critical=True).sign(k,hashes.SHA256())
(p/'cert.pem').write_bytes(c.public_bytes(serialization.Encoding.PEM));(p/'key.pem').write_bytes(k.private_bytes(serialization.Encoding.PEM,serialization.PrivateFormat.PKCS8,serialization.NoEncryption()))`;
execFileSync('python', ['-c', certPy, dir], { windowsHide: true });
async function mock(isNode) {
  const clients = new Map(['u1', 'u2'].map(e => [e, client(e)]));
  if (isNode) for (const c of clients.values()) { c.totalGB = 5 * GB; c.limitIp = 3; }
  const m = { clients, fail: false, writes: 0, resets: 0, used: 3 * GB, disableWrites: [], held: new Set(), withoutMembership: new Set() };
  const handler = async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    let body = {}; try { body = JSON.parse(raw || '{}'); } catch {}
    let success = true, obj, msg = '';
    if (m.fail) { success = false; msg = 'offline'; }
    else if (req.url === '/panel/api/server/status') obj = {panelGuid:'fixture-controller',xray:{state:'running'}};
    else if (req.url === '/panel/api/nodes/list') obj = [];
    else if (req.url === '/panel/api/inbounds/list') obj = [{ id: 1, enable:true,nodeId:null,tag: 'mock', port: 443, protocol: 'vless', settings: JSON.stringify({ clients: [...clients.values()].filter(c => !m.withoutMembership.has(c.email)) }), clientStats: [...clients.values()].map(c => ({ email: c.email, up: m.used, down: 0, total: c.totalGB, expiryTime: c.expiryTime, enable: c.enable })) }];
    else if (req.url.startsWith('/panel/api/clients/get/')) {
      const c = clients.get(decodeURIComponent(req.url.split('/').at(-1)));
      if (c) obj = { client: c, inboundIds: m.withoutMembership.has(c.email) ? [] : [1], usedTraffic: m.used }; else { success = false; msg = 'Obtain (record not found)'; }
    } else if (req.url.startsWith('/panel/api/clients/update/')) { const e = decodeURIComponent(req.url.split('/').at(-1)); clients.set(e, { ...clients.get(e), ...body }); m.writes++; }
    else if (req.url.startsWith('/panel/api/clients/resetTraffic/')) {
      m.resets++; m.used = 0;
      if (m.loseReset) { m.loseReset = false; success = false; msg = 'response lost after reset'; }
    }
    else if (req.url.startsWith('/panel/api/clients/del/')) { clients.delete(decodeURIComponent(req.url.split('/').at(-1))); }
    else if (req.url === '/panel/api/clients/bulkDisable') {
      assert.deepEqual(Object.keys(body), ['emails']);
      m.disableWrites.push(...body.emails);
      const recipients = body.emails.filter(e => clients.has(e) && !m.held.has(e));
      for (const e of recipients) clients.get(e).enable = false;
      obj = { changed: recipients.length };
    }
    else if (req.url === '/panel/api/clients/list') obj = [...clients.values()];
    else if (req.url === '/panel/api/clients/onlines') obj = [];
    else { success = false; msg = 'unimplemented'; }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ success, obj, msg }));
  };
  const s = isNode ? https.createServer({ key: readFileSync(path.join(dir, 'key.pem')), cert: readFileSync(path.join(dir, 'cert.pem')) }, handler) : http.createServer(handler);
  servers.push(s); await new Promise(r => s.listen(0, '127.0.0.1', r));
  return { ...m, server: s, base: `${isNode ? 'https://node.test' : 'http://127.0.0.1'}:${s.address().port}`, state: m };
}
async function child(cmd, args) { await new Promise((resolve, reject) => { const c = spawn(cmd, args, { cwd: root, env: process.env, stdio: 'inherit', windowsHide: true }); c.on('error', reject); c.on('exit', n => n === 0 ? resolve() : reject(Error('child ' + n))); }); }
try {
  await child(process.execPath, ['node_modules/prisma/build/index.js', 'db', 'push', '--skip-generate']); db = new PrismaClient();
  const master = await mock(false), node = await mock(true);
  const p = await db.panelConfig.create({ data: { name: 'master', baseUrl: master.base, username: 'mock', password: encryptSecret('mock'), apiToken: encryptSecret('mock') } });
  const peers = [{ key: 'de', baseUrl: node.base, token: 'secret-node-token', masterInboundIds: [142], tls: { connectHost: '127.0.0.1', ca: readFileSync(path.join(dir, 'cert.pem'), 'utf8') } }];
  await db.setting.create({ data: { key: `nodeSyncPeers:${p.id}`, value: encryptSecret(JSON.stringify(peers)) } });
  const owner = await db.reseller.create({ data: { username: 'owner', password: hashPassword('test'), trafficPoolGB: 100, multiLocation: true } });
  const refs = [{ panelId: p.id, inboundId: 1 }];
  await db.resellerInbound.create({ data: { resellerId: owner.id, panelId: p.id, inboundId: 1, inboundTag: 'mock', protocol: 'vless', port: 443 } });
  for (const e of ['u1', 'u2']) await db.resellerUser.create({ data: { resellerId: owner.id, email: e, subId: 'sub-' + e, trafficGB: 10, panelId: p.id, inboundIds: JSON.stringify(refs) } });
  const admin = await db.adminUser.create({ data: { username: 'admin', password: hashPassword('test-admin') } });
  const ac = 'rp_session=' + signAccountSession('ADMIN', admin, 'dashboard', Date.now() + 3600000);
  const rc = 'rp_session=' + signAccountSession('RESELLER', owner, 'dashboard', Date.now() + 3600000);
  const tmp = net.createServer(); await new Promise(r => tmp.listen(0, '127.0.0.1', r)); const port = tmp.address().port; await new Promise(r => tmp.close(r));
  const base = `http://127.0.0.1:${port}`, log = createWriteStream(path.join(dir, 'next.log'));
  app = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '--webpack', '--hostname', '127.0.0.1', '--port', String(port)], { cwd: root, env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' }, windowsHide: true }); app.stdout.pipe(log); app.stderr.pipe(log);
  for (let n = 0; n < 120; n++) { try { if ((await fetch(base)).ok) break; } catch {} await new Promise(r => setTimeout(r, 500)); if (n === 119) throw Error('startup failed'); }
  async function api(route, body, method = 'POST', cookie = rc) { const r = await fetch(base + route, { method, headers: { Cookie: cookie, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, data: await r.json() }; }
  let r = await api('/api/reseller/users/u1', { trafficGB: 15, enable: true }, 'PUT');
  check('real edit reaches unlinked HTTPS node and preserves local device limit', () => { assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(node.clients.get('u1').totalGB, 15 * GB); assert.equal(node.clients.get('u1').limitIp, 3); assert.equal(node.clients.get('u1').enable, true); });
  check('allocation commits once without debiting existing consumption', () => { assert.equal(master.clients.get('u1').totalGB, 15 * GB); });
  node.state.fail = true;
  r = await api('/api/reseller/users/u1', { trafficGB: 20 }, 'PUT');
  check('unavailable node fails preflight and master stays at old quota', () => { assert.equal(r.status, 502); assert.equal(master.clients.get('u1').totalGB, 15 * GB); });
  const partial = await db.operationJournal.findFirst({ where: { email: 'u1', status: 'PARTIAL' } });
  const retained = await db.resellerUser.findUnique({ where: { resellerId_email: { resellerId: owner.id, email: 'u1' } } });
  check('failed preflight creates no partial write or unnecessary reservation', () => { assert.equal(partial, null); assert.equal(retained.trafficGB, 15); });
  node.state.fail = false; r = await api('/api/reseller/users/u1', { trafficGB: 20 }, 'PUT');
  check('retry converges to absolute quota and releases reservation', () => { assert.equal(r.status, 200); assert.equal(node.clients.get('u1').totalGB, 20 * GB); });
  const bulk = `/api/admin/resellers/${owner.id}/bulk-extension`;
  r = await api(bulk, { mode: 'preview', trafficGB: 1, days: 2 }, 'POST', ac); const preview = r.data.preview;
  r = await api(bulk, { mode: 'start', trafficGB: 1, days: 2, hash: preview.hash, requestId: 'node-sync-bulk-12345678' }, 'POST', ac); const jobId = r.data.job.jobId;
  r = await api(bulk, { mode: 'run', jobId }, 'POST', ac);
  if (r.data.job.status === 'RUNNING') r = await api(bulk, { mode: 'run', jobId }, 'POST', ac);
  check('bulk extension reaches each node copy, retaining deliberate disable', () => { assert.equal(r.data.job.status, 'SUCCESS', JSON.stringify(r.data)); assert.equal(node.clients.get('u2').totalGB, 11 * GB); assert.equal(node.clients.get('u2').expiryTime, 2000000000000 + 2 * 86400000); assert.equal(node.clients.get('u2').enable, false); });
  r = await api('/api/reseller/users/u1/reset-traffic', {});
  check('journal reset reaches both copies exactly once', () => { assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(node.state.resets, 1); assert.equal(master.state.resets, 1); });
  const reset = await db.operationJournal.findFirst({ where: { email: 'u1', type: 'RESET' } });
  check('reset progress durable and billing counts only canonical usage', () => { assert.equal(reset.status, 'SUCCESS'); assert.equal(reset.usageSnapshotGB, 3); assert.equal(JSON.parse(reset.metadata).nodeSync[p.id].steps.every(s => s.status === 'DONE'), true); });
  r = await api('/api/reseller/users/u2', null, 'DELETE');
  check('journal delete removes both copies without old node leftovers', () => { assert.equal(r.status, 200); assert.equal(node.clients.has('u2'), false); assert.equal(master.clients.has('u2'), false); });
  // A different name must fail certificate hostname validation even with the CA.
  peers[0].baseUrl = peers[0].baseUrl.replace('node.test', 'wrong.test');
  await db.setting.update({ where: { key: `nodeSyncPeers:${p.id}` }, data: { value: encryptSecret(JSON.stringify(peers)) } });
  r = await api('/api/reseller/users/u1', { trafficGB: 23 }, 'PUT');
  check('private routing still verifies TLS hostname', () => assert.equal(r.status, 502));
  peers[0].baseUrl = node.base;
  await db.setting.update({ where: { key: 'nodeSyncPeers:' + p.id }, data: { value: encryptSecret(JSON.stringify(peers)) } });
  const selected = await db.reseller.create({ data: { username: 'admin_disable_fixture', password: owner.password, active: false, trafficPoolGB: 920, consumedGB: 24 } });
  const addTarget = async (reseller, email) => {
    master.clients.set(email, { ...client(email), enable: true });
    node.clients.set(email, { ...client(email), enable: true, limitIp: 5 });
    return db.resellerUser.create({ data: { resellerId: reseller.id, email, subId: 'sub-' + email, trafficGB: 10, panelId: p.id, inboundIds: JSON.stringify(refs) } });
  };
  const tracked = await Promise.all(Array.from({ length: 10 }, (_, i) => addTarget(selected, 'disable_user_' + i)));
  const other = await addTarget(owner, 'different_reseller');
  const historic = { ...client('historical_client'), enable: true };
  master.clients.set(historic.email, { ...historic }); node.clients.set(historic.email, { ...historic });
  for (const email of [historic.email, 'historical_missing']) await db.operationJournal.create({ data: {
    resellerId: selected.id, email, type: 'CREATE', status: 'NEEDS_REPAIR', idempotencyKey: 'fixture-' + email,
    targetPanels: JSON.stringify([p.id]), metadata: JSON.stringify({ subId: 'sub-' + email }),
  } });
  await db.operationJournal.create({ data: {
    resellerId: selected.id, userId: tracked[1].id, email: tracked[1].email, type: 'UPDATE', status: 'PARTIAL',
    idempotencyKey: 'customer-status:fixture:' + tracked[1].email, targetPanels: JSON.stringify([p.id]),
    metadata: JSON.stringify({ kind: 'CUSTOMER_STATUS', enable: false, identities: { [p.id]: 'uuid-' + tracked[1].email } }),
  } });
  const busy = await db.operationJournal.create({ data: {
    resellerId: selected.id, userId: tracked[2].id, email: tracked[2].email, type: 'RESET', status: 'NEEDS_REPAIR', idempotencyKey: 'unrelated-reset-fixture',
  } });
  const route = '/api/admin/resellers/' + selected.id + '/deactivate-accounts';
  r = await api(route, { username: selected.username });
  check('resellers cannot call the administrator account-deactivation route', () => assert.equal(r.status, 401));
  r = await api(route, { username: owner.username }, 'POST', ac);
  check('wrong typed confirmation performs no native write', () => { assert.equal(r.status, 404); assert.equal(master.state.disableWrites.length, 0); });
  r = await api(route, { username: selected.username, emails: [other.email] }, 'POST', ac);
  check('admin request cannot supply a different account target', () => assert.equal(r.status, 400));

  async function disableAll(id, username) {
    let after, requests = 0;
    const results = [];
    do {
      const response = await api('/api/admin/resellers/' + id + '/deactivate-accounts', { username, after }, 'POST', ac);
      assert.equal(response.status, 200, JSON.stringify(response.data));
      results.push(...response.data.results);
      after = response.data.next || undefined;
      assert.ok(++requests < 5, 'pagination must advance');
    } while (after);
    return { results, requests };
  }

  const deferred = tracked[0].email, conflicting = tracked[2].email;
  const before = structuredClone([master.clients, node.clients]);
  node.state.withoutMembership.add(tracked[1].email);
  const mismatch = tracked[3].email;
  node.clients.get(mismatch).uuid = 'unexpected-copy';
  node.state.held.add(deferred);
  const firstDisable = await disableAll(selected.id, selected.username);
  check('all scoped records paginate, including a confirmed legacy account and a verified absence', () => {
    assert.equal(firstDisable.requests, 2);
    assert.equal(firstDisable.results.length, 12);
    assert.equal(firstDisable.results.find(x => x.email === historic.email).status, 'disabled');
    assert.equal(firstDisable.results.find(x => x.email === 'historical_missing').status, 'absent');
  });
  check('a missing node acknowledgement and conflicting reset are not reported as disabled', () => {
    assert.deepEqual(firstDisable.results.filter(x => x.status === 'pending').map(x => x.email).sort(), [deferred, conflicting, mismatch].sort());
    assert.equal(master.clients.get(deferred).enable, false);
    assert.equal(node.clients.get(deferred).enable, true);
    assert.equal(master.clients.get(conflicting).enable, true);
    assert.equal(master.clients.get(mismatch).enable, true);
    assert.ok(!master.state.disableWrites.includes(mismatch));
  });
  const pendingStatus = await db.operationJournal.findFirst({ where: { email: deferred, type: 'UPDATE', status: 'PARTIAL' } });
  assert.ok(pendingStatus);
  node.state.held.clear();
  node.clients.get(mismatch).uuid = before[1].get(mismatch).uuid;
  await db.operationJournal.delete({ where: { id: busy.id } });
  const secondDisable = await disableAll(selected.id, selected.username);
  check('retry verifies both copies and only rewrites accounts that need it', () => {
    assert.equal(secondDisable.results.filter(x => x.status === 'disabled').length, 11);
    assert.equal(master.state.disableWrites.filter(e => e === deferred).length, 1);
    assert.equal(node.state.disableWrites.filter(e => e === deferred).length, 2);
    assert.deepEqual(master.clients.get(other.email), before[0].get(other.email));
    assert.deepEqual(node.clients.get(other.email), before[1].get(other.email));
    for (const [i, panel] of [master, node].entries()) for (const e of [...tracked.map(u => u.email), historic.email]) {
      assert.deepEqual(panel.clients.get(e), { ...before[i].get(e), enable: false });
    }
  });
  const manual = await db.setting.count({ where: { key: { in: tracked.map(u => 'customerManualStatus:' + u.id) }, value: 'disabled' } });
  const jobsFinished = await db.operationJournal.count({ where: { resellerId: selected.id, type: 'UPDATE', status: 'SUCCESS' } });
  const selectedAfter = await db.reseller.findUnique({ where: { id: selected.id } });
  check('confirmed operations preserve reseller and billing records while pausing auto renewal', () => {
    assert.equal(manual, 10); assert.equal(jobsFinished, 10); assert.deepEqual(selectedAfter, selected);
  });

  const renewalUser = await db.resellerUser.findUniqueOrThrow({ where: { resellerId_email: { resellerId: owner.id, email: 'u1' } } });
  const renewalOwnerBefore = await db.reseller.findUniqueOrThrow({ where: { id: owner.id } });
  const oldBytes = 20 * GB + 256;
  master.state.used = oldBytes;
  node.state.used = 8 * GB;
  node.state.withoutMembership.add('u1');
  master.clients.get('u1').enable = false;
  node.clients.get('u1').enable = false;
  const installation = 'ab'.repeat(24);
  writeFileSync(path.join(dir, '.operation-installation'), installation);
  const plan = { trafficGB: 5, days: 30, requestId: 'detached-renewal-recovery-fixture' };
  const existing = await db.operationJournal.create({data:{
    userId: renewalUser.id, email: 'u1', resellerId: owner.id, type:'RESET', status:'PARTIAL',
    idempotencyKey:'renew:'+renewalUser.id+':'+plan.requestId, usageSnapshotGB:oldBytes/GB,
    reservedGB:oldBytes/GB + 5 - renewalUser.trafficGB, targetPanels:JSON.stringify([p.id]),
    failedPanels:JSON.stringify([p.id+':FAILED']),
    metadata:JSON.stringify({operationInstallation:installation,
      renewal:{trafficGB:5,days:30,previousGB:renewalUser.trafficGB,expiryTime:0,automatic:false},
      usageByPanel:{[p.id]:oldBytes/GB},identities:{[p.id]:'uuid-u1'},nodeSync:{[p.id]:{version:1,email:'u1',op:'reset',steps:[
        {key:'de',identity:'uuid-u1',status:'STARTED',usageBytes:0,wasEnabled:false},
        {key:'master',identity:'uuid-u1',status:'PENDING'},
      ]}}}),
  }});
  const priorResets = [master.state.resets,node.state.resets];
  const renewed = await api('/api/reseller/users/u1/renew',plan);
  const repeated = await api('/api/reseller/users/u1/renew',plan);
  const settled = await db.operationJournal.findUniqueOrThrow({where:{id:existing.id}});
  const renewalOwnerAfter = await db.reseller.findUniqueOrThrow({where:{id:owner.id}});
  check('funded renewal recovers a detached interrupted copy without reusing its old consumption', () => {
    assert.equal(renewed.status,200,JSON.stringify(renewed.data));assert.equal(repeated.status,200,JSON.stringify(repeated.data));
    assert.equal(settled.status,'SUCCESS');assert.equal(settled.accountingCommitted,true);assert.equal(settled.reservedGB,0);
    assert.equal(renewalOwnerAfter.consumedGB,renewalOwnerBefore.consumedGB+oldBytes/GB);
    assert.deepEqual([master.state.resets,node.state.resets],[priorResets[0]+1,priorResets[1]]);
    assert.equal(master.state.used,0);assert.equal(node.state.used,8*GB);
    assert.equal(master.clients.get('u1').totalGB,5*GB);assert.equal(master.clients.get('u1').enable,true);
    assert.equal(master.clients.get('u1').subId,renewalUser.subId);
  });

  const lostEmail = 'lost_renewal_reply';
  const lostOwner=await db.reseller.create({data:{username:'lost_renewal_owner',password:owner.password,trafficPoolGB:100}});
  await db.resellerInbound.create({data:{resellerId:lostOwner.id,panelId:p.id,inboundId:1,inboundTag:'mock',protocol:'vless',port:443}});
  const lostUser=await db.resellerUser.create({data:{resellerId:lostOwner.id,email:lostEmail,subId:'sub-'+lostEmail,trafficGB:10,panelId:p.id,inboundIds:JSON.stringify(refs)}});
  master.clients.set(lostEmail,client(lostEmail));master.state.used=10*GB;master.state.loseReset=true;
  const resetsBeforeLost=master.state.resets;
  const lostCookie='rp_session='+signAccountSession('RESELLER',lostOwner,'dashboard',Date.now()+3600000);
  const lostPath='/api/reseller/users/'+lostEmail+'/renew', lostPlan={trafficGB:5,days:5,requestId:'lost-renewal-response-fixture'};
  node.clients.set(lostEmail,{...client(lostEmail),totalGB:7*GB});
  node.state.withoutMembership.add(lostEmail);
  node.state.used=11*GB;
  const uncovered=await api(lostPath,lostPlan,'POST',lostCookie);
  assert.equal(uncovered.status,502);
  node.state.used=2*GB;
  node.state.withoutMembership.delete(lostEmail);
  const serving=await api(lostPath,lostPlan,'POST',lostCookie);
  assert.equal(serving.status,502);
  assert.equal(master.state.resets,resetsBeforeLost);
  node.state.withoutMembership.add(lostEmail);
  const initialLost=await api(lostPath,lostPlan,'POST',lostCookie);
  const completedLost=await api(lostPath,lostPlan,'POST',lostCookie);
  const repeatedLost=await api(lostPath,lostPlan,'POST',lostCookie);
  const lostRows=await db.operationJournal.findMany({where:{userId:lostUser.id,type:'RESET'}});
  const lostOwnerAfter=await db.reseller.findUniqueOrThrow({where:{id:lostOwner.id}});
  check('lost native acknowledgement recovers by reads and settles the existing renewal exactly once',()=>{
    assert.equal(initialLost.status,202,JSON.stringify(initialLost.data));
    assert.equal(completedLost.status,200,JSON.stringify(completedLost.data));
    assert.equal(repeatedLost.status,200,JSON.stringify(repeatedLost.data));
    assert.equal(lostRows.length,1);assert.equal(lostRows[0].status,'SUCCESS');assert.equal(lostRows[0].reservedGB,0);
    assert.equal(lostOwnerAfter.consumedGB,10);assert.equal(master.state.resets,resetsBeforeLost+1);
    assert.equal(node.state.used,2*GB);
    assert.equal(master.clients.get(lostEmail).enable,true);assert.equal(master.clients.get(lostEmail).totalGB,5*GB);
  });

  if (process.env.PLAYWRIGHT_MODULE) {
    const uiOwner = await db.reseller.create({ data: { username: 'browser_disable_owner', password: owner.password } });
    const uiRecord = await addTarget(uiOwner, 'browser_disable_customer');
    const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    try {
      const context = await browser.newContext({ viewport: { width: 320, height: 760 } });
      await context.addCookies([{ name: 'rp_session', value: ac.slice('rp_session='.length), url: base }]);
      const page = await context.newPage();
      await page.goto(base);
      await selectSection(page, 'نماینده‌ها', 60000);
      const row = page.getByRole('row').filter({ hasText: uiOwner.username });
      const action = row.getByRole('button', { name: 'غیرفعال‌سازی تمام اکانت‌های نمایندگی', exact: true });
      await action.click();
      const dialog = page.getByRole('dialog');
      const confirm = dialog.getByRole('button', { name: 'تأیید غیرفعال‌سازی' });
      const geometry = await dialog.evaluate(element => ({ width: element.clientWidth, scroll: element.scrollWidth }));
      check('mobile dialog fits 320 px and requires the exact username', () => assert.ok(geometry.scroll <= geometry.width + 1));
      assert.equal(await confirm.isDisabled(), true);
      await dialog.getByRole('button', { name: 'انصراف' }).click();
      assert.equal(master.clients.get(uiRecord.email).enable, true);
      await action.click();
      await dialog.getByLabel('نام کاربری نماینده برای تأیید').fill(uiOwner.username);
      await confirm.click();
      await dialog.getByText('۱ حساب غیرفعال تأیید شد.', { exact: true }).waitFor({ timeout: 30000 });
      check('mobile admin action disables only the chosen reseller account', () => {
        assert.equal(master.clients.get(uiRecord.email).enable, false);
        assert.equal(node.clients.get(uiRecord.email).enable, false);
        assert.equal(master.clients.get(other.email).enable, true);
      });
    } finally { await browser.close(); }
  }
  console.log(`NODE SYNC API PASS ${checks}`);
} catch (e) { console.error(e); console.error('Fixture logs:', dir); process.exitCode = 1; }
finally {
  if (app) { if (process.platform === 'win32') await child('taskkill.exe', ['/PID', String(app.pid), '/T', '/F']).catch(() => {}); else app.kill('SIGTERM'); }
  for (const s of servers) { s.closeAllConnections(); s.close(); }
  if (db) await db.$disconnect();
}
