import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getResellerWithAccess, withResellerLock } from '@/lib/reseller-helpers';
import { requireReseller } from '@/lib/session';

type Group = { id: string; name: string; customerIds: string[] };
const keyFor = (resellerId: string) => 'resellerSubscriptionGroups:' + resellerId;
const headers = { 'Cache-Control': 'private, no-store' };
const json = (body: object, status = 200) => NextResponse.json(body, { status, headers });

async function readGroups(resellerId: string) {
  const [record, tracked] = await Promise.all([
    db.setting.findUnique({ where: { key: keyFor(resellerId) }, select: { value: true } }),
    db.resellerUser.findMany({ where: { resellerId }, select: { id: true, email: true } }),
  ]);
  const groups = record ? JSON.parse(record.value) as Group[] : [];
  if (!Array.isArray(groups) || groups.some(g => !g || typeof g.id !== 'string' || typeof g.name !== 'string'
      || !Array.isArray(g.customerIds) || g.customerIds.some(id => typeof id !== 'string'))) throw Error('Invalid saved subscription groups');
  const current = new Map(tracked.map(u => [u.id, u.email]));
  return { groups: groups.map(g => ({ ...g, customerIds: [...new Set(g.customerIds)].filter(id => current.has(id)) })), tracked, current };
}

function present(groups: Group[], current: Map<string, string>) {
  return groups.map(g => ({ id: g.id, name: g.name, emails: g.customerIds.flatMap(id => current.get(id) ?? []) }));
}

export async function GET() {
  const session = await requireReseller();
  if (!session) return json({ error: 'دسترسی غیرمجاز' }, 401);
  if (!await getResellerWithAccess(session.uid)) return json({ error: 'حساب فعال نیست' }, 403);
  try {
    const { groups, current } = await readGroups(session.uid);
    return json({ groups: present(groups, current) });
  } catch (error) {
    console.error('read subscription groups failed', error);
    return json({ error: 'گروه‌های اشتراک قابل دریافت نیستند' }, 500);
  }
}

export async function POST(request: Request) {
  const session = await requireReseller();
  if (!session) return json({ error: 'دسترسی غیرمجاز' }, 401);
  const input = await request.json().catch(() => null);
  const action = input?.action;
  if (!['create', 'rename', 'delete', 'add', 'remove'].includes(action)) return json({ error: 'عملیات گروه نامعتبر است' }, 400);
  const name = typeof input.name === 'string' ? input.name.trim().normalize('NFC') : '';
  if (['create', 'rename'].includes(action) && (!name || name.length > 40 || /[\p{Cc}]/u.test(name))) {
    return json({ error: 'نام گروه را با حداکثر ۴۰ حرف وارد کنید' }, 400);
  }
  if (['add', 'remove'].includes(action) &&
      (!Array.isArray(input.emails) || !input.emails.length || input.emails.length > 50 || input.emails.some((email: unknown) => typeof email !== 'string' || !email))) {
    return json({ error: 'بین ۱ تا ۵۰ اشتراک را انتخاب کنید' }, 400);
  }

  return withResellerLock(session.uid, async () => {
    if (!await getResellerWithAccess(session.uid)) return json({ error: 'حساب فعال نیست' }, 403);
    try {
      const { groups, tracked, current } = await readGroups(session.uid);
      const group = action === 'create' ? undefined : groups.find(g => g.id === input.id);
      if (action !== 'create' && !group) return json({ error: 'گروه اشتراک پیدا نشد' }, 404);
      if (['create', 'rename'].includes(action) && groups.some(g => g.id !== group?.id && g.name.toLowerCase() === name.toLowerCase())) {
        return json({ error: 'گروهی با این نام وجود دارد' }, 409);
      }

      let next = groups;
      if (action === 'create') {
        next = [...groups, { id: randomUUID(), name, customerIds: [] }];
      } else if (action === 'delete') {
        next = groups.filter(g => g !== group);
      } else if (action === 'rename' && group) {
        group.name = name;
      } else if (group) {
        const requested = new Set<string>(input.emails);
        const members = tracked.filter(u => requested.has(u.email)).map(u => u.id);
        if (members.length !== requested.size) return json({ error: 'یکی از اشتراک‌های انتخابی در این نمایندگی پیدا نشد' }, 404);
        const memberSet = new Set(members);
        group.customerIds = action === 'add' ? [...new Set([...group.customerIds, ...members])] : group.customerIds.filter(id => !memberSet.has(id));
      }

      const key = keyFor(session.uid);
      const value = JSON.stringify(next);
      await db.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
      return json({ groups: present(next, current) });
    } catch (error) {
      console.error('subscription group mutation failed', error);
      return json({ error: 'تغییر گروه ذخیره نشد. دوباره تلاش کنید.' }, 500);
    }
  });
}
