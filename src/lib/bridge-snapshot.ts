import type { PanelBundle } from './panel-manager';

type BridgeIdentity = { subId: string | null; panelIds: ReadonlySet<string> };

/** Match ownership before exposing native profiles or counters. Inbound stats
 * often omit subId, so require a matching client in that same inbound. */
export function scopeBridgeBundles(panels: PanelBundle[], identities: ReadonlyMap<string, BridgeIdentity>): PanelBundle[] {
  return panels.map(bundle => ({
    ...bundle,
    inbounds: bundle.inbounds.map(inbound => {
      // Track conflicting identities even when only one copy matches the expected subId.
      const observed = new Map<string, (typeof inbound.clients)[number] | null>();
      const candidates: typeof inbound.clients = [];
      let conflict = false;
      for (const client of inbound.clients) {
        const owner = identities.get(client.email);
        if (!owner?.subId || !owner.panelIds.has(bundle.panelId)) continue;
        const previous = observed.get(client.email);
        if (previous === null) continue;
        if (previous && (previous.subId !== client.subId ||
            (previous.id || previous.password) !== (client.id || client.password))) {
          observed.set(client.email, null);
          conflict = true;
          continue;
        }
        observed.set(client.email, client);
        if (client.subId === owner.subId) candidates.push(client);
      }
      const clients = conflict ? candidates.filter(c => observed.get(c.email) !== null) : candidates;
      const clientStats = inbound.clientStats.filter(stat => {
        const client = observed.get(stat.email);
        return client && client.subId === identities.get(stat.email)?.subId &&
          (!stat.subId || stat.subId === client.subId) &&
          Number.isFinite(stat.up) && stat.up >= 0 && Number.isFinite(stat.down) && stat.down >= 0;
      });
      return { ...inbound, clients, clientStats };
    }),
  }));
}

/**
 * Group an already ownership-checked snapshot for this pass only. Keep even
 * empty panels so detached accounts can still be checked centrally. No entry
 * is shared across requests, resellers or snapshots. The order of duplicate
 * samples matters for the canonical usage tie-break.
 */
export function indexScopedPanels(scoped: PanelBundle[]) {
  type Inbound = PanelBundle['inbounds'][number];
  const panels = scoped.map(panel => {
    const byEmail = new Map<string, Inbound[]>();
    for (const inbound of panel.inbounds) {
      const current = new Map<string, Inbound>();
      function row(email: string) {
        let own = current.get(email);
        if (!own) {
          own = { ...inbound, clients: [], clientStats: [] };
          current.set(email, own);
          const list = byEmail.get(email);
          if (list) list.push(own);
          else byEmail.set(email, [own]);
        }
        return own;
      }
      for (const client of inbound.clients) row(client.email).clients.push(client);
      for (const stat of inbound.clientStats) row(stat.email).clientStats.push(stat);
    }
    return { panel, byEmail };
  });
  return {
    get(email: string): PanelBundle[] {
      return panels.map(({ panel, byEmail }) => ({ ...panel, inbounds: byEmail.get(email) ?? [] }));
    },
  };
}
