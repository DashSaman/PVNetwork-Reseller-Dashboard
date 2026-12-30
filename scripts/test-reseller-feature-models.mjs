import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { parseWebhookUrl, publicWebhookIpv4, signWebhook } from '../src/lib/webhook-target.ts';

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('./') && !/\.[a-z]+$/.test(specifier) && context.parentURL?.includes('/src/lib/')) {
      return next(specifier + '.ts', context);
    }
    return next(specifier, context);
  },
});
const { renewalCap, readAutoRenewal, parseAutoRenewalLimits } = await import('../src/lib/renewal-plan.ts');
const { subscriptionFetchTimes, subscriptionFetchTimesLocal, reduceFetchTimes } = await import('../src/lib/subscription-fetch-time.ts');
hooks.deregister();

test('renewal caps use only completed renewals and enforce the exact exclusive deadline', () => {
  assert.equal(renewalCap({ maxRenewals: 2 }, 1, 1000), null);
  assert.equal(renewalCap({ maxRenewals: 2 }, 2, 1000), 'count');
  assert.equal(renewalCap({ stopAt: 1000 }, 99, 999), null);
  assert.equal(renewalCap({ stopAt: 1000 }, 0, 1000), 'date');
  assert.equal(parseAutoRenewalLimits({ maxRenewals: 0 }), null);
  assert.equal(parseAutoRenewalLimits({ stopAt: '1000' }), null);
  assert.equal(readAutoRenewal('{"trafficGB":5,"days":30,"installation":"before"}', 'after'), null);
  const legacy = readAutoRenewal('{"trafficGB":5,"days":30,"installation":"before"}', 'before');
  assert.equal(legacy.trafficGB, 5);
  assert.equal(renewalCap(legacy, 500), null);
});

test('subscription fetch timestamps are bound to each tracked subscription identity', () => {
  const now = Date.now() - 2000;
  const tracked = [{ email: 'owned', subId: 'correct' }, { email: 'not-found', subId: 'unseen' }];
  const panels = [{ inbounds: [
    { clients: [{ email: 'owned', subId: 'correct' }], clientStats: [{ email: 'owned', lastSubFetch: now }] },
    { clients: [{ email: 'owned', subId: 'different' }], clientStats: [{ email: 'owned', lastSubFetch: now + 1000 }] },
    { clients: [{ email: 'not-found', subId: 'unseen' }], clientStats: [{ email: 'not-found', lastSubFetch: -1 }] },
  ] }];
  assert.deepEqual([...subscriptionFetchTimes(panels, tracked)], [['correct', now]]);
  const duplicate = [{ ...panels[0], inbounds: [...panels[0].inbounds, {
    clients: [{ email: 'owned', subId: 'second' }], clientStats: [{ email: 'owned', lastSubFetch: now + 1000 }],
  }] }];
  assert.deepEqual([...subscriptionFetchTimes(duplicate, [...tracked, { email: 'owned', subId: 'second' }])],
    [['correct', now], ['second', now + 1000]]);
});

test('Wasm for display timestamps is self-contained and built from the tracked source', () => {
  const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const generated = read('src/lib/subscription-times-wasm.ts');
  const hash = createHash('sha256').update(read('native/subscription-times.rs')).digest('hex');
  assert.ok(generated.includes('Source SHA-256: ' + hash));
  const module = new WebAssembly.Module(Buffer.from(generated.match(/Wasm = "([^"]+)"/)[1], 'base64'));
  assert.deepEqual(WebAssembly.Module.imports(module), []);
});

test('Rust timestamps agree exactly with the portable path, including malformed and ambiguous records', () => {
  const users = Array.from({length: 600}, (_,i) => ({email:'u'+i, subId:'s'+i}));
  let state = 193;
  const rand = n => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) % n);
  const values = [0, -0, -1, 0.00001, 0.012, 1700000000, 1700000000000, 999999999999, 1e12, Infinity,
    NaN, undefined, '5', null, 2 ** 54, Date.now() + 3600000];
  for (let round = 0; round < 12; round++) {
    const panels = Array.from({length: 2}, () => ({inbounds: Array.from({length: 5}, () => {
      const clients = [], clientStats = [];
      for (const {email, subId} of users) {
        if (rand(7)) clients.push({email,subId});
        if (!rand(5)) clients.push({email,subId:'wrong'}, {email,subId});
        if (!rand(7)) clients.push({email});
        clientStats.push({email, subId:[subId,undefined,undefined,'different'][rand(4)],
          lastSubFetch:values[rand(values.length)]});
      }
      clientStats.push({email:'foreign',subId:'s0',lastSubFetch:1700123456});
      return { clients, clientStats };
    })}));
    const expected = [...subscriptionFetchTimesLocal(panels, users)];
    assert.deepEqual([...reduceFetchTimes(panels, users)], expected);
    assert.deepEqual([...subscriptionFetchTimes(panels, users)], expected);
  }
  assert.equal(reduceFetchTimes([], [...users, users[0]]), null);
  assert.equal(reduceFetchTimes([], [...users, {email:'other',subId:'s0'}]), null);
  assert.equal(reduceFetchTimes([], [...users, {email:'pending',subId:null}]), null);
  const oversized = [{ inbounds: [{ clients:[users[0]], clientStats:Array(33000).fill({email:'u0',lastSubFetch:3}) }] }];
  assert.equal(reduceFetchTimes(oversized, users), null);
  assert.deepEqual([...subscriptionFetchTimes(oversized, users)], [['s0',3000]]);
  assert.deepEqual([...reduceFetchTimes([],users)], []);
});

test('webhook only accepts a public HTTPS hostname on the default port', () => {
  for (const value of [
    'http://sample.example', 'https://user:password@host.example', 'https://host.example:9470',
    'https://127.0.0.1', 'https://2130706433', 'https://[::1]', 'https://vault.internal',
    'https://sample.example#fragment', 'https://a.localhost',
  ]) assert.equal(parseWebhookUrl(value), null, value);
  assert.equal(parseWebhookUrl('https://sample.example:443/callback?tenant=2').hostname, 'sample.example');
  for (const value of ['127.2.3.4', '0.0.0.0', '100.100.100.200', '192.168.1.2', '169.254.169.254', '172.17.1.2', '198.18.0.2', '203.0.113.4', '::ffff:8.8.8.8']) {
    assert.equal(publicWebhookIpv4(value), false, value);
  }
  assert.equal(publicWebhookIpv4('8.8.8.8'), true);
});

test('webhook signature covers the timestamp and exact UTF-8 payload', () => {
  const text = '{"data":"آزمایشی"}';
  const signed = signWebhook('sample-secret', '1700000000', text);
  assert.equal(signed, 'sha256=' + createHmac('sha256', 'sample-secret').update('1700000000.' + text).digest('hex'));
  assert.notEqual(signed, signWebhook('sample-secret', '1700000001', text));
  assert.notEqual(signed, signWebhook('sample-secret', '1700000000', text + ' '));
});
