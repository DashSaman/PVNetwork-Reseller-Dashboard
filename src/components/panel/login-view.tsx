"use client";

import { LoginOrbit } from "./login-orbit";
import { StackPreview } from "./stack-preview";

import { translate as uiText } from "@/components/panel/language";

import { T, LanguagePicker, useLanguage } from "./language";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ShieldCheck, Loader2, Eye, EyeOff, Send, UserRound, LockKeyhole, ArrowRight } from "lucide-react";
import { api, PvLogo } from "./shared";
import { ThemeToggle } from "./theme";
import type { DashboardSessionResponse, LoginNotice, Session } from "./types";

export function LoginView({ onLogin, notice }: { onLogin: (s: Session) => void; notice?: LoginNotice }) {
  useLanguage();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [need2fa, setNeed2fa] = useState(false);
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<LoginNotice | null>();
  const visibleNotice = feedback === undefined ? notice : feedback;
  const [brand, setBrand] = useState("PvNetWork");

  useEffect(() => {
    api<{ brand: string }>("/api/public/brand").then((r) => {
      if (r.ok && r.data?.brand) setBrand(r.data.brand);
    });
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setLoading(true);
    const r = await api<{ need2fa?: boolean }, { need2fa?: boolean; supportUrl?: string }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password, totpCode: totpCode || undefined }),
    });
    setLoading(false);
    if (!r.ok || !r.data) {
      setFeedback({ message: r.error || uiText("ورود ناموفق بود"), supportUrl: r.errorData?.supportUrl });
      if (r.errorData?.need2fa) setNeed2fa(true);
      return;
    }
    if (r.data.need2fa) {
      setNeed2fa(true);
      return;
    }
    const me = await api<DashboardSessionResponse>("/api/auth/me");
    if (me.ok && me.data?.user) onLogin(me.data.user);
    else if (me.data?.notice) setFeedback({ message: me.data.notice, supportUrl: me.data.supportUrl });
  }

  return (
    <main className="pv-login">
      <div className="pv-login-card">
        <aside className="pv-atlas">
          <LoginOrbit />
          <div className="pv-logo-line">
            <PvLogo size={50} />
            <strong><bdi translate="no">{brand}</bdi></strong>
          </div>
          <StackPreview placement="login" />
          <div className="pv-atlas-copy">
            <p>{uiText("مدیریت فروش و نمایندگی")}</p>
            <span>{uiText("با زیرساخت اختصاصی و امن")}</span>
          </div>
        </aside>

        <section className="pv-login-form">
          <div className="pv-login-tools">
            <div className="pv-utility"><LanguagePicker /><ThemeToggle /></div>
          </div>
          <div className="pv-login-fields">
            <div className="pv-access-mark" aria-hidden="true"><ShieldCheck size={25} /></div>
            <h1><T text="ورود به سامانه"/></h1>
            <p className="text-sm text-muted-foreground mt-2 mb-7"><T text="با حساب ادمین یا حساب نماینده وارد شوید"/></p>
          <form onSubmit={submit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="username"><T text="نام کاربری"/></Label>
              <div className="pv-credential" dir="ltr">
                <UserRound size={17} aria-hidden />
                <Input
                id="username" name="username" spellCheck={false} autoCapitalize="none"
                dir="ltr"
                className="latin-input h-11"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="admin"
                autoComplete="username"
                required
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="password"><T text="رمز عبور"/></Label>
              <div className="pv-credential" dir="ltr">
                <LockKeyhole size={17} aria-hidden />
                <Input
                  id="password" name="password"
                  dir="ltr"
                  className="latin-input h-11 pe-11"
                  type={showPass ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  autoComplete="current-password"
                  required
                />
                <button
                  type="button"
                  aria-pressed={showPass}
                  onClick={() => setShowPass((v) => !v)}
                  className="absolute inset-y-0 end-0 flex items-center justify-center w-11 text-muted-foreground hover:text-[var(--brand)] transition-colors"
                  aria-label={showPass ? uiText("مخفی کردن رمز") : uiText("نمایش رمز")}
                  title={showPass ? uiText("مخفی کردن رمز") : uiText("نمایش رمز")}
                >
                  {showPass ? <EyeOff className="h-4.5 w-4.5" /> : <Eye className="h-4.5 w-4.5" />}
                </button>
              </div>
            </div>
            {visibleNotice && (
              <div className="tone-danger border rounded-md px-3 py-2 space-y-2">
                <p role="alert" className="text-sm"><T text={visibleNotice.message}/></p>
                {visibleNotice.supportUrl && (
                  <Button asChild size="sm" variant="outline">
                    <a href={visibleNotice.supportUrl} target="_blank" rel="noopener noreferrer">
                      <Send aria-hidden="true" />
                      {uiText("پیام به پشتیبانی")}
                    </a>
                  </Button>
                )}
              </div>
            )}
            {need2fa && (
              <div className="space-y-2 rounded-xl border border-[var(--brand)]/30 bg-[var(--brand-soft)] p-3">
                <Label htmlFor="totp" className="flex items-center gap-1.5">
                  <ShieldCheck className="h-4 w-4 text-[var(--brand)]" />
                  <T text="کد ورود دومرحله‌ای"/>
                </Label>
                <Input
                  id="totp" name="totp"
                  dir="ltr"
                  className="latin-input h-11 text-center tracking-[0.4em] font-bold"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ""))}
                  placeholder="------"
                />
                <p className="text-[11px] text-muted-foreground"><T text="کد ۶ رقمی اپ Authenticator را وارد کنید"/></p>
              </div>
            )}
            <Button
              type="submit"
              className="w-full h-11 brand-gradient text-white hover:opacity-90 font-bold"
              disabled={loading}
            >
              {loading && <Loader2 className="h-4 w-4 animate-spin" />}
              <T text={need2fa ? uiText("تأیید کد و ورود") : uiText("ورود به پنل")}/>
              {!loading && <ArrowRight className="rtl:rotate-180" size={18} aria-hidden />}
            </Button>
          </form>

          </div>
          <div className="pv-login-foot">
            <ShieldCheck aria-hidden className="size-4" />
            <span>{uiText("سامانه نمایندگی")} <bdi>{brand}</bdi></span>
          </div>
        </section>
      </div>
    </main>
  );
}
