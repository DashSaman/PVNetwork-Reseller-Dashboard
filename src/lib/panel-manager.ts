import { db } from "@/lib/db";
import { verifiedDelivery, type Brand } from './whitelabel-domain';
import { decryptSecret } from "./crypto";
import { panelLogin, getInbounds, getOnlineEmails, getClientIps, getClientIpsLegacy, type PanelAuth, type PanelInbound, type PanelClientStat } from "./panel";
import type { PanelConfig } from "@prisma/client";
import { createOnlineReader } from './online-snapshot';
import { publishDisplayEntry, readDisplayEntry, sharedDisplayCache, clearDisplayCache, inventoryGeneration } from "./display-cache";
import { getNodePeers } from "./node-peer-config";

/**
 * مدیریت چند پنل ثنایی (3x-ui)
 * - هر پنل یک رکورد PanelConfig است (پنل اصلی = قدیمی‌ترین/اولین رکورد)
 * - اتصال با API Token (Bearer) یا نشست لاگین (کش ۲۵ دقیقه‌ای به تفکیک پنل)
 */

type SessionCache = { baseUrl: string; cookie: string; csrf?: string; exp: number };
const sessionCache = new Map<string, SessionCache>(); // key = panelId
const CACHE_TTL = 1000 * 60 * 25; // ۲۵ دقیقه

