"use client";

import { ThemeToggle } from "@/components/panel/theme";
import { LanguagePicker, translate as uiText, useLanguage as useDisplayLanguage } from "@/components/panel/language";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import QRCode from "react-qr-code";
import { PvLogo, faNum } from "@/components/panel/shared";
import type { PortalData } from "@/lib/user-portal";
import { buildV2BoxSubscriptionLink } from "@/lib/v2box-subscription";
import {
  Link2,
  Copy,
  QrCode,
  Smartphone,
  MonitorSmartphone,
  CheckCircle2,
  XCircle,
  Clock,
  Wifi,
  WifiOff,
  RefreshCw,
  Download,
  Apple,
  AppWindow,
} from "lucide-react";

const guides = {
  android: { label: 'اندروید', text: 'در v2rayNG وارد گروه‌های اشتراک شوید، گروه جدید بسازید و لینک کپی‌شده را در قسمت URL بگذارید. سپس «به‌روزرسانی اشتراک» را بزنید.', app: 'v2rayNG' },
  ios: { label: 'آیفون و آیپد', text: 'در V2Box از دکمهٔ «افزودن با نام در V2Box» کمک بگیرید. در Streisand از دکمهٔ +، گزینهٔ افزودن اشتراک را انتخاب کنید و لینک را وارد کنید.', app: 'V2Box' },
  desktop: { label: 'کامپیوتر', text: 'در Hiddify گزینهٔ افزودن پروفایل از کلیپ‌بورد را بزنید. پس از افزودن، پروفایل را انتخاب و متصل کنید.', app: 'Hiddify' },
};

const APPS = [
  { name: "v2rayNG", platform: "اندروید", icon: <Smartphone className="h-5 w-5" />, url: "https://play.google.com/store/apps/details?id=com.v2ray.ang", note: "پیشنهادی اندروید" },
  { name: "Hiddify", platform: "اندروید / iOS / ویندوز", icon: <MonitorSmartphone className="h-5 w-5" />, url: "https://hiddify.com/download", note: "همه‌کاره" },
  { name: "Streisand", platform: "iOS / مک", icon: <Apple className="h-5 w-5" />, url: "https://apps.apple.com/us/app/streisand/id6377664703", note: "پیشنهادی آیفون" },
  { name: "V2Box", platform: "iOS", icon: <Apple className="h-5 w-5" />, url: "https://apps.apple.com/us/app/v2box/id6446814670", note: "جایگزین iOS" },
  { name: "v2rayN", platform: "ویندوز", icon: <AppWindow className="h-5 w-5" />, url: "https://github.com/2dust/v2rayN/releases", note: "پیشنهادی ویندوز" },
  { name: "NekoBox", platform: "ویندوز", icon: <AppWindow className="h-5 w-5" />, url: "https://github.com/MatsuriDayo/nekoray/releases", note: "جایگزین ویندوز" },
];

