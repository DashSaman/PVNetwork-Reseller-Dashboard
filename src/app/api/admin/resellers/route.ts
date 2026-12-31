import { adminGrants, writeGrant, GrantError, type GrantEdit } from '@/lib/openvpn-grants';
import { grantKey } from '@/lib/openvpn-client';
import { billingKey, parseMeter, billingPrefix } from '@/lib/usage-billing';
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/session";
import { hashPassword } from "@/lib/crypto";
import { logActivity } from "@/lib/logger";
import { validateUsername, type InboundRef } from "@/lib/reseller-helpers";
import { adminManagedResellers } from "@/lib/reseller-ownership";

export async function GET() {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: 401 });

  const transferred = await adminManagedResellers();
  const resellers = await db.reseller.findMany({
    where: { id: { notIn: [...transferred.keys()] } },
    orderBy: { createdAt: "desc" },
    include: {
      inbounds: true,
      users: { select: { id: true, trafficGB: true } },
    },
  });
  const { nodes, grants } = await adminGrants();
  const ov = await (await import('@/lib/openvpn-ledger')).ovTotals();
  const meters = new Map((await db.setting.findMany({ where: { key: { startsWith: billingPrefix } } }))
    .map(row => [row.key, parseMeter(row.value)]));
  return NextResponse.json({
    openvpnNodes: nodes,
    resellers: resellers.map((r) => ({
      id: r.id,
      username: r.username,
      name: r.name,
      active: r.active,
      allowIpLimit: r.allowIpLimit,
      openvpnNodes: grants.get(grantKey(r.id)) ?? [],
      multiLocation: r.multiLocation,
      trafficPoolGB: r.trafficPoolGB,
      usageBilling: meters.has(billingKey(r.id)),
      usageStopped: !!meters.get(billingKey(r.id))?.stopped,
      meteredGB: (meters.get(billingKey(r.id))?.bytes ?? 0) / 1073741824,
      allocatedGB: (ov.get(r.id)?.sold ?? 0) / 1073741824 + r.users.reduce((s, u) => s + (u.trafficGB || 0), 0),
      consumedGB: Number(r.consumedGB || 0),
      usersCount: r.users.length + (ov.get(r.id)?.count ?? 0),
      allowWhitelabel: r.allowWhitelabel,
      brandName: r.brandName,
      customDomain: r.customDomain,
      domainVerified: r.domainVerified,
      inbounds: r.inbounds.map((i) => ({
        panelId: i.panelId,
        inboundId: i.inboundId,
        inboundTag: i.inboundTag,
        protocol: i.protocol,
        port: i.port,
        remark: i.remark,
      })),
      createdAt: r.createdAt,
    })),
  });
}

