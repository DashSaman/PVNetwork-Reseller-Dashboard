"use client";

import { useId } from "react";
import { displayLocale, translate as uiText, useLanguage as useDisplayLanguage } from "@/components/panel/language";

import { quotaChartModel, type QuotaChartData } from "@/lib/quota-chart";
import { faNum } from "./shared";

const gb = (value: number | null | undefined) => value == null ? uiText("نامشخص") : `${faNum(Math.round(value * 100) / 100)} GB`;

function SalesGauge({data, known}: {data: QuotaChartData; known: boolean}) {
  const gradient = useId().replace(/:/g, "");
  const measured = data.measuredSoldGB ?? data.soldGB;
  const ratio = known && measured > 0 && data.soldButUnusedGB !== null
    ? Math.max(0, Math.min(1, (measured - data.soldButUnusedGB) / measured)) : null;
  const percent = ratio === null ? "—" : ratio.toLocaleString(displayLocale(), {style:"percent",maximumFractionDigits:1});
  const total = data.poolGB === null ? uiText("نامحدود") : gb(data.poolGB);
  return (
    <div className="pv-gauge pv-insight">
      <svg viewBox="0 0 200 180" aria-hidden="true" fill="none">
        <defs>
          <linearGradient id={gradient} x1="0" x2="1" y1="0" y2="1">
            <stop stopColor="var(--plot-2)"/>
            <stop offset=".5" stopColor="var(--plot-0)"/>
            <stop offset="1" stopColor="var(--plot-1)"/>
          </linearGradient>
        </defs>
        <circle cx="100" cy="100" r="95" pathLength="100" stroke="var(--muted-foreground)" opacity=".55"
          strokeWidth="5" strokeDasharray=".16 1.84" transform="rotate(135 100 100)" clipPath={`url(#${gradient}ticks)`}/>
        <clipPath id={gradient+"ticks"}><path d="M0 0H200V200L100 100L0 200Z" transform="rotate(-135 100 100)"/></clipPath>
        <circle cx="100" cy="100" r="78" pathLength="100" stroke="var(--muted)" strokeLinecap="round" strokeWidth="16" strokeDasharray="75 100" transform="rotate(135 100 100)" />
        {ratio !== null && ratio>0 && <circle className="pv-gauge-progress" cx="100" cy="100" r="78" pathLength="100"
          stroke={`url(#${gradient})`} strokeLinecap="round" strokeWidth="16" strokeDasharray={`${ratio*75} 100`} transform="rotate(135 100 100)" />}
      </svg>
      <div className="pv-gauge-value"><strong>{percent}</strong><span>{measured < data.soldGB ? uiText("مصرف از فروش دارای آمار") : uiText("مصرف‌شده از فروش")}</span></div>
      <div className="pv-gauge-total">{uiText("سهمیه کل")} <bdi dir="ltr">{total}</bdi></div>
    </div>
  );
}

