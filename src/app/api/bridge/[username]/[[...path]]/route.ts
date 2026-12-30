import { NextRequest, NextResponse } from "next/server";
import { verifiedDelivery } from "@/lib/whitelabel-domain";
import { publicStreamSettings } from "@/lib/public-stream";
import { db } from "@/lib/db";
import { verifyPasswordAsync, randomUuid } from "@/lib/crypto";
import { BRIDGE_COOKIE, bridgeCookiePath, issueBridgeToken, getBridgeReseller, parseBody, xui } from "@/lib/bridge";
import { isBlocked, recordFailure, clearFailures, clientIp, LIMITS } from "@/lib/rate-limit";
import { getAllPanelInbounds, getAllPanelInboundsFresh, getOnlineAcrossPanels, getPanelConnection, getPrimaryPanel } from "@/lib/panel-manager";
import {
  getAllocatedGB,
  getConsumedGB,
  validatePoolAllocation,
  withResellerLock,
  parseInboundRefs,
  refKey,
  gbToBytes,
  canonicalUsageByEmail,
  type InboundRef,
  type ResellerWithInbounds,
} from "@/lib/reseller-helpers";
import { deleteUserByJournal, resetUserByJournal, readUserForEdit, updateUserByJournal, getQuotaState, pendingUpdateQuota, confirmAcknowledgedDeletion } from "@/lib/accounting-ops";
import { createResellerUserCore, createResellerUserFromSavedPlan } from "@/lib/user-create";
import { listResellerPlans } from "@/lib/reseller-plans";
import { getSelectableInboundCatalog } from '@/lib/inbound-catalog';
import { attachBridgeClient, readBridgeClient } from '@/lib/bridge-client';
import { updateClient, resetClientTraffic, deleteClient, type PanelAuth, type PanelClient } from "@/lib/panel";
import { scopeBridgeBundles } from '@/lib/bridge-snapshot';
import { retainDetachedAccounting } from '@/lib/retained-accounting';
import { membershipStateKey, readMembershipState } from '@/lib/membership-state';
import { logActivity } from "@/lib/logger";
import { BYTES_PER_GIB as GB, quotaGBFromNativeBytes } from "@/lib/traffic-quota";

/**
 * پل 3x-ui برای ربات میرزا — مسیرها:
 *   POST /api/bridge/{username}/login
 *   GET  /api/bridge/{username}/panel/api/inbounds/list
 *   GET  /api/bridge/{username}/panel/api/clients/list
 *   POST /api/bridge/{username}/panel/api/clients/add            (فرمت یکپارچه: {client, inboundIds})
 *   POST /api/bridge/{username}/panel/api/clients/update/{email}
 *   POST /api/bridge/{username}/panel/api/clients/del/{email}
 *   POST /api/bridge/{username}/panel/api/clients/resetTraffic/{email}
 *   POST /api/bridge/{username}/panel/api/clients/onlines
 */

type Ctx = { params: Promise<{ username: string; path?: string[] }> };

