import { randomBytes } from 'node:crypto';
import { db } from '@/lib/db';
import { requireReseller } from '@/lib/session';
import { getResellerWithAccess, withResellerLock } from '@/lib/reseller-helpers';
import { getQuotaState } from '@/lib/accounting-ops';
import { BYTES_PER_GIB, isTrafficQuotaGB } from '@/lib/traffic-quota';
import { bridge, catalog, connection, granted } from '@/lib/openvpn-client';
import { accounts, accountKey, details, job, record, save, type Account } from '@/lib/openvpn-ledger';

const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers });
const fail = (error: string, status = 400) => reply({ error }, status);
const denied = () => fail('اجازهٔ دسترسی به این حساب یا نود را ندارید', 403);
export async function GET() {
  const session = await requireReseller();
  if (!session) return fail('دسترسی غیرمجاز', 401);
  const owner = await getResellerWithAccess(session.uid);
  if (!owner) return denied();
  const nodes = await granted(owner.id, await connection());
  const users = await accounts(owner.id);
  const q = await getQuotaState(owner.id, owner);
  return reply({ nodes, users: users.map(details).reverse(), remaining: q.unlimited ? null : q.remaining,
    usageBilling: !!q.usageBilling, blocked: !!q.usageBlocked });
}
export async function POST(req: Request) {
  const session = await requireReseller();
  if (!session) return fail('دسترسی غیرمجاز', 401);
  const b = await req.json().catch(() => null);
  if (!b || typeof b.request !== 'string' || !/^[0-9a-f-]{36}$/.test(b.request) ||
      !['create','file','status'].includes(b.op)) return fail('درخواست نامعتبر است');
  return withResellerLock(session.uid, async () => {
    const owner = await getResellerWithAccess(session.uid);
    const config = await connection();
    if (!owner || !config) return denied();
    const [rows, nodes, q] = await Promise.all([accounts(owner.id), granted(owner.id, config), getQuotaState(owner.id, owner)]);
    let a = rows.find(x => x.request === b.request);
    if (b.op === 'create') {
      if (typeof b.alias !== 'string' || !/^[a-zA-Z0-9_-]{1,32}$/.test(b.alias) || !isTrafficQuotaGB(b.gb) || b.gb <= 0 ||
          !Number.isInteger(b.days) || b.days < 1 || b.days > 3650) return fail('نام، حجم یا مدت بسته معتبر نیست');
      const node = nodes.find(n => n.id === b.node);
      if (!node) return denied();
      if (a && (a.alias !== b.alias || a.node !== b.node || a.label !== node.name ||
          a.limit !== b.gb * BYTES_PER_GIB || a.days !== b.days)) return fail('مشخصات درخواست تغییر کرده است', 409);
      if (a?.identity) return reply({ account: details(a) });
      if (q.usageBlocked || (!a && !q.usageBilling && !q.unlimited && q.remaining < b.gb))
        return fail('اعتبار کافی نیست یا آمار مصرف هنوز تأیید نشده است', 409);
      if (!a && rows.some(x => x.alias.toLowerCase() === b.alias.toLowerCase())) return fail('این نام قبلاً ثبت شده است', 409);
      const live = await catalog(config).catch(() => []);
      if (!live.some(n => n.id === node.id && n.name === node.name)) return fail('نود در دسترس نیست', 503);
      if (!a) {
        // OV expiry_date is inclusive and its API truncates Unix seconds to a UTC date.
        a = { owner: owner.id, request: b.request, alias: b.alias, remote: 'pv_' + randomBytes(16).toString('hex'),
          node: node.id, label: node.name, limit: b.gb * BYTES_PER_GIB, days: b.days,
          expire: (Math.floor(Date.now() / 86400000) + b.days - 1) * 86400,
          used: 0, sampled: 0, status: 'pending', enabled: false } satisfies Account;
        // Reserve before sending. A lost response is recoverable only under this server-generated name.
        await db.setting.create({ data: { key: accountKey(a), value: JSON.stringify(a) } });
      }
      if (a.manual || a.expire + 86400 <= Date.now()/1000) return denied();
      const [result] = await bridge(config, [job(a, 'create')]).catch(() => []);
      if (!result || !record(a, result)) return reply({ account: details(a) }, 202);
      await save(a);
      return reply({ account: details(a) }, 201);
    }
    if (!a?.identity || !nodes.some(n => n.id === a!.node && n.name === a!.label)) return denied();
    if (b.op === 'status' && typeof b.enabled !== 'boolean') return fail('وضعیت معتبر نیست');
    if (b.op === 'file' || b.enabled) {
      if (q.usageBlocked || a.drift || a.used >= a.limit || a.expire + 86400 <= Date.now()/1000 ||
          (b.op === 'file' && (a.manual || a.held))) return fail('وضعیت یا اعتبار اشتراک را بررسی کنید', 409);
    }
    if (b.op === 'status' && !b.enabled) {
      a.manual = true; a.held = false;
      await save(a);
    }
    const [r] = await bridge(config, [job(a, b.op, b.enabled)]).catch(() => []);
    if (!r || !record(a, r)) return fail('وضعیت حساب از سرور تأیید نشد', 502);
    if (b.op === 'status') { a.manual = !b.enabled; a.held = false; }
    await save(a);
    if (b.op === 'status') return reply({ account: details(a) });
    if (!r.profile) return fail('فایل اتصال در دسترس نیست', 502);
    return new Response(new Uint8Array(Buffer.from(r.profile, 'base64')), { headers: {
      ...headers, 'Content-Type': 'application/x-openvpn-profile', 'Content-Disposition': 'attachment; filename="' + a.alias + '.ovpn"',
    } });
  });
}