export function PortalClient({ data }: { data: PortalData }) {
  useDisplayLanguage();
  const [qr, setQr] = useState<string | null>(null);
  const [copied, setCopied] = useState("");
  const [device, setDevice] = useState<keyof typeof guides>("android");

  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const lastRead = useRef(Date.now());
  useEffect(() => {
    function onReturn() {
      if (document.visibilityState !== 'visible' || refreshing || Date.now() - lastRead.current < 5000) return;
      lastRead.current = Date.now();
      startTransition(() => router.refresh());
    }
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('pageshow', onReturn);
    return () => {
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('pageshow', onReturn);
    };
  }, [router, refreshing]);

  if (!data.found) {
    return (
      <main className="min-h-screen flex items-center justify-center p-4">
        <Card className="bg-card card-soft max-w-sm w-full">
          <CardContent className="p-8 text-center space-y-3">
            <div className="flex justify-center gap-2"><LanguagePicker /><ThemeToggle /></div>
            <XCircle className="h-12 w-12 text-red-400 mx-auto" />
            <h1 className="font-extrabold text-lg">{uiText("اشتراک یافت نشد")}</h1>
            <p className="text-sm text-muted-foreground">{uiText("این لینک نامعتبر است یا اشتراک حذف شده. با پشتیبانی خودتان تماس بگیرید.")}</p>
          </CardContent>
        </Card>
      </main>
    );
  }

  const subUrl = data.subLink || '';
  const v2boxLink = buildV2BoxSubscriptionLink(data.subLink, data.email);

  function copy(text: string, label: string) {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(text);
      setTimeout(() => setCopied(""), 1500);
    });
  }

  const usagePct = data.usagePct ?? 0;
  const unlimited = data.totalGB <= 0;

  return (
    <main className="pv-portal min-h-screen py-8 px-4 relative">

      <div className="relative mx-auto max-w-2xl space-y-4">
        {/* هدر برند */}
        <header className="pv-portal-header">
          <div className="pv-portal-tools"><LanguagePicker /><ThemeToggle /></div>
          <PvLogo size={40} />
          <div>
            <h1 className="text-lg font-extrabold">{data.brandName}</h1>
            <div className="text-[11px] text-muted-foreground">{uiText("صفحه اشتراک شما — همیشه به‌روز")}</div>
          </div>
        </header>

        {/* وضعیت کاربر */}
        <Card className="bg-card card-soft">
          <CardContent className="p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs text-muted-foreground">{uiText("کاربر")}</div>
                <bdi className="font-extrabold text-lg" dir="ltr">{data.email}</bdi>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" size="sm" variant="outline" disabled={refreshing} aria-busy={refreshing}
                  onClick={() => { lastRead.current = Date.now(); startTransition(() => router.refresh()); }}>
                  <RefreshCw className={refreshing ? "h-4 w-4 animate-spin" : "h-4 w-4"} />
                  {uiText("به‌روزرسانی اشتراک")}
                </Button>
                <Badge variant="outline" className={data.enable ? "tone-ok" : "tone-danger"}>
                  {data.enable ? <Wifi className="h-3.5 w-3.5 me-1" /> : <WifiOff className="h-3.5 w-3.5 me-1" />}
                  {data.enable ? uiText("فعال") : uiText("غیرفعال")}
                </Badge>
              </div>
            </div>

            {/* مصرف */}
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-1 text-sm">
                <span className="text-muted-foreground">{uiText("مصرف ترافیک")}</span>
                <span dir="ltr" className="font-semibold">
                  {faNum(data.usedGB)} / {unlimited ? "∞" : faNum(data.totalGB)} GB
                </span>
              </div>
              {!unlimited && <div role="meter" aria-label={uiText("مصرف ترافیک")} aria-valuenow={Math.min(100, Math.max(0, usagePct))}
                aria-valuemin={0} aria-valuemax={100} className="h-2.5 w-full rounded-full bg-muted overflow-hidden" dir="ltr">
                <div
                  className={`h-full rounded-full transition-all ${
                    usagePct >= 90
                      ? "bg-[linear-gradient(90deg,#ef4444,#f87171)]"
                      : usagePct >= 75
                        ? "bg-[linear-gradient(90deg,#f59e0b,#fbbf24)]"
                        : "bg-[var(--brand)]"
                  }`}
                  style={{ width: `${Math.min(100, Math.max(0, usagePct))}%` }}
                />
              </div>}
              {!unlimited && <div className="text-xs text-muted-foreground">{faNum(usagePct)}{uiText("٪ مصرف شده")}</div>}
            </div>

            {/* انقضا و لوکیشن */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="rounded-xl border border-border p-3 flex items-center gap-2.5">
                <Clock className="h-4 w-4 text-[var(--brand)]" />
                <div>
                  <div className="text-[11px] text-muted-foreground">{uiText("انقضا")}</div>
                  <div className="text-sm font-bold">
                    {data.expiryTime <= 0
                      ? uiText("نامحدود")
                      : data.daysLeft !== undefined && data.daysLeft < 0
                        ? uiText("منقضی شده")
                        : uiText("{0} روز مانده", faNum(data.daysLeft ?? 0))}
                  </div>
                </div>
              </div>
              <div className="rounded-xl border border-border p-3 flex items-center gap-2.5">
                <CheckCircle2 className="h-4 w-4 text-[var(--brand-orange)]" />
                <div>
                  <div className="text-[11px] text-muted-foreground">{uiText("لوکیشن‌ها")}</div>
                  <div className="text-sm font-bold" dir="ltr">{data.locations.join(" · ") || "-"}</div>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* لینک اشتراک */}
        <Card className="bg-card card-soft">
          <CardContent className="p-5 space-y-3">
            <h2 className="font-bold text-sm flex items-center gap-1.5">
              <Link2 className="h-4 w-4 text-[var(--brand)]" /> {uiText("لینک اشتراک")}
            </h2>
            <p className="text-xs text-muted-foreground leading-5">
              {uiText("در اپ (V2RayNG / Streisand / Hiddify) گزینه «افزودن از اشتراک» را بزنید و این لینک را وارد کنید — همه لوکیشن‌ها خودکار اضافه و به‌روز می‌شوند.")}
            </p>
            <code dir="ltr" className="block bg-muted rounded-lg px-3 py-2.5 font-mono text-[10px] break-all border border-border">
              {subUrl}
            </code>
            <div className="flex flex-wrap gap-2">
              {v2boxLink && (
                <Button size="sm" variant="outline" asChild>
                  <a href={v2boxLink}><Smartphone className="h-3.5 w-3.5" /> {uiText("افزودن با نام در V2Box")}</a>
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={() => copy(subUrl, "sub")}>
                {copied === subUrl ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />} {uiText("کپی")}
              </Button>
              <Button size="sm" variant="outline" aria-expanded={qr === "sub"} onClick={() => setQr(qr === "sub" ? null : "sub")}>
                <QrCode className="h-3.5 w-3.5" /> {uiText("نمایش QR")}
              </Button>
            </div>
            {v2boxLink && (
              <p className="text-xs text-muted-foreground leading-5">
                {uiText("اگر اشتراک قبلاً در V2Box اضافه شده، از منوی همان اشتراک نام آن را به نام کاربر تغییر دهید.")}
              </p>
            )}
            {qr === "sub" && (
              <div className="flex justify-center p-3 bg-card rounded-xl border border-border">
                <QRCode value={subUrl} size={200} />
              </div>
            )}
          </CardContent>
        </Card>

        {/* لینک‌های مستقیم */}
        {data.links.length > 0 && (
          <Card className="bg-card card-soft">
            <CardContent className="p-5 space-y-3">
              <h2 className="font-bold text-sm flex items-center gap-1.5">
                <Download className="h-4 w-4 text-[var(--brand-orange)]" /> {uiText("کانفیگ‌های مستقیم")}
              </h2>
              <div className="space-y-2">
                {data.links.map((l, i) => (
                  <div key={i} className="rounded-xl border border-border p-2.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Badge variant="secondary" className="text-[10px]" dir="ltr">{l.protocol}</Badge>
                        <span className="text-xs font-semibold truncate" dir="ltr">{l.remark}</span>
                      </div>
                      <div className="flex gap-1">
                        <Button size="icon" variant="ghost" aria-label={uiText("کپی") + " " + l.remark} onClick={() => copy(l.uri, `l${i}`)}>
                          {copied === l.uri ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                        </Button>
                        <Button size="icon" variant="ghost" aria-label={uiText("نمایش QR") + " " + l.remark} aria-expanded={qr === `l${i}`} onClick={() => setQr(qr === `l${i}` ? null : `l${i}`)}>
                          <QrCode className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                    {qr === `l${i}` && (
                      <div className="flex justify-center p-2 bg-card rounded-lg border border-border">
                        <QRCode value={l.uri} size={180} />
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-muted-foreground">
                {uiText("روش ساده‌تر: فقط لینک اشتراک بالا را در اپ وارد کنید — نیازی به کانفیگ‌های تکی نیست.")}
              </p>
            </CardContent>
          </Card>
        )}

        <Card className="bg-card card-soft">
          <CardContent className="p-5 space-y-3">
            <h2 className="font-bold text-sm">{uiText("راهنمای اتصال")}</h2>
            <div className="flex flex-wrap gap-2" aria-label={uiText("نوع دستگاه")}>
              {(Object.keys(guides) as (keyof typeof guides)[]).map(key => <Button key={key} size="sm" variant={device === key ? 'default' : 'outline'} aria-pressed={device === key} onClick={() => setDevice(key)}>{uiText(guides[key].label)}</Button>)}
            </div>
            <p className="text-sm leading-6 text-muted-foreground">{uiText(guides[device].text)}</p>
            <div className="flex flex-wrap gap-2">
              <Button asChild size="sm" variant="outline"><a href={APPS.find(app => app.name === guides[device].app)?.url} target="_blank" rel="noreferrer">{uiText("دانلود")} {guides[device].app}</a></Button>
              {data.supportUrl && <Button asChild size="sm"><a href={data.supportUrl} target="_blank" rel="noreferrer">{uiText("پیام به پشتیبانی")}</a></Button>}
            </div>
          </CardContent>
        </Card>

        {/* اپ‌ها */}
        <Card className="bg-card card-soft">
          <CardContent className="p-5 space-y-3">
            <h2 className="font-bold text-sm flex items-center gap-1.5">
              <Smartphone className="h-4 w-4 text-[var(--brand)]" /> {uiText("دانلود اپلیکیشن‌ها")}
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {APPS.map((a) => (
                <a
                  key={a.name}
                  href={a.url}
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center gap-3 rounded-xl border border-border p-3 hover:border-[var(--brand)]/50 hover:bg-[var(--brand-soft)]/40 transition-colors"
                >
                  <span className="h-10 w-10 rounded-lg bg-[var(--brand-soft)] flex items-center justify-center text-[var(--brand-deep)]">{a.icon}</span>
                  <span className="min-w-0">
                    <span className="block text-sm font-bold" dir="ltr">{a.name}</span>
                    <span className="block text-[11px] text-muted-foreground">{uiText(a.platform)} — {uiText(a.note)}</span>
                  </span>
                </a>
              ))}
            </div>
          </CardContent>
        </Card>

        <p className="text-center text-[11px] text-muted-foreground pb-4">
          {data.brandName} © {new Date().getFullYear()} {uiText("— این صفحه اختصاصی شماست؛ با دیگران به اشتراک نگذارید.")}
        </p>
      </div>
    </main>
  );
}