export async function POST(req: NextRequest, ctx: Ctx) {
  const { username, path } = await ctx.params;
  const parts = (path || []).join("/");

  // ---------- لاگین (فرم urlencoded یا JSON) ----------
  if (parts === "login") {
    return bridgeLogin(req, username);
  }

  // ---------- بقیه مسیرها نیازمند نشست ----------
  const auth = await getBridgeReseller(req, username);
  if (!auth.ok) return xui(false, auth.error);

  const emailFromPath = decodeURIComponent(parts.split("/").pop() || "");

  if (parts === 'panel/api/pvnetwork/plans/create') return createFromSavedPlan(req, auth.reseller);
  if (parts === "panel/api/clients/add") return bridgeAddClient(req, auth.reseller);
  if (parts === "panel/api/clients/onlines") return bridgeOnlines(auth.reseller);
  if (parts.startsWith("panel/api/clients/update/")) return bridgeUpdateClient(req, auth.reseller, emailFromPath);
  if (parts.startsWith("panel/api/clients/del/")) return bridgeDeleteClient(auth.reseller, emailFromPath);
  if (parts.startsWith("panel/api/clients/resetTraffic/")) return bridgeResetTraffic(auth.reseller, emailFromPath);
  const attach = parts.match(/^panel\/api\/clients\/([^/]+)\/attach$/);
  if (attach) {
    let body: { inboundIds?: unknown };
    try { body = await req.json(); } catch { return xui(false, 'بدنه JSON نامعتبر است'); }
    const result = await attachBridgeClient(auth.reseller, decodeURIComponent(attach[1]), body.inboundIds);
    return result.ok ? xui(true, '', result.pending ? { nodePending: true } : undefined) : xui(false, result.error);
  }

  // ---------- سازگاری با ربات میرزا (x-ui_single) ----------
  if (parts === "panel/api/inbounds/addClient") return bridgeMirzaAddClient(req, auth.reseller);
  if (parts.startsWith("panel/api/inbounds/updateClient/")) {
    return bridgeUpdateClient(req, auth.reseller, decodeURIComponent(parts.slice("panel/api/inbounds/updateClient/".length)));
  }
  const mirzaReset = parts.match(/^panel\/api\/inbounds\/(\d+)\/resetClientTraffic\/(.+)$/);
  if (mirzaReset) return bridgeResetTraffic(auth.reseller, decodeURIComponent(mirzaReset[2]));
  const mirzaDel = parts.match(/^panel\/api\/inbounds\/(\d+)\/delClientByEmail\/(.+)$/);
  if (mirzaDel) return bridgeDeleteClient(auth.reseller, decodeURIComponent(mirzaDel[2]));

  // ---------- سازگاری با API قدیمی 3x-ui v2 (برخی ربات‌ها) ----------
  if (parts === "panel/api/inbounds/list") return bridgeInboundList(auth.reseller);
  const legacyAdd = parts.match(/^panel\/api\/inbounds\/(\d+)\/addClient$/);
  if (legacyAdd) return bridgeLegacyAddClient(req, auth.reseller);
  const legacyReset = parts.match(/^panel\/api\/inbounds\/(\d+)\/clientResetTraffic\/(.+)$/);
  if (legacyReset) return bridgeResetTraffic(auth.reseller, decodeURIComponent(legacyReset[2]));

  return xui(false, "مسیر پشتیبانی نمی‌شود");
}

export async function GET(req: NextRequest, ctx: Ctx) {
  const { username, path } = await ctx.params;
  const parts = (path || []).join("/");

  const auth = await getBridgeReseller(req, username);
  if (!auth.ok) return xui(false, auth.error);

  if (parts === "panel/api/inbounds/list") return bridgeInboundList(auth.reseller);
  if (parts === 'panel/api/pvnetwork/plans') {
    const plans = await listResellerPlans(auth.reseller.id);
    return xui(true, '', plans.map(({ id, name, trafficGB, days, expiryMode }) => ({ id, name, trafficGB, days, expiryMode })));
  }
  if (parts === "panel/api/clients/list") return bridgeClientList(auth.reseller);
  if (parts.startsWith('panel/api/clients/get/')) {
    const result = await readBridgeClient(auth.reseller, decodeURIComponent(parts.slice('panel/api/clients/get/'.length)));
    return result.ok ? xui(true, '', { client: result.client, inboundIds: result.inboundIds, usedTraffic: result.usedTraffic }) : xui(false, result.error);
  }
  if (parts.startsWith('panel/api/clients/traffic/')) {
    const result = await readBridgeClient(auth.reseller, decodeURIComponent(parts.slice('panel/api/clients/traffic/'.length)), true);
    return result.ok ? xui(true, '', result.traffic) : xui(false, result.error);
  }
  if (parts.startsWith("panel/api/inbounds/getClientTraffics/")) {
    return bridgeGetClientTraffics(auth.reseller, decodeURIComponent(parts.slice("panel/api/inbounds/getClientTraffics/".length)));
  }
  if (parts === "panel/api/server/status" || parts === "panel/api/server/getStatus") return bridgeServerStatus();
  if (parts === "panel/setting" || parts === "panel/api/setting") return bridgeSetting(auth.reseller);

  return xui(false, "مسیر پشتیبانی نمی‌شود");
}

