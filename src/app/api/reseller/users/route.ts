import { expiryFromInput } from "@/lib/customer-model";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireReseller } from "@/lib/session";
import { buildSubLinkFromPanel } from "@/lib/panel-manager";
import { getResellerWithAccess, bytesToGB, getConsumedGB, canonicalUsageByEmail, parseInboundRefs, type InboundRef } from "@/lib/reseller-helpers";
import { scopeBridgeBundles } from '@/lib/bridge-snapshot';
import { getQuotaState } from "@/lib/accounting-ops";
import { creationMetadata, isSavedQueuedCreation } from '@/lib/queued-create';
import { createResellerUserCore } from "@/lib/user-create";
import { sendThresholdAlerts, type ThresholdAlert } from "@/lib/telegram";
import { PUBLIC_SERVICE_ERROR, publicLocationLabel } from "@/lib/reseller-presentation";
import { getSelectableInboundCatalog } from '@/lib/inbound-catalog';
import { loadAlertPreferences } from '@/lib/customer-observations';

/** لیست کاربران نماینده از روی همه پنل‌ها */
export async function GET(req: NextRequest) {
  const session = await requireReseller();
  if (!session) return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: 401 });

  const reseller = await getResellerWithAccess(session.uid);
  if (!reseller) return NextResponse.json({ error: "حساب شما فعال نیست" }, { status: 403 });

  // A reverse proxy can time out while a CREATE commits. This check must
  // never replay a write or trigger a controller-wide inventory read.
  if (req.nextUrl.searchParams.get('creation') === '1') {
    const requestId = req.headers.get('idempotency-key')?.trim();
    const headers = { 'Cache-Control': 'private, no-store' };
    if (!requestId || !/^[a-zA-Z0-9_-]{1,64}$/.test(requestId)) return NextResponse.json({ ok: false }, { status: 400, headers });
    const journal = await db.operationJournal.findFirst({ where: {
      resellerId: reseller.id, type: 'CREATE', idempotencyKey: `create-req:${reseller.id}:${requestId}`,
    } });
    const meta = creationMetadata(journal?.metadata ?? null);
    if (journal?.userId && meta && (!meta.email || meta.email === journal.email)) {
      const user = await db.resellerUser.findFirst({ where: {
        id: journal.userId, resellerId: reseller.id, email: journal.email, subId: meta.subId,
      } });
      if (user && (journal.status === 'SUCCESS' || isSavedQueuedCreation(user, journal))) {
        return NextResponse.json({ ok: true, email: user.email, pending: journal.status !== 'SUCCESS' }, { headers });
      }
    }
    return NextResponse.json({ ok: false }, { status: 202, headers });
  }

  const [trackedUsers, panels, catalog] = await Promise.all([
    db.resellerUser.findMany({ where: { resellerId: reseller.id } }),
    db.panelConfig.findMany({ orderBy: [{ sortOrder: "asc" }, { updatedAt: "asc" }], select: { id: true, subBase: true, subPath: true } }),
    getSelectableInboundCatalog(),
  ]);
  const primaryPanelId = panels[0]?.id || "";
  const subscriptionPanels = new Map(panels.map(panel => [panel.id, panel]));
  if (!catalog.panels.length) {
    return NextResponse.json({ error: PUBLIC_SERVICE_ERROR }, { status: 502 });
  }
  const allowedLocations = new Set(reseller.inbounds.map(i => `${i.panelId || primaryPanelId}::${i.inboundId}`));

  const trackedMap = new Map(trackedUsers.map((u) => [u.email, u]));
  const ownedPanels = scopeBridgeBundles(catalog.panels, new Map(trackedUsers.map(user => [user.email, {
    subId: user.subId, panelIds: new Set(parseInboundRefs(user.inboundIds, user.panelId || primaryPanelId).map(ref => ref.panelId)),
  }])));
  type UserRow = {
    email: string;
    name: string | null;
    inboundTags: string[];
    protocol: string;
    totalGB: number;
    usedGB: number;
    expiryTime: number;
    enable: boolean;
    subId: string | null;
    subLink: string | null;
    trafficGB: number;
    createdAt?: Date;
  };
  const rows: UserRow[] = [];
  const seen = new Set<string>();

  // آمار هر ایمیل به تفکیک پنل: داخل هر پنل بیشینه (رکورد یکتا)، بین پنل‌ها جمع (ورک‌لود واقعی)
  const tagsByEmail = new Map<string, string[]>();
  const protoByEmail = new Map<string, string>();
  const panelByEmail = new Map<string, string>(); // اولین پنلی که کاربر را دارد

  type StatAgg = { up: number; down: number; total: number; expiryTime: number; enable: boolean };
  const aggByEmail = new Map<string, StatAgg>();

  for (const bundle of ownedPanels) {
    const statByEmail = new Map<string, StatAgg>();
    for (const inb of bundle.inbounds) {
      for (const stat of inb.clientStats) {
        const prev = statByEmail.get(stat.email);
        if (!prev || stat.up + stat.down > prev.up + prev.down) {
          statByEmail.set(stat.email, {
            up: stat.up || 0,
            down: stat.down || 0,
            total: stat.total || 0,
            expiryTime: stat.expiryTime || 0,
            enable: stat.enable ?? true,
          });
        }
        const locationKey = `${bundle.panelId}::${inb.id}`;
        if (allowedLocations.has(locationKey) && catalog.available.has(locationKey)) {
          const tags = tagsByEmail.get(stat.email) || [];
          tags.push(publicLocationLabel(inb.tag, bundle.panelName));
          tagsByEmail.set(stat.email, tags);
          if (!protoByEmail.has(stat.email)) protoByEmail.set(stat.email, inb.protocol);
        }
      }
    }
    for (const email of statByEmail.keys()) {
      if (!panelByEmail.has(email)) panelByEmail.set(email, bundle.panelId);
    }
    // ادغام آمار این پنل در تجمیع کلی (بین پنل‌ها: جمع مصرف، بیشینه سهمیه/انقضا، AND وضعیت)
    for (const [email, st] of statByEmail) {
      const cur = aggByEmail.get(email);
      if (!cur) {
        aggByEmail.set(email, { ...st });
      } else {
        cur.up += st.up;
        cur.down += st.down;
        cur.total = Math.max(cur.total, st.total);
        cur.expiryTime = Math.max(cur.expiryTime, st.expiryTime);
        cur.enable = cur.enable && st.enable;
      }
    }
  }

  // ساخت ردیف‌ها بر اساس ایمیل کاربر (کلید trackedMap = ایمیل)
  for (const [email, agg] of aggByEmail) {
    const tracked = trackedMap.get(email);
    if (!tracked) continue;
    seen.add(email);
    const subPanelId = tracked.panelId || panelByEmail.get(email) || primaryPanelId;
    const subLink = buildSubLinkFromPanel(tracked.subId || "", reseller, subscriptionPanels.get(subPanelId));
    rows.push({
      email,
      name: tracked.name,
      inboundTags: tagsByEmail.get(email) || [],
      protocol: protoByEmail.get(email) || "-",
      totalGB: agg.total > 0 && agg.total < 1073741824 ? agg.total / 1073741824 : bytesToGB(agg.total || 0),
      usedGB: agg.total > 0 && agg.total < 1073741824 ? (agg.up + agg.down) / 1073741824 : bytesToGB(agg.up + agg.down),
      expiryTime: agg.expiryTime,
      enable: agg.enable,
      subId: tracked.subId || null,
      subLink,
      trafficGB: tracked.trafficGB,
      createdAt: tracked.createdAt,
    });
  }

  // کاربرانی که در هیچ پنلی پیدا نشدند (احتمالاً مستقیم از پنل ثنایی حذف شده‌اند)
  for (const tracked of trackedUsers) {
    if (!seen.has(tracked.email)) {
      rows.push({
        email: tracked.email,
        name: tracked.name,
        inboundTags: ["در پنل یافت نشد"],
        protocol: "-",
        totalGB: 0,
        usedGB: 0,
        expiryTime: 0,
        enable: false,
        subId: tracked.subId,
        subLink: null,
        trafficGB: tracked.trafficGB,
        createdAt: tracked.createdAt,
      });
    }
  }

  // مصرف کانونی از تک‌منبع (برندهٔ هر پنل، جمع بین پنل‌ها) — ترافیک هرگز جداگانه محاسبه نمی‌شود
  const usageByEmail = canonicalUsageByEmail(ownedPanels);

  const allocatedGB = trackedUsers.reduce((s, u) => s + (u.trafficGB || 0), 0);
  const consumedGB = await getConsumedGB(reseller.id);

  // ---- هشدارها: مصرف ≥ ۸۰٪ و انقضای نزدیک (≤ ۳ روز) ----
  const alerts: { email: string; type: "usage" | "expiry"; pct?: number; days?: number }[] = [];
  const thresholds = await loadAlertPreferences(reseller.id);
  for (const row of rows) {
    if (row.totalGB > 0) {
      const pct = Math.round((row.usedGB / row.totalGB) * 100);
      if (pct >= thresholds.usagePercent) alerts.push({ email: row.email, type: "usage", pct });
    }
    if (row.expiryTime > 0) {
      const days = Math.ceil((row.expiryTime - Date.now()) / 86400000);
      if (days >= 0 && days <= thresholds.expiryDays) alerts.push({ email: row.email, type: "expiry", days });
    }
  }
  // اعلان تلگرام — ناهمزمان و بدون بلاک کردن پاسخ (نرخ محدود داخل تابع)
  void sendThresholdAlerts(reseller, alerts as ThresholdAlert[]).catch(() => undefined);

  return NextResponse.json({
    users: rows,
    alerts,
    usage: {
      users: rows.length,
      trafficPoolGB: reseller.trafficPoolGB,
      allocatedGB,
      consumedGB,
      remainingGB: (await getQuotaState(reseller.id, reseller)).remaining,
    },
  });
}

