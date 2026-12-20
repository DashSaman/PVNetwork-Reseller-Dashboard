import { NextResponse } from "next/server";
import { requireReseller } from "@/lib/session";
import { getResellerWithAccess, parseInboundRefs, refKey } from "@/lib/reseller-helpers";
import { getPrimaryPanel } from "@/lib/panel-manager";
import { getSelectableInboundCatalog } from '@/lib/inbound-catalog';
import { publicLocationLabel } from '@/lib/reseller-presentation';
import { bridgeApiTokenMetadata } from '@/lib/bridge-api-token';
import { db } from '@/lib/db';

type CheckState = 'ready' | 'action' | 'unknown';
type BridgeCheck = { label: string; state: CheckState; detail: string };
const headers = { 'Cache-Control': 'private, no-store, max-age=0' };

/** Read-only onboarding checks; the external bot still has to verify its own configuration. */
export async function POST() {
  const session = await requireReseller();
  if (!session) return NextResponse.json({ error: "دسترسی غیرمجاز" }, { status: 401, headers });

  const reseller = await getResellerWithAccess(session.uid);
  if (!reseller) return NextResponse.json({ error: "حساب شما فعال نیست" }, { status: 403, headers });
  const steps: BridgeCheck[] = [{
    label: 'فعال بودن اتصال فروش', state: reseller.mirzaEnabled ? 'ready' : 'action',
    detail: reseller.mirzaEnabled ? 'تنظیمات اتصال ذخیره شده است.' : 'سوییچ اتصال را روشن و ذخیره کنید.',
  }];
  if (!reseller.mirzaEnabled) {
    return NextResponse.json({ ok: false, msg: 'ابتدا اتصال فروش را روشن کنید.', inbounds: 0, list: [], steps }, { headers });
  }
  const token = await bridgeApiTokenMetadata(reseller);
  steps.push({ label: 'توکن API فروش', state: token.hasToken ? 'ready' : 'action',
    detail: token.hasToken ? 'کلید ثبت‌شده معتبر است. کلید واردشده در ربات جداگانه بررسی می‌شود.' : 'برای ورود با توکن API، کلید فروش بسازید.' });

  const primary = (await getPrimaryPanel())?.id || '';
  const grants = reseller.inbounds.map(i => ({ panelId: i.panelId || primary, inboundId: i.inboundId }));
  const allowed = new Set(grants.map(refKey));
  const panelResult = await getSelectableInboundCatalog();
  const readable = new Set(panelResult.panels.map(p => p.panelId));
  const required = new Set(grants.map(ref => ref.panelId));
  const unavailable = [...required].filter(id => !readable.has(id));
  steps.push({ label: 'دسترسی به سرویس', state: grants.length && !unavailable.length ? 'ready' : 'action',
    detail: !grants.length ? 'مدیر هنوز لوکیشنی برای شما تعیین نکرده است.' : unavailable.length ? 'برخی سرویس‌های مجاز پاسخ نمی‌دهند.' : 'تمام سرویس‌های مجاز پاسخ دادند.' });

  const list: { id: number; tag: string; protocol: string; port: number }[] = [];
  const byNumericId = new Map<number, Set<string>>();
  for (const grant of grants) {
    const ids = byNumericId.get(grant.inboundId) ?? new Set<string>();
    ids.add(grant.panelId);
    byNumericId.set(grant.inboundId, ids);
  }
  const ambiguous = new Set([...byNumericId].filter(([, ids]) => ids.size > 1).map(([id]) => id));
  const nativeSamples = new Map<string, Set<string>>();
  for (const bundle of panelResult.panels) {
    for (const inbound of bundle.inbounds) {
      const key = refKey({ panelId: bundle.panelId, inboundId: inbound.id });
      if (!allowed.has(key) || !panelResult.available.has(key) || ambiguous.has(inbound.id)) continue;
      list.push({ id: inbound.id, tag: publicLocationLabel(inbound.remark || inbound.tag, bundle.panelName), protocol: inbound.protocol, port: inbound.port });
      for (const client of inbound.clients) {
        if (!client.subId) continue;
        const identity = JSON.stringify([client.email, client.subId]);
        const refs = nativeSamples.get(identity) ?? new Set<string>();
        refs.add(key);
        nativeSamples.set(identity, refs);
      }
    }
  }
  steps.push({ label: 'لوکیشن‌های قابل فروش', state: list.length && !ambiguous.size ? 'ready' : 'action',
    detail: ambiguous.size ? 'شناسهٔ تکراری بین سرویس‌ها وجود دارد؛ از مدیر بخواهید دسترسی را اصلاح کند.' : list.length ? list.length + ' لوکیشن آنلاین و بدون ابهام پیدا شد.' : 'فعلاً لوکیشن آنلاین قابل فروش نیست.' });
  const users = await db.resellerUser.findMany({ where: { resellerId: reseller.id }, select: { email: true, subId: true, panelId: true, inboundIds: true } });
  const sample = users.find(user => {
    const refs = parseInboundRefs(user.inboundIds, user.panelId || primary).map(refKey);
    const observed = nativeSamples.get(JSON.stringify([user.email, user.subId]));
    return refs.length > 0 && refs.every(ref => observed?.has(ref));
  });
  steps.push({ label: 'خواندن کاربر نمونه', state: sample ? 'ready' : 'action',
    detail: sample ? 'در تنظیم پروتکل و اینباند میرزا این نام کاربری داخلی را وارد کنید: ' + sample.email : 'یک کاربر نمونه با لوکیشن‌های مجاز و آنلاین بسازید.' });
  const ready = steps.every(step => step.state === 'ready');
  steps.push({ label: 'تأیید نهایی در ربات', state: 'unknown',
    detail: 'در میرزا کاربر نمونه را بخوانید، سپس با یک سفارش تست خودتان اتصال خارجی را تأیید کنید. این بررسی سفارشی ایجاد نکرده است.' });
  return NextResponse.json({
    ok: ready, msg: ready ? 'پیش‌نیازهای اتصال در پنل تأیید شدند.' : 'موارد نیازمند اقدام را در فهرست زیر بررسی کنید.',
    inbounds: list.length, list, steps,
  }, { headers });
}