async function createFromSavedPlan(req: NextRequest, reseller: ResellerWithInbounds) {
  const body = await req.json().catch(() => null);
  const email = typeof body?.email === 'string' ? body.email.trim() : '';
  if (!/^[a-z0-9._-]{3,32}$/i.test(email) || typeof body?.requestId !== 'string' || !/^[a-z0-9-]{12,64}$/i.test(body.requestId)
    || typeof body?.planId !== 'string' || !/^[a-f0-9-]{36}$/.test(body.planId)) {
    return xui(false, 'شناسهٔ کاربر یا درخواست نامعتبر است');
  }
  const result = await createResellerUserFromSavedPlan(reseller.id, { planId: body.planId, email, requestId: body.requestId });
  return result.ok ? xui(true, '', {
    email: result.email, subId: result.subId, subLink: result.subLink,
    trafficGB: result.trafficGB, nodePending: !!result.pending,
  }) : xui(false, result.error);
}

// ============================================================ login
async function bridgeLogin(req: NextRequest, username: string) {
  const body = await parseBody(req);
  const user = (body.username || username || "").trim();
  const password = body.password || "";
  if (!user || !password) return xui(false, "نام کاربری و رمز عبور الزامی است");

  // ضد بشکن — مشابه ورود داشبورد
  const ip = clientIp(req);
  const unameKey = `bridge:u:${user.toLowerCase()}`;
  if (isBlocked(unameKey).blocked) {
    return xui(false, "تلاش‌های ناموفق زیاد بود — بعداً تلاش کنید");
  }

  const row = await db.reseller.findUnique({ where: { username: user } });
  const match = row?.active && !await (await import("@/lib/reseller-ownership")).isAdminManagedReseller(row.id)
    ? await verifyPasswordAsync(password, row.password) : false;
  if (isBlocked(unameKey).blocked) return xui(false, "تلاش‌های ناموفق زیاد بود — بعداً تلاش کنید");
  if (match === null) return xui(false, "ورود موقتاً شلوغ است. کمی بعد تلاش کنید.");
  if (!row || !match) {
    recordFailure(unameKey, LIMITS.MAX_PER_USERNAME);
    void logActivity({ actorType: "RESELLER", actorName: user, action: "ورود ناموفق ربات به پل 3x-ui" });
    return xui(false, "نام کاربری یا رمز عبور اشتباه است");
  }
  if (!row.mirzaEnabled) {
    return xui(false, "اتصال ربات برای این حساب فعال نشده است — از تنظیمات حساب داشبورد فعال کنید");
  }
  clearFailures(unameKey);

  const token = issueBridgeToken(row);
  const res = NextResponse.json({ success: true, msg: "login ok", obj: { token } }, { headers: { 'Cache-Control': 'private, no-store, max-age=0' } });
  res.cookies.set(BRIDGE_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: bridgeCookiePath(row.username),
    maxAge: 60 * 60 * 24,
  });
  await logActivity({
    actorType: "RESELLER",
    actorName: row.username,
    action: "ورود موفق ربات به پل 3x-ui",
    resellerId: row.id,
  });
  return res;
}

// ============================================================ اینباندها — فقط دسترسی‌های خود نماینده
/** کلیدهای مجاز نماینده — panelId خالی (داده‌های قدیمی) به پنل اصلی ترجمه می‌شود */
async function allowedRefsResolved(reseller: ResellerWithInbounds): Promise<Set<string>> {
  const { getPrimaryPanel } = await import("@/lib/panel-manager");
  const primaryPanelId = (await getPrimaryPanel())?.id || "";
  return new Set(
    reseller.inbounds.map((i) => refKey({ panelId: i.panelId || primaryPanelId, inboundId: i.inboundId }))
  );
}

