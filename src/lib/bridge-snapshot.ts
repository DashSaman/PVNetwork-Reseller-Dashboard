import type { PanelBundle } from './panel-manager';

type BridgeIdentity = { subId: string | null; panelIds: ReadonlySet<string> };

/** Match ownership before exposing native profiles or counters. Inbound stats
 * often omit subId, so require a matching client in that same inbound. */
export function scopeBridgeBundles(panels: PanelBundle[], identities: ReadonlyMap<string, BridgeIdentity>): PanelBundle[] {
  return panels.map(bundle => ({
    ...bundle,
    inbounds: bundle.inbounds.map(inbound => {
      const observed = new Map<string, { subId?: string; credential?: string }>();
      const ambiguous = new Set<string>();
      for (const client of inbound.clients) {
        if (!identities.has(client.email)) continue;
        const previous = observed.get(client.email);
        const credential = client.id || client.password;
        if (previous && (previous.subId !== client.subId || previous.credential !== credential)) ambiguous.add(client.email);
        observed.set(client.email, { subId: client.subId, credential });
      }
      const clients = inbound.clients.filter(client => {
        const owner = identities.get(client.email);
        return !ambiguous.has(client.email) && !!owner?.subId && client.subId === owner.subId && owner.panelIds.has(bundle.panelId);
      });
      const matched = new Map(clients.map(client => [client.email, client.subId]));
      const clientStats = inbound.clientStats.filter(stat => matched.has(stat.email) &&
        (!stat.subId || stat.subId === matched.get(stat.email)) &&
        Number.isFinite(stat.up) && stat.up >= 0 && Number.isFinite(stat.down) && stat.down >= 0);
      return { ...inbound, clients, clientStats };
    }),
  }));
}
