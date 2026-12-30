import { NextRequest, NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { requireReseller } from '@/lib/session';
import { getResellerWithAccess } from '@/lib/reseller-helpers';
import { checkDelivery } from '@/lib/whitelabel-check';
import {
  matchesOrigin, newChallenge, parseDomain, providerOf, providers, subscriptionOrigin,
  type Provider,
} from '@/lib/whitelabel-domain';

function reply(data: object, status = 200) {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
}
function fail(error: string, status = 400) { return reply({ error }, status); }
const changed = () => fail('تنظیمات تغییر کرده است. صفحه را تازه کنید.', 409);
const key = (id: string) => 'whitelabelDraft:' + id;
type Draft = { domain: string; token: string };

async function authorize() {
  const session = await requireReseller();
  if (!session) return fail('دسترسی غیرمجاز', 401);
  const owner = await getResellerWithAccess(session.uid);
  if (!owner?.allowWhitelabel) return fail('وایت‌لیبل برای حساب شما غیرفعال است', 403);
  return owner.id;
}

async function current(tx: Prisma.TransactionClient, id: string) {
  const owner = await tx.reseller.findUnique({ where: { id }, select: {
    active: true, allowWhitelabel: true, brandName: true, customDomain: true, verifyToken: true, domainVerified: true,
  } });
  if (!owner?.active || !owner.allowWhitelabel) return null;
  const panel = await tx.panelConfig.findFirst({
    orderBy: [{ sortOrder: 'asc' }, { updatedAt: 'asc' }],
    select: { active: true, subBase: true, subPath: true },
  });
  const origin = panel?.active ? subscriptionOrigin(panel) : null;
  const row = await tx.setting.findUnique({ where: { key: key(id) } });
  const draft: Draft | null = row ? JSON.parse(row.value) : null;
  const token = draft?.token ?? owner.verifyToken;
  const provider = providerOf(token);
  const active = owner.domainVerified && (!providerOf(owner.verifyToken) || (origin && matchesOrigin(owner.verifyToken, origin)))
    ? owner.customDomain : null;
  return { owner, origin, draft, active, whitelabel: {
    brandName: owner.brandName, customDomain: draft?.domain ?? owner.customDomain,
    activeDomain: active, hasApprovedDomain: owner.domainVerified, provider: provider || (owner.domainVerified ? 'direct' : 'arvan'),
    domainVerified: !draft && !!active, verifyToken: token,
    canVerify: !!(draft && origin && matchesOrigin(token, origin)),
    subHost: origin?.host, subPort: origin?.port, subPrefix: origin?.prefix,
  } };
}

export async function GET() {
  const id = await authorize();
  if (typeof id !== 'string') return id;
  const state = await db.$transaction(tx => current(tx, id));
  return state ? reply({ whitelabel: { ...state.whitelabel, allowWhitelabel: true } }) : changed();
}

export async function PUT(req: NextRequest) {
  const id = await authorize();
  if (typeof id !== 'string') return id;
  const body = await req.json().catch(() => null);
  if (!body || typeof body.brandName !== 'string' || typeof body.customDomain !== 'string' ||
      !providers.includes(body.provider)) return fail('تنظیمات برند نامعتبر است.');
  const provider: Provider = body.provider;
  const domain = parseDomain(body.customDomain);
  if (body.customDomain.trim() && !domain) return fail('قالب دامنه معتبر نیست (مثال: sub.myshop.ir)');
  if (domain && domain.split('.').length < 3) return fail('از زیردامنه‌ای مانند sub.myshop.ir استفاده کنید.');
  const brandName = body.brandName.trim().slice(0, 60) || null;
  return db.$transaction(async tx => {
    const state = await current(tx, id);
    if (!state || body.previousToken !== state.whitelabel.verifyToken) return changed();
    const { owner, origin, draft, active } = state;
    if (domain && (!origin || domain === origin.host)) return fail('مبدأ اشتراک معتبر نیست یا با دامنه یکی است.');
    if (!domain && owner.domainVerified && body.remove !== true) return changed();
    // Pending replacements never overwrite a working domain before proof.
    const retain = active && domain === active && provider === (providerOf(owner.verifyToken) || 'direct');
    if (!domain || retain) {
      await tx.setting.deleteMany({ where: { key: key(id) } });
    } else if (origin && (!draft || domain !== draft.domain ||
        providerOf(draft.token) !== provider || !matchesOrigin(draft.token, origin))) {
      const value = JSON.stringify({ domain, token: newChallenge(provider, origin) });
      await tx.setting.upsert({ where: { key: key(id) }, create: { key: key(id), value }, update: { value } });
    }
    await tx.reseller.update({ where: { id }, data: {
      brandName, ...(!domain ? { customDomain: null, domainVerified: false, verifyToken: null } : {}),
    } });
    const updated = await current(tx, id);
    return reply({ ok: true, whitelabel: updated!.whitelabel });
  });
}

const checking = new Set<string>();
export async function POST(req: NextRequest) {
  const id = await authorize();
  if (typeof id !== 'string') return id;
  const body = await req.json().catch(() => null);
  const state = await db.$transaction(tx => current(tx, id));
  const draft = state?.draft;
  const provider = providerOf(draft?.token);
  if (!draft || !provider || !state?.origin || !state.whitelabel.canVerify ||
      body?.verifyToken !== draft.token || body.customDomain !== draft.domain || !parseDomain(draft.domain)) return changed();
  if (checking.has(id)) return fail('بررسی دامنه در جریان است.', 429);
  checking.add(id);
  try {
    const result = await checkDelivery(draft.domain, draft.token, provider, state.origin);
    if (result !== 'ok') return fail({
      txt: 'رکورد TXT پیدا نشد یا مقدار آن درست نیست. پس از انتشار DNS دوباره بررسی کنید.',
      origin: 'پاسخ مبدأ اشتراک تأیید نشد. با مدیر سامانه تماس بگیرید.',
      delivery: 'مالکیت تأیید شد. رکورد مقصد، گواهی HTTPS و پورت مبدأ را بررسی کنید.',
      mismatch: 'پاسخ دامنه با مبدأ یکی نیست. مسیر و کش را بررسی کنید.',
    }[result]);
    return await db.$transaction(async tx => {
      const now = await current(tx, id);
      if (now?.draft?.token !== draft.token || now.draft.domain !== draft.domain || !now.whitelabel.canVerify) return changed();
      const duplicate = await tx.reseller.findFirst({
        where: { id: { not: id }, customDomain: draft.domain, domainVerified: true }, select: { id: true },
      });
      if (duplicate) return fail('این دامنه قبلاً تأیید شده است.', 409);
      await tx.reseller.update({ where: { id }, data: {
        customDomain: draft.domain, verifyToken: draft.token, domainVerified: true,
      } });
      await tx.setting.delete({ where: { key: key(id) } });
      return reply({ ok: true, whitelabel: (await current(tx, id))!.whitelabel });
    });
  } finally { checking.delete(id); }
}
