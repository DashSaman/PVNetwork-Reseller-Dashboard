import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { verifyPasswordAsync, signAccountSession, decryptSecret, type SessionAccount } from "@/lib/crypto";
import { registerLogin } from '@/lib/dashboard-devices';
import { SESSION_COOKIE, sessionExpiry, setDashboardSessionCookie } from "@/lib/session";
import { RESELLER_DISABLED_NOTICE } from "@/lib/auth-state";
import { getSupportMember } from "@/lib/support-members";
import { isAdminManagedReseller } from "@/lib/reseller-ownership";
import { getSupportContact } from "@/lib/support-contact";
import { verifyTotp } from "@/lib/totp";
import { logActivity } from "@/lib/logger";
import { isBlocked, recordFailure, clearFailures, clientIp, LIMITS } from "@/lib/rate-limit";

// اطمینان از وجود اکانت ادمین — هیچ رمز عبور پیش‌فرض ثابتی وجود ندارد.
// The installer supplies this credential. Never print a bootstrap password to service logs.
async function ensureAdmin() {
  const count = await db.adminUser.count();
  if (count === 0) {
    const { hashPassword } = await import("@/lib/crypto");
    const username = process.env.ADMIN_USERNAME || "admin";
    const password = process.env.ADMIN_PASSWORD;
    if (!password) {
      console.warn("[setup] ADMIN_PASSWORD is required to initialize the first administrator");
      return;
    }
    await db.adminUser.create({
      data: { username, password: hashPassword(password) },
    });
  }
}

