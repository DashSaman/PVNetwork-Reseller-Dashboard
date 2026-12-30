type LocationRef = { panelId: string; inboundId: number };

/** The input is the reseller-scoped catalog. Preserve its order and eligibility rules. */
export function defaultCreateInbounds(
  granted: readonly (LocationRef & { unavailable?: boolean })[],
  multiLocation: boolean,
): LocationRef[] {
  const refs = new Map<string, LocationRef>();
  for (const { panelId, inboundId, unavailable } of granted) {
    if (unavailable) continue;
    refs.set(`${panelId}::${inboundId}`, { panelId, inboundId });
    if (!multiLocation) break;
  }
  return [...refs.values()];
}

type Pool = { trafficPoolGB: number; consumedGB: number; allocatedGB: number; forfeitedGB?: number };

/** Display actual usage separately from commitments; sales use the locked quota check. */
export function resellerPoolView(pool: Pool, activeUsedGB: number | null) {
  if (activeUsedGB === null || !Number.isFinite(activeUsedGB) || activeUsedGB < 0) {
    return { used: null, balance: null, unused: null };
  }
  const used = pool.consumedGB + activeUsedGB;
  return {
    used,
    balance: Math.max(0, pool.trafficPoolGB - used - (pool.forfeitedGB || 0)),
    unused: Math.max(0, pool.allocatedGB - activeUsedGB),
  };
}

export function randomCustomerName(previous: string) {
  const offset = crypto.getRandomValues(new Uint32Array(1))[0] % 900000;
  const name = String(100000 + offset);
  return name === previous ? String(100000 + (offset + 1) % 900000) : name;
}