export function TrafficQuotaChart({ data, compact = false, note, label = uiText("نمودار حجم") }: { note?: string; data: QuotaChartData | null | undefined; compact?: boolean; label?: string }) {
  useDisplayLanguage();
  if (!data) return <div aria-label={label} className="rounded-xl bg-muted/40 p-3 text-xs text-muted-foreground">{uiText("در حال دریافت اطلاعات نمودار…")}</div>;
  const model = quotaChartModel(data);
  const bars = (segments: typeof model.pool, title: string) => {
    const sum = segments.reduce((n, s) => n + s.value, 0);
    return <div role="img" aria-label={`${title}: ${segments.length ? segments.map(s => `${uiText(s.label)} ${gb(s.value)}`).join("، ") : uiText("بدون حجم")}`} className={`${compact ? "h-2" : "h-3"} flex w-full overflow-hidden rounded-full bg-muted`} dir="ltr">
      {segments.map(s => <span key={s.label} title={`${uiText(s.label)}: ${gb(s.value)}`} style={{ width: `${sum ? s.value / sum * 100 : 0}%`, backgroundColor: s.color }} className="h-full transition-[width] duration-500 motion-reduce:transition-none" />)}
    </div>;
  };
  if (compact) return <div aria-label={label} className="mt-2 max-w-80 space-y-1.5 rounded-lg border border-border/60 bg-muted/20 p-2">
    <div className="flex justify-between gap-2 text-[10px] text-muted-foreground"><span>{uiText("توزیع سهمیه")}</span><span>{data.poolGB === null ? uiText("نامحدود") : gb(data.poolGB)}</span></div>
    {data.poolGB === null ? <div className="h-2 rounded-full bg-sky-500/20" /> : bars(model.pool, uiText("توزیع سهمیه"))}
    <div className="text-[10px] text-muted-foreground">{uiText("جزئیات فروش: مصرف‌شده / مصرف‌نشده")}</div>
    {model.sales === null ? <p className="text-[10px] text-muted-foreground">{data.unlimitedUsers ? uiText("شامل سهمیه نامحدود") : uiText("در انتظار آمار زنده")}</p> : bars(model.sales, uiText("جزئیات فروش"))}
  </div>;
  return <section aria-label={label} className="pv-quota overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
    <div className="border-b border-border bg-card px-4 py-3 sm:px-5">
      <h3 className="text-sm font-bold">{label}</h3><p className="mt-1 text-[11px] text-muted-foreground">{uiText("فروش یک حجم کلی است؛ مصرف‌شده و مصرف‌نشده، دو بخش آن هستند.")}</p>
      {note && <p className="mt-2 rounded-lg bg-amber-500/10 px-3 py-2 text-xs leading-6 text-amber-800 dark:text-amber-300">{note}</p>}
    </div>
    <div className="grid items-center gap-5 p-4 sm:p-5 md:grid-cols-[170px_1fr]">
      <SalesGauge data={data} known={model.sales !== null} />
      <div className="min-w-0 space-y-4">
        <div className="grid grid-cols-2 gap-2">
          {[
            { label: uiText("باقی‌مانده"), value: data.poolGB === null ? uiText("نامحدود") : gb(data.unsoldGB), style: "border-emerald-500/20 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300" },
            { label: uiText("فروخته‌شده"), value: `${gb(data.soldGB)}${data.unlimitedUsers ? uiText(" + نامحدود") : ""}`, style: "border-sky-500/20 bg-sky-500/5 text-sky-700 dark:text-sky-300" },
            { label: uiText("مصرف واقعی"), value: gb(data.actualUsedGB), style: "border-amber-500/20 bg-amber-500/5 text-amber-700 dark:text-amber-300" },
            { label: uiText("فروخته‌شده، مصرف‌نشده"), value: data.unlimitedUsers ? uiText("شامل سهمیه نامحدود") : gb(data.soldButUnusedGB), style: "border-violet-500/20 bg-violet-500/5 text-violet-700 dark:text-violet-300" },
          ].map(item => <div key={item.label} className={`min-w-0 rounded-xl border p-2.5 ${item.style}`}><div className="text-[11px]">{item.label}</div><div className="mt-1 break-words text-sm font-bold" dir="ltr">{item.value}</div></div>)}
        </div>
        <div className="space-y-2"><div className="text-xs font-semibold">{uiText("جزئیات حجم فروخته‌شده")}</div>
          {model.sales === null ? <p className="text-xs text-muted-foreground">{data.unlimitedUsers ? uiText("برای سهمیه نامحدود درصد مصرف محاسبه نمی‌شود.") : uiText("نمودار مصرف پس از دریافت آمار زنده نمایش داده می‌شود.")}</p> : <>{bars(model.sales, uiText("جزئیات فروش"))}<div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">{model.sales.map(s => <span key={s.label} className="inline-flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ backgroundColor: s.color }} />{uiText(s.label)}: {gb(s.value)}</span>)}</div></>}
        </div>
      </div>
    </div>
    <div className="flex flex-wrap gap-x-4 gap-y-2 border-t border-border px-4 py-3 text-[11px] text-muted-foreground sm:px-5">{model.donut.map(s => <span key={s.label} className="inline-flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ backgroundColor: s.color }} />{uiText(s.label)}: {gb(s.value)}</span>)}{model.overQuotaGB !== null && model.overQuotaGB > 0.001 && <span>{uiText("مصرف مازاد بر سهمیه:")} {gb(model.overQuotaGB)}</span>}</div>
  </section>;
}
