import { scopeBridgeBundles } from './bridge-snapshot';
import { db } from "@/lib/db";
import { getAllPanelInboundsFresh, getPanelById, buildSubLink } from "./panel-manager";
import type { BuiltLink } from "./links";
import { resellerSupportContact } from './support-contact';
import { readNativeSubscription } from './native-subscription';

/**
 * پورتال عمومی کاربر (/s/<subId>) — داده‌ها بر اساس subId از همه پنل‌ها
 * شامل برند نماینده مالک، مصرف، انقضا و لینک‌های اتصال
 */

export type PortalLink = BuiltLink & { remark: string };

export type PortalData = {
  found: boolean;
  unavailable?: boolean;
  subId: string;
  subLink: string | null;
  email?: string;
  brandName: string;
  supportUrl?: string;
  totalGB: number; // گیگ — ۰ = نامحدود
  usedGB: number;
  expiryTime: number; // ۰ = نامحدود
  enable: boolean;
  daysLeft?: number;
  usagePct?: number;
  links: PortalLink[];
  locations: string[];
};

export async function getPortalData(subIdRaw: string, _requestHost: string): Promise<PortalData> {
  const subId = (subIdRaw || "").trim().replace(/[^a-zA-Z0-9_-]/g, "");
  const empty: PortalData = { found: false, subId, subLink: null, brandName: "PvNetWork", totalGB: 0, usedGB: 0, expiryTime: 0, enable: false, links: [], locations: [] };
  if (!subId || subId.length < 8) return empty;

  const tracked = await db.resellerUser.findFirst({ where: { subId } });
  const reseller = tracked ? await db.reseller.findUnique({ where: { id: tracked.resellerId } }) : null;

  const panelResult = await getAllPanelInboundsFresh().catch(() => null);
  if (!panelResult?.ok) return { ...empty, unavailable: true };
  let panels = panelResult.panels;
  if (tracked) {
    const { getRequiredUserPanelIds } = await import("./accounting-ops");
    const required = await getRequiredUserPanelIds(tracked);
    if (!required.ok || required.panelIds.some(id => !panelResult.panels.some(p => p.panelId === id))) return { ...empty, unavailable: true };
    panels = scopeBridgeBundles(panels, new Map([[tracked.email, { subId, panelIds: new Set(required.panelIds) }]]));
    if (required.panelIds.some(id => !panels.some(panel => panel.panelId === id &&
      panel.inbounds.some(inbound => inbound.clients.length > 0)))) return { ...empty, unavailable: true };
  }

  // ---- گذر ۱: پیدا کردن ایمیل کاربر از روی subId ----
  let email = "";
  for (const bundle of panels) {
    for (const inb of bundle.inbounds) {
      const client = inb.clients.find((c) => c.subId === subId);
      if (client?.email) {
        email = client.email;
        break;
      }
    }
    if (email) break;
  }
  // fallback: از روی رکورد دیتابیس پنل
  if (!email && tracked) email = tracked.email;
  if (!email) return empty;

  // ---- گذر ۲: جمع‌آوری آمار و ساخت لینک‌ها ----
  let total = 0;
  let expiryTime = 0;
  let enable = true;
  const links: PortalLink[] = [];
  const locations: string[] = [];
  const seenInbound = new Set<string>();
  let nativePanelId = '';

  for (const bundle of panels) {
    const panel = await getPanelById(bundle.panelId);
    const hasOwnedClient = bundle.inbounds.some(i => i.clients.some(c => c.email === email && c.subId === subId));
    if (hasOwnedClient) {
      if (!nativePanelId || bundle.panelId === tracked?.panelId) nativePanelId = bundle.panelId;
      if (!panel) return { ...empty, unavailable: true };
      try { links.push(...await readNativeSubscription(panel, subId)); }
      catch { return { ...empty, unavailable: true }; }
    }

    for (const inb of bundle.inbounds) {
      const key = `${bundle.panelId}::${inb.id}`;
      if (seenInbound.has(key)) continue;
      const client = inb.clients.find((c) => c.email === email && c.subId === subId);
      if (!client) continue;
      seenInbound.add(key);

      total = Math.max(total, client?.totalGB || 0);
      expiryTime = Math.max(expiryTime, client?.expiryTime || 0);
      enable = enable && client.enable === true;
      locations.push(inb.remark || inb.tag);

    }
  }

  // ترافیک از تک‌منبع کانونی (برندهٔ هر پنل، جمع بین پنل‌ها) — متادیتا (سهمیه/انقضا/لینک‌ها) از حلقه
  const { canonicalUserUsage } = await import("./reseller-helpers");
  const canon = canonicalUserUsage(panels.filter(b => b.inbounds.some(i => i.clients.some(c => c.email === email && c.subId === subId))), email);
  // Compare exact bytes, never the rounded number shown in the usage bar.
  enable = seenInbound.size > 0 && enable && (expiryTime <= 0 || expiryTime > Date.now()) &&
    (total <= 0 || canon.usedBytes < total);
  const usedGB = Math.round((canon.usedBytes / 1073741824) * 100) / 100;
  const totalGB = Math.round((total / 1073741824) * 100) / 100;
  const daysLeft = expiryTime > 0 ? Math.ceil((expiryTime - Date.now()) / 86400000) : undefined;
  const usagePct = totalGB > 0 ? Math.min(100, Math.round((usedGB / totalGB) * 100)) : undefined;

  return {
    found: true,
    subId,
    subLink: nativePanelId ? await buildSubLink(subId, reseller?.verifyToken?.startsWith('pvnet-v2-') ? reseller : null, nativePanelId) : null,
    email,
    brandName: reseller?.brandName || reseller?.name || "PvNetWork",
    supportUrl: reseller?.active ? (await resellerSupportContact(reseller.id)).url : undefined,
    totalGB,
    usedGB,
    expiryTime,
    enable,
    daysLeft: daysLeft !== undefined ? Math.max(0, daysLeft) : undefined,
    usagePct,
    links,
    locations,
  };
}
