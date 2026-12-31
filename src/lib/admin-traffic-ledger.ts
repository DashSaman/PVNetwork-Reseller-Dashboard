const GIB = 1024 ** 3;
const ACTIVE_RESERVATION_STATUSES = ["PENDING", "RUNNING", "PARTIAL", "NEEDS_REPAIR"];

export type LedgerPanel = {
  panelId: string;
  inbounds: { id: number; clients?: { email: string; subId?: string; id?: string; password?: string }[]; clientStats: { email: string; subId?: string; up?: unknown; down?: unknown }[] }[];
};
type CanonicalPanel = { panelId: string; inbounds: { clientStats: { email: string; up?: number; down?: number }[] }[] };

type LedgerSnapshot = {
  ok: boolean;
  pending?: boolean;
  stale?: boolean;
  panels: LedgerPanel[];
};

type LedgerResellerInput = {
  ov?: { count: number; sold: number; used: number; complete: boolean };
  id: string;
  username: string;
  name: string | null;
  trafficPoolGB: number;
  consumedGB: number;
  forfeitedGB?: number;
};

type LedgerUserInput = {
  resellerId: string;
  email: string;
  trafficGB: number;
  inboundIds: string;
  panelId: string;
  subId?: string | null;
};

type LedgerReservationInput = { resellerId: string; reservedGB: number; type: string; status: string };

export type AdminTrafficLedger = {
  available: boolean;
  totals: {
    allocatedToResellersGB: number | null;
    soldToUsersGB: number;
    soldUnlimitedUsers: number;
    unsoldGB: number | null;
    soldButUnusedGB: number | null;
    actualUsedGB: number | null;
    consumedHistoricalGB: number;
    reservedGB: number;
    forfeitedGB: number;
  };
  resellers: {
    id: string;
    name: string;
    unlimitedPool: boolean;
    poolGB: number | null;
    soldGB: number;
    unlimitedUsers: number;
    unsoldGB: number | null;
    soldButUnusedGB: number | null;
    actualUsedGB: number | null;
    consumedHistoricalGB: number;
    reservedGB: number;
    forfeitedGB: number;
    usageKnownUsers: number;
    users: number;
  }[];
};

