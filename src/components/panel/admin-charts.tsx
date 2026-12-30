"use client";

import { displayCalendar, displayLocale, translate as uiText, useLanguage as useDisplayLanguage, displayDirection } from "@/components/panel/language";

import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  Legend,
} from "recharts";

import { faNum } from "./shared";

const CHART_COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "#f59e0b", "#8b5cf6", "#14b8a6", "#fb7185", "#84cc16"];

function ChartTooltip({ active, payload, label }: { active?: boolean; payload?: Array<{ name?: string; value?: number | string; color?: string }>; label?: string }) {
  useDisplayLanguage();
  if (!active || !payload?.length) return null;
  return (
    <div dir={displayDirection()} className="rounded-lg border border-border bg-popover/95 backdrop-blur px-3 py-2 shadow-lg text-xs space-y-1">
      {label !== undefined && <div className="font-bold text-foreground">{label}</div>}
      {payload.map((p, i) => (
        <div key={i} className="flex items-center gap-2">
          <span className="h-2.5 w-2.5 rounded-full" style={{ background: p.color }} />
          <span className="text-muted-foreground">{p.name}:</span>
          <span className="font-bold">{typeof p.value === "number" ? faNum(Math.round(p.value * 100) / 100) : p.value}</span>
        </div>
      ))}
    </div>
  );
}

export function GrowthChart({rows}: {rows: Record<string,unknown>[]}) {
  useDisplayLanguage();
  const day = new Intl.DateTimeFormat(displayLocale(), {
    calendar: displayCalendar(), month: "short", day: "numeric", timeZone: "UTC",
  });
  const series = rows.map(row => {
    const ts = typeof row.date === "string" ? Date.parse(row.date) : NaN;
    return Number.isFinite(ts) ? { ...row, label: day.format(ts) } : row;
  });
  return (
    <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={series} margin={{ top: 5, right: 5, left: -18, bottom: 0 }}>
                  <defs>
                    <linearGradient id="gBrand" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.35} />
                      <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0.02} />
                    </linearGradient>
                    <linearGradient id="gOrange" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--chart-2)" stopOpacity={0.3} />
                      <stop offset="100%" stopColor="var(--chart-2)" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--grid-line)" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: "var(--tick-text)" }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: "var(--tick-text)" }} axisLine={false} tickLine={false} allowDecimals={false} />
                  <Tooltip content={<ChartTooltip />} cursor={{ stroke: "var(--chart-1)", strokeWidth: 1, strokeDasharray: "4 4" }} />
                  <Area isAnimationActive={false} type="monotone" dataKey="count" name={uiText("کاربر جدید")} stroke="var(--chart-1)" strokeWidth={2.5} fill="url(#gBrand)" />
                </AreaChart>
              </ResponsiveContainer>
  );
}

export function DistributionChart({rows}: {rows: Record<string,unknown>[]}) {
  return (
    <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie isAnimationActive={false}
                      data={rows}
                      dataKey="usedGB"
                      nameKey="tag"
                      innerRadius={52}
                      outerRadius={85}
                      paddingAngle={3}
                      strokeWidth={2}
                      stroke="var(--card)"
                    >
                      {rows.map((_, i) => (
                        <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip content={<ChartTooltip />} />
                    <Legend
                      verticalAlign="bottom"
                      height={36}
                      iconType="circle"
                      iconSize={8}
                      formatter={(v) => <span style={{ fontSize: 11, color: "var(--tick-text)" }}>{v}</span>}
                    />
                  </PieChart>
                </ResponsiveContainer>
  );
}

export function SellerChart({rows}: {rows: Record<string,unknown>[]}) {
  useDisplayLanguage();
  return (
    <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={rows} margin={{ top: 5, right: 5, left: -18, bottom: 0 }}>
                    <defs>
                      <linearGradient id="gBar" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="var(--chart-2)" />
                        <stop offset="100%" stopColor="var(--chart-1)" />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--grid-line)" vertical={false} />
                    <XAxis dataKey="name" tick={{ fontSize: 11, fill: "var(--tick-text)" }} axisLine={false} tickLine={false} interval={0} angle={-12} height={40} />
                    <YAxis tick={{ fontSize: 11, fill: "var(--tick-text)" }} axisLine={false} tickLine={false} allowDecimals={false} />
                    <Tooltip content={<ChartTooltip />} cursor={{ fill: "rgba(15,158,153,0.06)" }} />
                    <Bar isAnimationActive={false} dataKey="users" name={uiText("کاربران")} fill="url(#gBar)" radius={[6, 6, 0, 0]} maxBarSize={44} />
                  </BarChart>
                </ResponsiveContainer>
  );
}

export function LocationsChart({rows}: {rows: Record<string,unknown>[]}) {
  useDisplayLanguage();
  return (
    <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={rows} layout="vertical" margin={{ top: 5, right: 12, left: 8, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--grid-line)" horizontal={false} />
                    <XAxis type="number" tick={{ fontSize: 11, fill: "var(--tick-text)" }} axisLine={false} tickLine={false} allowDecimals={false} />
                    <YAxis type="category" dataKey="tag" width={92} tick={{ fontSize: 10, fill: "var(--tick-text)" }} axisLine={false} tickLine={false} />
                    <Tooltip content={<ChartTooltip />} cursor={{ fill: "rgba(243,112,33,0.06)" }} />
                    <Bar isAnimationActive={false} dataKey="users" name={uiText("کاربران")} fill="var(--chart-1)" radius={[0, 6, 6, 0]} maxBarSize={22} />
                  </BarChart>
                </ResponsiveContainer>
  );
}