export async function POST(req: NextRequest) {
  try {
    const input = await req.json().catch(() => null);
    if (!input || typeof input !== "object" || Array.isArray(input)) return NextResponse.json({ error: "بدنهٔ ورود نامعتبر است" }, { status: 400 });
    const { username, password, totpCode } = input as {
      username?: string;
      password?: string;
      totpCode?: string;
    };
    if (typeof username !== "string" || !username.trim() || username.length > 128
      || typeof password !== "string" || !password || password.length > 4096
      || totpCode !== undefined && (typeof totpCode !== "string" || totpCode.length > 32)) {
      return NextResponse.json({ error: "نام کاربری و رمز عبور الزامی است" }, { status: 400 });
    }
    await ensureAdmin();

    // ---- ضد بشکن: مسدودسازی بر اساس نام کاربری و IP ----
    const ip = clientIp(req);
    const unameKey = `u:${username.trim().toLowerCase()}`;
    const ipKey = `ip:${ip}`;
    for (const [key, limit] of [
      [unameKey, LIMITS.MAX_PER_USERNAME],
      [ipKey, LIMITS.MAX_PER_IP],
    ] as const) {
      const st = isBlocked(key);
      if (st.blocked) {
        void logActivity({
          actorType: "ADMIN",
          actorName: username.trim(),
          action: `تلاش ورود مسدود شد (ضد بشکن) — تا ${st.retryAfterSec}s`,
          detail: `ip=${ip}`,
        });
        return NextResponse.json(
          { error: `تلاش‌های ناموفق زیاد بود. ${Math.ceil((st.retryAfterSec || 0) / 60)} دقیقه دیگر تلاش کنید.` },
          { status: 429 }
        );
      }
      void limit; // حد در recordFailure اعمال می‌شود
    }

    // The throttle can change while another sign-in is being verified.
    const check = async (stored: string) => {
      const match = await verifyPasswordAsync(password, stored);
      if (isBlocked(unameKey).blocked || isBlocked(ipKey).blocked) {
        return NextResponse.json({ error: "تلاش‌های ناموفق زیاد است؛ بعداً تلاش کنید." }, { status: 429 });
      }
      if (match === null) return NextResponse.json({ error: "دریافت اطلاعات سرویس موقتاً ممکن نیست؛ دوباره تلاش کنید." },
        { status: 503, headers: { "Retry-After": "2", "Cache-Control": "no-store" } });
      return match;
    };

    /** صدور نشست مشترک */
    const issue = async (role: "ADMIN" | "RESELLER" | "SUPPORT", account: SessionAccount) => {
      const token = signAccountSession(role, account, "dashboard", sessionExpiry());
      const res = NextResponse.json({ role, username: account.username });
      await registerLogin(token, req.headers.get('user-agent') || '').catch(()=>console.warn('[login] device list unavailable'));
      setDashboardSessionCookie(res, token);
      return { res };
    };

    /** گیت دومرحله‌ای — اگر فعال باشد و کد نباشد: need2fa */
    const totpGate = (
      totpEnabled: boolean,
      totpSecret: string | null,
      action: string,
      logCtx: { actorType: "ADMIN" | "RESELLER"; actorName: string; resellerId?: string }
    ): NextResponse | null => {
      if (!totpEnabled) return null;
      if (!totpCode) {
        return NextResponse.json({ need2fa: true }, { status: 200 });
      }
      const secret = totpSecret ? decryptSecret(totpSecret) : "";
      if (!secret || !verifyTotp(secret, totpCode)) {
        recordFailure(unameKey, LIMITS.MAX_PER_USERNAME);
        recordFailure(ipKey, LIMITS.MAX_PER_IP);
        void logActivity({
          ...logCtx,
          action: `${action} — کد دومرحله‌ای اشتباه`,
        });
        return NextResponse.json({ error: "کد ورود دومرحله‌ای اشتباه است", need2fa: true }, { status: 401 });
      }
      return null;
    };

    // بررسی ادمین (تطبیق دقیق + fallback بدون حساسیت به حروف بزرگ/کوچک)
    let admin = await db.adminUser.findUnique({ where: { username: username.trim() } });
    if (!admin) {
      const unameLower = username.trim().toLowerCase();
      const admins = await db.adminUser.findMany();
      admin = admins.find((a) => a.username.toLowerCase() === unameLower) || null;
    }
    const adminMatch = admin && await check(admin.password);
    if (adminMatch && typeof adminMatch !== "boolean") return adminMatch;
    if (admin && adminMatch === true) {
      const gate = totpGate(!!admin.totpEnabled, admin.totpSecret, "ورود ادمین", {
        actorType: "ADMIN",
        actorName: admin.username,
      });
      if (gate) return gate;
      clearFailures(unameKey);
      clearFailures(ipKey);
      const issued = await issue("ADMIN", admin);
      await logActivity({ actorType: "ADMIN", actorName: admin.username, action: "ورود ادمین" });
      return issued.res;
    }

    // بررسی نماینده (تطبیق دقیق + fallback بدون حساسیت به حروف بزرگ/کوچک)
    let reseller = await db.reseller.findUnique({ where: { username: username.trim() } });
    if (!reseller) {
      const unameLower = username.trim().toLowerCase();
      const resellers = await db.reseller.findMany();
      reseller = resellers.find((r) => r.username.toLowerCase() === unameLower) || null;
    }
    const resellerMatch = reseller && await check(reseller.password);
    if (resellerMatch && typeof resellerMatch !== "boolean") return resellerMatch;
    if (reseller && resellerMatch === true) {
      if (!reseller.active || await (await import("@/lib/reseller-ownership")).isAdminManagedReseller(reseller.id)) {
        const { url: supportUrl } = await getSupportContact();
        return NextResponse.json({ error: RESELLER_DISABLED_NOTICE, supportUrl }, {
          status: 403,
          headers: { "Cache-Control": "private, no-store" },
        });
      }
      const gate = totpGate(!!reseller.totpEnabled, reseller.totpSecret, "ورود نماینده", {
        actorType: "RESELLER",
        actorName: reseller.username,
        resellerId: reseller.id,
      });
      if (gate) return gate;
      clearFailures(unameKey);
      clearFailures(ipKey);
      const issued = await issue("RESELLER", reseller);
      await logActivity({
        actorType: "RESELLER",
        actorName: reseller.username,
        action: "ورود نماینده",
        resellerId: reseller.id,
      });
      return issued.res;
    }

    const helper = await getSupportMember(username.trim().toLowerCase());
    const helperMatch = helper && await check(helper.password);
    if (helperMatch && typeof helperMatch !== "boolean") return helperMatch;
    if (helper && helperMatch === true) {
      const owner = await db.reseller.findUnique({ where: { id: helper.resellerId }, select: { active: true } });
      if (!owner?.active || await isAdminManagedReseller(helper.resellerId)) {
        const { url: supportUrl } = await getSupportContact();
        return NextResponse.json({ error: RESELLER_DISABLED_NOTICE, supportUrl }, { status: 403 });
      }
      clearFailures(unameKey);
      clearFailures(ipKey);
      await logActivity({ actorType: "RESELLER", actorName: helper.username, action: "ورود همکار پشتیبانی", resellerId: helper.resellerId });
      return (await issue("SUPPORT", helper)).res;
    }

    // ---- ثبت تلاش ناموفق (ضد بشکن) ----
    const uSt = recordFailure(unameKey, LIMITS.MAX_PER_USERNAME);
    const ipSt = recordFailure(ipKey, LIMITS.MAX_PER_IP);
    const extra = uSt.nowBlocked || ipSt.nowBlocked ? " — دسترسی موقتاً مسدود شد" : "";
    return NextResponse.json(
      { error: "نام کاربری یا رمز عبور اشتباه است" + extra },
      { status: 401 }
    );
  } catch (e) {
    console.error('[login] failed to process request');
    return NextResponse.json({ error: "خطای داخلی سرور" }, { status: 500 });
  }
}