function normalize(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

/** پنل اصلی (اولین پنل ثبت‌شده) */
export async function getPrimaryPanel(): Promise<PanelConfig | null> {
  return db.panelConfig.findFirst({ orderBy: [{ sortOrder: "asc" }, { updatedAt: "asc" }] });
}

/** همه پنل‌های فعال به ترتیب */
export async function getAllPanels(): Promise<PanelConfig[]> {
  return db.panelConfig.findMany({ orderBy: [{ sortOrder: "asc" }, { updatedAt: "asc" }] });
}

export async function getPanelById(panelId: string): Promise<PanelConfig | null> {
  if (!panelId) return getPrimaryPanel();
  const p = await db.panelConfig.findUnique({ where: { id: panelId } });
  return p;
}

/** اتصال به یک پنل مشخص (یا پنل اصلی اگر panelId خالی باشد) */
export async function getPanelConnection(
  panelId?: string
): Promise<{ ok: true; conn: PanelAuth; panel: PanelConfig } | { ok: false; msg: string }> {
  const config = await getPanelById(panelId || "");
  if (!config) {
    return { ok: false, msg: "اتصال پنل تنظیم نشده است. ابتدا از بخش تنظیمات، پنل ثنایی را متصل کنید." };
  }
  if (!config.active) return { ok: false, msg: "پنل مقصد غیرفعال است" };
  const base = normalize(config.baseUrl);
  let nodePeers: Awaited<ReturnType<typeof getNodePeers>>;
  try { nodePeers = await getNodePeers(config.id); }
  catch { return { ok: false, msg: "تنظیمات همگام‌سازی نود قابل خواندن نیست؛ بررسی مدیر لازم است" }; }

  // ---- حالت ۱: API Token ----
  if (config.apiToken) {
    const token = decryptSecret(config.apiToken);
    if (token) {
      return { ok: true, conn: { baseUrl: base, token, nodePeers }, panel: config };
    }
  }

  // ---- حالت ۲: نام کاربری / رمز ----
  const pass = decryptSecret(config.password);
  if (!pass) {
    return { ok: false, msg: "رمز ذخیره‌شده پنل قابل خواندن نیست؛ دوباره آن را ذخیره کنید." };
  }

  const cached = sessionCache.get(config.id);
  if (cached && cached.baseUrl === base && cached.exp > Date.now()) {
    return { ok: true, conn: { baseUrl: base, cookie: cached.cookie, csrf: cached.csrf, nodePeers }, panel: config };
  }

  const login = await panelLogin(config.baseUrl, config.username, pass);
  if (!login.ok || !login.data) {
    return { ok: false, msg: login.msg || "ورود به پنل ثنایی ناموفق بود" };
  }
  sessionCache.set(config.id, {
    baseUrl: base,
    cookie: login.data.cookie,
    csrf: login.data.csrf,
    exp: Date.now() + CACHE_TTL,
  });
  return {
    ok: true,
    conn: { baseUrl: base, cookie: login.data.cookie, csrf: login.data.csrf, nodePeers },
    panel: config,
  };
}

export type PanelBundle = {
  panelId: string;
  panelName: string;
  inbounds: PanelInbound[];
};

export type AllPanelsResult = {
  ok: boolean;
  msg?: string;
  panels: PanelBundle[];
  errors: { panelId: string; panelName: string; msg: string; failedAt?: number }[];
  pending?: boolean;
  stale?: boolean;
  observedAt?: number | null;
  freshPanelIds?: string[];
  pendingPanelIds?: string[];
  panelObservations?: { panelId: string; observedAt: number; latencyMs: number | null }[];
};

// A cold UI can follow an already running meter read. The reverse is never
// allowed: accounting initiates its own request, independent of UI cancellation.
type ScheduledRead = { generation: number; promise: ReturnType<typeof getInboundsForPanel> };
const scheduledReads = ((globalThis as { __pvScheduledReads?: Map<string, ScheduledRead> }).__pvScheduledReads ??= new Map());

/** دریافت اینباندهای همه پنل‌ها — پنل‌های مستقل به‌صورت هم‌زمان خوانده می‌شوند (پنل کند، بقیه را نگه نمی‌دارد) */
export async function getAllPanelInboundsFresh(options?: { publishForDisplay: boolean }): Promise<AllPanelsResult> {
  const generation = inventoryGeneration();
  const panels = await getAllPanels();
  if (panels.length === 0) {
    return { ok: false, msg: "اتصال پنل تنظیم نشده است. ابتدا از بخش تنظیمات، پنل ثنایی را متصل کنید.", panels: [], errors: [] };
  }
  const active = panels.filter((p) => p.active);
  if (active.length === 0) {
    return { ok: false, msg: "هیچ پنل فعالی وجود ندارد", panels: [], errors: [] };
  }

  const work = active.map(async (p) => {
    const started = Date.now();
    const key = `${p.id}:${p.updatedAt.getTime()}`;
    const flight: ScheduledRead = { generation, promise: getInboundsForPanel(p) };
    if (options?.publishForDisplay) scheduledReads.set(key, flight);
    try {
      let r = await flight.promise;
      if (!r.ok) {
        sessionCache.delete(p.id);
        flight.promise = getInboundsForPanel(p);
        r = await flight.promise;
      }
      if (options?.publishForDisplay && r.ok && r.data?.length) {
        publishDisplayEntry<PanelBundle>(key,
          { panelId: p.id, panelName: p.name, inbounds: r.data }, started, generation);
      }
      return { p, r };
    } finally {
      if (scheduledReads.get(key) === flight) scheduledReads.delete(key);
    }
  });
  const settled = await Promise.allSettled(work);

  const bundles: PanelBundle[] = [];
  const errors: { panelId: string; panelName: string; msg: string; failedAt?: number }[] = [];
  for (const item of settled) {
    if (item.status === "fulfilled") {
      const { p, r } = item.value;
      if (r.ok && r.data) bundles.push({ panelId: p.id, panelName: p.name, inbounds: r.data });
      else errors.push({ panelId: p.id, panelName: p.name, msg: r.msg || "دریافت اینباندها ناموفق بود" });
    } else {
      errors.push({ panelId: "?", panelName: "?", msg: `خطای غیرمنتظره: ${(item.reason as Error)?.message || "unknown"}` });
    }
  }
  return { ok: bundles.length > 0, panels: bundles, errors, msg: bundles.length === 0 ? errors[0]?.msg : undefined };
}

async function getInboundsForPanel(p: PanelConfig): Promise<{ ok: boolean; data?: PanelInbound[]; msg?: string }> {
  const conn = await getPanelConnection(p.id);
  if (!conn.ok) return { ok: false, msg: conn.msg };
  const r = await getInbounds(conn.conn);
  return r.ok && r.data ? { ok: true, data: r.data } : { ok: false, msg: r.msg || "دریافت اینباندها ناموفق بود" };
}

/**
 * Display response has a 1s cold deadline; a shared bounded background fetch
 * can finish a large response. Recent verified values stay visible meanwhile.
 * هرگز برای عملیات تخریبی/حسابداری استفاده نشود — آن‌ها getAllPanelInboundsFresh می‌گیرند.
 */
export const UI_READ_TIMEOUT_MS = 1000;

export async function getAllPanelInboundsForUi(): Promise<AllPanelsResult> {
  const panels = (await getAllPanels()).filter((p) => p.active);
  if (panels.length === 0) {
    return { ok: false, msg: "هیچ پنل فعالی وجود ندارد", panels: [], errors: [] };
  }
  const cache = sharedDisplayCache<PanelBundle>();
  const keys = new Set(panels.map(p => `${p.id}:${p.updatedAt.getTime()}`));
  for (const [key, entry] of cache.entries) if (!keys.has(key)) { entry.controller?.abort(); cache.entries.delete(key); }
  const entries = await Promise.all(panels.map(async p => ({ p, result: await readDisplayEntry(cache, `${p.id}:${p.updatedAt.getTime()}`, async signal => {
      const scheduled = scheduledReads.get(`${p.id}:${p.updatedAt.getTime()}`);
      if (scheduled && scheduled.generation === inventoryGeneration()) {
        const r = await scheduled.promise;
        if (!r.ok || !r.data) throw new Error(r.msg || "دریافت آمار پنل ناموفق بود");
        return { panelId: p.id, panelName: p.name, inbounds: r.data };
      }
      const conn = await getPanelConnection(p.id);
      if (!conn.ok) throw new Error(conn.msg);
      const r = await getInbounds(conn.conn, { timeoutMs: 60000, signal });
      if (!r.ok || !r.data) throw new Error(r.msg || "دریافت آمار پنل ناموفق بود");
      return { panelId: p.id, panelName: p.name, inbounds: r.data };
    }, { deadlineMs: UI_READ_TIMEOUT_MS, freshMs: 30000, maxAgeMs: 120000, retryMs: 15000 }) })));
  const bundles: PanelBundle[] = [];
  const errors: { panelId: string; panelName: string; msg: string; failedAt?: number }[] = [];
  for (const { p, result } of entries) {
    if (result.value) bundles.push(result.value);
    if (result.error) errors.push({ panelId: p.id, panelName: p.name, msg: result.error, failedAt: result.failedAt || undefined });
  }
  return {
    ok: bundles.length > 0,
    panels: bundles,
    errors,
    msg: bundles.length === 0 ? errors[0]?.msg : undefined,
    pending: entries.some(e => e.result.pending),
    stale: entries.some(e => e.result.stale),
    freshPanelIds: entries.filter(({ result }) => result.value && !result.stale && !result.pending && !result.error).map(({ p }) => p.id),
    pendingPanelIds: entries.filter(({ result }) => result.pending).map(({ p }) => p.id),
    panelObservations: entries.flatMap(({ p, result }) => result.value && result.observedAt
      ? [{ panelId: p.id, observedAt: result.observedAt, latencyMs: result.latencyMs }] : []),
    observedAt: entries.filter(e => e.result.value && e.result.observedAt).reduce<number | null>((t, e) => Math.min(t ?? Infinity, e.result.observedAt!), null),
  };
}

// ---- single-flight خواندنی: هم‌زمانی + TTL بسیار کوتاه — هرگز برای عملیات تخریبی/حسابداری ----
type Flight = { key: string; completedAt?: number; promise: Promise<AllPanelsResult> };
const readFlight: { current: Flight | null } = ((globalThis as { __pvnetReadFlight?: { current: Flight | null } }).__pvnetReadFlight ??= { current: null });
const READ_TTL_MS = 1500;

/**
 * snapshot پنل‌ها برای مسیرهای «فقط خواندنی» (لیست کاربران/bootstrap/آمار):
 * درخواست‌های هم‌زمان یک Promise مشترک می‌گیرند و تا ۱.۵ ثانیه نتیجهٔ تازه بازاستفاده می‌شود.
 * مسیرهای تخریفی/حسابداری باید getAllPanelInboundsFresh را مستقیم صدا بزنند (هرگز stale).
 */
export async function getAllPanelInbounds(): Promise<AllPanelsResult> {
  const generation = inventoryGeneration();
  const configs = await getAllPanels();
  const key = JSON.stringify([generation, configs.filter(p => p.active).map(p => [p.id, p.updatedAt.getTime()])]);
  const active = readFlight.current;
  if (active?.key === key && (active.completedAt === undefined || Date.now() - active.completedAt < READ_TTL_MS)) {
    return active.promise;
  }
  const flight: Flight = { key, promise: undefined! };
  flight.promise = getAllPanelInboundsFresh().then(async result => {
    const latest = (await getAllPanels()).filter(p => p.active).map(p => [p.id, p.updatedAt.getTime()]);
    if (readFlight.current !== flight || key !== JSON.stringify([inventoryGeneration(), latest])) {
      if (readFlight.current === flight) readFlight.current = null;
      return { ...result, ok: false, stale: true, msg: 'اطلاعات پنل در حین دریافت تغییر کرد' };
    }
    if (!result.ok || result.errors.length) readFlight.current = null;
    else flight.completedAt = Date.now();
    return result;
  }).catch(error => {
    if (readFlight.current === flight) readFlight.current = null;
    throw error;
  });
  readFlight.current = flight;
  return flight.promise;
}

/** سازگاری با کد قبلی — اینباندهای پنل اصلی */
export async function getPanelInbounds(): Promise<
  { ok: true; inbounds: PanelInbound[] } | { ok: false; msg: string }
> {
  const r = await getAllPanelInbounds();
  if (!r.ok) return { ok: false, msg: r.msg || "دریافت اینباندها ناموفق بود" };
  const primary = r.panels[0];
  if (!primary) return { ok: false, msg: "هیچ پنلی در دسترس نیست" };
  return { ok: true, inbounds: primary.inbounds };
}

export function invalidatePanelCache(): void {
  sessionCache.clear();
  clearDisplayCache(sharedDisplayCache());
}

const readOnline = createOnlineReader();

/** ایمیل‌های آنلاین لحظه‌ای در همه پنل‌های فعال (اجتماع بین‌پنلی) */
export async function getOnlineAcrossPanels() {
  const panels = await getAllPanels();
  return readOnline(panels, inventoryGeneration(), async id => {
    const conn = await getPanelConnection(id);
    if (!conn.ok) return { ok: false, msg: conn.msg };
    const result = await getOnlineEmails(conn.conn);
    if (result.ok) return result;
    sessionCache.delete(id);
    const retry = await getPanelConnection(id);
    return retry.ok ? getOnlineEmails(retry.conn) : result;
  });
}

/** IPهای ثبت‌شده یک کلاینت در پنل‌ها (اجتماع بین‌پنلی) */
export async function getClientIpsAcrossPanels(
  email: string
): Promise<{ ok: boolean; ips: string[]; msg?: string }> {
  const panels = await getAllPanels();
  const ips = new Set<string>();
  let lastMsg = "";
  let anyPanel = false;
  for (const p of panels) {
    if (!p.active) continue;
    anyPanel = true;
    const conn = await getPanelConnection(p.id);
    if (!conn.ok) {
      lastMsg = conn.msg;
      continue;
    }
    let r = await getClientIps(conn.conn, email);
    if (!r.ok) {
      // fallback نسخه‌های قدیمی 3x-ui: مسیر per-inbound
      const inbs = await getInbounds(conn.conn);
      if (inbs.ok && inbs.data) {
        const merged = new Set<string>();
        for (const inb of inbs.data) {
          const rr = await getClientIpsLegacy(conn.conn, inb.id, email);
          if (rr.ok && rr.data) for (const ip of rr.data) if (ip) merged.add(ip);
        }
        if (merged.size > 0) r = { ok: true, data: [...merged] };
      }
    }
    if (!r.ok) {
      sessionCache.delete(p.id);
      const retryConn = await getPanelConnection(p.id);
      if (retryConn.ok) r = await getClientIps(retryConn.conn, email);
    }
    if (r.ok && r.data) {
      for (const ip of r.data) if (ip) ips.add(ip);
    } else {
      lastMsg = r.msg || "";
    }
  }
  if (ips.size > 0) return { ok: true, ips: [...ips] };
  if (!anyPanel) return { ok: false, ips: [], msg: "هیچ پنلی در دسترس نیست" };
  return { ok: true, ips: [], msg: "هیچ IP ثبت‌شده‌ای برای این کاربر پیدا نشد" };
}

/** لینک سابسکریپشن یک کاربر — با پشتیبانی از دامنه اختصاصی نماینده (وایت‌لیبل) و پنل مرجع */
export async function buildSubLink(
  subId: string,
  reseller?: Brand | null,
  panelId?: string
): Promise<string | null> {
  if (!subId) return null;
  return buildSubLinkFromPanel(subId, reseller, await getPanelById(panelId || ""));
}

export function buildSubLinkFromPanel(
  subId: string,
  reseller: Brand | null | undefined,
  refPanel: Pick<PanelConfig, 'subBase' | 'subPath'> | null | undefined,
): string | null {
  if (!subId) return null;
  const subPath = (refPanel?.subPath || "sub").replace(/^\/+|\/+$/g, "");
  const path = subPath ? `/${subPath}` : "";

  // New approvals bind to a tested origin. Never send another panel's subId there.
  if (reseller?.verifyToken?.startsWith('pvnet-v2-')) {
    const delivery = verifiedDelivery(reseller, refPanel);
    if (delivery) return delivery.base + delivery.prefix + '/' + subId;
    reseller = null;
  }

  // پورت عمومی سابسکریپشن (از subBase پنل مرجع — مثل 2053)
  let subPort = "";
  if (refPanel?.subBase) {
    try {
      const u = new URL(refPanel.subBase.trim());
      const p = Number(u.port);
      if (p && p !== 443) subPort = `:${p}`;
    } catch {
      subPort = "";
    }
  }

  // وایت‌لیبل: اگر نماینده دامنه تأییدشده داشته باشد، ساب با دامنه خودش ساخته می‌شود
  if (reseller && reseller.allowWhitelabel && reseller.customDomain && reseller.domainVerified) {
    const domain = reseller.customDomain.trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
    if (domain) return `https://${domain}${subPort}${path}/${subId}`;
  }

  const panel = refPanel;
  if (!panel?.subBase) return null;
  const base = panel.subBase.trim().replace(/\/+$/, "");
  return `${base}${path}/${subId}`;
}
