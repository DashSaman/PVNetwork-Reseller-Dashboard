import { writeGrant, GrantError, type GrantEdit } from '@/lib/openvpn-grants';
import { NextRequest, NextResponse, after } from "next/server";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/session";
import { hashPassword } from "@/lib/crypto";
import { getAllPanelInboundsFresh, getPrimaryPanel } from "@/lib/panel-manager";
import { scheduleInboundRevocations, runInboundRevocationWorker, markInboundGrantChange } from '@/lib/inbound-revocation';
import { logActivity } from "@/lib/logger";
import { refKey, withResellerLock, type InboundRef } from "@/lib/reseller-helpers";
import { handoverToken, isAdminManagedReseller } from "@/lib/reseller-ownership";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: Ctx) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: 401 });
  const { id } = await ctx.params;
  const r = await db.reseller.findUnique({ where: { id }, include: { inbounds: true, users: true } });
  if (!r) return NextResponse.json({ error: "نماینده پیدا نشد" }, { status: 404 });
  if (await isAdminManagedReseller(id)) return NextResponse.json({ error: "این نماینده به مدیریت ادمین منتقل شده است" }, { status: 409 });
  const activeOperations = await db.operationJournal.count({ where: { resellerId: id, status: { in: ["PENDING", "RUNNING", "PARTIAL", "NEEDS_REPAIR"] } } });
  return NextResponse.json({
    handover: { token: handoverToken(id, r.username, r.users), activeOperations, userCount: r.users.length },
    reseller: {
      id: r.id,
      username: r.username,
      name: r.name,
      active: r.active,
      multiLocation: r.multiLocation,
      trafficPoolGB: r.trafficPoolGB,
      allocatedGB: r.users.reduce((s, u) => s + (u.trafficGB || 0), 0),
      allowIpLimit: r.allowIpLimit,
      inbounds: r.inbounds,
      users: r.users.map((u) => ({
        id: u.id,
        email: u.email,
        name: u.name,
        inboundIds: u.inboundIds,
        trafficGB: u.trafficGB,
        createdAt: u.createdAt,
      })),
    },
  });
}

