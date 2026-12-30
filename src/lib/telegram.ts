import { recordDelivery } from './panel-health';
import { db } from "@/lib/db";
import { decryptSecret, encryptSecret } from "./crypto";
import { logActivity } from "./logger";
import { getResellerWithAccess } from './reseller-helpers';

/**
 * اعلان‌های تلگرام — هر نماینده بات خودش را دارد (وایت‌لیبل دوستانه)
 * - ذخیره امن توکن با AES
 * - نرخ محدود هشدار مصرف/انقضا (هر کاربر هر ۱۲ ساعت یک‌بار)
 */

export type ResellerTg = {
  id: string;
  username: string;
  tgBotToken: string | null;
  tgChatId: string | null;
  tgEnabled: boolean;
  // ---- ربات میرزا پنل (کانال دوم اعلان) ----
  mirzaBotToken?: string | null;
  mirzaChatId?: string | null;
  mirzaEnabled?: boolean;
};

const ALERT_INTERVAL_MS = 1000 * 60 * 60 * 12; // ۱۲ ساعت بین هشدارهای تکراری

export async function sendTelegram(
  botToken: string,
  chatId: string,
  text: string
): Promise<{ ok: boolean; msg: string }> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(12000),
    });
    const j = (await res.json().catch(() => null)) as { ok?: boolean; description?: string } | null;
    if (res.ok && j?.ok) return { ok: true, msg: "پیام ارسال شد" };
    return { ok: false, msg: j?.description || `خطای تلگرام (${res.status})` };
  } catch (e) {
    return { ok: false, msg: `اتصال به تلگرام ناموفق: ${(e as Error).message}` };
  }
}

/** ارسال پیام با بات ذخیره‌شده نماینده (اگر فعال باشد) */
export async function notifyReseller(reseller: ResellerTg, text: string): Promise<{ ok: boolean; msg: string }> {
  if (!reseller.tgEnabled) return { ok: false, msg: "اعلان تلگرام غیرفعال است" };
  const token = reseller.tgBotToken ? decryptSecret(reseller.tgBotToken) : "";
  if (!token || !reseller.tgChatId) return { ok: false, msg: "توکن بات یا شناسه چت تنظیم نشده است" };
  return sendTelegram(token, reseller.tgChatId, text);
}

/** ارسال پیام با بات میرزا پنل نماینده (اگر فعال باشد) */
export async function notifyMirza(reseller: ResellerTg, text: string): Promise<{ ok: boolean; msg: string }> {
  if (!reseller.mirzaEnabled) return { ok: false, msg: "ربات میرزا غیرفعال است" };
  const token = reseller.mirzaBotToken ? decryptSecret(reseller.mirzaBotToken) : "";
  if (!token || !reseller.mirzaChatId) return { ok: false, msg: "توکن بات میرزا یا شناسه چت تنظیم نشده است" };
  return sendTelegram(token, reseller.mirzaChatId, text);
}

/**
 * ارسال به همه کانال‌های فعال نماینده (تلگرام + ربات میرزا).
 * موفق اگر حداقل یک کانال پیام را دریافت کند.
 */
