import { writeGrant, GrantError } from '@/lib/openvpn-grants';
import { db } from '@/lib/db';
import { operationInstallation } from '@/lib/operation-installation';
import { requireAdmin } from '@/lib/session';
import { encryptSecret } from '@/lib/crypto';
import { getResellerWithAccess, withResellerLock } from '@/lib/reseller-helpers';
import { catalog, connection, connectionKey, grantKey, type Connection } from '@/lib/openvpn-client';
import { logActivity } from '@/lib/logger';

const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
const fail = (error: string, status = 400) => reply({ error }, status);
async function view(config: Connection | null) {
  const rows = await db.setting.findMany({ where: { key: { startsWith: 'ov.grant:' } } });
  return reply({ origin: config?.origin ?? '', nodes: config?.nodes ?? [],
    grants: Object.fromEntries(rows.map(r => [r.key.slice(grantKey('').length), JSON.parse(r.value)])) });
}
export async function GET() {
  if (!await requireAdmin()) return fail('دسترسی غیرمجاز', 401);
  return view(await connection());
}
export async function POST(req: Request) {
  const admin = await requireAdmin();
  if (!admin) return fail('دسترسی غیرمجاز', 401);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return fail('درخواست نامعتبر است');
  return withResellerLock('ov:configuration', async () => {
    const existing = await connection();
    if (body.op === 'connect') {
      if (typeof body.origin !== 'string' || typeof body.key !== 'string') return fail('آدرس و کلید را وارد کنید');
      let endpoint: URL;
      try { endpoint = new URL(body.origin.trim()); } catch { return fail('آدرس معتبر نیست'); }
      if (endpoint.protocol !== 'https:' || endpoint.pathname !== '/' || endpoint.search || endpoint.hash ||
          endpoint.username || endpoint.password) return fail('فقط آدرس اصلی HTTPS را وارد کنید');
      if (existing && existing.origin !== endpoint.origin) return fail('برای حفظ مالکیت حساب‌ها، تغییر سرور مجاز نیست.', 409);
      const key = body.key.trim();
      if ((key || !existing) && !/^[!-~]{32,512}$/.test(key)) return fail('کلید اتصال معتبر نیست');
      const installation = operationInstallation(true);
      if (!installation || (!key && existing?.installation !== installation)) return fail('کلید اتصال را روی این نصب دوباره وارد کنید', 409);
      const config: Connection = { installation, origin: endpoint.origin, secret: key ? encryptSecret(key) : existing!.secret, nodes: [] };
      try { config.nodes = await catalog(config); } catch { return fail('ارتباط با OpenVPN تأیید نشد. آدرس، کلید و نودها را بررسی کنید.', 502); }
      const value = JSON.stringify(config);
      await db.setting.upsert({ where: { key: connectionKey }, create: { key: connectionKey, value }, update: { value } });
      await logActivity({ actorType: 'ADMIN', actorName: admin.username, action: 'اتصال OpenVPN', detail: 'نودهای فعال ' + config.nodes.length });
      return view(config);
    }
    if (body.op !== 'grant' || !existing || typeof body.owner !== 'string' || !/^[\w-]{1,100}$/.test(body.owner) ||
        !Array.isArray(body.nodes) || !body.nodes.every(Number.isSafeInteger)) return fail('درخواست نامعتبر است');
    return withResellerLock(body.owner, async () => {
      const owner = await getResellerWithAccess(body.owner);
      if (!owner) return fail('نماینده فعال نیست', 409);
      const allowed = existing.nodes.filter(n => body.nodes.includes(n.id));
      if (allowed.length !== body.nodes.length) return fail('نود انتخابی معتبر نیست');
      try {
        await db.$transaction(async tx => {
          // Keep existing API clients that sent only numeric node IDs working.
          const current = await tx.setting.findUnique({ where: { key: grantKey(owner.id) } });
          const expected = body.expected === undefined ? JSON.parse(current?.value ?? '[]') : body.expected;
          const selected = body.selected === undefined ? allowed : body.selected;
          if (!Array.isArray(selected) || selected.length !== allowed.length ||
            selected.some(n => !allowed.some(a => a.id === n?.id && a.name === n?.name))) {
            throw new GrantError('نود انتخابی معتبر نیست');
          }
          await writeGrant(tx, owner.id, { expected, selected });
        });
      } catch (e) {
        if (e instanceof GrantError) return fail(e.message, e.status);
        throw e;
      }
      await logActivity({ actorType: 'ADMIN', actorName: admin.username, resellerId: owner.id,
        action: 'دسترسی OpenVPN', detail: owner.username + ' | ' + allowed.length });
      return view(existing);
    });
  });
}
