import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/session";
import { getAllPanelInboundsForUi, getPrimaryPanel } from "@/lib/panel-manager";
import { getAdminTrafficLedger } from "@/lib/admin-traffic-ledger";

// ---- Health hysteresis (DISPLAY ONLY) — یک timeout ≠ OFFLINE ----
type PanelHealth = {
  state: "ONLINE" | "DEGRADED" | "OFFLINE";
  lastSuccessAt: number;
  consecutiveFailures: number;
  lastLatencyMs: number;
  lastFailureAt: number;
};
const healthVersions = ((globalThis as { __pvnetHealthVersions?: Map<string, number> }).__pvnetHealthVersions ??= new Map());
const healthStore: Map<string, PanelHealth> = ((globalThis as { __pvnetHealth?: Map<string, PanelHealth> }).__pvnetHealth ??= new Map());

const OFFLINE_FAILURES = 3; // بعد از ۳ شکست متوالی
const OFFLINE_STALE_MS = 30000; // + ۳۰s از آخرین موفقیت

function updateHealth(panelId: string, success: boolean, latencyMs: number): PanelHealth {
  const h = healthStore.get(panelId) || { state: "ONLINE" as const, lastSuccessAt: 0, consecutiveFailures: 0, lastLatencyMs: 0, lastFailureAt: 0 };
  if (success) {
    h.state = "ONLINE"; // موفقیت فوری → ONLINE
    h.lastSuccessAt = Date.now();
    h.consecutiveFailures = 0;
    h.lastLatencyMs = latencyMs;
  } else {
    h.consecutiveFailures++;
    if (h.consecutiveFailures >= OFFLINE_FAILURES && Date.now() - h.lastSuccessAt > OFFLINE_STALE_MS) {
      h.state = "OFFLINE";
    } else if (h.lastSuccessAt > 0) {
      h.state = "DEGRADED"; // موفقیت اخیر بوده → DEGRADED نه OFFLINE
    } else {
      h.state = "OFFLINE"; // هرگز موفق نبوده
    }
  }
  healthStore.set(panelId, h);
  return h;
}

/**
 * Live panel summary — تنها منبع وضعیت زندهٔ پنل برای داشبورد ادمین.
 * Admin overview 100% local است؛ این endpoint جداگانه صدا زده می‌شود.
 */
export async function GET() {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: 401 });

  const active = await db.panelConfig.findMany({ where: { active: true }, select: { id: true, updatedAt: true } });
  const activeIds = new Set(active.map(panel => panel.id));
  const configured = active.length > 0;
  for (const id of healthStore.keys()) if (!activeIds.has(id)) { healthStore.delete(id); healthVersions.delete(id); }
  for (const config of active) {
    const version = config.updatedAt.getTime();
    if (healthVersions.get(config.id) !== version) healthStore.delete(config.id);
    healthVersions.set(config.id, version);
  }
  const snapshot = await getAllPanelInboundsForUi();
  const primary = await getPrimaryPanel();
  const trafficLedger = await getAdminTrafficLedger(snapshot, primary?.id || "");

  const GIB = 1024 * 1024 * 1024;
  let totalClients = 0;
  let totalUp = 0;
  let totalDown = 0;
  const inboundSummaries: { panelName: string; tag: string; clients: number; upGB: number; downGB: number }[] = [];

  for (const bundle of snapshot.panels) {
    for (const inb of bundle.inbounds) {
      totalClients += inb.clients.length;
      totalUp += inb.up;
      totalDown += inb.down;
      inboundSummaries.push({
        panelName: bundle.panelName,
        tag: inb.remark || inb.tag,
        clients: inb.clients.length,
        upGB: Math.round((inb.up / GIB) * 100) / 100,
        downGB: Math.round((inb.down / GIB) * 100) / 100,
      });
    }
  }

  // health state per panel
  for (const observation of snapshot.panelObservations ?? []) if (activeIds.has(observation.panelId) &&
      observation.observedAt > (healthStore.get(observation.panelId)?.lastSuccessAt || 0)) {
    const h = updateHealth(observation.panelId, true, observation.latencyMs ?? 0);
    h.lastSuccessAt = observation.observedAt;
  }
  for (const e of snapshot.errors) if (activeIds.has(e.panelId) && (e.failedAt || 0) > (healthStore.get(e.panelId)?.lastFailureAt || 0)) {
    const h = updateHealth(e.panelId, false, 0); h.lastFailureAt = e.failedAt || Date.now();
  }
  const allHealths = [...healthStore.values()];
  const overallState = allHealths.some((h) => h.state === "OFFLINE")
    ? "OFFLINE"
    : allHealths.some((h) => h.state === "DEGRADED")
      ? "DEGRADED"
      : snapshot.ok
        ? "ONLINE"
        : "OFFLINE";

  const observation = await db.setting.findUnique({ where: { key: 'customerObservationHealth' }, select: { value: true } });
  let observationHealth: { completedAt: number; observed: number; skipped: number; failures: number; overdue: boolean } | null = null;
  try {
    const status = JSON.parse(observation?.value || 'null');
    if (status && Number.isSafeInteger(status.completedAt) && Number.isSafeInteger(status.observed) &&
        Number.isSafeInteger(status.skipped) && Number.isSafeInteger(status.failures)) {
      observationHealth = { completedAt: status.completedAt, observed: status.observed, skipped: status.skipped,
        failures: status.failures, overdue: Date.now() - status.completedAt > 65 * 60000 };
    }
  } catch { /* Leave health unknown when no verified run exists. */ }
  const res = NextResponse.json({
    observationHealth,
    panel: {
      connected: snapshot.ok,
      panelsCount: snapshot.panels.length,
      inbounds: inboundSummaries.length,
      clients: totalClients,
      totalUp,
      totalDown,
    },
    trafficByInbound: inboundSummaries,
    trafficLedger,
    panelErrors: snapshot.errors.length ? snapshot.errors : undefined,
    // health hysteresis (display only)
    configured,
    state: configured ? (snapshot.pending && !snapshot.ok ? "CHECKING" : overallState) : "NOT_CONFIGURED",
    lastSuccessAt: allHealths.reduce((m, h) => Math.max(m, h.lastSuccessAt), 0) || null,
    latencyMs: allHealths.find((h) => h.lastLatencyMs > 0)?.lastLatencyMs ?? null,
    pending: snapshot.pending || false,
    stale: snapshot.stale || false,
    observedAt: snapshot.observedAt,
  });
  res.headers.set("Cache-Control", "private, no-store, max-age=0");
  return res;
}
