"use client";

import { translate as uiText, useLanguage as useDisplayLanguage } from "@/components/panel/language";

import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BookOpen, Eye, EyeOff } from "lucide-react";
import Link from "next/link";
import { forwardRef, useState, type ReactNode } from "react";

export function PanelGuideLink() {
  return (
    <Button asChild size="sm" variant="outline">
      <Link href="/guide/reseller-operations" prefetch={false}>
        <BookOpen className="h-4 w-4" aria-hidden /><span className="sr-only sm:not-sr-only"><T text="راهنما"/></span>
      </Link>
    </Button>
  );
}

/** فرمت تاریخ شمسی */
import {T,displayLocale,displayCalendar} from './language';
export function faDate(ts: number | string | Date): string {
  try {
    const d = new Date(ts);
    return new Intl.DateTimeFormat(displayLocale(), {
      calendar: displayCalendar(), timeZone: "Asia/Tehran",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(d);
  } catch {
    return String(ts);
  }
}

/** عدد فارسی */
export function faNum(n: number | string): string {
  return Number(n || 0).toLocaleString(displayLocale());
}

const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";

/** تبدیل ارقام فارسی/عربی به لاتین — کیبورد فارسی موبایل را هم می‌پذیرد */
export function toLatinDigits(s: string): string {
  return s.replace(/[۰-۹٠-٩]/g, (ch) => {
    const f = FA_DIGITS.indexOf(ch);
    if (f >= 0) return String(f);
    return String(AR_DIGITS.indexOf(ch));
  });
}

/** پارس مقدار ورودی عددی در لحظه ثبت — ارقام فارسی/لاتین، بدون خطا مقدار ۰ */
export function parseNumberInput(v: string): number {
  const clean = toLatinDigits(v || "").replace(/[^0-9.]/g, "");
  const n = Number(clean);
  return Number.isFinite(n) ? n : 0;
}

export type NumberInputProps = Omit<React.ComponentProps<"input">, "type" | "value" | "onChange"> & {
  value: string; // مقدار خام نمایشی (ارقام فارسی مجاز) — تبدیل به عدد فقط در لحظه ثبت
  onValueChange: (v: string) => void;
  allowDecimal?: boolean;
};

/**
 * ورودی عددی سازگار با همه مرورگرهای موبایل:
 * - type="text" + inputMode عددی → کیبورد عددی باز می‌شود ولی ارقام فارسی کیبورد فارسی هم تایپ می‌شود
 * - حین تایپ هیچ بازنویسی/نرمال‌سازی انجام نمی‌شود (بدون پرش نشانگر)
 * - کاراکترهای غیرمجاز فقط در همان لحظه حذف می‌شوند (کیبورد عددی موبایل اصلاً تولیدشان نمی‌کند)
 * - نرمال‌سازی ارقام فارسی به لاتین فقط در blur و در لحظه ثبت (parseNumberInput)
 */
export const NumberInput = forwardRef<HTMLInputElement, NumberInputProps>(
  function NumberInput({ value, onValueChange, allowDecimal = false, className, onBlur, ...props }, ref) {
    return (
      <Input
        ref={ref}
        type="text"
        dir="ltr"
        inputMode={allowDecimal ? "decimal" : "numeric"}
        className={`latin-input ${className || ""}`}
        value={value}
        onChange={(e) => {
          // حذف فقط کاراکترهای قطعاً نامعتبر — ارقام فارسی دست‌نخورده می‌مانند
          const cleaned = e.target.value.replace(allowDecimal ? /[^0-9۰-۹٠-٩.]/g : /[^0-9۰-۹٠-٩]/g, "");
          if (cleaned !== e.target.value) {
            // بازنویسی فقط وقتی کاراکتر نامعتبری تایپ شده باشد
            const el = e.target;
            const pos = el.selectionStart ?? cleaned.length;
            const removed = e.target.value.length - cleaned.length;
            onValueChange(cleaned);
            requestAnimationFrame(() => {
              try { el.setSelectionRange(Math.max(0, pos - removed), Math.max(0, pos - removed)); } catch { /* نه در همه مرورگرها */ }
            });
          } else {
            onValueChange(cleaned);
          }
        }}
        onBlur={(e) => {
          // نرمال‌سازی نمایش در خروج از فیلد — پرش نشانگر در blur بی‌اهمیت است
          const normalized = toLatinDigits(value);
          if (normalized !== value) onValueChange(normalized);
          onBlur?.(e);
        }}
        {...props}
      />
    );
  }
);

/** تاریخ انقضا با برچسب وضعیت */
export function expiryLabel(expiryTime: number | null): { text: string; tone: "ok" | "warn" | "danger" | "muted" } {
  if (expiryTime === null) return { text: uiText("در حال دریافت"), tone: "muted" };
  if (expiryTime < 0) return { text: uiText("{0} روز از اولین اتصال", faNum(Math.ceil(Math.abs(expiryTime) / 86400000))), tone: "ok" };
  if (!expiryTime) return { text: uiText("نامحدود"), tone: "muted" };
  const days = Math.ceil((expiryTime - Date.now()) / 86400000);
  if (days < 0) return { text: uiText("منقضی ({0} روز پیش)", Math.abs(days)), tone: "danger" };
  if (days <= 3) return { text: uiText("{0} روز مانده", days), tone: "warn" };
  return { text: uiText("{0} روز مانده", days), tone: "ok" };
}

/** مصرف ترافیک — 0 گیگ واقعی است نه نامحدود */
export function formatUsageGB(gb: number): string {
  return faNum(Math.round(gb * 100) / 100) + uiText(" گیگ");
}

export function gbLabel(gb: number): string {
  if (gb > 0 && gb < 1) return uiText("{0} مگابایت", faNum(Math.round(gb * 1024 * 100) / 100));
  return gb > 0 ? uiText("{0} گیگ", faNum(Math.round(gb * 100) / 100)) : uiText("نامحدود");
}

export function TrafficBar({ used, total }: { used: number | null; total: number }) {
  useDisplayLanguage();
  if (used === null) return <div className="min-w-32 text-xs text-muted-foreground">{uiText("در حال دریافت مصرف…")}</div>;
  const unlimited = total <= 0;
  const unitsPerGiB = total > 0 && total < 1 ? 1024 : 1;
  const pct = unlimited ? Math.min(100, used * 2) : Math.min(100, (used / total) * 100);
  const tone =
    pct >= 95
      ? "bg-[linear-gradient(90deg,#ef4444,#f87171)]"
      : pct >= 75
        ? "bg-[linear-gradient(90deg,#f59e0b,#fbbf24)]"
        : "bg-[linear-gradient(90deg,#0f9e99,#2dd4bf)]";
  return (
    <div className="min-w-32 space-y-1.5">
      <div className="text-xs text-muted-foreground" dir="ltr">
        <span className="font-semibold text-foreground">{faNum(Math.round(used * unitsPerGiB * 100) / 100)}</span>
        {" / "}
        {unlimited ? "∞" : faNum(Math.round(total * unitsPerGiB * 100) / 100)} {unitsPerGiB === 1024 ? "MB" : "GB"}
      </div>
      <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-500 ${unlimited && used === 0 ? "bg-muted-foreground/40" : tone}`}
          style={{ width: `${unlimited && used === 0 ? 4 : pct}%` }}
        />
      </div>
    </div>
  );
}

export function StatCard({
  title,
  value,
  sub,
  icon,
  tone = "default",
}: {
  title: string;
  value: ReactNode;
  sub?: string;
  icon?: ReactNode;
  tone?: "default" | "brand" | "orange" | "success" | "warning" | "danger";
}) {
  const styles: Record<string, { chip: string; text: string }> = {
    default: { chip: "tone-muted", text: "text-foreground" },
    brand: { chip: "tone-brand", text: "text-[var(--brand-deep)]" },
    orange: { chip: "tone-orange", text: "text-[var(--brand-orange)]" },
    success: { chip: "tone-ok", text: "text-emerald-600 dark:text-emerald-400" },
    warning: { chip: "tone-warn", text: "text-amber-600 dark:text-amber-400" },
    danger: { chip: "tone-danger", text: "text-red-500 dark:text-red-400" },
  };
  const s = styles[tone] || styles.default;
  return (
    <Card className="bg-card card-soft border-border/70 hover:border-[var(--brand)]/40 transition-colors">
      <CardContent className="p-4 sm:p-5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] text-muted-foreground font-medium">{title}</span>
          {icon && (
            <span className={`h-8 w-8 rounded-lg flex items-center justify-center ${s.chip}`}>{icon}</span>
          )}
        </div>
        <div className={`mt-2.5 text-2xl font-extrabold tracking-tight ${s.text}`}>{value}</div>
        {sub && <div className="mt-1 text-xs text-muted-foreground">{sub}</div>}
      </CardContent>
    </Card>
  );
}

export function StatusBadge({ active }: { active: boolean | null }) {
  useDisplayLanguage();
  if (active === null) return <Badge variant="outline" className="tone-muted">{uiText("در حال دریافت")}</Badge>;
  return active ? (
    <Badge className="tone-ok hover:tone-ok" variant="outline">
      {uiText("فعال")}
    </Badge>
  ) : (
    <Badge className="tone-danger hover:tone-danger" variant="outline">
      {uiText("غیرفعال")}
    </Badge>
  );
}

export function ExpiryBadge({ expiryTime }: { expiryTime: number | null }) {
  const { text, tone } = expiryLabel(expiryTime);
  const cls =
    tone === "danger"
      ? "tone-danger"
      : tone === "warn"
        ? "tone-warn"
        : tone === "ok"
          ? "tone-ok"
          : "tone-muted";
  return (
    <Badge variant="outline" className={`${cls} hover:bg-transparent`}>
      {text}
    </Badge>
  );
}

export function Spinner({ className = "" }: { className?: string }) {
  return (
    <span
      className={`inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent ${className}`}
    />
  );
}

export { api } from "@/lib/browser-api";

/** ورودی رمز عبور با دکمه نمایش/مخفی‌سازی (علامت چشم) */
export const PasswordInput = forwardRef<HTMLInputElement, React.ComponentProps<"input">>(
  function PasswordInput({ className, ...props }, ref) {
    const [show, setShow] = useState(false);
    return (
      <div className="relative">
        <Input
          ref={ref}
          type={show ? "text" : "password"}
          className={`pe-10 ${className || ""}`}
          {...props}
        />
        <button
          type="button"
          tabIndex={-1}
          onClick={() => setShow((v) => !v)}
          className="absolute inset-y-0 end-0 flex items-center justify-center w-10 text-muted-foreground hover:text-[var(--brand)] transition-colors"
          aria-label={show ? uiText("مخفی کردن رمز") : uiText("نمایش رمز")}
          title={show ? uiText("مخفی کردن رمز") : uiText("نمایش رمز")}
        >
          {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </button>
      </div>
    );
  }
);

/** لوگوی PvNetWork — تصویر واقعی برند */
export function PvLogo({ size = 32, className = "" }: { size?: number; className?: string }) {
  return (
    <span
      className={`inline-flex items-center justify-center overflow-hidden rounded-xl bg-[#14100c] shadow-sm ring-1 ring-black/10 dark:ring-white/10 ${className}`}
      style={{ width: size, height: size }}
    >
      <img src="/logo.webp" alt="PvNetWork" width={size} height={size} className="h-full w-full object-cover" />
    </span>
  );
}
