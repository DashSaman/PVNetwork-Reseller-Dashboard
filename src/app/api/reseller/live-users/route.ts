import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireReseller } from "@/lib/session";
import { getResellerWithAccess, canonicalUsageByEmail, parseInboundRefs } from "@/lib/reseller-helpers";
import { getAllPanelInboundsForUi, getPrimaryPanel } from "@/lib/panel-manager";
import { scopeBridgeBundles } from '@/lib/bridge-snapshot';
import { publicPanelErrors } from "@/lib/reseller-presentation";
import { subscriptionFetchTimes } from "@/lib/subscription-fetch-time";

/**
 * Live user traffic data — with UI deadline (6s).
 * usedGB=null means "live value unavailable" — NOT zero.
 * dataComplete=false means at least one panel was unavailable.
 */
export async function GET() {
  const session = await requireReseller();
  if (!session) return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: 401 });

  const reseller = await getResellerWithAccess(session.uid);
  if (!reseller) return NextResponse.json({ error: "حساب شما فعال نیست" }, { status: 403 });

  const tracked = await db.resellerUser.findMany({
    where: { resellerId: reseller.id },
    select: { email: true, subId: true, panelId: true, inboundIds: true },
  });

  const [snapshot, primaryPanel] = await Promise.all([getAllPanelInboundsForUi(), getPrimaryPanel()]);
  const freshPanels = new Set(snapshot.freshPanelIds ?? []);
  const requiredByEmail = new Map(tracked.map(user => [user.email,
    new Set(parseInboundRefs(user.inboundIds, user.panelId || primaryPanel?.id || '').map(ref => ref.panelId)),
  ]));
  const observedByEmail = new Map<string, Set<string>>();
  const primary = primaryPanel?.id || '';
  const ownedPanels = scopeBridgeBundles(snapshot.panels, new Map(tracked.map(user => [user.email, {
    subId: user.subId, panelIds: new Set(parseInboundRefs(user.inboundIds, user.panelId || primary).map(ref => ref.panelId)),
  }])));
  const trackedSet = new Set(tracked.map(t => t.email));
  const usage = snapshot.ok ? canonicalUsageByEmail(ownedPanels) : new Map();

  const liveByEmail = new Map<string, { usedBytes: number | null; totalBytes: number | null; expiryTime: number; enable: boolean }>();
  for (const bundle of ownedPanels) {
    for (const inb of bundle.inbounds) {
      for (const st of inb.clientStats) {
        if (!trackedSet.has(st.email) || !Number.isFinite(st.total) || st.total < 0 ||
            !Number.isSafeInteger(st.expiryTime) || typeof st.enable !== 'boolean') continue;
        const seen = observedByEmail.get(st.email) ?? new Set<string>();
        seen.add(bundle.panelId);
        observedByEmail.set(st.email, seen);
        const live = usage.get(st.email);
        const cur = {
          usedBytes: live ? live.usedBytes : null,
          totalBytes: st.total || null,
          expiryTime: st.expiryTime || 0,
          enable: st.enable ?? true,
        };
        const prev = liveByEmail.get(st.email);
        if (!prev) liveByEmail.set(st.email, cur);
        else {
          if (cur.totalBytes != null) prev.totalBytes = Math.max(prev.totalBytes ?? 0, cur.totalBytes);
          prev.expiryTime = Math.max(prev.expiryTime, cur.expiryTime);
          prev.enable = prev.enable && cur.enable;
        }
      }
    }
  }

  const fetchTimes = subscriptionFetchTimes(snapshot.panels, tracked);
  const GIB = 1024 * 1024 * 1024;
  const users = tracked.map((t) => {
    const required = requiredByEmail.get(t.email);
    const confirmed = observedByEmail.get(t.email);
    const complete = !!required?.size && [...required].every(id => freshPanels.has(id) && confirmed?.has(id));
    const live = complete ? liveByEmail.get(t.email) : undefined;
    const usedBytes = live?.usedBytes;
    return {
      email: t.email,
      subId: t.subId,
      liveFresh: complete && !!live && live.usedBytes !== null,
      // null = پنل در دسترس نیست → مقدار قبلی را نگه دار (0 جعل نکن)
      usedGB: usedBytes != null ? Math.round((usedBytes / GIB) * 100) / 100 : null,
      totalGB: live ? Math.round((live.totalBytes ?? 0) / GIB * 100) / 100 : null,
      expiryTime: live?.expiryTime ?? null,
      enable: live?.enable ?? null,
      lastSubFetch: t.subId ? fetchTimes.get(t.subId) ?? null : null,
    };
  });

  // Sum exact counters before display rounding. No stale or partial pool estimates.
  const dataComplete = snapshot.ok && users.every(user => user.liveFresh && usage.has(user.email));
  const currentUsageGB = dataComplete && !snapshot.pending && !snapshot.stale
    ? tracked.reduce((sum, user) => sum + usage.get(user.email)!.usedBytes, 0) / GIB : null;
  const res = NextResponse.json({
    users,
    currentUsageGB,
    panelConnected: snapshot.ok,
    dataComplete,
    panelErrors: snapshot.errors.length ? publicPanelErrors(snapshot.errors) : undefined,
    observedAt: snapshot.observedAt,
    pending: snapshot.pending || false,
    stale: snapshot.stale || false,
  });
  res.headers.set("Cache-Control", "private, no-store, max-age=0");
  return res;
}