async function bridgeInboundList(reseller: ResellerWithInbounds) {
  const panelResult = await getSelectableInboundCatalog(true);

  const allowed = await allowedRefsResolved(reseller);
  if (!panelResult.panels.length || panelResult.failedPanelIds.some(id => [...allowed].some(ref => ref.startsWith(id + '::')))) {
    return xui(false, 'بررسی لوکیشن‌های مجاز موقتاً ناموفق بود؛ دوباره تلاش کنید');
  }
  const grantCounts = new Map<number, number>();
  for (const ref of allowed) {
    const id = Number(ref.split('::').at(-1));
    grantCounts.set(id, (grantCounts.get(id) ?? 0) + 1);
  }
  const tracked = await db.resellerUser.findMany({ where: { resellerId: reseller.id } });
  const primary = (await getPrimaryPanel())?.id || '';
  const identities = new Map(tracked.map(user => [user.email, {
    subId: user.subId, panelIds: new Set(parseInboundRefs(user.inboundIds, user.panelId || primary).map(ref => ref.panelId)),
  }]));

  const obj: unknown[] = [];
  for (const bundle of scopeBridgeBundles(panelResult.panels, identities)) {
    for (const inb of bundle.inbounds) {
      const key = refKey({ panelId: bundle.panelId, inboundId: inb.id });
      if (grantCounts.get(inb.id) !== 1 || !allowed.has(key) || !panelResult.available.has(key) && !panelResult.syncing.has(key)) continue;
      obj.push({
        id: inb.id,
        nodePending: panelResult.syncing.has(key),
        port: inb.port,
        protocol: inb.protocol,
        tag: inb.remark || inb.tag,
        remark: inb.remark || inb.tag,
        up: inb.up,
        down: inb.down,
        total: inb.total,
        settings: JSON.stringify({ clients: inb.clients }),
        streamSettings: JSON.stringify(publicStreamSettings(inb.stream)),
        clientStats: inb.clientStats,
      });
    }
  }
  return xui(true, [...grantCounts.values()].some(n => n > 1) ? 'شناسه‌های مشترک چند پنل تا رفع ابهام در فهرست قرار نگرفتند' : "", obj);
}

// ============================================================ کلاینت‌ها
async function bridgeClientList(reseller: ResellerWithInbounds) {
  const [panelResult, tracked, primaryPanel] = await Promise.all([
    getAllPanelInbounds(), db.resellerUser.findMany({ where: { resellerId: reseller.id } }), getPrimaryPanel(),
  ]);
  if (!panelResult.ok || panelResult.stale) return xui(false, 'اطلاعات زندهٔ حساب‌ها در دسترس نیست');
  const primary = primaryPanel?.id || '';
  const identities = new Map(tracked.map(user => [user.email, {
    subId: user.subId, panelIds: new Set(parseInboundRefs(user.inboundIds, user.panelId || primary).map(ref => ref.panelId)),
  }]));
  const bundles = scopeBridgeBundles(panelResult.panels, identities);
  const usage = canonicalUsageByEmail(bundles);
  const rows = new Map(tracked.map(user => [user.email, user]));
  const profiles = new Map<string, PanelClient>();
  const verifiedPanels = new Map<string, Set<string>>();
  for (const bundle of bundles) for (const inbound of bundle.inbounds) {
    const stats = new Set(inbound.clientStats.map(stat => stat.email));
    for (const client of inbound.clients) {
      if (!stats.has(client.email)) continue;
      if (!profiles.has(client.email) || bundle.panelId === (rows.get(client.email)?.panelId || primary)) profiles.set(client.email, client);
      const observed = verifiedPanels.get(client.email) || new Set<string>();
      observed.add(bundle.panelId);
      verifiedPanels.set(client.email, observed);
    }
  }
  // Only deliberately detached accounts need native per-account verification.
  // Read their membership markers together and reuse the same inventory.
  const retained = new Set((await db.setting.findMany({
    where: { key: { in: tracked.map(user => membershipStateKey(user.id)) } }, select: { key: true },
  })).map(setting => setting.key));
  const retainedProfiles = new Map<string, { client: PanelClient; up: number; down: number }>();
  for (const user of tracked) {
    if (!retained.has(membershipStateKey(user.id))) continue;
    try {
      const result = await readBridgeClient(reseller, user.email, false, false, panelResult);
      if (result.ok) retainedProfiles.set(user.email, { client: result.client, up: result.traffic.up, down: result.traffic.down });
    } catch { /* Do not report unverified retained counters. */ }
  }
  const obj = tracked.flatMap(t => {
    const historical = retainedProfiles.get(t.email);
    if (retained.has(membershipStateKey(t.id)) && !historical) return [];
    const record = historical?.client ?? profiles.get(t.email);
    const used = historical ? { upBytes: historical.up, downBytes: historical.down } : usage.get(t.email);
    const required = identities.get(t.email)!.panelIds;
    if (!record || !used || !historical && (!required.size || ![...required].every(id => verifiedPanels.get(t.email)?.has(id)))) return [];
    return [{
      email: t.email,
      subId: t.subId || "",
      id: record.id || record.password || "",
      password: record.password || "",
      flow: record.flow || "",
      limitIp: record.limitIp ?? 0,
      totalGB: t.trafficGB > 0 ? gbToBytes(t.trafficGB) : 0,
      expiryTime: record.expiryTime ?? 0,
      enable: record.enable ?? true,
      up: used.upBytes,
      down: used.downBytes,
    }];
  });
  if (obj.length !== tracked.length) return xui(false, 'فهرست کامل حساب‌ها فعلاً قابل تأیید نیست؛ دوباره تلاش کنید');
  return xui(true, "", obj);
}

