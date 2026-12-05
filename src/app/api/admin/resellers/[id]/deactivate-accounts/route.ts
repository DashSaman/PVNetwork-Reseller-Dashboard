import { NextRequest, NextResponse } from 'next/server';
import { deactivateResellerAccounts } from '@/lib/reseller-account-deactivation';
import { requireAdmin } from '@/lib/session';

export const maxDuration = 90;

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: 'دسترسی غیرمجاز' }, { status: 401 });
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Object.keys(body).some(k => k !== 'username' && k !== 'after')
    || typeof body.username !== 'string' || (body.after !== undefined && (typeof body.after !== 'string' || !/^[uz]-[A-Za-z0-9_-]{1,72}$/.test(body.after)))) {
    return NextResponse.json({ error: 'درخواست نامعتبر است' }, { status: 400 });
  }
  const { id } = await ctx.params;
  try {
    const result = await deactivateResellerAccounts(id, body.username, admin.username, body.after || '');
    if (!result) return NextResponse.json({ error: 'نماینده یا نام کاربری تأیید پیدا نشد' }, { status: 404 });
    return NextResponse.json(result);
  } catch (error) {
    console.error('reseller account deactivation failed', error);
    return NextResponse.json({ error: 'نتیجهٔ غیرفعال‌سازی تأیید نشد. عملیات را دوباره اجرا کنید.' }, { status: 502 });
  }
}
