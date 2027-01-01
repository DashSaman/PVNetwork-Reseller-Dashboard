import { expiryFromInput } from "@/lib/customer-model";
import { NextRequest, NextResponse } from "next/server";
import { requireReseller } from "@/lib/session";
import { getResellerWithAccess, withResellerLock, validateUsername, sanitizeName, type InboundRef } from "@/lib/reseller-helpers";
import { getQuotaState } from "@/lib/accounting-ops";
import { getCreationCatalog } from "@/lib/creation-catalog";
import { validateInboundSelection } from "@/lib/reseller-helpers";
import { createResellerUserCoreWithinResellerLock } from "@/lib/user-create";
import { db } from "@/lib/db";
import { isSavedQueuedCreation } from '@/lib/queued-create';

const MAX_BULK = 50;

/** ساخت گروهی کاربران — نام = پیشوند + شماره (مثل shop01 … shop20) */
export async function POST(req: NextRequest) {
  const session = await requireReseller();
  if (!session) return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: 401 });

  try {
    const reseller = await getResellerWithAccess(session.uid);
    if (!reseller) return NextResponse.json({ error: "حساب شما فعال نیست" }, { status: 403 });

    const body = (await req.json()) as {
      prefix?: string;
      count?: number;
      trafficGB?: number;
      expiryDate?: string;
      expiryDays?: number;
      expiryMode?: "from-now" | "first-use";
      ipLimit?: number;
      inbounds?: InboundRef[];
      inboundIds?: number[];
      requestId?: string;
    };

    const prefixRaw = (body.prefix || "").trim();
    const prefixCheck = validateUsername(prefixRaw ? prefixRaw : "user");
    if (!prefixCheck.ok) return NextResponse.json({ error: `پیشوند نام: ${prefixCheck.msg}` }, { status: 400 });
    const prefix = sanitizeName(prefixRaw) || "user";

    const count = Math.min(MAX_BULK, Math.max(1, Math.floor(Number(body.count) || 1)));
    const requestId = (body.requestId || "").trim().slice(0, 48) || undefined;
    const trafficGB = Math.max(0, Number(body.trafficGB) || 0); // ۰ = نامحدود
    if (!Number.isSafeInteger(trafficGB)) return NextResponse.json({ error: "سهمیه ساخت از پنل باید تعداد صحیح گیگابایت باشد" }, { status: 403 });
    const ipLimit = reseller.allowIpLimit ? Math.max(0, Number(body.ipLimit) || 0) : 0;

    // کل عملیات داخل قفل نماینده — bulk/bulk و bulk/single نمی‌توانند هم‌زمان over-spend کنند
    return withResellerLock(reseller.id, async () => {
    // ---- پول ترافیک: کل دسته یک‌جا بررسی می‌شود ----
    if (reseller.trafficPoolGB > 0 && trafficGB <= 0) {
      return NextResponse.json({ error: "پول ترافیک شما محدود است — سهمیه هر کاربر باید عددی مثبت باشد" }, { status: 400 });
    }
    if (reseller.trafficPoolGB > 0) {
      // وضعیت سهمیه فقط از تابع مرجع — رزروهای فعال CREATE لحاظ می‌شوند
      const quota = await getQuotaState(reseller.id, reseller);
      const funded = requestId ? await db.operationJournal.findMany({ where: { resellerId: reseller.id, type: "CREATE", idempotencyKey: { in: Array.from({ length: count }, (_, i) => `create-req:${reseller.id}:${requestId}:${i + 1}`) } } }) : [];
      const tracked = await db.resellerUser.findMany({ where: { resellerId: reseller.id, id: { in: funded.flatMap(j => j.userId ? [j.userId] : []) } } });
      const need = trafficGB * count - funded.reduce((sum, j) => sum + (j.status === "SUCCESS" || tracked.some(u => isSavedQueuedCreation(u, j)) ? trafficGB : Math.min(trafficGB, j.reservedGB)), 0);
      if (quota.usageBlocked || !quota.usageBilling && need > quota.remaining) {
        return NextResponse.json(
          { error: `ظرفیت پول کافی نیست — برای ${count} کاربر × ${trafficGB} گیگ، ${need} گیگ لازم است اما فقط ${Math.max(0, Math.floor(quota.remaining))} گیگ باقی مانده` },
          { status: 403 }
        );
      }
    }

    // ---- اینباندها ----
    const primaryPanel = await db.panelConfig.findFirst({ orderBy: [{ sortOrder: "asc" }, { updatedAt: "asc" }] });
    const primaryPanelId = primaryPanel?.id || "";
    const refs: InboundRef[] = (body.inbounds && body.inbounds.length > 0
      ? body.inbounds
      : (body.inboundIds || []).map((inboundId) => ({ panelId: primaryPanelId, inboundId }))
    )
      .map((r) => ({ panelId: r.panelId || primaryPanelId, inboundId: Number(r.inboundId) }))
      .filter((r) => Number.isFinite(r.inboundId));
    if (refs.length === 0) {
      return NextResponse.json({ error: "حداقل یک اینباند (لوکیشن) انتخاب کنید" }, { status: 400 });
    }

    // ---- انقضا ----
    let expiryTime: number;
    try { expiryTime = expiryFromInput(body); }
    catch (e) { return NextResponse.json({ error: (e as Error).message }, { status: 400 }); }

    // ---- اسنپ‌شات یک‌باره اینباندهای زنده (برای کل دسته) ----
    const permission = await validateInboundSelection(reseller, refs);
    if (!permission.ok) return NextResponse.json({ error: permission.msg }, { status: 403 });
    const snapshot = await getCreationCatalog(refs);
    if (!snapshot.ok) {
      return NextResponse.json({ error: snapshot.msg || "هیچ پنلی در دسترس نیست" }, { status: 502 });
    }

    // ---- حلقه ساخت ----
    const created: { email: string; subId: string; subLink: string | null }[] = [];
    const pending: { email: string; subId: string; subLink: string | null }[] = [];
    const failed: { name: string; error: string }[] = [];
    const pad = count >= 10 ? 2 : 1;

    for (let i = 1; i <= count; i++) {
      const name = `${prefix}${String(i).padStart(pad, "0")}`;
      const r = await createResellerUserCoreWithinResellerLock(
        reseller,
        { name, trafficGB, expiryTime, expiryDays: !body.expiryDate ? body.expiryDays : undefined, ipLimit, refs, requestId: requestId ? `${requestId}:${i}` : undefined },
        snapshot
      );
      if (r.ok) {
        (r.pending ? pending : created).push({ email: r.email, subId: r.subId, subLink: r.subLink });
      } else {
        failed.push({ name, error: r.error });
        // خطای زیرساختی (اتصال پنل) — ادامه بی‌فایده است
        if (r.status === 502) break;
      }
    }

    // اعلان تلگرام — ناهمزمان بدون بلاک کردن پاسخ
    if (created.length > 0) {
      void (async () => {
        try {
          const { notifyUserCreated } = await import("@/lib/telegram");
          await notifyUserCreated(
            reseller,
            created.map((c) => ({ email: c.email, subLink: c.subLink, trafficGB })),
            "bulk"
          );
        } catch {
          /* بی‌صدا */
        }
      })();
    }

    return NextResponse.json({
      ok: created.length > 0 || pending.length > 0,
      requested: count,
      createdCount: created.length,
      pendingCount: pending.length,
      failedCount: failed.length,
      created,
      pending,
      failed,
    });
    }); // پایان قفل نماینده
  } catch (e) {
    console.error("bulk create users error:", e);
    return NextResponse.json({ error: "خطای داخلی در ساخت گروهی کاربران" }, { status: 500 });
  }
}