/** ساخت یک کلاینت از طریق پل — مشترک بین فرمت جدید (یکی + inboundIds) و قدیمی (per-inbound) */
async function createOneViaBridge(
  reseller: ResellerWithInbounds,
  client: Record<string, unknown>,
  ids: number[]
): Promise<Response> {
  const allowed = await allowedRefsResolved(reseller);
  const refs: InboundRef[] = [];
  for (const id of new Set(ids)) {
    if (!Number.isSafeInteger(id) || id <= 0) return xui(false, 'شناسه لوکیشن معتبر نیست');
    const matches = [...allowed].filter(ref => ref.endsWith('::' + id));
    if (matches.length !== 1) return xui(false, 'شناسه لوکیشن مجاز نیست یا بین پنل‌ها مبهم است');
    refs.push({ panelId: matches[0].slice(0, matches[0].lastIndexOf('::')), inboundId: id });
  }
  // The core validates the current grants and obtains a fresh native snapshot
  // before reserving quota. Do not fetch a duplicate full inventory here.

  // پارامترهای کلاینت — totalGB به بایت، expiryTime به میلی‌ثانیه (قرارداد 3x-ui)
  const rawEmail = String(client.email || "").trim();
  if (!/^[a-zA-Z0-9._-]{3,32}$/.test(rawEmail)) return xui(false, 'نام کاربر باید ۳ تا ۳۲ حرف انگلیسی، عدد، نقطه، خط تیره یا آندرلاین باشد');
  const displayName = rawEmail.replace(/[^a-zA-Z0-9_-]/g, '-').replace(/^-+|-+$/g, '');
  const name = displayName.length >= 2 ? displayName : 'bot-user';
  const trafficGB = quotaGBFromNativeBytes(Number(client.totalGB ?? 0));
  if (trafficGB === null) return xui(false, 'حجم سرویس باید بر حسب مگابایت کامل باشد');
  const expiryTime = Number(client.expiryTime ?? 0);
  const ipLimit = Number(client.limitIp ?? 0);
  const subIdRaw = String(client.subId ?? "").trim();

  const r = await createResellerUserCore(reseller, {
    name,
    trafficGB,
    expiryTime,
    ipLimit,
    refs,
    exactEmail: rawEmail,
    exactUuid: typeof client.id === "string" ? client.id.trim() : "",
    subId: subIdRaw,
  });
  if (!r.ok) return xui(false, r.error);
  // The funded account already exists. A false/400 response would make Mirza
  // refund a paid order and invite another creation while retaining this one.
  if (r.pending) return xui(true, 'حساب ثبت شده؛ همگام‌سازی لوکیشن‌ها خودکار پیگیری می‌شود', { nodePending: true, email: r.email, subId: r.subId, subLink: r.subLink, trafficGB });

  void (async () => {
    try {
      const { notifyUserCreated } = await import("@/lib/telegram");
      await notifyUserCreated({ ...reseller, brandName: reseller.brandName }, [{ email: r.email, subLink: r.subLink, trafficGB }], "single");
    } catch {
      /* بی‌صدا */
    }
  })();

  return xui(true, "", { email: r.email, subId: r.subId, subLink: r.subLink, trafficGB });
}

async function bridgeAddClient(req: NextRequest, reseller: ResellerWithInbounds) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return xui(false, "بدنه JSON نامعتبر است");
  }

  // فرمت یکپارچه 3x-ui: {client, inboundIds} — یا ساده: {inboundId, client}
  let client = (body.client || null) as Record<string, unknown> | null;
  let inboundIdsRaw: unknown = body.inboundIds;
  if (!client && typeof body.email === "string") {
    client = body;
    inboundIdsRaw = body.inboundIds ?? body.inboundId;
  }
  if (!client || typeof client !== "object") {
    return xui(false, "کلاینت در بدنه یافت نشد");
  }
  const ids = (Array.isArray(inboundIdsRaw) ? inboundIdsRaw : [inboundIdsRaw])
    .map((x) => Number(x))
    .filter((x) => Number.isFinite(x));
  if (ids.length === 0) return xui(false, "هیچ اینباندی مشخص نشده است");
  return createOneViaBridge(reseller, client, ids);
}

