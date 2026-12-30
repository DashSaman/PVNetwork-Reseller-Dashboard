import { recordDelivery } from './panel-health';
import { db } from './db';
import { decryptSecret } from './crypto';
import { billingKey, parseMeter, meteredBalance, type Meter } from './usage-billing';
import { notifyReseller, notifyMirza, sendTelegram, type ResellerTg } from './telegram';

export const adminCreditKey = 'adminCreditTelegram';
export type AdminChannel = { token: string; chatId: string };
export function adminChannel(value?: string | null): AdminChannel | null {
  try {
    const config = JSON.parse(value || 'null');
    return typeof config?.token === 'string' && config.token && /^[1-9]\d{0,15}$/.test(config.chatId) ? config : null;
  } catch { return null; }
}

export function creditWarning(pool: number, consumed: number, meter?: Meter) {
  if (!meter || pool <= 0) return null;
  const { remaining, known } = meteredBalance(pool, consumed, meter);
  if (!known || remaining > pool / 10) return null;
  return { level: remaining <= pool / 20 ? 5 : 10, remaining, pool };
}

export function creditText(username: string, alert: NonNullable<ReturnType<typeof creditWarning>>) {
  const format = (n: number) => n.toLocaleString('fa-IR', { maximumFractionDigits: 3 });
  const amount = alert.remaining > 0 && alert.remaining < 0.001 ? 'کمتر از ۰٫۰۰۱' : format(alert.remaining);
  return 'اعتبار نمایندهٔ ' + username + ' به ' + format(alert.level) + '٪ یا کمتر رسیده است. ' +
    amount + ' گیگ از ' + format(alert.pool) + ' گیگ باقی مانده. برای جلوگیری از قطع اشتراک‌ها اعتبار را شارژ کنید.';
}

type Receipt = { level: number; retryAt: number };
type Delivery = Record<string, Receipt>;
const sending = new Set<string>();

// Delivery is independent of the credit lock and cutoff loop. Reserve each
// recipient before network I/O so another round cannot resend a slow message.
export async function deliverCreditAlerts(owner: ResellerTg & { trafficPoolGB: number; consumedGB: number }, meter: Meter) {
  if (sending.has(owner.id)) return;
  sending.add(owner.id);
  try {
    const key = 'creditDelivery:' + owner.id;
    const alert = creditWarning(owner.trafficPoolGB, owner.consumedGB, meter);
    const row = await db.setting.findUnique({ where: { key } });
    if (!alert || !alert.remaining) {
      if (row && !alert && meteredBalance(owner.trafficPoolGB, owner.consumedGB, meter).known)
        await db.setting.deleteMany({ where: { key, value: row.value } });
      return;
    }
    const admin = adminChannel((await db.setting.findUnique({ where: { key: adminCreditKey } }))?.value);
    const message = creditText(owner.username, alert).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const targets: Record<string, () => Promise<{ ok: boolean }>> = {};
    if (admin) targets.admin = () => sendTelegram(decryptSecret(admin.token), admin.chatId, message);
    if (owner.tgEnabled && owner.tgChatId && owner.tgBotToken) targets.telegram = () => notifyReseller(owner, message);
    if (owner.mirzaEnabled && owner.mirzaChatId && owner.mirzaBotToken) targets.mirza = () => notifyMirza(owner, message);
    const state: Delivery = JSON.parse(row?.value || '{}');
    for (const [channel, receipt] of Object.entries(state)) {
      if (receipt.level < alert.level) delete state[channel];
    }
    const pending = Object.keys(targets).filter(channel => {
      const last = state[channel];
      return !last || last.level > alert.level || last.retryAt > 0 && last.retryAt <= Date.now();
    });
    for (const channel of pending) state[channel] = { level: alert.level, retryAt: Date.now() + 300000 };
    const value = JSON.stringify(state);
    if (value === row?.value || (!row && !pending.length)) return;
    if (row) {
      if (!(await db.setting.updateMany({ where: { key, value: row.value }, data: { value } })).count) return;
    } else await db.setting.create({ data: { key, value } });
    if (!pending.length) return;
    const policy = await db.setting.findUnique({ where: { key: billingKey(owner.id) } });
    const current = await db.reseller.findUnique({ where: { id: owner.id } });
    if (!current?.active || current.trafficPoolGB !== owner.trafficPoolGB ||
        creditWarning(current.trafficPoolGB, current.consumedGB, parseMeter(policy?.value))?.level !== alert.level) return;
    await Promise.all(pending.map(async channel => {
      const delivered = await Promise.resolve().then(targets[channel]).then(r=>r.ok,()=>false);
      recordDelivery(owner.username, 'credit-'+channel, delivered);
      if (delivered) state[channel].retryAt = 0;
    }));
    await db.setting.updateMany({ where: { key, value }, data: { value: JSON.stringify(state) } });
  } finally { sending.delete(owner.id); }
}
