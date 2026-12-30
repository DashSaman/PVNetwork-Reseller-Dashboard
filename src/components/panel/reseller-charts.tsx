"use client";

import { translate as uiText, useLanguage as useDisplayLanguage, displayDirection } from "@/components/panel/language";

import {
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Tooltip,
  Legend,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
} from "recharts";

import { faNum } from "./shared";



function ChartTooltip({ active, payload, label }: { active?: boolean; payload?: Array<{ name?: string; value?: number | string; color?: string }>; label?: string }) {
  useDisplayLanguage();
  if (!active || !payload?.length) return null;
  return (
    <div dir={displayDirection()} className="rounded-lg border border-border bg-popover/95 backdrop-blur px-3 py-2 shadow-lg text-xs space-y-1">
      {label !== undefined && <div className="font-bold text-foreground">{label}</div>}
      {payload.map((p, i) => (
        <div key={i} className="flex items-center gap-2">
          <span className="h-2.5 w-2.5 rounded-full" style={{ background: p.color }} />
          <span className="text-muted-foreground">{uiText(p.name ?? '')}:</span>
          <span className="font-bold">{typeof p.value === "number" ? faNum(Math.round(p.value * 100) / 100) : p.value}</span>
        </div>
      ))}
    </div>
  );
}

export function StatusChart({rows}: {rows: Record<string,unknown>[]}) {
  useDisplayLanguage();
  return (
    <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie isAnimationActive={false} data={rows} dataKey="value" nameKey="name" innerRadius={50} outerRadius={82} paddingAngle={3} strokeWidth={2} stroke="var(--card)">
                      {rows.map((entry, i) => (
                        <Cell key={i} fill={entry.name === "فعال" ? "var(--chart-1)" : entry.name === "منقضی/پر" ? "var(--chart-2)" : "#94a3b8"} />
                      ))}
                    </Pie>
                    <Tooltip content={<ChartTooltip />} />
                    <Legend verticalAlign="bottom" height={36} iconType="circle" iconSize={8} formatter={(v) => <span style={{ fontSize: 11, color: "var(--tick-text)" }}>{uiText(v)}</span>} />
                  </PieChart>
                </ResponsiveContainer>
  );
}

export function TrafficChart({rows}: {rows: Record<string,unknown>[]}) {
  useDisplayLanguage();
  return (
    <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={rows} margin={{ top: 5, right: 5, left: -14, bottom: 0 }}>
                    <defs>
                      <linearGradient id="gUsage" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="var(--chart-2)" />
                        <stop offset="100%" stopColor="var(--chart-1)" />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--grid-line)" vertical={false} />
                    <XAxis dataKey="tag" tick={{ fontSize: 10, fill: "var(--tick-text)" }} axisLine={false} tickLine={false} interval={0} angle={-10} height={44} />
                    <YAxis tick={{ fontSize: 11, fill: "var(--tick-text)" }} axisLine={false} tickLine={false} />
                    <Tooltip content={<ChartTooltip />} cursor={{ fill: "rgba(15,158,153,0.06)" }} />
                    <Bar isAnimationActive={false} dataKey="usedGB" name={uiText("مصرف (گیگ)")} fill="url(#gUsage)" radius={[6, 6, 0, 0]} maxBarSize={46} />
                  </BarChart>
                </ResponsiveContainer>
  );
}
