import { canSellOpenVPN } from '@/lib/openvpn-client';
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireReseller } from "@/lib/session";
import { getResellerWithAccess, parseInboundRefs } from "@/lib/reseller-helpers";
import { getQuotaState } from "@/lib/accounting-ops";
import { verifiedDelivery } from "@/lib/whitelabel-domain";
import { buildSubLinkFromPanel } from "@/lib/panel-manager";
import { operationInstallation } from "@/lib/operation-installation";
import { readAutoRenewal, renewalSettingKey } from "@/lib/renewal-plan";

/**
 * بوت‌استرپ اولین صفحهٔ نماینده («کاربران من») — فقط دادهٔ لوکال DB، بدون هیچ تماس با 3x-ui.
 * مصرف زنده و وضعیت پنل از /api/reseller/live-users جداگانه می‌آید (async بعد از رندر اولیه).
 */
export async function GET() {
  const session = await requireReseller();
  if (!session) return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: 401 });

  const reseller = await getResellerWithAccess(session.uid);
  if (!reseller) return NextResponse.json({ error: "حساب شما فعال نیست" }, { status: 403 });

  const [panels, trackedUsers, quota] = await Promise.all([
    db.panelConfig.findMany({ orderBy: [{ sortOrder: "asc" }, { updatedAt: "asc" }], select: { id: true, subBase: true, subPath: true } }),
    db.resellerUser.findMany({ where: { resellerId: reseller.id } }),
    getQuotaState(reseller.id, reseller),
  ]);
  const primaryPanelId = panels[0]?.id || "";
  const subscriptionPanels = new Map(panels.map(panel => [panel.id, panel]));
  const installation = trackedUsers.length ? operationInstallation() : null;
  const renewalSettings = installation ? await db.setting.findMany({
    where: { key: { in: trackedUsers.map(user => renewalSettingKey(user.id)) } },
    select: { key: true, value: true },
  }) : [];
  const enabledRenewals = new Set(renewalSettings
    .filter(setting => readAutoRenewal(setting.value, installation))
    .map(setting => setting.key));

  // ساخت ردیف‌ها از دادهٔ DB — locations از refs خود هر کاربر (نه همهٔ اینباندهای نماینده)
  const rows: {
    email: string; name: string | null; inboundTags: string[]; inboundRefs: { panelId: string; inboundId: number }[]; protocol: string;
    totalGB: number; usedGB: number | null; expiryTime: number | null; enable: boolean | null;
    subId: string | null; subLink: string | null; trafficGB: number; createdAt: Date;
    autoRenewalEnabled: boolean;
  }[] = [];
  for (const tracked of trackedUsers) {
    const subPanelId = tracked.panelId || primaryPanelId;
    const subLink = buildSubLinkFromPanel(tracked.subId || "", reseller, subscriptionPanels.get(subPanelId));

    rows.push({
      email: tracked.email,
      name: tracked.name,
      inboundTags: [], // Only the separate verified live catalog supplies visible labels.
      inboundRefs: parseInboundRefs(tracked.inboundIds, tracked.panelId || primaryPanelId),
      protocol: "-",
      totalGB: tracked.trafficGB || 0,
      usedGB: null,
      expiryTime: null,
      enable: null,
      autoRenewalEnabled: enabledRenewals.has(renewalSettingKey(tracked.id)),
      subId: tracked.subId || null,
      subLink,
      trafficGB: tracked.trafficGB,
      createdAt: tracked.createdAt,
    });
  }
  rows.sort((a, b) => (b.createdAt?.getTime() || 0) - (a.createdAt?.getTime() || 0));

  const res = NextResponse.json({
    users: rows,
    inbounds: [],
    // bootstrap هیچ بررسی زنده انجام نمی‌دهد — خطای اتصال نمی‌گوید؛ وضعیت زنده live-users تعیین می‌کند
    panelError: "",
    liveStatus: "loading",
    permissions: {
      openvpn: await canSellOpenVPN(reseller.id),
      v2ray: reseller.inbounds.length > 0,
      multiLocation: reseller.multiLocation,
      allowIpLimit: reseller.allowIpLimit,
      trafficPoolGB: reseller.trafficPoolGB,
      allocatedGB: quota.allocated,
      consumedGB: quota.consumed,
      reservedGB: quota.reserved,
      forfeitedGB: quota.forfeited,
      remainingGB: quota.remaining,
      usageBilling: !!quota.usageBilling, usageBlocked: !!quota.usageBlocked, usagePending: !!quota.usagePending,
    },
    brand: {
      allowWhitelabel: reseller.allowWhitelabel,
      brandName: reseller.brandName,
      customDomain: reseller.customDomain,
      domainVerified: reseller.allowWhitelabel && (reseller.verifyToken?.startsWith('pvnet-v2-')
        ? !!verifiedDelivery(reseller, panels[0]) : reseller.domainVerified),
    },
  });
  res.headers.set("Cache-Control", "private, no-store, max-age=0");
  return res;
}
