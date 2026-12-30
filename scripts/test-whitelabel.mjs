import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import ts from 'typescript';

const require = createRequire(import.meta.url);
function load(file, imports = {}) {
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const result = {};
  new Function('require', 'exports', outputText)(name => imports[name] ?? require(name), result);
  return result;
}
const core = load('src/lib/whitelabel-domain.ts');
const target = load('src/lib/webhook-target.ts');
const panel = { subBase: 'https://origin.fixture.ir:4020/service/', subPath: '/private/' };
const origin = core.subscriptionOrigin(panel);
const domain = 'sub.shop.ir';
const token = core.newChallenge('arvan', origin);

test('reject ambiguous hostnames instead of silently rewriting them', () => {
  assert.equal(core.parseDomain(' HTTPS://Sub.Shop.IR./ '), domain);
  for (const invalid of ['https://x@y.ir', 'sub.shop.ir:80', 'x.ir/a', 'a b.shop.ir', 'sub.localhost',
    'a..ir', '127.0.0.1', 'sub.shop.ir#bad', '-sub.shop.ir', 'a'.repeat(64) + '.ir']) {
    assert.equal(core.parseDomain(invalid), null, invalid);
  }
  for (const bad of ['http://a.ir','https://user:pass@origin.ir','https://origin.ir/?token=test']) {
    assert.equal(core.subscriptionOrigin({ ...panel, subBase: bad }), null);
  }
});

test('each CDN uses public HTTPS and the actual origin prefix, DNS only keeps the origin port', () => {
  for (const provider of core.providers) {
    const verifyToken = core.newChallenge(provider, origin);
    const brand = { customDomain: domain, verifyToken, allowWhitelabel: true, domainVerified: true };
    const delivery = core.verifiedDelivery(brand, panel);
    assert.equal(delivery.base, 'https://' + domain + (provider === 'direct' ? ':4020' : ''));
    assert.equal(delivery.prefix, '/service/private');
    assert.equal(core.verifiedDelivery({ ...brand, domainVerified: false }, panel), null);
    assert.equal(core.verifiedDelivery({ ...brand, allowWhitelabel: false }, panel), null);
    assert.equal(core.verifiedDelivery(brand, { ...panel, subPath: 'another' }), null);
    assert.equal(core.verifiedDelivery(brand, { ...panel, subBase: 'https://other.ir' }), null);
    assert.notEqual(core.newChallenge(provider, origin), verifyToken);
  }
});

function probe({ txt = token, ip = '93.184.216.34', status = 404, type = 'text/plain', body = '', failure = false } = {}) {
  const calls = [];
  class Resolver {
    async resolveTxt(host) { assert.equal(host, '_pvnet.' + domain); return [['pvnet-verify=', txt]]; }
    async resolve4(host) { return [host === domain ? ip : '93.184.216.35']; }
  }
  function request(options, onResponse) {
    const req = new EventEmitter();
    calls.push(options);
    req.end = () => {
      const branded = options.hostname === domain;
      if (failure && branded) return req.emit('error', Error('TLS'));
      const response = Object.assign(new EventEmitter(), {
        statusCode: branded ? status : 404, headers: { 'content-type': branded ? type : 'text/plain' },
        destroy(error) { if (error) this.emit('error', error); },
      });
      onResponse(response);
      if (branded && body) response.emit('data', Buffer.from(body));
      response.emit('end');
    };
    return req;
  }
  const checker = load('src/lib/whitelabel-check.ts', {
    './whitelabel-domain': core, './webhook-target': target,
    'node:dns/promises': { Resolver }, 'node:https': { request },
  });
  return { calls, result: checker.checkDelivery(domain, token, 'arvan', origin) };
}

test('split TXT and proxied DNS work without a public CNAME, with a pinned TLS check', async () => {
  const { calls, result } = probe();
  assert.equal(await result, 'ok');
  assert.deepEqual(calls.map(c => c.port), [4020, 443]);
  assert.equal(calls[0].path, calls[1].path);
  assert.match(calls[0].path, /^\/service\/private\/[a-f0-9]{32}$/);
  for (const c of calls) {
    assert.equal(c.servername, c.hostname);
    assert.equal(c.rejectUnauthorized, true);
    assert.equal(JSON.stringify(c).includes(token), false);
    c.lookup('', {}, (error, ip) => { assert.ifError(error); assert.equal(ip, c.port === 443 ? '93.184.216.34' : '93.184.216.35'); });
  }
});
test('wrong ownership prevents probes and private addresses cannot be contacted', async () => {
  const wrong = probe({ txt: 'other' });
  assert.equal(await wrong.result, 'txt');
  assert.equal(wrong.calls.length, 0);
  for (const ip of ['127.0.0.1','10.1.1.1','169.254.169.254','192.168.0.1','::1']) {
    const blocked = probe({ ip });
    assert.equal(await blocked.result, 'delivery');
    assert.equal(blocked.calls.some(c => c.hostname === domain), false);
  }
});
test('redirects, TLS errors, challenges and mismatched native replies cannot activate a domain', async () => {
  for (const options of [{ status: 301 }, { status: 500 }, { type: 'text/html' }, { failure: true }, { body: 'x'.repeat(4097) }]) {
    assert.equal(await probe(options).result, 'delivery');
  }
  assert.equal(await probe({ type: '' }).result, 'ok');
  assert.equal(await probe({ body: 'wrong upstream' }).result, 'mismatch');
});