/** ساخت کاربر جدید — مدل پول ترافیک: نماینده آزادانه سهمیه هر کاربر را از پول خودش تعیین می‌کند */
export async function POST(req: NextRequest) {
  const session = await requireReseller();
  if (!session) return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: 401 });

  try {
    const reseller = await getResellerWithAccess(session.uid);
    if (!reseller) return NextResponse.json({ error: "حساب شما فعال نیست" }, { status: 403 });

    const body = (await req.json()) as {
      name?: string;
      trafficGB?: number;
      expiryDate?: string;
      expiryDays?: number;
      expiryMode?: "from-now" | "first-use";
      ipLimit?: number;
      inbounds?: InboundRef[]; // فرمت جدید {panelId, inboundId}
      inboundIds?: number[]; // سازگاری قدیمی (پنل اصلی)
      requestId?: string; // هویت idempotent درخواست (retry همان عملیات را ادامه می‌دهد)
    };

    const requestId = (req.headers.get("idempotency-key") || body.requestId || "").trim().slice(0, 64) || undefined;

    const primaryPanel = await db.panelConfig.findFirst({ orderBy: [{ sortOrder: "asc" }, { updatedAt: "asc" }] });
    const primaryPanelId = primaryPanel?.id || "";
    const refs: InboundRef[] = (body.inbounds && body.inbounds.length > 0
      ? body.inbounds
      : (body.inboundIds || []).map((inboundId) => ({ panelId: primaryPanelId, inboundId }))
    )
      .map((r) => ({ panelId: r.panelId || primaryPanelId, inboundId: Number(r.inboundId) }))
      .filter((r) => Number.isFinite(r.inboundId));

    let expiryTime: number;
    try { expiryTime = expiryFromInput(body); }
    catch (e) { return NextResponse.json({ error: (e as Error).message }, { status: 400 }); }
    const ipLimit = reseller.allowIpLimit ? Math.max(0, Number(body.ipLimit) || 0) : 0;
    const trafficGB = Math.max(0, Number(body.trafficGB) || 0);
    if (!Number.isSafeInteger(trafficGB)) return NextResponse.json({ error: "سهمیه ساخت از پنل باید تعداد صحیح گیگابایت باشد" }, { status: 403 });

    const r = await createResellerUserCore(reseller, { name: body.name || "", trafficGB, expiryTime, expiryDays: !body.expiryDate ? body.expiryDays : undefined, ipLimit, refs, requestId });
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });

    // اعلان تلگرام — ناهمزمان بدون بلاک کردن پاسخ
    if (!r.pending) void (async () => {
      try {
        const { notifyUserCreated } = await import("@/lib/telegram");
        await notifyUserCreated(reseller, [{ email: r.email, subLink: r.subLink, trafficGB }], "single");
      } catch {
        /* بی‌صدا — اعلان نباید ساخت کاربر را خراب کند */
      }
    })();

    return NextResponse.json({ ok: true, pending: !!r.pending, ready: !r.pending, email: r.email, subId: r.subId, subLink: r.subLink, trafficGB }, { status: r.pending ? 202 : 200 });
  } catch (e) {
    console.error("create user error:", e);
    return NextResponse.json({ error: "خطای داخلی در ساخت کاربر" }, { status: 500 });
  }
}