export async function POST(req: NextRequest) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: 401 });

  try {
    const body = (await req.json()) as {
      username?: string;
      active?: boolean;
      openvpn?: GrantEdit;
      password?: string;
      name?: string;
      multiLocation?: boolean;
      trafficPoolGB?: number;
      usageBilling?: boolean;
      allowIpLimit?: boolean;
      allowWhitelabel?: boolean;
      inbounds?: InboundRef[]; // فرمت جدید: {panelId, inboundId}
      inboundIds?: number[]; // سازگاری با فرمت قدیمی (پنل اصلی)
    };

    // نام کاربری نماینده: حروف انگلیسی بزرگ/کوچک، عدد، - و _ (به درخواست کارفرما)
    const username = body.username?.trim() || "";
    const uname = validateUsername(username);
    if (!uname.ok) return NextResponse.json({ error: uname.msg }, { status: 400 });
    if (!body.password || body.password.length < 4) {
      return NextResponse.json({ error: "رمز عبور حداقل ۴ کاراکتر باشد" }, { status: 400 });
    }

    // تجمیع refs از فرمت جدید یا قدیمی
    const refs: InboundRef[] = (body.inbounds && body.inbounds.length > 0
      ? body.inbounds
      : (body.inboundIds || []).map((inboundId) => ({ panelId: "", inboundId }))
    )
      .map((r) => ({ panelId: r.panelId || "", inboundId: Number(r.inboundId) }))
      .filter((r) => Number.isFinite(r.inboundId));
    if (!refs.length && !body.openvpn?.selected?.length) {
      return NextResponse.json({ error: "حداقل یک اینباند یا نود OpenVPN انتخاب کنید." }, { status: 400 });
    }

    // بررسی تکراری بودن نام کاربری (بدون حساسیت به حروف بزرگ/کوچک)
    const allResellers = await db.reseller.findMany({ select: { username: true } });
    const duplicate = allResellers.some((r) => r.username.toLowerCase() === username.toLowerCase());
    if (duplicate) {
      return NextResponse.json({ error: "این نام کاربری قبلاً استفاده شده است" }, { status: 409 });
    }

    // متادیتای اینباندها از همه پنل‌ها (در صورت دسترس بودن)
    const { getAllPanelInboundsFresh } = await import("@/lib/panel-manager");
    const panelResult = refs.length ? await getAllPanelInboundsFresh() : null;
    const metaMap = new Map<string, { tag: string; protocol: string; port: number; remark: string }>();
    if (panelResult?.ok) {
      for (const p of panelResult.panels) {
        for (const i of p.inbounds) {
          metaMap.set(`${p.panelId}::${i.id}`, { tag: i.tag, protocol: i.protocol, port: i.port, remark: i.remark });
        }
      }
    }

    const trafficPoolGB = Math.max(0, Math.round(Number(body.trafficPoolGB) || 0));

    if (body.usageBilling !== undefined && typeof body.usageBilling !== 'boolean') {
      return NextResponse.json({ error: 'روش محاسبه معتبر نیست' }, { status: 400 });
    }
    const metered = trafficPoolGB > 0 && body.usageBilling !== false;
    if (metered && !Number.isSafeInteger(trafficPoolGB * 1073741824)) {
      return NextResponse.json({ error: 'حجم خریداری‌شده معتبر نیست.' }, { status: 400 });
    }
    const password = hashPassword(body.password);
    const reseller = await db.$transaction(async tx => {
      const reseller = await tx.reseller.create({
        data: {
          username,
          active: body.active ?? true,
          password,
          name: body.name?.trim() || null,
          multiLocation: !!body.multiLocation,
          trafficPoolGB,
          allowIpLimit: body.allowIpLimit ?? true,
          allowWhitelabel: body.allowWhitelabel ?? true,
          maxUsers: 0,
          maxTrafficGB: 0,
          maxExpiryDays: 0,
          maxIpLimit: 0,
          inbounds: {
            create: refs.map((r) => {
              const meta = metaMap.get(`${r.panelId}::${r.inboundId}`);
              return {
                panelId: r.panelId,
                inboundId: r.inboundId,
                inboundTag: meta?.tag || `inbound-${r.inboundId}`,
                protocol: meta?.protocol || "-",
                port: meta?.port || 0,
                remark: meta?.remark || null,
              };
            }),
          },
        },
      });
      if (body.openvpn !== undefined) await writeGrant(tx, reseller.id, body.openvpn);
      if (metered) {
        // This account has no existing subscriptions or historical usage.
        const value = JSON.stringify({ bytes: 0, sampledAt: Date.now(), stopped: false });
        await tx.setting.create({ data: { key: billingKey(reseller.id), value } });
      }
      return reseller;
    });

    await logActivity({
      actorType: "ADMIN",
      actorName: admin.username,
      action: "ایجاد نماینده",
      detail: `نماینده ${username} — پول: ${trafficPoolGB > 0 ? `${trafficPoolGB} گیگ` : "نامحدود"} — ${metered ? "مصرف واقعی" : "تخصیص"} — ${refs.length} اینباند — OpenVPN: ${body.openvpn?.selected.length ?? 0}`,
      resellerId: reseller.id,
    });
    return NextResponse.json({ ok: true, id: reseller.id });
  } catch (e) {
    if (e instanceof GrantError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("create reseller error:", e);
    return NextResponse.json({ error: "خطا در ایجاد نماینده" }, { status: 500 });
  }
}