/** فرمت قدیمی: POST /panel/api/inbounds/{id}/addClient با {id, settings: "JSON"} */
async function bridgeLegacyAddClient(req: NextRequest, reseller: ResellerWithInbounds) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return xui(false, "بدنه JSON نامعتبر است");
  }
  let clients: unknown;
  try {
    const settings = typeof body.settings === "string" ? JSON.parse(body.settings) : body.settings;
    clients = (settings as { clients?: unknown })?.clients;
  } catch {
    return xui(false, "settings نامعتبر است");
  }
  if (!Array.isArray(clients) || clients.length === 0) return xui(false, "کلاینت در settings یافت نشد");

  const inboundId = Number(body.id);
  if (clients.length !== 1) return xui(false, 'برای حفظ نتیجهٔ هر سفارش، هر درخواست باید یک کاربر داشته باشد');
  const r = await createOneViaBridge(reseller, clients[0] as Record<string, unknown>, [inboundId]);
  const j = await r.json() as { success: boolean; msg?: string; obj?: unknown };
  return xui(j.success, j.msg || '', j.success ? [j.obj] : undefined);
}

// ============================================================ ربات میرزا (x-ui_single)
/** GET /panel/api/inbounds/getClientTraffics/{email} — وضعیت کاربر؛ obj شامل inboundId/uuid/آمار */
async function bridgeGetClientTraffics(reseller: ResellerWithInbounds, email: string) {
  const result = await readBridgeClient(reseller, email);
  if (!result.ok) return xui(false, result.error, null);
  const { client, traffic, inboundIds } = result;
  return xui(true, '', {
    ...client, uuid: client.id, total: traffic.total, up: traffic.up, down: traffic.down,
    inboundId: inboundIds[0] ?? 0,
  });
}

/** POST /panel/api/inbounds/addClient — بدنه میرزا: {id: inboundId, settings: "JSON{clients:[...]}", decryption, fallbacks} */
async function bridgeMirzaAddClient(req: NextRequest, reseller: ResellerWithInbounds) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return xui(false, "بدنه JSON نامعتبر است");
  }
  const inboundId = Number(body.id);
  if (!Number.isFinite(inboundId)) return xui(false, "شناسه اینباند نامعتبر است");

  let clients: unknown;
  try {
    const settings = typeof body.settings === "string" ? JSON.parse(body.settings) : body.settings;
    clients = (settings as { clients?: unknown })?.clients;
  } catch {
    return xui(false, "settings نامعتبر است");
  }
  if (!Array.isArray(clients) || clients.length === 0) return xui(false, "کلاینت در settings یافت نشد");

  // Mirza x-ui_single sends one customer per purchase. A legacy batch cannot
  // express partial success without risking a false refund after an earlier add.
  if (clients.length !== 1) return xui(false, 'برای حفظ نتیجهٔ هر سفارش، هر درخواست باید یک کاربر داشته باشد');
  return createOneViaBridge(reseller, clients[0] as Record<string, unknown>, [inboundId]);
}

/** وضعیت سرور پنل اصلی — فقط برای نمایش وضعیت اتصال در ربات */
async function bridgeServerStatus() {
  const { getPrimaryPanel, getPanelConnection } = await import("@/lib/panel-manager");
  const { getServerStatus } = await import("@/lib/panel");
  const primary = await getPrimaryPanel();
  if (!primary) return xui(false, "پنلی متصل نیست");
  const conn = await getPanelConnection(primary.id);
  if (!conn.ok) return xui(false, conn.msg);
  const st = await getServerStatus(conn.conn as PanelAuth);
  if (!st.ok || !st.data) return xui(false, st.msg || "وضعیت سرور دریافت نشد");
  return xui(true, "", {
    cpu: st.data.cpu,
    cpuColor: "",
    mem: { current: st.data.memUsed, total: st.data.memTotal },
    disk: {},
    xray: { state: st.data.xrayRunning ? "running" : "stopped", running: st.data.xrayRunning, error: "" },
    uptime: st.data.uptime,
    netIO: { up: st.data.up, down: st.data.down },
    tcpCount: st.data.tcpCount,
  });
}