async function notifyAllChannels(reseller: ResellerTg, text: string): Promise<{ ok: boolean; msg: string }> {
  const results = await Promise.all([notifyReseller(reseller, text), notifyMirza(reseller, text)]);
  const okResult = results.find((r) => r.ok);
  if (okResult) return okResult;
  return results.find((r) => r.msg !== "اعلان تلگرام غیرفعال است" && r.msg !== "ربات میرزا غیرفعال است") || results[0];
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** اعلان ساخت کاربر (تکی یا گروهی) */
export async function notifyUserCreated(
  reseller: ResellerTg & { brandName: string | null },
  users: { email: string; subLink: string | null; trafficGB: number }[],
  kind: "single" | "bulk"
): Promise<void> {
  if (users.length === 0) return;
  const brand = escapeHtml(reseller.brandName || "پنل نمایندگی");
  const lines = users.map(
    (u) =>
      `👤 <b>${escapeHtml(u.email)}</b>\n📦 سهمیه: ${u.trafficGB > 0 ? u.trafficGB + " GB" : "نامحدود"}${u.subLink ? `\n🔗 ${escapeHtml(u.subLink)}` : ""}`
  );
  const text =
    kind === "bulk"
      ? `✅ <b>${brand}</b> — ${users.length} کاربر ساخته شد\n\n${lines.join("\n\n")}`
      : `✅ <b>${brand}</b> — کاربر جدید ساخته شد\n\n${lines[0]}`;
  await notifyAllChannels(reseller, text);
}

/** نقشه هشدارهای اخیر — در جدول Setting نگه‌داری می‌شود */
type AlertMap = Record<string, number>;

async function loadAlertMap(resellerId: string): Promise<AlertMap> {
  const key = `tgAlerts:${resellerId}`;
  const s = await db.setting.findUnique({ where: { key } });
  if (!s?.value) return {};
  try {
    return JSON.parse(s.value) as AlertMap;
  } catch {
    return {};
  }
}

async function saveAlertMap(resellerId: string, map: AlertMap): Promise<void> {
  const key = `tgAlerts:${resellerId}`;
  // نگه‌داری حداکثر ۲۰۰۰ رکورد اخیر
  const entries = Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, 2000);
  const value = JSON.stringify(Object.fromEntries(entries));
  await db.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

export type ThresholdAlert = { email: string; name: string | null; type: "usage" | "expiry"; pct?: number; days?: number };

/**
 * هشدار آستانه مصرف (۸۰٪+) و انقضا نزدیک (۳ روز) — با نرخ محدود ۱۲ ساعته
 * از route کاربران صدا زده می‌شود (بدون بلاک کردن پاسخ)
 */
const alertDeliveries = new Map<string, Promise<void>>();

export async function sendThresholdAlerts(
  reseller: ResellerTg & { brandName: string | null },
  alerts: ThresholdAlert[]
): Promise<void> {
  const prior = alertDeliveries.get(reseller.id);
  if (prior) return prior;
  const task = (async () => {
    const current = await getResellerWithAccess(reseller.id);
    if (current) await sendThresholdAlertsLocked(current, alerts);
  })();
  alertDeliveries.set(reseller.id, task);
  try { await task; }
  finally { if (alertDeliveries.get(reseller.id) === task) alertDeliveries.delete(reseller.id); }
}

/** Delivery has its own lock. A slow external notification never holds a
 * quota-operation lock. Keep per-channel checkpoints after each batch. */
async function sendThresholdAlertsLocked(reseller: ResellerTg & { brandName: string | null }, alerts: ThresholdAlert[]): Promise<void> {
  const channels = [
    { name: 'telegram', enabled: !!reseller.tgEnabled && !!reseller.tgBotToken && !!reseller.tgChatId, send: notifyReseller },
    { name: 'mirza', enabled: !!reseller.mirzaEnabled && !!reseller.mirzaBotToken && !!reseller.mirzaChatId, send: notifyMirza },
  ].filter(channel => channel.enabled);
  if (!channels.length || !alerts.length) return;
  const map = await loadAlertMap(reseller.id);
  for (const channel of channels) {
    const now = Date.now();
    const prefix = channel.name + ':';
    const pending = alerts.filter(alert => {
      const key = alert.type + ':' + alert.email;
      return now - Math.max(map[prefix + key] || 0, map[key] || 0) > ALERT_INTERVAL_MS &&
        now - (map['attempt:' + prefix + key] || 0) > 30 * 60000;
    });
    if (!pending.length) continue;
    // At most ten alerts per message; safely below Telegram's message limit.
    for (let offset = 0; offset < pending.length; offset += 10) {
      const current = await getResellerWithAccess(reseller.id);
      if (!current) return;
      const batch = pending.slice(offset, offset + 10);
      const keys = batch.map(alert => prefix + alert.type + ':' + alert.email);
      for (const key of keys) map['attempt:' + key] = Date.now();
      await saveAlertMap(reseller.id, map);
      const brand = escapeHtml((current.brandName || "پنل نمایندگی").slice(0, 120));
      const lines = [`⚠️ <b>${brand}</b> — هشدار مصرف و انقضا`];
      for (const alert of batch) lines.push(alert.type === 'usage'
        ? `• ${escapeHtml(alert.email)} — ${alert.pct ?? 100}٪ مصرف شده`
        : `• ${escapeHtml(alert.email)} — ${alert.days ?? 0} روز مانده`);
      const result = await channel.send(current, lines.join("\n")).catch(() => ({ ok: false }));
      recordDelivery(current.username, channel.name, result.ok);
      if (result.ok) {
        for (const key of keys) { map[key] = Date.now(); delete map['attempt:' + key]; }
        await saveAlertMap(reseller.id, map);
        await logActivity({ actorType: "RESELLER", actorName: current.username, action: "اعلان هشدار مصرف",
          detail: `${batch.length} هشدار در ${channel.name === 'mirza' ? 'میرزا' : 'تلگرام'} ارسال شد`, resellerId: current.id });
      } else {
        console.warn('[threshold-alerts] channel delivery unconfirmed');
      }
    }
  }
}

/** تست اتصال بات تلگرام */
export async function testTelegram(reseller: ResellerTg & { brandName: string | null }): Promise<{ ok: boolean; msg: string }> {
  const r = await notifyReseller(reseller, `✅ تست اتصال موفق — اعلان‌های <b>${reseller.brandName || "پنل نمایندگی"}</b> فعال شد.`);
  return r;
}

/** تست اتصال ربات میرزا پنل */
export async function testMirza(reseller: ResellerTg & { brandName: string | null }): Promise<{ ok: boolean; msg: string }> {
  const r = await notifyMirza(reseller, `✅ <b>ربات میرزا پنل</b> با موفقیت به ${escapeHtml(reseller.brandName || "پنل نمایندگی")} متصل شد — اعلان‌ها فعال است.`);
  return r;
}

export { encryptSecret };
