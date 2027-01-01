"use client";

import { StackPreview } from "./stack-preview";

import { displayLocale, translate as uiText, useLanguage as useDisplayLanguage } from "@/components/panel/language";

import { T, useLanguage } from "./language";
import { Devices } from "./devices";
import { issueLabel, type ObservationHealth } from "@/lib/observation-health";
import { CreditAlerts } from "./credit-alerts";
import { useCallback, useEffect, useRef, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/hooks/use-toast";
import { api, StatCard, faDate, gbLabel, formatUsageGB, faNum } from "./shared";
import { ResellersTab } from "./resellers-tab";
import { AdminUsersTab } from "./admin-users-tab";
import { PanelSettingsTab, LogsTab } from "./settings-logs";
import { Workspace } from "./workspace";
import { BackupsTab } from "./backups-tab";
import { OperationsTab } from "./operations-tab";
import { EventWebhook } from "./event-webhook";
import { TrafficQuotaChart } from "./traffic-quota-chart";
import type { InboundInfo, ActivityLogRow, Session } from "./types";
import {
  LayoutDashboard,
  Users,
  Plug,
  History,
  RefreshCw, ListChecks,
  Server,
  UserCheck,
  ArrowUpDown,
  ShieldCheck,
  Globe,
  TrendingUp,
  Loader2,
  Download,
} from "lucide-react";
import dynamic from "next/dynamic";
const GrowthChart = dynamic(() => import("./admin-charts").then(m=>m.GrowthChart), {ssr:false});
const DistributionChart = dynamic(() => import("./admin-charts").then(m=>m.DistributionChart), {ssr:false});
const SellerChart = dynamic(() => import("./admin-charts").then(m=>m.SellerChart), {ssr:false});
const LocationsChart = dynamic(() => import("./admin-charts").then(m=>m.LocationsChart), {ssr:false});


type Tab = "overview" | "resellers" | "users" | "settings" | "logs" | "backups" | "operations" | "locations";

type OverviewData = {
  stats: {
    resellers: number;
    activeResellers: number;
    users: number;
    logs: number;
  };
  recentLogs: ActivityLogRow[];
  charts: {
    usersSeries: { date: string; label: string; count: number }[];
    resellersBreakdown: { name: string; users: number }[];
  };
  trafficLedger: TrafficLedger;
};

type TrafficLedger = import("@/lib/admin-traffic-ledger").AdminTrafficLedger;

type PanelSummaryData = {
  observationHealth?: ObservationHealth | null;
  systemHealth?: {freeBytes:number|null;low:boolean;lastBackup:number|null;delivery:{owner:string;channel:string;at:number}[]};
  panel: {
    connected: boolean;
    panelsCount: number;
    inbounds: number;
    clients: number;
    totalUp: number;
    totalDown: number;
  };
  trafficLedger: TrafficLedger;
  trafficByInbound: { panelName: string; tag: string; clients: number; upGB: number; downGB: number }[];
  panelErrors?: { panelName: string; msg: string }[];
  configured: boolean;
  state: "NOT_CONFIGURED" | "CHECKING" | "ONLINE" | "DEGRADED" | "OFFLINE";
  lastSuccessAt: number | null;
  latencyMs: number | null;
  pending: boolean;
  stale: boolean;
  observedAt?: number;
};



/** تول‌تیپ سفارشی نمودارها */


export function AdminView({ session, onLogout }: { session: Session; onLogout: () => void }) {
  useLanguage();
  const [tab, setTab] = useState<Tab>("overview");
  const [inbounds, setInbounds] = useState<InboundInfo[]>([]);
  const [panelConnected, setPanelConnected] = useState<boolean | null>(null); // null = هنوز بررسی نشده
  const [brand, setBrand] = useState("PvNetwork");

  useEffect(() => {
    api<{ brand: string }>("/api/public/brand").then((r) => {
      if (r.ok && r.data?.brand) setBrand(r.data.brand);
    });
  }, []);

  const loadInbounds = useCallback(async () => {
    const r = await api<{ inbounds: InboundInfo[]; pending: boolean }>("/api/admin/inbounds", { signal: AbortSignal.timeout(8000) });
    if (r.ok && r.data) {
      setInbounds(r.data.inbounds);
      setPanelConnected(r.data.pending && !r.data.inbounds.length ? null : true);
    } else {
      setPanelConnected(false);
    }
  }, []);

  useEffect(() => {
    if (!['resellers', 'settings'].includes(tab) || panelConnected !== null) return;
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void loadInbounds(); }, 3000);
    return () => clearInterval(timer);
  }, [tab, panelConnected, loadInbounds]);

  // درخواست‌های اینباند فقط با باز شدن تب‌های مربوطه — نه در صفحهٔ اول
  // (tab-change handler در line ~151 loadInbounds را صدا می‌زند)

  async function logout() {
    await api("/api/auth/logout", { method: "POST" });
    onLogout();
  }

  const tabs: { id: Tab; label: string; icon: React.ReactNode }[] = [
    { id: "overview", label: "داشبورد", icon: <LayoutDashboard className="h-4 w-4" /> },
    { id: "resellers", label: "نماینده‌ها", icon: <Users className="h-4 w-4" /> },
    { id: "users", label: "کاربران", icon: <UserCheck className="h-4 w-4" /> },
    { id: "settings", label: "تنظیمات و پنل‌ها", icon: <Plug className="h-4 w-4" /> },
    { id: "logs", label: "گزارش‌ها", icon: <History className="h-4 w-4" /> },
    { id: "operations", label: "پیگیری عملیات", icon: <ListChecks className="h-4 w-4" /> },
    { id: "backups", label: "بکاپ", icon: <Download className="h-4 w-4" /> },
    { id: "locations", label: "لوکیشن‌ها و تونل‌ها", icon: <Globe className="h-4 w-4" /> },
  ];

  return (
    <Workspace session={session} brand={brand} subtitle={uiText("مدیریت کل سامانه")}
      sections={tabs} selected={tab} onLogout={logout} onSelect={id => {
        setTab(id);
        if (id === "resellers") void loadInbounds();
      }}>
        <CreditAlerts />
        {(tab === "overview" || tab === "locations") && <OverviewTab locations={tab === "locations"} inbounds={inbounds} panelConnected={panelConnected} reloadInbounds={loadInbounds} />}
        {tab === "resellers" && <ResellersTab inbounds={inbounds} panelConnected={panelConnected} />}
        {tab === "users" && <AdminUsersTab />}
        {tab === "settings" && <div className="space-y-5"><PanelSettingsTab /><Devices /><EventWebhook /></div>}
        {tab === "logs" && <LogsTab />}
        {tab === "operations" && <OperationsTab scope="admin" />}
        {tab === "backups" && <BackupsTab />}
    </Workspace>
  );
}