/** تنظیمات سابسکریپشن پنل — برای ساخت لینک ساب توسط ربات */
async function bridgeSetting(reseller: ResellerWithInbounds) {
  const { getPrimaryPanel } = await import("@/lib/panel-manager");
  const panel = await getPrimaryPanel();
  if (!panel?.subBase) return xui(true, "", { subEnable: false });
  const delivery = verifiedDelivery(reseller, panel);
  if (delivery) {
    const url = new URL(delivery.base);
    return xui(true, "", {
      subEnable: true, subPort: Number(url.port) || 443, subDomain: url.hostname, subTLS: true,
      subPath: delivery.prefix + '/', subURI: delivery.base, subJsonURI: "",
    });
  }
  let port = "";
  let host = "";
  try {
    const u = new URL(panel.subBase.trim());
    host = u.hostname;
    port = u.port || "443";
  } catch {
    host = panel.subBase.trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  }
  const subPath = (panel.subPath || "sub").replace(/^\/+|\/+$/g, "");
  return xui(true, "", {
    subEnable: true,
    subPort: Number(port) || 443,
    subPath: `/${subPath}/`,
    subDomain: host,
    subURI: panel.subBase.trim(),
    subJsonURI: "",
    subTLS: panel.subBase.trim().startsWith("https"),
  });
}

async function bridgeUpdateClient(req: NextRequest, reseller: ResellerWithInbounds, email: string) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return xui(false, "بدنه JSON نامعتبر است");
  }

  // بدنه میرزا: {id (اینباند یا uuid جدید), settings: "JSON{clients:[{id (uuid جدید), email, totalGB, expiryTime, enable, subId}]}"}
  let payload = body;
  if (body.settings !== undefined) {
    try {
      const settings = typeof body.settings === "string" ? JSON.parse(body.settings) : body.settings;
      const clients = (settings as { clients?: unknown })?.clients;
      if (!Array.isArray(clients) || clients.length === 0) return xui(false, "کلاینت در settings یافت نشد");
      payload = clients[0] as Record<string, unknown>;
      const settingsEmail = String((payload as Record<string, unknown>).email || "").trim();
      if (settingsEmail) email = settingsEmail;
    } catch {
      return xui(false, "settings نامعتبر است");
    }
  }

  const { tracked, editVersion } = await readUserForEdit(reseller.id, email);
  if (!tracked) return xui(false, "کاربر یافت نشد");

  // سهمیه — با اعتبارسنجی پول (مصرف قطعی لحاظ می‌شود)
  const trafficGB =
    payload.totalGB !== undefined
      ? quotaGBFromNativeBytes(Number(payload.totalGB))
      : payload.trafficGB !== undefined
        ? Number(payload.trafficGB)
        : await pendingUpdateQuota(reseller.id, email, tracked.trafficGB);
  if (trafficGB === null) return xui(false, 'حجم سرویس باید بر حسب مگابایت کامل باشد');
  // سرویس مشترک UPDATE — resumable
  // اعتبارسنجی سهمیه در سرویس مشترک updateUserByJournal

  const expiryTime = payload.expiryTime !== undefined ? Number(payload.expiryTime) : undefined;
  if (expiryTime !== undefined && !Number.isSafeInteger(expiryTime)) return xui(false, 'زمان اعتبار نامعتبر است');
  if (payload.enable !== undefined && typeof payload.enable !== 'boolean') return xui(false, 'وضعیت حساب باید فعال یا غیرفعال باشد');
  const enable = payload.enable as boolean | undefined;
  const ipLimit = payload.limitIp !== undefined ? Math.max(0, Number(payload.limitIp) || 0) : undefined;
  if (ipLimit !== undefined && (!reseller.allowIpLimit || !Number.isSafeInteger(ipLimit) || ipLimit > 10000)) return xui(false, "تغییر محدودیت دستگاه مجاز یا معتبر نیست");
  const newUuid = typeof payload.id === "string" && payload.id.trim() ? payload.id.trim() : undefined;
  const newSubId = typeof payload.subId === "string" && payload.subId.trim() ? payload.subId.trim() : undefined;

  // اعمال روی پنل‌های دارای این کاربر
  const panelResult = await getAllPanelInboundsFresh();
  if (!panelResult.ok) return xui(false, panelResult.msg || "هیچ پنلی در دسترس نیست");
  const refs = parseInboundRefs(tracked.inboundIds, tracked.panelId);
  panelResult.panels = await retainDetachedAccounting(panelResult.panels, tracked);
  const membership = await readMembershipState(tracked);
  const updatePanels = [...new Set([...refs.map(r => r.panelId), ...(membership?.panels || [])])];

  const errors: string[] = [];
  const applyRemote = async (): Promise<{ errors: string[]; pending: boolean }> => {
  let pending = false;
  const donePanels = new Set<string>();
  for (const panelId of updatePanels) {
    const ref = { panelId };
    if (donePanels.has(ref.panelId)) continue;
    donePanels.add(ref.panelId);
    const bundle = panelResult.panels.find((p) => p.panelId === ref.panelId);
    if (!bundle) { errors.push("Required panel unavailable"); continue; }
    const inb = bundle.inbounds.find((x) => x.clients.some(c => c.email === email));
    const exists = inb ? inb.clients.some((c) => c.email === email) || inb.clientStats.some((c) => c.email === email) : false;
    if (!exists) { errors.push("Required client unavailable"); continue; }
    const conn = await getPanelConnection(ref.panelId);
    if (!conn.ok) { errors.push(conn.msg); continue; }
    const upd = await updateClient(conn.conn as PanelAuth, email, inb?.protocol || "vless", {
      email,
      id: newUuid,
      limitIp: ipLimit,
      totalGB: trafficGB > 0 ? trafficGB * GB : 0,
      expiryTime: expiryTime ?? undefined,
      enable,
      subId: newSubId || tracked.subId || "",
    });
    if (!upd.ok) { if (upd.pending) pending = true; else errors.push(upd.msg || "ویرایش ناموفق"); }
  }
  return { errors, pending };
  };
  const updateRes = await updateUserByJournal(
    reseller.id,
    email,
    { trafficGB, enable, editVersion, inboundRefs: refs, expectedInboundIds: tracked.inboundIds,
      expectedAccount: { id: tracked.id, subId: tracked.subId }, newSubId },
    applyRemote,
    async (tx) => {
      await tx.resellerUser.update({
        where: { id: tracked.id },
        data: { trafficGB, ...(newSubId ? { subId: newSubId } : {}) },
      });
    }
  );
  if (!updateRes.ok) return xui(false, updateRes.msg);
  await logActivity({
    actorType: "RESELLER",
    actorName: reseller.username,
    action: "ویرایش کاربر از طریق پل ربات",
    detail: `${email} | سهمیه: ${trafficGB || "نامحدود"}GB`,
    resellerId: reseller.id,
  });
  return xui(true, updateRes.pending ? "تغییر ثبت شد؛ برخی لوکیشن‌ها در انتظار همگام‌سازی هستند" : "", updateRes.pending ? { nodePending: true } : undefined);
}