export async function PUT(req: NextRequest, ctx: Ctx) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: 401 });
  const { id } = await ctx.params;

  try {
    const body = (await req.json()) as {
      password?: string;
      openvpn?: GrantEdit;
      name?: string;
      active?: boolean;
      multiLocation?: boolean;
      trafficPoolGB?: number;
      usageBilling?: boolean;
      allowIpLimit?: boolean;
      allowWhitelabel?: boolean;
      disable2fa?: boolean;
    overrideSafety?: boolean; // تایید صریح کاهش پول زیر تعهدات // اضطراری: خاموش‌سازی ورود دومرحله‌ای نماینده توسط ادمین
      inbounds?: InboundRef[]; // فرمت جدید
      inboundIds?: number[]; // سازگاری قدیمی
    };

    return await withResellerLock(id, async () => {
    const current = await db.reseller.findUnique({ where: { id }, include: { inbounds: true } });
    if (!current) return NextResponse.json({ error: "نماینده پیدا نشد" }, { status: 404 });
    if (await isAdminManagedReseller(id)) return NextResponse.json({ error: "این نماینده به مدیریت ادمین منتقل شده و قابل فعال‌سازی نیست" }, { status: 409 });

    // اگر پول کوچک‌تر از تعهدات قطعی (تخصیص + رزروهای فعال + مصرف) شود، اجازه داده نمی‌شود
    const { billingKey, parseMeter, meteredBalance } = await import('@/lib/usage-billing');
    const key = billingKey(id);
    const previous = parseMeter((await db.setting.findUnique({ where: { key } }))?.value);
    if (body.usageBilling !== undefined && typeof body.usageBilling !== 'boolean') {
      return NextResponse.json({ error: 'روش محاسبه معتبر نیست' }, { status: 400 });
    }
    const metered = body.usageBilling ?? !!previous;
    if (previous && !metered && await (await import('@/lib/openvpn-ledger')).hasAccounts(id)) {
      return NextResponse.json({ error: 'با وجود حساب OpenVPN نمی‌توان محاسبهٔ مصرف واقعی را خاموش کرد.' }, { status: 409 });
    }
    const pool = body.trafficPoolGB === undefined ? current.trafficPoolGB : Math.round(Number(body.trafficPoolGB));
    if (metered && (!Number.isSafeInteger(pool) || pool <= 0 || !Number.isSafeInteger(pool * 1073741824))) {
      return NextResponse.json({ error: 'برای فروش بر اساس مصرف، حجم خریداری‌شده باید مثبت باشد.' }, { status: 400 });
    }
    if (metered && !previous && await db.resellerUser.count({ where: { resellerId: id, trafficGB: 0 } })) {
      return NextResponse.json({ error: 'ابتدا برای اشتراک‌های نامحدود سقف تعیین کنید.' }, { status: 409 });
    }
    const updatePolicies = async (tx: import('@prisma/client').Prisma.TransactionClient) => {
      if (body.openvpn !== undefined) await writeGrant(tx, id, body.openvpn);
      if (metered && !previous) {
        const value = JSON.stringify({ bytes: Math.round(current.consumedGB * 1073741824), sampledAt: 0, stopped: false });
        await tx.setting.create({ data: { key, value } });
      } else if (metered && previous && pool > current.trafficPoolGB) {
        const balance = meteredBalance(pool, current.consumedGB, previous);
        // A second edit may happen before the next controller snapshot.
        if (balance.known && balance.remaining > pool / 10) {
          await tx.setting.deleteMany({ where: { key: 'creditDelivery:' + id } });
        }
      } else if (!metered && previous) {
        await tx.setting.delete({ where: { key } });
        await tx.setting.deleteMany({ where: { key: 'creditDelivery:' + id } });
      }
    };
    if (!metered && (body.trafficPoolGB !== undefined || previous)) {
      const newPool = Math.max(0, pool || 0);
      if (newPool > 0) {
        const { getQuotaState } = await import("@/lib/accounting-ops");
        const q = await getQuotaState(id, current);
        const obligations = q.allocated + q.reserved + q.consumed + q.forfeited;
        if (newPool < obligations && body.overrideSafety !== true) {
          return NextResponse.json(
            { error: `پول جدید (${newPool} گیگ) کمتر از تعهدات فعلی (${Math.round(obligations * 100) / 100} گیگ = تخصیص ${q.allocated} + رزرو ${q.reserved} + مصرف ${q.consumed} + حجم غیرقابل‌برگشت ${q.forfeited}) است — برای تایید صریح، overrideSafety ارسال کنید` },
            { status: 409 }
          );
        }
        if (newPool < obligations && body.overrideSafety === true) {
          await logActivity({ actorType: "ADMIN", actorName: "admin", action: "تغییر پول زیر تعهدات (override صریح)", detail: `new=${newPool} obligations=${obligations}` });
        }
      }
    }

    const data: Record<string, unknown> = {
      name: body.name === undefined ? current.name : body.name.trim() || null,
      active: body.active ?? current.active,
      multiLocation: body.multiLocation ?? current.multiLocation,
      allowIpLimit: body.allowIpLimit ?? current.allowIpLimit,
      allowWhitelabel: body.allowWhitelabel ?? current.allowWhitelabel,
    };
    if (body.trafficPoolGB !== undefined) data.trafficPoolGB = Math.max(0, Math.round(Number(body.trafficPoolGB) || 0));
    if (body.password && body.password.length >= 4) {
      data.password = hashPassword(body.password);
    }
    // خاموش‌سازی اضطراری ورود دومرحله‌ای نماینده (اگر اپ Authenticator را از دست داده باشد)
    if (body.disable2fa === true) {
      data.totpSecret = null;
      data.totpEnabled = false;
    }

    // به‌روزرسانی اینباندهای مجاز (فرمت refs جدید یا ids قدیمی)
    const primary = (await getPrimaryPanel())?.id || '';
    if (body.inboundIds !== undefined && !Array.isArray(body.inboundIds)) return NextResponse.json({ error: 'فهرست لوکیشن‌ها نامعتبر است' }, { status: 400 });
    const supplied = body.inbounds !== undefined ? body.inbounds : body.inboundIds?.map(inboundId => ({ panelId: '', inboundId }));
    if (supplied !== undefined && (!Array.isArray(supplied) || supplied.some(r => !r || !Number.isSafeInteger(r.inboundId) || r.inboundId <= 0 || r.panelId !== undefined && typeof r.panelId !== 'string'))) return NextResponse.json({ error: 'فهرست لوکیشن‌ها نامعتبر است' }, { status: 400 });
    const newRefs: InboundRef[] | null = supplied === undefined ? null : [...new Map(supplied.map(r => { const ref = { panelId: r.panelId || primary, inboundId: r.inboundId };return [refKey(ref), ref] as const; })).values()];
    let scheduled = 0;

    if (newRefs) {
      const panelResult = await getAllPanelInboundsFresh();
      const metaMap = new Map<string, { tag: string; protocol: string; port: number; remark: string }>();
      if (panelResult.ok) {
        for (const p of panelResult.panels) {
          for (const i of p.inbounds) {
            metaMap.set(`${p.panelId}::${i.id}`, { tag: i.tag, protocol: i.protocol, port: i.port, remark: i.remark });
          }
        }
      }
      const currentKeys = new Set(current.inbounds.map((i) => refKey({ panelId: i.panelId || primary, inboundId: i.inboundId })));
      const newKeys = new Set(newRefs.map(refKey));
      const toRemove = current.inbounds.filter((i) => !newKeys.has(refKey({ panelId: i.panelId || primary, inboundId: i.inboundId }))).map((i) => i.id);
      const toAdd = newRefs.filter((r) => !currentKeys.has(refKey(r)));
      if (toAdd.some(r => !metaMap.has(refKey(r)))) return NextResponse.json({ error: 'لوکیشن جدید در پنل تأیید نشد؛ فهرست را بازخوانی کنید' }, { status: 409 });
      await db.$transaction(async tx => {
      if (toRemove.length) {
        await tx.resellerInbound.deleteMany({ where: { resellerId: id, id: { in: toRemove } } });
      }
      if (toAdd.length) {
        await tx.resellerInbound.createMany({
          data: toAdd.map((r) => {
            const meta = metaMap.get(`${r.panelId}::${r.inboundId}`);
            return {
              resellerId: id,
              panelId: r.panelId,
              inboundId: r.inboundId,
              inboundTag: meta?.tag || `inbound-${r.inboundId}`,
              protocol: meta?.protocol || "-",
              port: meta?.port || 0,
              remark: meta?.remark || null,
            };
          }),
        });
      }
      await tx.reseller.update({ where: { id }, data });
      await updatePolicies(tx);
      await markInboundGrantChange(tx, id);
      scheduled = await scheduleInboundRevocations(tx, id, primary, panelResult.panels);
      });
      after(async () => { await runInboundRevocationWorker(id); });
    } else {
      await db.$transaction(async tx => {
        await tx.reseller.update({ where: { id }, data });
        await updatePolicies(tx);
      });
    }

    await logActivity({
      actorType: "ADMIN",
      actorName: admin.username,
      action: "ویرایش نماینده",
      detail: `نماینده ${current.username} به‌روزرسانی شد${body.openvpn ? " | OpenVPN: " + body.openvpn.selected.length : ""} | روش محاسبه: ${metered ? "مصرف واقعی" : "تخصیص"}${data.trafficPoolGB !== undefined ? ` — اعتبار قبلی ${current.trafficPoolGB}، جدید ${data.trafficPoolGB as number} گیگ` : ""}${current.active !== data.active ? ` — وضعیت از ${current.active?'فعال':'غیرفعال'} به ${data.active?'فعال':'غیرفعال'}` : ''}`,
      resellerId: id,
    });
    return NextResponse.json({ ok: true, revocationsScheduled: scheduled });
    });
  } catch (e) {
    if (e instanceof GrantError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("update reseller error:", e);
    return NextResponse.json({ error: "خطا در ویرایش نماینده" }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, ctx: Ctx) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: 401 });
  const { id } = await ctx.params;

  return withResellerLock(id, async () => {
  const current = await db.reseller.findUnique({ where: { id } });
  if (!current) return NextResponse.json({ error: "نماینده پیدا نشد" }, { status: 404 });
  if (await isAdminManagedReseller(id)) return NextResponse.json({ error: "سابقهٔ کاربران منتقل‌شده به ادمین باید حفظ شود" }, { status: 409 });

  // حذف ناامن ممنوع: کاربران tracked یا عملیات فعال یعنی کلاینت‌های ریموتِ متعلق به این نماینده زنده‌اند
  if (await (await import('@/lib/openvpn-ledger')).hasAccounts(id)) return NextResponse.json({ error: 'ابتدا حساب‌های OpenVPN را تعیین تکلیف کنید.' }, { status: 409 });
  const userCount = await db.resellerUser.count({ where: { resellerId: id } });
  const activeOps = await db.operationJournal.count({ where: { resellerId: id, status: { in: ["PENDING", "RUNNING", "PARTIAL", "NEEDS_REPAIR"] } } });
  if (userCount > 0 || activeOps > 0) {
    return NextResponse.json(
      { error: `این نماینده ${userCount} کاربر و ${activeOps} عملیات ناتمام دارد؛ از گزینهٔ انتقال کاربران به مدیریت ادمین استفاده کنید` },
      { status: 409 }
    );
  }

  const { billingKey } = await import('@/lib/usage-billing');
  await db.$transaction([
    db.setting.deleteMany({ where: { key: { in: [billingKey(id), 'creditDelivery:' + id, 'ov.grant:' + id] } } }),
    db.reseller.delete({ where: { id } }),
  ]);
  await logActivity({
    actorType: "ADMIN",
    actorName: admin.username,
    action: "حذف نماینده",
    detail: `نماینده ${current.username} حذف شد`,
  });
  return NextResponse.json({ ok: true });
  });
}
