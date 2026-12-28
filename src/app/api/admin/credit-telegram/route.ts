import { NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/session';
import { db } from '@/lib/db';
import { encryptSecret, decryptSecret } from '@/lib/crypto';
import { adminChannel, adminCreditKey } from '@/lib/credit-alerts';
import { sendTelegram } from '@/lib/telegram';

async function settings() {
  return adminChannel((await db.setting.findUnique({ where: { key: adminCreditKey } }))?.value);
}

export async function GET() {
  if (!await requireAdmin()) return NextResponse.json({}, { status: 401 });
  const stored = await settings();
  return NextResponse.json({ configured: !!stored, chatId: stored?.chatId || '' });
}

export async function PUT(req: Request) {
  if (!await requireAdmin()) return NextResponse.json({}, { status: 401 });
  const body = await req.json().catch(() => null);
  if (body?.enabled === false) {
    await db.setting.deleteMany({ where: { key: adminCreditKey } });
    return NextResponse.json({ configured: false, chatId: '' });
  }
  const chatId = typeof body?.chatId === 'string' ? body.chatId.trim() : '';
  const token = typeof body?.token === 'string' ? body.token.trim() : '';
  const stored = await settings();
  if (body?.enabled !== true || !/^[1-9]\d{0,15}$/.test(chatId) ||
      (token ? !/^\d{5,16}:[\w-]{25,100}$/.test(token) : !stored)) {
    return NextResponse.json({ error: 'توکن ربات و شناسهٔ عددی چت خصوصی را بررسی کنید.' }, { status: 400 });
  }
  const secret = token ? encryptSecret(token) : stored!.token;
  const test = await sendTelegram(decryptSecret(secret), chatId, 'اتصال هشدار اعتبار نماینده‌ها برای مدیر برقرار شد. آستانه‌ها ۱۰٪ و ۵٪ هستند.');
  if (!test.ok) return NextResponse.json({ error: 'پیام آزمایشی نرسید. ابتدا در ربات Start بزنید و توکن و شناسه را بررسی کنید.' }, { status: 400 });
  const value = JSON.stringify({ token: secret, chatId });
  await db.setting.upsert({ where: { key: adminCreditKey }, create: { key: adminCreditKey, value }, update: { value } });
  return NextResponse.json({ configured: true, chatId });
}
