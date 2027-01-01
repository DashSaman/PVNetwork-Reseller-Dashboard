import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireReseller } from "@/lib/session";
import { getResellerWithAccess, parseInboundRefs } from "@/lib/reseller-helpers";
import { scopeBridgeBundles } from "@/lib/bridge-snapshot";
import { getAllPanelInboundsForUi } from "@/lib/panel-manager";
import { publicLocationLabel } from "@/lib/reseller-presentation";
import { getAdminTrafficLedger, type AdminTrafficLedger } from "@/lib/admin-traffic-ledger";

/** آمار کلی نماینده + داده‌های نمودارها (چندپنلی + پول ترافیک) */
export async function GET() {
  const session = await requireReseller();
  if (!session) return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: 401 });

  const reseller = await getResellerWithAccess(session.uid);
  if (!reseller) return NextResponse.json({ error: "حساب شما فعال نیست" }, { status: 403 });

  const [tracked, primaryPanel, panelResult] = await Promise.all([
    db.resellerUser.findMany({
      where: { resellerId: reseller.id },
      select: { email: true, subId: true, name: true, inboundIds: true, panelId: true },
    }),
    db.panelConfig.findFirst({ orderBy: [{ sortOrder: "asc" }, { updatedAt: "asc" }], select: { id: true } }),
    getAllPanelInboundsForUi(),
  ]);
  const { accounts, summary, locations: accountLocations } = await import('@/lib/openvpn-ledger');
  const ov = await accounts(reseller.id);
  const totals = summary(ov);
  const usersCount = tracked.length + ov.length;
  const primaryPanelId = primaryPanel?.id || "";
  const ledger = await getAdminTrafficLedger(
    { ...panelResult, ok: panelResult.ok && panelResult.errors.length === 0 },
    primaryPanelId,
    reseller.id,
  );
  const trafficLedger: AdminTrafficLedger["resellers"][number] | null =
    ledger.resellers.find((row) => row.id === reseller.id) ?? null;

  let activeUsers = 0;
  let expiredUsers = 0;
  let disabledUsers = 0;
  let totalUsedGB = 0;
  let totalQuotaGB = 0;

  const trafficByInbound: { tag: string; usedGB: number; totalGB: number }[] = [];
  const unattributedUsers = new Set<string>();
  let unattributedBytes = 0;
  const topUsers: { email: string; name: string | null; usedGB: number; totalGB: number }[] = [];
  const usersPerInbound: { tag: string; users: number }[] = [];

  if (panelResult.ok) {
    const trackedMap = new Map(tracked.map((t) => [t.email, t]));
    const grants = new Map<string, Set<number>>();
    for (const grant of reseller.inbounds) {
      const id = grant.panelId || primaryPanelId;
      const allowed = grants.get(id) ?? new Set<number>();
      allowed.add(grant.inboundId);
      grants.set(id, allowed);
    }
    const selected = new Map<string, Map<string, Set<number>>>();
    const identities = new Map(tracked.map(user => {
      const byPanel = new Map<string, Set<number>>();
      for (const ref of parseInboundRefs(user.inboundIds, user.panelId || primaryPanelId)) {
        const ids = byPanel.get(ref.panelId) ?? new Set<number>();
        ids.add(ref.inboundId);
        byPanel.set(ref.panelId, ids);
      }
      selected.set(user.email, byPanel);
      return [user.email, { subId: user.subId, panelIds: new Set(byPanel.keys()) }] as const;
    }));
    const scopedPanels = scopeBridgeBundles(panelResult.panels, identities);

    // مصرف واقعی هر کاربر = جمع مصرف به تفکیک پنل (داخل پنل: بیشینه بین اینباندها)
    const usagePerEmail = new Map<string, { used: number; total: number }>();
    const status = new Map<string, { enable: boolean; expiryTime: number }>();

    for (const bundle of scopedPanels) {
      const panelStatByEmail = new Map<string, { used: number; total: number }>();
      // 3x-ui backfills the same per-email counter onto sibling inbounds.
      // Its inboundId identifies the home row, not the path the bytes took.
      const observed = new Map<string, number | null>();
      const locations = new Map<number, { tag: string; members: Set<string>; used: number | null }>();
      for (const inb of bundle.inbounds) {
        const allowed = inb.id > 0 && grants.get(bundle.panelId)?.has(inb.id);
        // Keep the first matching profile, just like Array.find on duplicate records.
        const firstClient = new Map<string, (typeof inb.clients)[number]>();
        for (const client of inb.clients) {
          const email = client.email;
          if (firstClient.has(email)) continue;
          firstClient.set(email, client);
          // Count memberships even if only one replica included a traffic sample.
          if (!observed.has(email)) observed.set(email, inb.id);
          else if (observed.get(email) !== inb.id) observed.set(email, null);
          if (!allowed || !selected.get(email)?.get(bundle.panelId)?.has(inb.id)) continue;
          let location = locations.get(inb.id);
          if (!location) {
            location = { tag: publicLocationLabel(inb.remark || inb.tag, bundle.panelName), members: new Set(), used: null };
            locations.set(inb.id, location);
          }
          location.members.add(email);
        }
        for (const stat of inb.clientStats) {
          if (!trackedMap.has(stat.email)) continue;
          const usedBytes = (stat.up || 0) + (stat.down || 0);
          if (stat.inboundId && stat.inboundId !== inb.id) observed.set(stat.email, null);
          const prev = panelStatByEmail.get(stat.email);
          if (!prev || usedBytes > prev.used) {
            panelStatByEmail.set(stat.email, { used: usedBytes, total: 0 });
          }
          const client = firstClient.get(stat.email);
          if (client) {
            const winner = panelStatByEmail.get(stat.email)!;
            if (!winner.total) winner.total = client.totalGB || 0;
            const state = status.get(stat.email) ?? { enable: true, expiryTime: 0 };
            state.enable = state.enable && (client.enable ?? true);
            state.expiryTime = Math.max(state.expiryTime, client.expiryTime || 0);
            status.set(stat.email, state);
          }
        }
      }
      // Partition the canonical bytes exactly once per customer and panel.
      // A stale, revoked or ambiguous membership cannot establish a location.
      for (const [email, s] of panelStatByEmail) {
        const id = observed.get(email);
        const refs = selected.get(email)?.get(bundle.panelId);
        const location = id && refs?.size === 1 && refs.has(id) ? locations.get(id) : undefined;
        if (location?.members.has(email)) {
          location.used = (location.used ?? 0) + s.used;
        } else {
          unattributedBytes += s.used;
          unattributedUsers.add(email);
        }
        const prev = usagePerEmail.get(email) || { used: 0, total: 0 };
        usagePerEmail.set(email, { used: prev.used + s.used, total: Math.max(prev.total, s.total) });
      }
      for (const { tag, members, used } of locations.values()) {
        usersPerInbound.push({ tag, users: members.size });
        if (used !== null) trafficByInbound.push({ tag, usedGB: Math.round(used / 2 ** 30 * 100) / 100, totalGB: 0 });
      }
    }

    // A user spanning several locations contributes one status to the chart.
    const now = Date.now();
    for (const [email, u] of usagePerEmail) {
      const state = status.get(email);
      const expiry = state?.expiryTime ?? 0;
      if (state && !state.enable) disabledUsers++;
      else if ((expiry > 0 && expiry < now) || (u.total > 0 && u.used >= u.total)) expiredUsers++;
      else activeUsers++;
      totalQuotaGB += u.total ? u.total / 1073741824 : 0;
      topUsers.push({
        email,
        name: trackedMap.get(email)?.name || null,
        usedGB: Math.round((u.used / 1073741824) * 100) / 100,
        totalGB: Math.round((u.total / 1073741824) * 100) / 100,
      });
    }

    totalUsedGB = [...usagePerEmail.values()].reduce((sum, u) => sum + u.used, 0) / 1073741824;
  }

  const locations = new Map<string, { bytes: number; users: number; measured: boolean }>();
  for (const row of ov) {
    const assigned = accountLocations(row);
    for (const node of assigned) {
      const tag = 'OpenVPN · ' + node.name;
      const location = locations.get(tag) ?? { bytes: 0, users: 0, measured: false };
      location.users++;
      if (assigned.length === 1) { location.bytes += row.used; location.measured = true; }
      locations.set(tag, location);
    }
    // OV sends one aggregate, so multi-node bytes cannot be attributed to individual nodes.
    if (assigned.length > 1) {
      unattributedBytes += row.used;
      unattributedUsers.add('ov:' + row.request);
    }
    if (row.status === 'expired' || row.status === 'limited') expiredUsers++;
    else if (row.enabled && row.status === 'active') activeUsers++;
    else disabledUsers++;
    topUsers.push({ email: 'ov-' + row.request, name: row.alias + ' · OpenVPN',
      usedGB: Math.round(row.used / 2 ** 30 * 100) / 100, totalGB: row.limit / 2 ** 30 });
  }
  for (const [tag, row] of locations) {
    usersPerInbound.push({ tag, users: row.users });
    if (row.measured) trafficByInbound.push({ tag, usedGB: Math.round(row.bytes / 2 ** 30 * 100) / 100, totalGB: 0 });
  }
  totalUsedGB += totals.used / 2 ** 30;
  totalQuotaGB += totals.sold / 2 ** 30;
  topUsers.sort((a, b) => b.usedGB - a.usedGB);
  return NextResponse.json({
    pending: panelResult.pending || false,
    trafficLedger,
    stats: {
      usersCount,
      activeUsers,
      expiredUsers,
      disabledUsers,
      totalUsedGB: Math.round(totalUsedGB * 100) / 100,
      totalQuotaGB: Math.round(totalQuotaGB * 100) / 100,
      multiLocation: reseller.multiLocation,
      trafficPoolGB: reseller.trafficPoolGB,
      allocatedGB: trafficLedger?.soldGB ?? 0,
      consumedGB: trafficLedger?.consumedHistoricalGB ?? 0,
      remainingGB: trafficLedger?.unsoldGB ?? 0,
      inboundsCount: reseller.inbounds.length,
      panelConnected: panelResult.ok,
      liveAvailable: !!trafficLedger && trafficLedger.usageKnownUsers === usersCount && panelResult.ok && !panelResult.pending && !panelResult.stale && panelResult.errors.length === 0,
      livePending: panelResult.pending || false,
      liveStale: !totals.complete || panelResult.stale || panelResult.errors.length > 0,
    },
    charts: {
      trafficByInbound,
      locationCoverage: {
        unattributedGB: Math.round(unattributedBytes / 2 ** 30 * 100) / 100,
        unattributedUsers: unattributedUsers.size,
      },
      usersPerInbound,
      topUsers: topUsers.slice(0, 6),
      statusBreakdown: [
        { name: "فعال", value: activeUsers },
        { name: "منقضی/پر", value: expiredUsers },
        { name: "غیرفعال", value: disabledUsers },
      ],
    },
  });
}
