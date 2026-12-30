import { createHash, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';

export const providers = ['arvan', 'parspack', 'cloudflare', 'direct'] as const;
export type Provider = typeof providers[number];
export type OriginPanel = { subBase: string | null; subPath: string | null };
export type Brand = { allowWhitelabel: boolean; customDomain: string | null; domainVerified: boolean; verifyToken?: string | null };

export function parseDomain(value: string) {
  const name = value.trim().replace(/^https?:\/\//i, '').replace(/\/$/, '').replace(/\.$/, '').toLowerCase();
  // Never silently turn a typo, credentials, port or path into another domain.
  if (!name || name.length > 246 || isIP(name) || !/^[a-z0-9.-]+$/.test(name)) return null;
  const labels = name.split('.');
  if (labels.length < 2 || !/^[a-z]{2,63}$/.test(labels.at(-1)!) ||
    labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
    /\.(localhost|local|internal|lan|home|onion|test|invalid|example)$/.test(name)) return null;
  return name;
}

export function subscriptionOrigin(panel?: OriginPanel | null) {
  if (!panel?.subBase) return null;
  try {
    const url = new URL(panel.subBase.trim());
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
        !parseDomain(url.hostname)) return null;
    const subPath = (panel.subPath || 'sub').replace(/^\/+|\/+$/g, '');
    const prefix = url.pathname.replace(/\/+$/, '') + (subPath ? '/' + subPath : '');
    if (/[?#\\\s]/.test(prefix) || new URL(url.origin + prefix).pathname !== (prefix || '/')) return null;
    const key = createHash('sha256').update(url.origin + prefix).digest('hex').slice(0, 24);
    return { host: url.hostname, port: Number(url.port) || 443, prefix, key };
  } catch { return null; }
}
export type Origin = NonNullable<ReturnType<typeof subscriptionOrigin>>;

// A versioned DNS challenge also binds the chosen public port to the origin
// that passed the check. Existing, unversioned approvals retain native ports.
export function newChallenge(provider: Provider, origin: Origin) {
  return 'pvnet-v2-' + provider + '-' + origin.key + '-' + randomBytes(16).toString('hex');
}
export function providerOf(token?: string | null): Provider | null {
  return providers.find(p => token?.startsWith('pvnet-v2-' + p + '-')) ?? null;
}
export function matchesOrigin(token: string | null | undefined, origin: Origin) {
  const provider = providerOf(token);
  return !!provider && !!token?.startsWith('pvnet-v2-' + provider + '-' + origin.key + '-');
}
export function brandedBase(domain: string, origin: Origin, provider: Provider) {
  return 'https://' + domain + (provider === 'direct' && origin.port !== 443 ? ':' + origin.port : '');
}
export function verifiedDelivery(brand?: Brand | null, panel?: OriginPanel | null) {
  if (!brand?.allowWhitelabel || !brand.domainVerified || !brand.customDomain) return null;
  const domain = parseDomain(brand.customDomain);
  const provider = providerOf(brand.verifyToken);
  const origin = subscriptionOrigin(panel);
  if (!domain || !origin || !provider || !matchesOrigin(brand.verifyToken, origin)) return null;
  return { base: brandedBase(domain, origin, provider), prefix: origin.prefix };
}