/** Pure accounting view, shared by the local overview and the live panel summary. */
export function calculateAdminTrafficLedger(input: {
  resellers: LedgerResellerInput[];
  users: LedgerUserInput[];
  reservations: LedgerReservationInput[];
  snapshot?: LedgerSnapshot;
  primaryPanelId?: string;
  canonicalUsage: (panels: CanonicalPanel[], email: string) => { usedBytes: number };
}): AdminTrafficLedger {
  const panelIds = new Set(input.snapshot?.panels.map((p) => p.panelId) ?? []);
  const groups = new Map<string, LedgerUserInput[]>();
  const identities = new Map<string, LedgerUserInput>();
  const ambiguous = new Set<string>();
  for (const user of input.users) {
    const group = groups.get(user.resellerId) ?? [];
    group.push(user);
    groups.set(user.resellerId, group);
    if (identities.has(user.email)) ambiguous.add(user.email);
    identities.set(user.email, user);
  }
  const indexed = new Map<string, Map<string, { email: string; up: number; down: number }>>();
  const inboundIds = new Map<string, Set<number>>();
  for (const panel of input.snapshot?.panels ?? []) {
    const counters = indexed.get(panel.panelId) ?? new Map<string, { email: string; up: number; down: number }>();
    const ids = inboundIds.get(panel.panelId) ?? new Set<number>();
    for (const inbound of panel.inbounds) {
      ids.add(inbound.id);
      const identitiesInInbound = new Map<string, { subId?: string; credential?: string }>();
      const conflicts = new Set<string>();
      for (const client of inbound.clients ?? []) {
        if (!identities.has(client.email)) continue;
        const previous = identitiesInInbound.get(client.email);
        const credential = client.id || client.password;
        if (previous && (previous.subId !== client.subId || previous.credential !== credential)) conflicts.add(client.email);
        identitiesInInbound.set(client.email, { subId: client.subId, credential });
      }
      for (const stat of inbound.clientStats) {
        const owner = identities.get(stat.email);
        if (!owner || ambiguous.has(stat.email) || conflicts.has(stat.email) || typeof stat.up !== 'number' || typeof stat.down !== 'number' ||
            !Number.isFinite(stat.up) || stat.up < 0 || !Number.isFinite(stat.down) || stat.down < 0) continue;
        // Real tracked rows always include subId (null is unknown). Pure
        // counter-only fixtures omit it and still use the same aggregation.
        if (owner.subId !== undefined && (!owner.subId || identitiesInInbound.get(stat.email)?.subId !== owner.subId ||
            stat.subId && stat.subId !== owner.subId)) continue;
        const previous = counters.get(stat.email);
        if (!previous || stat.up + stat.down > previous.up + previous.down) counters.set(stat.email, { email: stat.email, up: stat.up, down: stat.down });
      }
    }
    indexed.set(panel.panelId, counters);
    inboundIds.set(panel.panelId, ids);
  }

  let allocatedToResellersGB = 0;
  let anyUnlimitedPool = false;
  let soldTotal = 0;
  let unlimitedUsersTotal = 0;
  let unsoldTotal = 0;
  let soldButUnusedTotal = 0;
  let actualUsedTotal = 0;
  let historicalTotal = 0;
  let reservedTotal = 0;
  let forfeitedTotal = 0;
  let allRemainingKnown = true;
  let allUnusedKnown = true;
  let allUsageKnown = Boolean(input.snapshot?.ok && !input.snapshot.pending && !input.snapshot.stale);

  const resellers = input.resellers.map((reseller) => {
    const users = groups.get(reseller.id) ?? [];
    const reservations = input.reservations
      .filter((r: LedgerReservationInput & { resellerId: string }) => r.resellerId === reseller.id && ["CREATE", "UPDATE", "RESET"].includes(r.type) && ACTIVE_RESERVATION_STATUSES.includes(r.status))
      .reduce((sum, row) => sum + (row.reservedGB || 0), 0);
    const ov = reseller.ov;
    const soldGB = (ov?.sold ?? 0) / GIB + users.reduce((sum, user) => sum + Math.max(0, user.trafficGB || 0), 0);
    const unlimitedUsers = users.filter((user) => user.trafficGB <= 0).length;
    const unlimitedPool = reseller.trafficPoolGB <= 0;
    if (unlimitedPool) anyUnlimitedPool = true;
    else allocatedToResellersGB += reseller.trafficPoolGB;

    const remainingGB = unlimitedPool
      ? null
      : Math.max(0, reseller.trafficPoolGB - soldGB - (reseller.consumedGB || 0) - (reseller.forfeitedGB || 0) - reservations);
    if (remainingGB === null) allRemainingKnown = false;

    let usageKnownUsers = ov?.complete ? ov.count : 0;
    let actualUsedGB: number | null = (ov?.used ?? 0) / GIB;
    let soldButUnusedGB: number | null = Math.max(0, (ov?.sold ?? 0) - (ov?.used ?? 0)) / GIB;
    let resellerUsageKnown = Boolean(ov?.complete !== false && input.snapshot?.ok && !input.snapshot.pending && !input.snapshot.stale);
    for (const user of users) {
      let refs: { panelId: string; inboundId: number }[] = [];
      try {
        const parsed = JSON.parse(user.inboundIds || "[]");
        refs = Array.isArray(parsed) ? parsed.map((ref): { panelId: string; inboundId: number } | null => {
          if (typeof ref === "number" && Number.isFinite(ref)) return { panelId: user.panelId || input.primaryPanelId || "", inboundId: ref };
          if (!ref || typeof ref !== "object" || !Number.isFinite(Number(ref.inboundId))) return null;
          return { panelId: String(ref.panelId || user.panelId || input.primaryPanelId || ""), inboundId: Number(ref.inboundId) };
        }).filter((ref): ref is { panelId: string; inboundId: number } => ref !== null) : [];
      } catch { refs = []; }
      const requiredPanelIds: string[] = [...new Set(refs.map((ref) => ref.panelId).filter((id): id is string => typeof id === "string" && id.length > 0))];
      const complete = requiredPanelIds.length > 0 && requiredPanelIds.every((id) => panelIds.has(id)) && refs.every((ref) =>
        inboundIds.get(ref.panelId)?.has(ref.inboundId)
      );
      if (!complete || !input.snapshot?.ok || input.snapshot.pending || input.snapshot.stale) {
        resellerUsageKnown = false;
        continue;
      }

      const relevantPanels: CanonicalPanel[] = requiredPanelIds.flatMap(panelId => {
        const counter = indexed.get(panelId)?.get(user.email);
        return counter ? [{ panelId, inbounds: [{ clientStats: [counter] }] }] : [];
      });
      const userPresentOnEveryPanel = relevantPanels.length === requiredPanelIds.length;
      if (!userPresentOnEveryPanel) {
        resellerUsageKnown = false;
        continue;
      }
      // Restrict canonical counters to this user's fully observed target panels.
      const usedGB = input.canonicalUsage(relevantPanels, user.email).usedBytes / GIB;
      usageKnownUsers++;
      actualUsedGB = (actualUsedGB ?? 0) + usedGB;
      if (user.trafficGB <= 0) soldButUnusedGB = null;
      else if (soldButUnusedGB !== null) soldButUnusedGB += Math.max(0, user.trafficGB - usedGB);
    }
    if (!resellerUsageKnown) {
      actualUsedGB = null;
      soldButUnusedGB = null;
    }
    if (unlimitedUsers > 0) soldButUnusedGB = null;
    if (actualUsedGB === null) allUsageKnown = false;
    else actualUsedTotal += actualUsedGB;
    if (soldButUnusedGB === null) allUnusedKnown = false;
    else soldButUnusedTotal += soldButUnusedGB;

    soldTotal += soldGB;
    unlimitedUsersTotal += unlimitedUsers;
    historicalTotal += reseller.consumedGB || 0;
    reservedTotal += reservations;
    forfeitedTotal += reseller.forfeitedGB || 0;
    if (remainingGB !== null) unsoldTotal += remainingGB;

    return {
      id: reseller.id,
      name: reseller.name || reseller.username,
      unlimitedPool,
      poolGB: unlimitedPool ? null : reseller.trafficPoolGB,
      soldGB,
      unlimitedUsers,
      unsoldGB: remainingGB,
      soldButUnusedGB,
      actualUsedGB,
      consumedHistoricalGB: reseller.consumedGB || 0,
      reservedGB: reservations,
      forfeitedGB: reseller.forfeitedGB || 0,
      usageKnownUsers,
      users: users.length + (ov?.count ?? 0),
    };
  });

  return {
    available: Boolean(input.snapshot?.ok && !input.snapshot.pending && !input.snapshot.stale && allUsageKnown),
    totals: {
      allocatedToResellersGB: anyUnlimitedPool ? null : allocatedToResellersGB,
      soldToUsersGB: soldTotal,
      soldUnlimitedUsers: unlimitedUsersTotal,
      unsoldGB: allRemainingKnown ? unsoldTotal : null,
      soldButUnusedGB: allUnusedKnown ? soldButUnusedTotal : null,
      actualUsedGB: allUsageKnown ? actualUsedTotal : null,
      consumedHistoricalGB: historicalTotal,
      reservedGB: reservedTotal,
      forfeitedGB: forfeitedTotal,
    },
    resellers,
  };
}