function OverviewTab({
  locations,
  inbounds,
  panelConnected,
  reloadInbounds,
}: {
  locations: boolean;
  inbounds: InboundInfo[];
  panelConnected: boolean | null;
  reloadInbounds: () => void;
}) {
  useDisplayLanguage();
  const [filter, setFilter] = useState("");
  const [order, setOrder] = useState<"traffic" | "clients" | "name">("traffic");
  const [failed, setFailed] = useState(false);
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [panelSummary, setPanelSummary] = useState<PanelSummaryData | null>(null);
  const [panelLoading, setPanelLoading] = useState(true);
  const [panelRefreshing, setPanelRefreshing] = useState(true);
  const [panelError, setPanelError] = useState("");
  const panelRequestPending = useRef(false);
  const hasPanelData = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    const r = await api<OverviewData>("/api/admin/overview", { signal: AbortSignal.timeout(12000) });
    setLoading(false);
    if (r.ok && r.data) setData(r.data);
    else { setFailed(true); toast({ title: uiText("خطا"), description: r.error, variant: "destructive" }); }
  }, []);

  const loadPanel = useCallback(async () => {
    if (panelRequestPending.current) return;
    panelRequestPending.current = true;
    try {
      setPanelLoading(!hasPanelData.current);
      const r = await api<PanelSummaryData>("/api/admin/panel-summary", { signal: AbortSignal.timeout(8000) });
      if (r.ok && r.data) {
        hasPanelData.current ||= r.data.panel.connected;
        setPanelSummary(r.data); setPanelError("");
        setPanelLoading(r.data.pending && !hasPanelData.current);
        setPanelRefreshing(r.data.pending);
      } else if (r.status !== 401) {
        setPanelLoading(false); setPanelRefreshing(false);
        setPanelError(r.error || uiText("دریافت آمار زنده ناموفق بود؛ دوباره تلاش می‌شود."));
      }
    } finally { panelRequestPending.current = false; }
  }, []);

  useEffect(() => {
    void load();
    void loadPanel();
  }, [load, loadPanel]);

  useEffect(() => {
    const timer = setInterval(() => { if (document.visibilityState === "visible") void loadPanel(); }, panelRefreshing ? 3000 : 15000);
    return () => clearInterval(timer);
  }, [panelRefreshing, loadPanel]);

  const panel = panelSummary?.panel;
  const panelState = panelError ? "OFFLINE" : panelSummary?.state ?? "CHECKING";
  const trafficRows = panelSummary?.trafficByInbound ?? [];
  const label = (t: PanelSummaryData["trafficByInbound"][number]) =>
    panel && panel.panelsCount > 1 && t.panelName ? t.panelName + " · " + t.tag : t.tag;
  if (locations) {
    const query = filter.trim().toLowerCase();
    const rows = trafficRows.filter(t=>label(t).toLowerCase().includes(query))
      .sort((a,b)=>order==="name" ? label(a).localeCompare(label(b)) : order==="clients" ? b.clients-a.clients : b.upGB+b.downGB-a.upGB-a.downGB);
    const max = trafficRows.reduce((max,t)=>Math.max(max,t.upGB+t.downGB),1);
    const fresh = panel?.connected && !panelError && !panelSummary?.stale && !panelSummary?.pending && panelState==="ONLINE";
    const size = (n:number)=>faNum(Math.round(n*100)/100)+" GB";
    return <section className="orbit-locations">
      <div className="orbit-controls">
        <h2>{uiText("لوکیشن‌ها و تونل‌ها")} · {faNum(rows.length)} / {faNum(trafficRows.length)}</h2>
        <input type="search" value={filter} onChange={e=>setFilter(e.target.value)} aria-label={uiText("جستجو")} placeholder={uiText("جستجو")}/>
        <select value={order} aria-label={uiText("مرتب‌سازی")} onChange={e=>setOrder(e.target.value as typeof order)}>
          <option value="traffic">{uiText("مصرف کل")}</option><option value="clients">{uiText("کاربران")}</option><option value="name">{uiText("نام")}</option>
        </select>
        <Button size="sm" variant="outline" disabled={panelLoading && !panelError} onClick={loadPanel}><RefreshCw size={15}/>{uiText("به‌روزرسانی")}</Button>
      </div>
      <p role="status" className="orbit-stamp">{fresh ? uiText("پنل متصل است") : panelRefreshing ? uiText("در حال دریافت...") : uiText("آمار زنده موقتاً در دسترس نیست")} {panelSummary?.observedAt ? " · "+uiText("آخرین مشاهده")+" "+new Date(panelSummary.observedAt).toLocaleString(displayLocale()) : ""}</p>
      <div className="orbit-cards">
        {rows.map((r,i)=><article key={i}>
          <div className="orbit-head"><strong><bdi>{r.tag}</bdi></strong><span>{faNum(r.clients)} {uiText("کاربر")}</span></div>
          <div className="orbit-small"><bdi>{r.panelName}</bdi><b dir="ltr">{size(r.downGB+r.upGB)}</b></div>
          <div className="orbit-meter" dir="ltr" aria-hidden="true"><i style={{width:100*r.downGB/max+"%"}}/><i style={{width:100*r.upGB/max+"%"}}/></div>
          <div className="orbit-small"><span>{uiText("دانلود")} <bdi dir="ltr">{size(r.downGB)}</bdi></span><span>{uiText("آپلود")} <bdi dir="ltr">{size(r.upGB)}</bdi></span></div>
        </article>)}
      </div>
      {!rows.length && !panelLoading && <p className="py-8 text-center text-sm">{uiText("داده‌ای موجود نیست")}</p>}
    </section>;
  }

  if (!data && failed) return <Button onClick={load}>{uiText("تلاش مجدد")}</Button>;
  if (!data) {
    return (
      <div className="flex items-center justify-center gap-2 py-24 text-muted-foreground">
        <span className="h-5 w-5 animate-spin rounded-full border-2 border-current border-t-transparent" />
        {uiText("در حال بارگذاری...")}
      </div>
    );
  }

  const { stats, charts } = data;
  const businessLedger = panelSummary?.trafficLedger ?? data.trafficLedger;
  const recorded = businessLedger.available ? undefined : businessLedger.recorded;
  const totalAccounts = businessLedger.resellers.reduce((count, row) => count + row.users, 0);
  const recordedNote = recorded ? uiText("آمار ثبت‌شده برای {0} از {1} حساب · قدیمی‌ترین نمونه {2} · مصرف فقط برای همین حساب‌هاست.",
    faNum(recorded.users), faNum(totalAccounts), faDate(recorded.observedAt)) : undefined;
  const usage = recorded ?? businessLedger.totals;
  const donutData = trafficRows.map(t => ({ tag: label(t), usedGB: t.upGB + t.downGB }));
  const usersPerInbound = trafficRows.map(t => ({ tag: label(t), users: t.clients }));

  const panelStateColor =
    panelState === "ONLINE" ? "tone-ok"
    : panelState === "DEGRADED" ? "tone-warn"
    : panelState === "OFFLINE" ? "tone-danger"
    : "";
  const panelStateText =
    panelState === "ONLINE" ? (panel && panel.panelsCount > 1 ? uiText("{0} پنل متصل است", faNum(panel.panelsCount)) : uiText("پنل متصل است"))
    : panelState === "DEGRADED" ? uiText("دریافت وضعیت زنده پنل با اختلال موقت مواجه است")
    : panelState === "OFFLINE" ? uiText("پنل تنظیم شده است اما در حال حاضر پاسخ نمی‌دهد")
    : panelState === "NOT_CONFIGURED" ? uiText("هیچ پنل فعالی تنظیم نشده است")
    : uiText("در حال بررسی وضعیت پنل...");

  return (
    <div className="pv-overview">
      <section className={`pv-network ${panelStateColor}`} aria-live="polite">
        <StackPreview placement="dashboard" />
        <div className="pv-network-info">
          <div className="pv-network-state">
            <div className="pv-signal">
              {panelLoading ? (
                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
              ) : (
                <Server className={`h-5 w-5 ${panelState === "ONLINE" ? "text-emerald-600 dark:text-emerald-400" : panelState === "DEGRADED" ? "text-amber-500" : panelState === "NOT_CONFIGURED" ? "text-muted-foreground" : "text-red-500 dark:text-red-400"}`} />
              )}
            </div>
            <div>
              <h2>{panelStateText}</h2>
              <div className="pv-network-meta">
                {panelLoading ? uiText("در حال دریافت وضعیت زنده...")
                : panelError ? panelError
                : panelState === "ONLINE" && panel ? uiText("{0} اینباند · {1} عضویت اینباند{2}", faNum(panel.inbounds), faNum(panel.clients), panelRefreshing ? uiText(" · در حال تازه‌سازی") : "")
                : panelState === "DEGRADED" ? uiText("آخرین وضعیت موفق حفظ شده — در حال تلاش مجدد")
                : panelState === "NOT_CONFIGURED" ? uiText("از تب تنظیمات یک پنل اضافه کنید")
                : uiText("مهلت دریافت اطلاعات زنده تمام شد")}
              </div>
            </div>
          </div>
          <Button size="sm" variant="outline" onClick={() => { void loadPanel(); void load(); }}>
            <RefreshCw className="h-4 w-4" aria-hidden /> {uiText("به‌روزرسانی")}
          </Button>
        </div>
      </section>

      <div className="pv-health">
      {panelSummary?.systemHealth && <details className="rounded-lg border p-3 text-xs leading-6" open={panelSummary.systemHealth.low || panelSummary.systemHealth.delivery.length>0 || !panelSummary.systemHealth.lastBackup || Date.now()-panelSummary.systemHealth.lastBackup>36*3600000}>
        <summary className="cursor-pointer">{uiText("وضعیت دیسک، پشتیبان و اعلان‌ها")}</summary>
        <p className={panelSummary.systemHealth.low ? 'tone-warn' : ''}>
          {panelSummary.systemHealth.low && uiText('هشدار کمبود فضا · ')}{uiText("فضای آزاد دیسک پنل")} {panelSummary.systemHealth.freeBytes===null?uiText('نامشخص'):faNum(Math.floor(panelSummary.systemHealth.freeBytes/10737418.24)/100)+uiText(' گیگ')}
        </p>
        <p>{uiText("آخرین فایل پشتیبان محلی")} {panelSummary.systemHealth.lastBackup?faDate(panelSummary.systemHealth.lastBackup):uiText('پیدا نشد')}</p>
        {panelSummary.systemHealth.lastBackup && Date.now()-panelSummary.systemHealth.lastBackup>36*3600000 && <p className="tone-warn">{uiText("بیش از ۳۶ ساعت از آخرین پشتیبان گذشته است.")}</p>}
        {panelSummary.systemHealth.delivery.map(d=><p key={JSON.stringify(d)} className="tone-warn">{uiText("تحویل اعلان تأیید نشد ·")} <bdi>{d.owner}</bdi> · {d.channel} · {faDate(d.at)}</p>)}
      </details>}
      {(stats.users > 0 || !!panelSummary?.observationHealth?.failures) && panelSummary && <div role="status" className={`rounded-lg border p-3 text-xs ${!panelSummary.observationHealth || panelSummary.observationHealth.overdue || panelSummary.observationHealth.failures ? 'tone-warn' : 'text-muted-foreground'}`}>
        {panelSummary.observationHealth
          ? uiText("آخرین ثبت دوره‌ای مصرف: {0} · {1} مشاهدهٔ معتبر · {2} در انتظار{3}{4}", faDate(panelSummary.observationHealth.completedAt), faNum(panelSummary.observationHealth.observed), faNum(panelSummary.observationHealth.skipped), panelSummary.observationHealth.overdue ? uiText(' · عقب‌افتادگی زمان‌بند') : '', panelSummary.observationHealth.failures ? ' · ' + faNum(panelSummary.observationHealth.failures) + (panelSummary.observationHealth.incident ? uiText(' خطا در این دوره') : uiText(' خطا در نسخهٔ قبلی؛ جزئیات ثبت نشده است')) : '')
          : uiText('هنوز نتیجهٔ ثبت دوره‌ای جدید دریافت نشده است.')}
      </div>}

      {!!panelSummary?.observationHealth?.waiting?.length && <details className="rounded-lg border p-3 text-xs leading-6">
        <summary className="cursor-pointer">{uiText("علت ثبت‌نشدن آمار این نوبت")}</summary>
        {panelSummary.observationHealth.waiting.map(issue => <p key={JSON.stringify(issue)}>
          <bdi>{issue.username}</bdi> · {faNum(issue.count)} {uiText("حساب ·")} {issueLabel(issue).split(' — ').map(part => uiText(part)).join(' — ')}
        </p>)}
      </details>}
      {panelSummary?.observationHealth?.incident && (
        <details className="min-w-0 rounded-lg border p-3 text-xs leading-6" open={panelSummary.observationHealth.failures > 0}>
          <summary className="cursor-pointer font-semibold">
            {panelSummary.observationHealth.failures ? uiText('جزئیات خطای ثبت مصرف') : uiText('آخرین خطای قبلی ثبت مصرف')}
            {' · '}{faDate(panelSummary.observationHealth.incident.at)}
          </summary>
          <ul className="mt-2 space-y-2">
            {panelSummary.observationHealth.incident.issues.map(issue => (
              <li key={JSON.stringify([issue.username, issue.stage, issue.reason])} className="flex flex-wrap items-baseline gap-x-2 rounded-md bg-muted/50 px-3 py-2">
                <bdi dir="ltr" className="min-w-0 break-all font-bold">{issue.username}</bdi>
                <span>{issueLabel(issue).split(' — ').map(part => uiText(part)).join(' — ')}</span>
                {issue.count > 1 && <span>{faNum(issue.count)} {uiText("مورد")}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
      </div>
      <div className="pv-metrics">
        <StatCard title={uiText("نماینده‌ها")} value={faNum(stats.resellers)} sub={uiText("فعال: {0}", faNum(stats.activeResellers))} icon={<Users className="h-4 w-4" />} tone="brand" />
        <StatCard title={uiText("کل کاربران نماینده‌ها")} value={faNum(stats.users)} icon={<UserCheck className="h-4 w-4" />} tone="orange" />
        <StatCard
          title={uiText("ترافیک کل زیرساخت (آپلود)")}
          value={panel?.connected ? formatUsageGB(Math.round((panel.totalUp / 1073741824) * 100) / 100) : "—"}
          icon={<ArrowUpDown className="h-4 w-4" />}
        />
        <StatCard
          title={uiText("ترافیک کل زیرساخت (دانلود)")}
          value={panel?.connected ? formatUsageGB(Math.round((panel.totalDown / 1073741824) * 100) / 100) : "—"}
          icon={<ArrowUpDown className="h-4 w-4" />}
          tone="success"
        />
      </div>

      <div className="pv-trends grid grid-cols-1 lg:grid-cols-5 gap-4">
        {/* روند ساخت کاربران — local */}
        <Card className="bg-card card-soft lg:col-span-3">
          <CardContent className="p-5">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-bold text-sm flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-[var(--brand)]" />
                {uiText("روند ساخت کاربران")}
              </h3>
            </div>
            <GrowthChart rows={charts.usersSeries} />
          </CardContent>
        </Card>

        {/* مصرف ترافیک — panel-summary (async) */}
        <Card className="bg-card card-soft lg:col-span-2">
          <CardContent className="p-5">
            <h3 className="font-bold text-sm flex items-center gap-2 mb-4">
              <Globe className="h-4 w-4 text-[var(--brand-orange)]" />
              {uiText("ترافیک به تفکیک لوکیشن")}
            </h3>
            {panelLoading ? (
              <div className="flex items-center justify-center gap-2 py-16 text-muted-foreground text-sm">
                <Loader2 className="h-4 w-4 animate-spin" /> {uiText("در حال دریافت...")}
              </div>
            ) : donutData.length === 0 ? (
              <p className="text-sm text-muted-foreground py-16 text-center">{uiText("داده مصرفی موجود نیست")}</p>
            ) : (
              <>
                <DistributionChart rows={donutData} />
                {!!panelSummary?.observedAt && <div className="pv-observed">
                  {!panelError && !panelSummary.pending && !panelSummary.stale && panelState==="ONLINE" && <i/>}
                  {uiText("آخرین مشاهده")} <bdi>{new Date(panelSummary.observedAt).toLocaleTimeString(displayLocale())}</bdi>
                </div>}
              </>
            )}
          </CardContent>
        </Card>


      </div>
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h3 className="font-bold text-sm">{uiText("گردش سهمیه کاربران نماینده‌ها")}</h3>
          <span className="text-[11px] text-muted-foreground">{uiText("فقط کاربران ثبت‌شده در پنل نماینده‌ها")}</span>
        </div>
        <p className="text-xs text-muted-foreground">{uiText("مصرف واقعی و فروش مصرف‌نشده از شمارنده کاربران متعلق به نماینده‌ها محاسبه می‌شود. ترافیک کل زیرساخت آمار جداگانه‌ای است. مصرف تاریخی حذف/ریست:")} {faNum(businessLedger.totals.consumedHistoricalGB)} {uiText("GB؛ رزرو عملیات فعال:")} {faNum(businessLedger.totals.reservedGB)} GB.</p>
        <div className="pv-metrics pv-ledger-stats">
          <StatCard title={uiText("سهمیه اختصاص‌یافته به نماینده‌ها")} value={businessLedger.totals.allocatedToResellersGB === null ? uiText("نامحدود") : `${faNum(businessLedger.totals.allocatedToResellersGB)} GB`} icon={<ArrowUpDown className="h-4 w-4" />} />
          <StatCard title={uiText("سهمیه کاربران فعلی")} value={`${faNum(businessLedger.totals.soldToUsersGB)} GB${businessLedger.totals.soldUnlimitedUsers ? uiText(" + نامحدود") : ""}`} sub={businessLedger.totals.soldUnlimitedUsers ? uiText("{0} کاربر نامحدود", faNum(businessLedger.totals.soldUnlimitedUsers)) : undefined} icon={<Users className="h-4 w-4" />} tone="orange" />
          <StatCard title={uiText("باقی‌مانده تخصیص‌نیافته")} value={businessLedger.totals.unsoldGB === null ? uiText("نامحدود") : `${faNum(businessLedger.totals.unsoldGB)} GB`} icon={<ArrowUpDown className="h-4 w-4" />} tone="brand" />
          <StatCard title={uiText("فروش مصرف‌نشده کاربران")} value={usage.soldButUnusedGB === null ? uiText("نامشخص") : `${faNum(usage.soldButUnusedGB)} GB`} sub={recordedNote} icon={<TrendingUp className="h-4 w-4" />} />
          <StatCard title={uiText("مصرف واقعی کاربران")} value={usage.actualUsedGB === null ? uiText("نامشخص") : `${faNum(usage.actualUsedGB)} GB`} sub={recordedNote ?? (!businessLedger.available ? uiText("در انتظار داده زنده کامل") : undefined)} icon={<ArrowUpDown className="h-4 w-4" />} tone="success" />
        </div>
        <TrafficQuotaChart note={recordedNote} label={uiText("نمودار تخصیص و مصرف نماینده‌ها")} data={{ measuredSoldGB: recorded && recorded.users < totalAccounts ? recorded.soldGB : undefined, poolGB: businessLedger.totals.allocatedToResellersGB, soldGB: businessLedger.totals.soldToUsersGB, unsoldGB: businessLedger.totals.unsoldGB, actualUsedGB: usage.actualUsedGB, soldButUnusedGB: usage.soldButUnusedGB, consumedHistoricalGB: businessLedger.totals.consumedHistoricalGB, reservedGB: businessLedger.totals.reservedGB, forfeitedGB: businessLedger.totals.forfeitedGB, unlimitedUsers: businessLedger.totals.soldUnlimitedUsers }} />
        <Card className="bg-card card-soft">
          <CardContent className="p-4 sm:p-5">
            <div className="overflow-x-auto">
              <table className="pv-ledger-table w-full min-w-[720px] text-sm text-start">
                <thead><tr className="border-b border-border text-muted-foreground">
                  <th className="py-2 font-medium"><T text="نماینده"/></th><th className="py-2 font-medium"><T text="سهمیه نماینده"/></th><th className="py-2 font-medium"><T text="سهمیه کاربران"/></th><th className="py-2 font-medium"><T text="باقی‌مانده"/></th><th className="py-2 font-medium"><T text="مصرف تاریخی"/></th><th className="py-2 font-medium"><T text="رزرو"/></th><th className="py-2 font-medium"><T text="مصرف واقعی"/></th><th className="py-2 font-medium"><T text="مصرف‌نشده"/></th>
                </tr></thead>
                <tbody>{businessLedger.resellers.map((row) => {
                  const sample = row.actualUsedGB === null ? row.recorded : undefined;
                  const displayed = sample ?? row;
                  return <tr key={row.id} className="border-b border-border/60 last:border-0">
                  <td className="py-2.5 font-semibold">{row.name}</td>
                  <td className="py-2.5">{row.poolGB === null ? uiText("نامحدود") : `${faNum(row.poolGB)} GB`}</td>
                  <td className="py-2.5"><Badge variant="outline" className="border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300">{uiText("فروخته‌شده:")} {faNum(row.soldGB)} GB{row.unlimitedUsers ? uiText(" + {0} نامحدود", faNum(row.unlimitedUsers)) : ""}</Badge></td>
                  <td className="py-2.5"><Badge variant="outline" className="border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">{uiText("باقی‌مانده:")} {row.unsoldGB === null ? uiText("نامحدود") : `${faNum(row.unsoldGB)} GB`}</Badge></td>
                  <td className="py-2.5">{faNum(row.consumedHistoricalGB)} GB</td><td className="py-2.5">{faNum(row.reservedGB)} GB</td>
                  <td className="py-2.5"><Badge variant="outline" className="border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300">{uiText("استفاده‌شده:")} {displayed.actualUsedGB === null ? uiText("نامشخص") : `${faNum(displayed.actualUsedGB)} GB`}</Badge>{sample ? <small className="block text-muted-foreground">{faDate(sample.observedAt)} {uiText(" ({0}/{1} کاربر)", faNum(sample.users), faNum(row.users))}</small> : displayed.actualUsedGB === null ? "" : uiText(" ({0}/{1} کاربر)", faNum(row.usageKnownUsers), faNum(row.users))}</td>
                  <td className="py-2.5"><Badge variant="outline" className="border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300">{row.unlimitedUsers ? uiText("شامل نامحدود") : displayed.soldButUnusedGB === null ? uiText("نامشخص") : `${faNum(displayed.soldButUnusedGB)} GB`}</Badge></td>
                </tr>})}</tbody>
              </table>
              {businessLedger.totals.reservedGB > 0 && <p className="mt-3 text-xs text-muted-foreground">{uiText("رزرو در حال انجام:")} {faNum(businessLedger.totals.reservedGB)} GB</p>}
            </div>
          </CardContent>
        </Card>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
        {/* کاربران به تفکیک نماینده — local */}
        <Card className="bg-card card-soft lg:col-span-3">
          <CardContent className="p-5">
            <h3 className="font-bold text-sm flex items-center gap-2 mb-4">
              <Users className="h-4 w-4 text-[var(--brand)]" />
              {uiText("کاربران به تفکیک نماینده")}
            </h3>
            {charts.resellersBreakdown.length === 0 ? (
              <p className="text-sm text-muted-foreground py-16 text-center">{uiText("هنوز نماینده‌ای ساخته نشده است")}</p>
            ) : (
              <SellerChart rows={charts.resellersBreakdown} />
            )}
          </CardContent>
        </Card>

        {/* کاربران به تفکیک اینباند — panel-summary (async) */}
        <Card className="bg-card card-soft lg:col-span-2">
          <CardContent className="p-5">
            <h3 className="font-bold text-sm flex items-center gap-2 mb-4">
              <ShieldCheck className="h-4 w-4 text-[var(--brand-orange)]" />
              {uiText("کاربران به تفکیک اینباند")}
            </h3>
            {panelLoading ? (
              <div className="flex items-center justify-center gap-2 py-16 text-muted-foreground text-sm">
                <Loader2 className="h-4 w-4 animate-spin" /> {uiText("در حال دریافت...")}
              </div>
            ) : usersPerInbound.length === 0 ? (
              <p className="text-sm text-muted-foreground py-16 text-center">{uiText("داده‌ای موجود نیست")}</p>
            ) : (
              <LocationsChart rows={usersPerInbound} />
            )}
          </CardContent>
        </Card>
      </div>

      {/* اینباندها */}
      <Card className="bg-card card-soft">
        <CardContent className="p-4 sm:p-5">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-bold text-sm flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[var(--brand)]" />
              {uiText("اینباندهای پنل (")}{faNum(inbounds.length)})
            </h3>
          </div>
          {inbounds.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4 text-center">
              {panelConnected === null ? uiText("برای مشاهدهٔ جزئیات اینباندها، تب «نماینده‌ها» را باز کنید.") : panelConnected ? uiText("پنل فاقد اینباند است.") : uiText("پل تنظیم شده — داده زنده موقتاً در دسترس نیست.")}
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-64 overflow-y-auto">
              {inbounds.map((i, idx) => (
                <div key={`${i.panelId}-${i.inboundId}-${idx}`} className="rounded-xl border border-border p-3 hover:border-[var(--brand)]/40 transition-colors bg-card">
                  <div className="text-sm font-semibold truncate" dir="ltr">{i.remark || i.tag}</div>
                  <div className="text-xs text-muted-foreground mt-1" dir="ltr">
                    {i.protocol} : {i.port} · {faNum(i.clientsCount ?? 0)} {uiText("کاربر")}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* آخرین فعالیت‌ها */}
      <Card className="bg-card card-soft">
        <CardContent className="p-4 sm:p-5">
          <h3 className="font-bold text-sm flex items-center gap-2 mb-3">
            <History className="h-4 w-4 text-[var(--brand)]" />
            {uiText("آخرین فعالیت‌ها")}
          </h3>
          <div className="space-y-1.5">
            {data.recentLogs.map((l) => (
              <div key={l.id} className="flex items-center gap-2 text-sm rounded-lg border border-border px-3 py-2">
                <span className="text-xs text-muted-foreground whitespace-nowrap">{faDate(l.createdAt)}</span>
                <span className="font-semibold text-xs">{l.actorName}</span>
                <span className="text-xs text-muted-foreground">{uiText(l.action)}</span>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
