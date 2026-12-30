import { Resolver } from 'node:dns/promises';
import { request } from 'node:https';
import { randomBytes } from 'node:crypto';
import { publicWebhookIpv4 } from './webhook-target';
import { brandedBase, type Origin, type Provider } from './whitelabel-domain';

// Probe a random, nonexistent subscription. Never transmit a cookie, a real
// subscription identifier or a DNS ownership token to either web server.
async function sample(host: string, port: number, path: string, dns: Resolver) {
  const addresses = await dns.resolve4(host);
  if (!addresses.length || !addresses.every(publicWebhookIpv4)) throw Error('address');
  return new Promise<string>((resolve, reject) => {
    const req = request({
      hostname: host, servername: host, port, path, agent: false, family: 4,
      lookup: (_name, _opts, done) => done(null, addresses[0], 4),
      rejectUnauthorized: true, signal: AbortSignal.timeout(4500),
      headers: { Accept: 'text/plain', 'Cache-Control': 'no-cache', 'User-Agent': 'PVNetwork-WhiteLabel-Setup/1.0' },
    }, res => {
      // Only accept the native endpoint's missing-subscription response.
      // A redirect, login, CDN challenge or generic HTML error is not a match.
      const type = (res.headers['content-type'] || '').split(';')[0].toLowerCase();
      if (![400, 404].includes(res.statusCode || 0) || !['text/plain', 'application/json', ''].includes(type)) {
        res.destroy(); return reject(Error('response'));
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (part: Buffer) => {
        size += part.length;
        if (size > 4096) res.destroy(Error('size'));
        else chunks.push(part);
      });
      res.on('error', reject);
      // A CDN may append text/plain to the native empty 404 response.
      res.on('end', () => resolve(JSON.stringify([res.statusCode, size ? type : '', Buffer.concat(chunks).toString('base64')])));
    });
    req.on('error', reject);
    req.end();
  });
}

export async function checkDelivery(domain: string, token: string, provider: Provider, origin: Origin) {
  const dns = new Resolver({ timeout: 1500, tries: 2 });
  try {
    const records = await dns.resolveTxt('_pvnet.' + domain);
    if (!records.some(parts => parts.join('').trim() === 'pvnet-verify=' + token)) return 'txt';
  } catch { return 'txt'; }
  const port = Number(new URL(brandedBase(domain, origin, provider)).port) || 443;
  const path = origin.prefix + '/' + randomBytes(16).toString('hex');
  const [native, branded] = await Promise.allSettled([
    sample(origin.host, origin.port, path, dns), sample(domain, port, path, dns),
  ]);
  if (native.status === 'rejected') return 'origin';
  if (branded.status === 'rejected') return 'delivery';
  return native.value === branded.value ? 'ok' : 'mismatch';
}