/** Local-only mode is safe for the fast /overview endpoint; live metrics stay null. */
export async function getAdminTrafficLedger(snapshot?: LedgerSnapshot, primaryPanelId = "", resellerId?: string): Promise<AdminTrafficLedger> {
  const [{ db }, { canonicalUserUsage }] = await Promise.all([import("./db"), import("./reseller-helpers")]);
  const transferred = await (await import("./reseller-ownership")).adminManagedResellers();
  const resellerScope = resellerId === undefined ? undefined : { resellerId };
  const [resellers, users, reservations, forfeited] = await Promise.all([
    db.reseller.findMany({ where: resellerId === undefined ? undefined : { id: resellerId }, select: { id: true, username: true, name: true, trafficPoolGB: true, consumedGB: true } }),
    db.resellerUser.findMany({ where: resellerScope, select: { resellerId: true, email: true, subId: true, trafficGB: true, inboundIds: true, panelId: true } }),
    db.operationJournal.findMany({
      where: { ...(resellerScope ?? {}), type: { in: ["CREATE", "UPDATE", "RESET"] }, status: { in: ACTIVE_RESERVATION_STATUSES } },
      select: { resellerId: true, reservedGB: true, type: true, status: true },
    }),
    (await import('./deletion-refund-ledger')).getForfeitedGBByReseller(resellerId),
  ]);
  const ov = await (await import("./openvpn-ledger")).ovTotals(resellerId);
  return calculateAdminTrafficLedger({
    resellers: resellers.map(r => ({ ...r, ov: ov.get(r.id), forfeitedGB: forfeited.get(r.id) || 0, ...(transferred.has(r.id) ? { name: `مدیریت ادمین (${transferred.get(r.id)?.sourceName || transferred.get(r.id)?.sourceUsername || r.username})` } : {}) })),
    users,
    reservations,
    snapshot,
    primaryPanelId,
    canonicalUsage: canonicalUserUsage,
  });
}
