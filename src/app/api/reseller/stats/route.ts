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
  const usersCount = tracked.length;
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
  const topUsers: { email: string; name: string | null; usedGB: number; totalGB: number }[] = [];
  const usersPerInbound: { tag: string; users: number }[] = [];

  if (panelResult.ok) {
    const trackedMap = new Map(tracked.map((t) => [t.email, t]));
    const scopedPanels = scopeBridgeBundles(panelResult.panels, new Map(tracked.map(user => [user.email, {
      subId: user.subId, panelIds: new Set(parseInboundRefs(user.inboundIds, user.panelId || primaryPanelId).map(ref => ref.panelId)),
    }])));

    // مصرف واقعی هر کاربر = جمع مصرف به تفکیک پنل (داخل پنل: بیشینه بین اینباندها)
    const usagePerEmail = new Map<string, { used: number; total: number }>();
    const status = new Map<string, { enable: boolean; expiryTime: number }>();

    for (const bundle of scopedPanels) {
      const panelStatByEmail = new Map<string, { used: number; total: number }>();
      for (const inb of bundle.inbounds) {
        let inboundUsed = 0;
        let inboundUsers = 0;
        // Keep the first matching profile, just like Array.find on duplicate records.
        const firstClient = new Map<string, (typeof inb.clients)[number]>();
        for (const client of inb.clients) {
          if (!firstClient.has(client.email)) firstClient.set(client.email, client);
        }
        for (const stat of inb.clientStats) {
          if (!trackedMap.has(stat.email)) continue;
          const usedBytes = (stat.up || 0) + (stat.down || 0);
          inboundUsed += usedBytes;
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
          inboundUsers++;
        }
        if (inboundUsers > 0) {
          trafficByInbound.push({
            tag: publicLocationLabel(inb.remark || inb.tag, bundle.panelName),
            usedGB: Math.round((inboundUsed / 1073741824) * 100) / 100,
            totalGB: 0,
          });
          usersPerInbound.push({
            tag: publicLocationLabel(inb.remark || inb.tag, bundle.panelName),
            users: inboundUsers,
          });
        }
      }
      // جمع بین پنل‌ها
      for (const [email, s] of panelStatByEmail) {
        const prev = usagePerEmail.get(email) || { used: 0, total: 0 };
        usagePerEmail.set(email, { used: prev.used + s.used, total: Math.max(prev.total, s.total) });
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
    topUsers.sort((a, b) => b.usedGB - a.usedGB);
    totalUsedGB = [...usagePerEmail.values()].reduce((sum, u) => sum + u.used, 0) / 1073741824;
  }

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
      liveStale: panelResult.stale || panelResult.errors.length > 0,
    },
    charts: {
      trafficByInbound,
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