async function bridgeDeleteClient(reseller: ResellerWithInbounds, email: string) {
  const tracked = await db.resellerUser.findUnique({
    where: { resellerId_email: { resellerId: reseller.id, email } },
  });
  if (!tracked) return xui(false, "کاربر یافت نشد");

  const result = await deleteUserByJournal(reseller.id, email);
  if (!result.ok) return xui(false, result.msg);
  if (result.pending && !await confirmAcknowledgedDeletion(reseller.id, tracked.id, email)) return xui(false, result.message || 'حذف در انتظار تأیید لوکیشن‌ها است', { nodePending: true });
  return xui(true, "");
}

async function bridgeResetTraffic(reseller: ResellerWithInbounds, email: string) {
  const tracked = await db.resellerUser.findUnique({
    where: { resellerId_email: { resellerId: reseller.id, email } },
  });
  if (!tracked) return xui(false, "کاربر یافت نشد");

  const result = await resetUserByJournal(reseller.id, email);
  if (!result.ok) return xui(false, result.msg);
  if (result.pending) return xui(false, result.message || 'ریست در انتظار تأیید لوکیشن‌ها است', { nodePending: true });
  return xui(true, "");
}

async function bridgeOnlines(reseller: ResellerWithInbounds) {
  const tracked = await db.resellerUser.findMany({ where: { resellerId: reseller.id }, select: { email: true } });
  const emails = new Set(tracked.map((t) => t.email));
  const r = await getOnlineAcrossPanels();
  const online = r.ok ? r.online.filter((e) => emails.has(e)) : [];
  return xui(true, "", online);
}
