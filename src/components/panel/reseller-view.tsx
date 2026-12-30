"use client";

import { translate as uiText, useLanguage as useDisplayLanguage, displayDirection } from "@/components/panel/language";

import { T, LanguagePicker, useLanguage } from "./language";
import { Devices } from "./devices";
import { CreditAlerts } from "./credit-alerts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/hooks/use-toast";
import { api, StatCard, TrafficBar, ExpiryBadge, StatusBadge, Spinner, faDate, faNum, PvLogo, NumberInput, parseNumberInput, PanelGuideLink } from "./shared";
import { ThemeToggle } from "./theme";
import { BulkExtensionDialog } from "./bulk-extension-dialog";
import { CustomerToolsBar, CustomerRowTools, useCustomerMetadata } from "./customer-tools";
import { groupsEndpoint, SubscriptionGroupTools, type SubscriptionGroup } from "./subscription-groups";
import { OperationsTab } from "./operations-tab";
import { ResellerSupport } from "./reseller-support";
import { SavedPlanPicker } from "./saved-plan-picker";
import { RenewalDialog } from "./renewal-dialog";
import { EditRenewal } from "./edit-renewal";
import { TrafficQuotaChart } from "./traffic-quota-chart";
import { MirzaSetupGuide } from './mirza-setup-guide';
import { randomCustomerName, resellerPoolView } from '@/lib/reseller-create-view';
import { Dices } from 'lucide-react';
import { getCreateAttempt, finishCreateAttempt } from '@/lib/create-attempt';
import { buildV2BoxSubscriptionLink } from '@/lib/v2box-subscription';
import type { AdminTrafficLedger } from "@/lib/admin-traffic-ledger";
import type { InboundInfo, ResellerPermissions, ResellerUserRow, Session, InboundRefForm } from "./types";
import {
  Users,
  UserCheck,
  UserX,
  ArrowUpDown,
  LogOut,
  Plus,
  Pencil,
  Trash2,
  RotateCcw,
  CalendarClock,
  Copy,
  QrCode,
  RefreshCw,
  Info,
  Palette,
  Globe,
  Link2,
  BadgeCheck,
  ShieldCheck,
  Loader2,
  CheckCircle2,
  XCircle,
  Crown,
  Download,
  UserCircle,
  KeyRound,
  Send,
  Activity,
  Bot,
  Plug,
  Send as SendIcon2,
} from "lucide-react";
import dynamic from "next/dynamic";
const QRCode = dynamic(() => import('react-qr-code'), { ssr: false });
const StatusChart = dynamic(() => import("./reseller-charts").then(m=>m.StatusChart), {ssr:false});
const TrafficChart = dynamic(() => import("./reseller-charts").then(m=>m.TrafficChart), {ssr:false});




type WhitelabelInfo = {
  allowWhitelabel: boolean;
  brandName: string | null;
  customDomain: string | null;
  domainVerified: boolean;
  verifyToken: string | null;
  subPort?: number;
  subHost?: string;
};

type UserLinkData = {
  email: string;
  subId: string | null;
  subLink: string | null;
  links: { protocol: string; port: number; uri: string; tag: string; panelName: string; remark: string }[];
  panelError?: string | null;
};

type UserAlert = { email: string; type: "usage" | "expiry"; pct?: number; days?: number };
type ResellerTrafficRow = AdminTrafficLedger["resellers"][number];

function localDateValue(date: Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

export function ResellerView({ session, onLogout }: { session: Session; onLogout: () => void }) {
  useLanguage();
  const [tab, setTab] = useState<"users" | "stats" | "brand" | "account" | "operations" | "support">("users");
  const [users, setUsers] = useState<ResellerUserRow[]>([]);
  const [alerts, setAlerts] = useState<UserAlert[]>([]);
  const [inbounds, setInbounds] = useState<InboundInfo[]>([]);
  const [inboundsLoaded, setInboundsLoaded] = useState(false);
  const [currentUsageGB, setCurrentUsageGB] = useState<number | null>(null);
  const [catalogPending, setCatalogPending] = useState(false);
  const catalogInFlight = useRef(false);
  const lastCatalogAt = useRef(0);
  const [permissions, setPermissions] = useState<ResellerPermissions | null>(null);
  const [whitelabel, setWhitelabel] = useState<WhitelabelInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [liveLoaded, setLiveLoaded] = useState(false);
  const [livePending, setLivePending] = useState(true);
  const [lastLiveAt, setLastLiveAt] = useState(0);
  const liveInFlight = useRef<number | null>(null);
  const bootstrapVersion = useRef(0);
  const statusVersion = useRef(0);
  const LIVE_STALE_MS = 20000; // داده زنده آیکار می‌کند
  const [panelError, setPanelError] = useState("");
  const [stats, setStats] = useState<Record<string, number | boolean> | null>(null);
  const [charts, setCharts] = useState<StatsCharts | null>(null);
  const [trafficLedger, setTrafficLedger] = useState<ResellerTrafficRow | null>(null);
  const [statsError, setStatsError] = useState('');
  const [statsRequestVersion, setStatsRequestVersion] = useState(0);

  const refreshInboundCatalog = useCallback(async () => {
    if (catalogInFlight.current) return;
    catalogInFlight.current = true;
    try {
      const r = await api<{ inbounds: InboundInfo[]; permissions: ResellerPermissions; pending?: boolean }>('/api/reseller/inbounds?display=1', { signal: AbortSignal.timeout(8000) });
      if (r.ok && r.data) {
        setPermissions(r.data.permissions);
        setCatalogPending(!!r.data.pending || r.data.inbounds.some(i => i.unavailable && i.syncing));
        // A refresh in flight is not a revocation. Keep choices visible, but
        // allow a submission only with a newly verified catalog.
        if (r.data.pending) { setInboundsLoaded(false); return; }
        setInbounds(r.data.inbounds);
        setInboundsLoaded(true);
        lastCatalogAt.current = Date.now();
      } else {
        if (r.status === 401 || r.status === 403) setInbounds([]);
        setInboundsLoaded(false);
        setCatalogPending(true);
      }
    } catch { setInboundsLoaded(false); setCatalogPending(true); }
    finally { catalogInFlight.current = false; }
  }, []);

  // اولین صفحه فقط بوت‌استرپ (یک snapshot پنل‌ها) — آمار/نمودارِ تب دیگر on-demand بار می‌شود
  const load = useCallback(async () => {
    setCurrentUsageGB(null);
    // A write can finish while an earlier poll or bootstrap is still in flight.
    // Invalidate those reads now, then start a live read only after the new rows exist.
    const request = ++bootstrapVersion.current;
    statusVersion.current++;
    setLiveLoaded(false);
    setLivePending(true);
    setLoading(true);
    const b = await api<{
      users: ResellerUserRow[];
      inbounds: InboundInfo[];
      panelError: string;
      panelErrors?: { panelName: string; msg: string }[];
      permissions: ResellerPermissions;
      brand: { allowWhitelabel: boolean; brandName: string | null; customDomain: string | null; domainVerified: boolean };
    }>("/api/reseller/bootstrap");
    if (request !== bootstrapVersion.current) return;
    setLoading(false);
    if (b.ok && b.data) {
      setUsers(prev => {
        const old = new Map(prev.map(u => [u.email, u]));
        return b.data!.users.map(row => {
          const candidate = old.get(row.email);
          const previous = candidate?.subId && candidate.subId === row.subId ? candidate : undefined;
          return { ...row, usedGB: previous?.usedGB ?? null, expiryTime: previous?.expiryTime ?? null, enable: previous?.enable ?? null, lastSubFetch: previous?.lastSubFetch ?? null, liveFresh: false };
        });
      });
      void refreshInboundCatalog();
      setPermissions(b.data.permissions);
      setPanelError(b.data.panelError || "");
      setWhitelabel((w) => ({ ...(w ?? { allowWhitelabel: b.data!.brand.allowWhitelabel, brandName: b.data!.brand.brandName, customDomain: b.data!.brand.customDomain, domainVerified: b.data!.brand.domainVerified, verifyToken: null as string | null, subHost: undefined, subPort: undefined }), ...b.data!.brand }));
    } else {
      setPanelError(b.error || uiText("خطا در دریافت داده‌ها"));
    }
  }, [refreshInboundCatalog]);

  /** یک تابع مشترک برای refresh داده زنده */
  const refreshLiveUsers = useCallback(async () => {
    const version = statusVersion.current;
    if (liveInFlight.current === version) return;
    liveInFlight.current = version;
    try {
      const r = await api<{
        users: { email: string; subId: string | null; liveFresh: boolean; usedGB: number | null; totalGB: number | null; expiryTime: number | null; enable: boolean | null; lastSubFetch?: number | null }[];
        panelConnected: boolean;
        dataComplete: boolean;
        currentUsageGB?: number | null;
        pending: boolean;
        stale: boolean;
        panelErrors?: { panelName: string; msg: string }[];
      }>('/api/reseller/live-users', { signal: AbortSignal.timeout(8000) });
      if (version !== statusVersion.current) return;
      if (r.ok && r.data) {
        setCurrentUsageGB(r.data.currentUsageGB ?? null);
        const byEmail = new Map(r.data.users.map(user => [user.email, user]));
        setUsers((prev) => prev.map((u) => {
          const live = byEmail.get(u.email);
          if (!live || !live.subId || live.subId !== u.subId) return { ...u, liveFresh: false };
          return {
            ...u,
            usedGB: live.usedGB !== null ? live.usedGB : u.usedGB,
            totalGB: live.totalGB ?? u.totalGB,
            expiryTime: live.expiryTime ?? u.expiryTime,
            enable: live.liveFresh ? live.enable ?? u.enable : u.enable,
            lastSubFetch: live.lastSubFetch ?? u.lastSubFetch,
            liveFresh: live.liveFresh,
          };
        }));
        setLiveLoaded(true);
        setLivePending(r.data.pending || r.data.stale);
        setLastLiveAt(Date.now());
        if (r.data.pending) setPanelError(uiText('در حال دریافت آمار زنده؛ مقدارهای قبلی تا تکمیل دریافت حفظ می‌شوند.'));
        else if (r.data.panelConnected && r.data.dataComplete) setPanelError('');
        else setPanelError(uiText('آمار زنده موقتاً در دسترس نیست؛ دوباره تلاش می‌شود. مقدار دریافت‌نشده، صفر یا نامحدود نیست.'));
      } else {
        setCurrentUsageGB(null);
        setUsers(prev => prev.map(u => ({ ...u, liveFresh: false })));
        setLiveLoaded(true); setLivePending(false); setPanelError(r.error || uiText('دریافت آمار زنده ناموفق بود؛ دوباره تلاش می‌شود.'));
      }
    } catch {
      if (version === statusVersion.current) {
        setCurrentUsageGB(null);
        setLiveLoaded(true);
        setLivePending(true);
        setUsers(prev => prev.map(u => ({ ...u, liveFresh: false })));
      }
    } finally {
      if (liveInFlight.current === version) liveInFlight.current = null;
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== 'visible' || tab !== 'users') return;
      if (Date.now() - lastCatalogAt.current > 10000) setInboundsLoaded(false);
      void refreshInboundCatalog();
    };
    const timer = setInterval(refresh, catalogPending ? 1500 : 6000);
    document.addEventListener('visibilitychange', refresh);window.addEventListener('focus', refresh);window.addEventListener('online', refresh);
    return () => { clearInterval(timer);document.removeEventListener('visibilitychange', refresh);window.removeEventListener('focus', refresh);window.removeEventListener('online', refresh); };
  }, [refreshInboundCatalog, catalogPending, tab]);

  // داده زنده — اولین fetch
  useEffect(() => {
    if (loading || tab !== 'users' || !users.length || liveLoaded) return;
    void refreshLiveUsers();
  }, [loading, users.length, liveLoaded, refreshLiveUsers, tab]);

  useEffect(() => {
    if (!liveLoaded) return;
    const timer = setInterval(() => { if (document.visibilityState === 'visible' && tab === 'users') void refreshLiveUsers(); }, livePending ? 3000 : 15000);
    return () => clearInterval(timer);
  }, [liveLoaded, livePending, refreshLiveUsers, tab]);

  // foreground + stale → refresh
  useEffect(() => {
    const onVis = () => {
      if (!loading && tab === 'users' && document.visibilityState === 'visible' && Date.now() - lastLiveAt > LIVE_STALE_MS && !livePending) {
        void refreshLiveUsers();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [loading, lastLiveAt, livePending, refreshLiveUsers, tab]);



  function updateConfirmedStatus(email: string, enable: boolean) {
    statusVersion.current++;
    setLiveLoaded(false);
    setUsers(current => current.map(user => user.email === email ? { ...user, enable } : user));
  }

  function updateRenewalPreference(email: string, enabled: boolean) {
    setUsers(current => current.map(user => user.email === email ? { ...user, autoRenewalEnabled: enabled } : user));
  }

  // آمار و نمودارها فقط با باز شدن تب «آمار و مصرف» — صفحهٔ کاربران هرگز منتظر آن‌ها نمی‌ماند
  useEffect(() => {
    if (tab !== 'stats') return;
    let alive = true;
    let busy = false;
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController | undefined;
    const refresh = async () => {
      if (!alive || busy || document.visibilityState !== 'visible') return;
      clearTimeout(timer);
      busy = true;
      controller = new AbortController();
      let delay = 5000;
      try {
        const r = await api<{ stats: Record<string, number | boolean>; charts: StatsCharts; trafficLedger: ResellerTrafficRow | null }>('/api/reseller/stats', {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
        });
        if (!alive) return;
        if (r.ok && r.data) {
          setStats(r.data.stats); setCharts(r.data.charts); setTrafficLedger(r.data.trafficLedger);
          setStatsError('');
          delay = r.data.stats.livePending ? 3000 : 15000;
        } else setStatsError(r.error || uiText('دریافت آمار ناموفق بود؛ دوباره تلاش می‌شود.'));
      } catch {
        if (alive) setStatsError(uiText('دریافت آمار ناموفق بود؛ دوباره تلاش می‌شود.'));
      } finally {
        busy = false;
        if (alive) timer = setTimeout(refresh, delay);
      }
    };
    void refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      alive = false; clearTimeout(timer); controller?.abort();
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [tab, statsRequestVersion]);

  const catalogByRef = useMemo(() => new Map(inbounds.map(i => [refKey({ panelId: i.panelId, inboundId: i.inboundId }), i])), [inbounds]);
  const visibleUsers = useMemo(() => users.map(u => ({ ...u, inboundTags: (u.inboundRefs || []).flatMap(r => { const i = catalogByRef.get(refKey(r));return i ? [i.remark || i.tag] : []; }) })), [users, catalogByRef]);


  async function logout() {
    await api("/api/auth/logout", { method: "POST" });
    onLogout();
  }

  const brandTitle = whitelabel?.brandName || uiText("پنل نمایندگی");

  const tabs: { id: "users" | "stats" | "brand" | "account" | "operations" | "support"; label: string; icon: React.ReactNode }[] = [
    { id: "users", label: "کاربران من", icon: <Users className="h-4 w-4" /> },
    { id: "stats", label: "آمار و مصرف", icon: <ArrowUpDown className="h-4 w-4" /> },
    { id: "operations", label: "پیگیری عملیات", icon: <ArrowUpDown className="h-4 w-4" /> },
    { id: "brand", label: "برند و دامنه", icon: <Palette className="h-4 w-4" /> },
    { id: "account", label: "تنظیمات حساب", icon: <ShieldCheck className="h-4 w-4" /> },
    { id: "support", label: "پشتیبانی", icon: <Users className="h-4 w-4" /> },
  ];

  return (
    <div className="min-h-screen flex flex-col">
      <header className="sticky top-0 z-40 border-b border-border/60 bg-background/85 backdrop-blur">
        <div className="mx-auto flex min-h-16 max-w-6xl items-center justify-between gap-2 px-2 py-2 sm:gap-3 sm:px-4">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <PvLogo size={38} className="shrink-0" />
            <div className="min-w-0 leading-tight [overflow-wrap:anywhere]">
              <div className="text-sm font-extrabold">{whitelabel?.brandName || <T text="پنل نمایندگی"/>}</div>
              <div className="flex flex-wrap items-center gap-1 text-[10px] text-muted-foreground">
                <T text="سامانه نمایندگی"/> PvNetWork
                {whitelabel?.customDomain && whitelabel.domainVerified && (
                  <Badge variant="outline" className="min-h-4 max-w-full whitespace-normal px-1 text-[9px] tone-ok sm:ms-1">
                    <BadgeCheck className="me-0.5 h-3 w-3" /> {uiText("وایت‌لیبل فعال")}
                  </Badge>
                )}
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1 sm:gap-2">
            <span className="hidden sm:inline text-xs text-muted-foreground">
              <span dir="ltr" className="font-semibold">{session.username}</span>
            </span>
            <PanelGuideLink />
            <LanguagePicker owner={session.role+":"+session.uid}/><ThemeToggle />
            <Button size="sm" variant="outline" onClick={logout} className="hover:border-red-300 hover:text-red-500">
              <LogOut className="h-4 w-4" /><span className="sr-only sm:not-sr-only"><T text="خروج"/></span>
            </Button>
          </div>
        </div>
      </header>

      <nav className="border-b border-border/60 bg-background/60">
        <div className="mx-auto max-w-6xl px-4 flex gap-1 overflow-x-auto">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`flex items-center gap-2 px-4 py-3 text-sm font-medium whitespace-nowrap border-b-2 transition-colors ${
                tab === t.id
                  ? "border-[var(--brand)] text-[var(--brand-deep)]"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              {t.icon}
              <T text={t.label}/>
            </button>
          ))}
        </div>
      </nav>

      <main className="flex-1 mx-auto w-full max-w-6xl px-4 py-6">
        <CreditAlerts />
        {tab === "users" && permissions && <UsersTab session={session} users={visibleUsers} inbounds={inbounds} inboundsLoaded={inboundsLoaded} currentUsageGB={currentUsageGB} refreshInbounds={refreshInboundCatalog} permissions={permissions} loading={loading} livePending={livePending} panelError={panelError} reload={load} alerts={alerts} onRenewalPreferenceSaved={updateRenewalPreference} onStatusSaved={updateConfirmedStatus} />}
        {tab === "stats" && permissions && <div className="space-y-3">{statsError && <p role="status" className="text-sm tone-danger">{uiText(statsError)} <Button size="sm" variant="outline" onClick={() => setStatsRequestVersion(v => v + 1)}><T text="تلاش مجدد"/></Button></p>}<StatsTab stats={stats} charts={charts} trafficLedger={trafficLedger} /></div>}
        {tab === "operations" && <OperationsTab scope="reseller" />}
        {tab === "support" && <ResellerSupport />}
        {tab === "brand" && <BrandTab whitelabel={whitelabel} reload={load} />}
        {tab === "account" && <div className="space-y-4"><AccountSettingsTab username={session.username} /><Devices /></div>}
      </main>

      <footer className="border-t border-border/60 py-4 text-center text-xs text-muted-foreground mt-auto bg-background/50">
        {brandTitle} — <T text="سامانه نمایندگی"/> PvNetWork
      </footer>
    </div>
  );
}

// ---------- نمودارها: آمار و مصرف ----------
type StatsCharts = {
  trafficByInbound: { tag: string; usedGB: number; totalGB: number }[];
  usersPerInbound: { tag: string; users: number }[];
  topUsers: { email: string; name: string | null; usedGB: number; totalGB: number }[];
  statusBreakdown: { name: string; value: number }[];
};

function StatsTab({ stats, charts, trafficLedger }: { stats: Record<string, number | boolean> | null; charts: StatsCharts | null; trafficLedger: ResellerTrafficRow | null }) {
  useDisplayLanguage();
  if (!stats) return <div className="text-center py-16 text-muted-foreground" role="status">{uiText("در انتظار دریافت آمار معتبر…")}</div>;
  const statusData = charts?.statusBreakdown.filter((s) => s.value > 0) || [];
  const liveAvailable = stats.liveAvailable !== false;
  const unavailableText = stats.livePending ? uiText('در حال دریافت آمار زنده…') : uiText('آمار زنده موقتاً در دسترس نیست');

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard title={uiText("کاربران من")} value={faNum(Number(stats.usersCount || 0))} sub={uiText("بدون محدودیت تعداد")} icon={<Users className="h-4 w-4" />} tone="brand" />
        <StatCard title={uiText("فعال")} value={liveAvailable ? faNum(Number(stats.activeUsers || 0)) : '—'} icon={<UserCheck className="h-4 w-4" />} tone="success" />
        <StatCard title={uiText("منقضی/پر")} value={liveAvailable ? faNum(Number(stats.expiredUsers || 0)) : '—'} icon={<UserX className="h-4 w-4" />} tone="danger" />
        <StatCard title={uiText("مصرف کل")} value={trafficLedger?.actualUsedGB != null ? uiText("{0} گیگ", faNum(Math.round(trafficLedger.actualUsedGB * 100) / 100)) : '—'} sub={trafficLedger && trafficLedger.soldGB > 0 ? uiText("از {0} گیگ سهمیه کاربران فعلی", faNum(trafficLedger.soldGB)) : undefined} icon={<ArrowUpDown className="h-4 w-4" />} tone="orange" />
      </div>

      {/* سرعت لحظه‌ای شبکه و منابع */}
      <LiveSpeedCard />

      {/* پول ترافیک */}
      <TrafficQuotaChart data={trafficLedger} label={uiText("نمودار حجم و فروش من")} />

      {/* نمودارها */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
        {/* وضعیت کاربران */}
        <Card className="bg-card card-soft lg:col-span-2">
          <CardContent className="p-5">
            <h3 className="font-bold text-sm flex items-center gap-2 mb-4">
              <UserCheck className="h-4 w-4 text-[var(--brand)]" />
              {uiText("وضعیت کاربران")}
            </h3>
            {!liveAvailable || statusData.length === 0 ? (
              <p className="text-sm text-muted-foreground py-16 text-center">{liveAvailable ? uiText('هنوز کاربری ندارید') : unavailableText}</p>
            ) : (
              <div dir="ltr" className="h-60">
                <StatusChart rows={statusData} />
              </div>
            )}
          </CardContent>
        </Card>

        {/* مصرف به تفکیک لوکیشن */}
        <Card className="bg-card card-soft lg:col-span-3">
          <CardContent className="p-5">
            <h3 className="font-bold text-sm flex items-center gap-2 mb-4">
              <Globe className="h-4 w-4 text-[var(--brand-orange)]" />
              {uiText("مصرف ترافیک به تفکیک لوکیشن (گیگابایت)")}
            </h3>
            {!liveAvailable || (charts?.trafficByInbound.length || 0) === 0 ? (
              <p className="text-sm text-muted-foreground py-16 text-center">{liveAvailable ? uiText('داده مصرفی موجود نیست') : unavailableText}</p>
            ) : (
              <div dir="ltr" className="h-60">
                <TrafficChart rows={charts!.trafficByInbound} />
              </div>
            )}
          </CardContent>
        </Card>

        {/* برترین مصرف‌کننده‌ها */}
        <Card className="bg-card card-soft lg:col-span-5">
          <CardContent className="p-5">
            <h3 className="font-bold text-sm flex items-center gap-2 mb-4">
              <Crown className="h-4 w-4 text-[var(--brand-orange)]" />
              {uiText("برترین مصرف‌کننده‌ها")}
            </h3>
            {!liveAvailable || (charts?.topUsers.length || 0) === 0 ? (
              <p className="text-sm text-muted-foreground py-8 text-center">{liveAvailable ? uiText('هنوز مصرفی ثبت نشده است') : unavailableText}</p>
            ) : (
              <div className="space-y-3">
                {charts!.topUsers.map((u, i) => {
                  const max = charts!.topUsers[0]?.usedGB || 1;
                  const pct = Math.max(4, (u.usedGB / max) * 100);
                  return (
                    <div key={u.email} className="flex items-center gap-3">
                      <span className={`h-7 w-7 shrink-0 rounded-lg flex items-center justify-center text-xs font-bold ${i === 0 ? "brand-gradient text-white" : "bg-muted text-muted-foreground"}`}>
                        {faNum(i + 1)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <span className="text-sm font-medium truncate" dir="ltr">{u.name || u.email}</span>
                          <span className="text-xs text-muted-foreground whitespace-nowrap" dir="ltr">
                            {faNum(u.usedGB)} / {u.totalGB > 0 ? `${faNum(u.totalGB)} GB` : "∞"}
                          </span>
                        </div>
                        <div className="h-2 w-full rounded-full bg-muted overflow-hidden" dir="ltr">
                          <div className="h-full rounded-full bg-[linear-gradient(90deg,#0f9e99,#f37021)]" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* دسترسی‌ها */}
      <Card className="bg-card card-soft">
        <CardContent className="p-5 space-y-3 text-sm">
          <h3 className="font-bold flex items-center gap-2"><Info className="h-4 w-4 text-[var(--brand)]" /> {uiText("دسترسی‌های حساب شما")}</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-muted-foreground">
            <div>{uiText("مولتی‌لوکیشن:")} <Badge variant="outline" className="ms-1">{stats.multiLocation ? uiText("دارد") : uiText("ندارد")}</Badge></div>
            <div>{uiText("اینباندهای مجاز:")} {faNum(Number(stats.inboundsCount))}</div>
            <div>{uiText("پول ترافیک:")} {Number(stats.trafficPoolGB) > 0 ? uiText("{0} گیگ", faNum(Number(stats.trafficPoolGB))) : uiText("نامحدود")}</div>
            <div>{uiText("تخصیص‌یافته:")} {faNum(Number(stats.allocatedGB || 0))} {uiText("گیگ")}</div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

// ---------- برند و دامنه (وایت‌لیبل) ----------
function BrandTab({ whitelabel, reload }: { whitelabel: WhitelabelInfo | null; reload: () => void }) {
  useDisplayLanguage();
  const [brandName, setBrandName] = useState("");
  const [customDomain, setCustomDomain] = useState("");
  const [saving, setSaving] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (whitelabel && !loaded) {
      setBrandName(whitelabel.brandName || "");
      setCustomDomain(whitelabel.customDomain || "");
      setLoaded(true);
    }
  }, [whitelabel, loaded]);

  if (!whitelabel) {
    return <div className="flex items-center justify-center gap-2 py-24 text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /> {uiText("در حال بارگذاری...")}</div>;
  }

  if (!whitelabel.allowWhitelabel) {
    return (
      <Card className="bg-card card-soft">
        <CardContent className="py-16 text-center space-y-3">
          <Palette className="h-10 w-10 text-muted-foreground mx-auto" />
          <p className="font-bold">{uiText("وایت‌لیبل برای حساب شما غیرفعال است")}</p>
          <p className="text-sm text-muted-foreground max-w-md mx-auto">
            {uiText("برای فعال‌سازی برند و دامنه اختصاصی با مدیر سامانه تماس بگیرید.")}
          </p>
        </CardContent>
      </Card>
    );
  }

  async function save() {
    setSaving(true);
    const r = await api<{ ok: boolean }>("/api/reseller/whitelabel", {
      method: "PUT",
      body: JSON.stringify({ brandName, customDomain }),
    });
    setSaving(false);
    if (r.ok) {
      toast({ title: uiText("موفق"), description: uiText("تنظیمات برند ذخیره شد") });
      reload();
    } else {
      toast({ title: uiText("خطا"), description: r.error, variant: "destructive" });
    }
  }

  async function verify() {
    setVerifying(true);
    setVerifyResult(null);
    const r = await api<{ ok: boolean; msg: string }>("/api/reseller/whitelabel", { method: "POST" });
    setVerifying(false);
    setVerifyResult({ ok: r.ok, msg: r.data?.msg || r.error || "" });
    if (r.ok) reload();
  }

  const txtHost = customDomain ? `_pvnet.${customDomain}` : "_pvnet.sub.your-domain.com";
  const token = whitelabel.verifyToken ? `pvnet-verify=${whitelabel.verifyToken}` : "pvnet-verify=...";

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-extrabold flex items-center gap-2">
          <Palette className="h-5 w-5 text-[var(--brand)]" />
          {uiText("برند و دامنه اختصاصی (وایت‌لیبل)")}
        </h2>
        <p className="text-sm text-muted-foreground mt-1">
          {uiText("نام پنل خودتان را تعیین کنید و دامنه اختصاصی ثبت کنید تا لینک سابسکریپشن کاربران با دامنه خودتان باز شود.")}
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* برند */}
        <Card className="bg-card card-soft">
          <CardContent className="p-5 space-y-4">
            <h3 className="font-bold text-sm flex items-center gap-2">
              <Crown className="h-4 w-4 text-[var(--brand-orange)]" />
              {uiText("نام برند پنل شما")}
            </h3>
            <div className="space-y-2">
              <Label>{uiText("نام نمایشی (مثلاً: فروشگاه نت برتر)")}</Label>
              <Input value={brandName} onChange={(e) => setBrandName(e.target.value)} placeholder={uiText("فروشگاه نت برتر")} maxLength={60} />
              <p className="text-xs text-muted-foreground">
                {uiText("این نام در هدر پنل شما نمایش داده می‌شود. خالی بگذارید تا «پنل نمایندگی» بماند.")}
              </p>
            </div>
            {/* پیش‌نمایش هدر */}
            <div className="rounded-xl border border-border p-3 bg-muted/40">
              <div className="text-xs text-muted-foreground mb-2">{uiText("پیش‌نمایش:")}</div>
              <div className="flex items-center gap-2.5 bg-card rounded-lg p-2.5 border border-border">
                <PvLogo size={30} />
                <div className="leading-tight">
                  <div className="text-xs font-bold">{brandName || uiText("پنل نمایندگی")}</div>
                  <div className="text-[9px] text-muted-foreground flex items-center gap-1">
                    {uiText("سامانه نمایندگی PvNetwork")}
                    {whitelabel.domainVerified && customDomain && <BadgeCheck className="h-3 w-3 text-emerald-500" />}
                  </div>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* دامنه */}
        <Card className="bg-card card-soft">
          <CardContent className="p-5 space-y-4">
            <h3 className="font-bold text-sm flex items-center gap-2">
              <Globe className="h-4 w-4 text-[var(--brand)]" />
              {uiText("دامنه اختصاصی سابسکریپشن")}
            </h3>
            <div className="space-y-2">
              <Label>{uiText("دامنه (مثلاً: sub.myshop.ir)")}</Label>
              <Input dir="ltr" className="latin-input" value={customDomain} onChange={(e) => setCustomDomain(e.target.value)} placeholder="sub.myshop.ir" />
              <div className="flex items-center gap-2 text-xs">
                {uiText("وضعیت:")}
                {whitelabel.customDomain && whitelabel.domainVerified ? (
                  <Badge variant="outline" className="tone-ok">
                    <BadgeCheck className="h-3 w-3 me-1" /> {uiText("تأییدشده")}
                  </Badge>
                ) : whitelabel.customDomain ? (
                  <Badge variant="outline" className="tone-warn">{uiText("در انتظار تأیید")}</Badge>
                ) : (
                  <span className="text-muted-foreground">{uiText("دامنه‌ای ثبت نشده")}</span>
                )}
              </div>
              {customDomain && (
                <div className="rounded-lg bg-[var(--brand-soft)] border border-[var(--brand)]/20 p-3 text-xs space-y-1.5">
                  <div className="font-bold text-[var(--brand-deep)]">{uiText("لینک ساب کاربران شما به این شکل می‌شود:")}</div>
                  <code dir="ltr" className="block bg-muted rounded-md px-2 py-1.5 font-mono text-[10px] break-all border border-[var(--brand)]/20">
                    https://{customDomain}:{whitelabel.subPort || 2053}/sub/xxxxxxxx
                  </code>
                </div>
              )}
            </div>
            <Button onClick={save} disabled={saving} className="brand-gradient text-white hover:opacity-90 font-bold w-full">
              {saving && <Spinner className="h-4 w-4" />} {uiText("ذخیره تنظیمات برند")}
            </Button>
          </CardContent>
        </Card>
      </div>

      {/* تأیید دامنه */}
      {customDomain && (
        <Card className="bg-card card-soft">
          <CardContent className="p-5 space-y-4">
            <h3 className="font-bold text-sm flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[var(--brand-orange)]" />
              {uiText("تأیید مالکیت دامنه")}
            </h3>
            <p className="text-sm text-muted-foreground">
              {uiText("برای فعال شدن سابسکریپشن روی دامنه خودتان، یک رکورد TXT در DNS دامنه اضافه کنید. به پنل مدیریت دامنه‌تان (مثلاً Cloudflare) بروید و رکورد زیر را بسازید:")}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
              <div className="rounded-lg border border-border p-3">
                <div className="text-muted-foreground mb-1">{uiText("نوع (Type)")}</div>
                <code dir="ltr" className="font-mono font-bold">TXT</code>
              </div>
              <div className="rounded-lg border border-border p-3">
                <div className="text-muted-foreground mb-1">{uiText("نام (Name)")}</div>
                <code dir="ltr" className="font-mono font-bold break-all">{txtHost}</code>
              </div>
              <div className="rounded-lg border border-border p-3">
                <div className="text-muted-foreground mb-1">{uiText("مقدار (Value)")}</div>
                <code dir="ltr" className="font-mono font-bold break-all">{token}</code>
              </div>
            </div>
            {verifyResult && (
              <div className={`flex items-start gap-2 rounded-md border px-3 py-2 text-sm ${verifyResult.ok ? "tone-ok" : "tone-danger"}`}>
                {verifyResult.ok ? <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" /> : <XCircle className="h-4 w-4 mt-0.5 shrink-0" />}
                <span>{uiText(verifyResult.msg)}</span>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={verify} disabled={verifying || !whitelabel.customDomain || whitelabel.domainVerified} variant="outline">
                {verifying ? <Spinner className="h-4 w-4" /> : <ShieldCheck className="h-4 w-4" />}
                {whitelabel.domainVerified ? uiText("دامنه تأیید شده است") : uiText("بررسی و تأیید دامنه")}
              </Button>
                <div className="rounded-lg bg-[var(--brand-soft)] border border-[var(--brand)]/25 p-3 text-xs space-y-2">
                <div className="font-bold text-[var(--brand-deep)]">{uiText("تنظیمات DNS لازم (هر ۳ مورد):")}</div>
                <ol className="list-decimal ps-4 space-y-1 text-muted-foreground">
                  <li>{uiText("رکورد TXT زیر را در DNS دامنه بسازید (برای تأیید مالکیت).")}</li>
                  <li>
                    {uiText("رکورد")} <b>A</b> {uiText("برای")} <code dir="ltr" className="font-mono">{customDomain}</code> {uiText("با آی‌پی سرور بسازید — دامنه باید به همین سرور اشاره کند.")}
                  </li>
                  <li>
                    {uiText("در Cloudflare، پروکسی دامنه را")} <b>{uiText("روشن (ابر نارنجی)")}</b> {uiText("کنید و SSL/TLS mode را روی")} <b>Full</b> {uiText("بگذارید تا گواهی معتبر برای دامنه شما سرو شود.")}
                  </li>
                </ol>
                <p className="text-muted-foreground">
                  {uiText("نکته: پورت سابسکریپشن")} <code dir="ltr" className="font-mono">{whitelabel.subPort || 2053}</code> {uiText("است (پورت ۴۴۳ سرور برای سرویس دیگری استفاده می‌شود).")}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ---------- کاربران ----------
type EditForm = {
  name: string;
  trafficGB: string; // رشته‌ای برای تایپ روان در موبایل — هنگام ذخیره به عدد تبدیل می‌شود
  expiryDate: string;
  extraDays: string;
  ipLimit: string;
  enable: boolean;
  inbounds: InboundRefForm[];
};

/** گروه‌بندی اینباندها بر اساس پنل */
// Older bridge responses include the count or sample username in the detail.
function mirzaStepDetail(detail: string) {
  const match = /^(\d+) (لوکیشن آنلاین و بدون ابهام پیدا شد\.)$/u.exec(detail);
  if (match) return faNum(match[1]) + ' ' + uiText(match[2]);
  const prefix = 'در تنظیم پروتکل و اینباند میرزا این نام کاربری داخلی را وارد کنید: ';
  return detail.startsWith(prefix) ? uiText(prefix) + detail.slice(prefix.length) : uiText(detail);
}

function groupByPanel(inbounds: InboundInfo[]): { panelId: string; panelName: string; items: InboundInfo[] }[] {
  const map = new Map<string, { panelId: string; panelName: string; items: InboundInfo[] }>();
  for (const i of inbounds) {
    const g = map.get(i.panelId) || { panelId: i.panelId, panelName: i.panelName || uiText("پنل"), items: [] };
    g.items.push(i);
    map.set(i.panelId, g);
  }
  return Array.from(map.values());
}

function refKey(r: InboundRefForm): string {
  return `${r.panelId}::${r.inboundId}`;
}

function RenewalPreferenceButton({ user, onOpen }: { user: ResellerUserRow; onOpen: () => void }) {
  useDisplayLanguage();
  const status = user.autoRenewalEnabled === true ? uiText('روشن') : user.autoRenewalEnabled === false ? uiText('خاموش') : uiText('نامشخص');
  const color = user.autoRenewalEnabled === true
    ? 'border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300'
    : user.autoRenewalEnabled === false
      ? 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
      : 'text-muted-foreground';
  return (
    <Button type="button" size="icon" variant="ghost"
      className={`border hover:text-current ${color}`}
      title={uiText("دورهٔ جدید و تمدید خودکار · {0}", status)}
      aria-label={uiText("تمدید خودکار {0} برای {1}", status, user.email)}
      onClick={onOpen}>
      <CalendarClock aria-hidden className="h-4 w-4" />
    </Button>
  );
}

function UsersTab({
  session,
  livePending,
  users,
  inbounds,
  inboundsLoaded,
  currentUsageGB,
  refreshInbounds,
  permissions,
  loading,
  panelError,
  reload,
  alerts,
  onRenewalPreferenceSaved,
  onStatusSaved,
}: {
  session: Session;
  livePending: boolean;
  users: ResellerUserRow[];
  inbounds: InboundInfo[];
  inboundsLoaded: boolean;
  currentUsageGB: number | null;
  refreshInbounds: () => Promise<void>;
  permissions: ResellerPermissions;
  loading: boolean;
  panelError: string;
  reload: () => void;
  alerts: UserAlert[];
  onRenewalPreferenceSaved: (email: string, enabled: boolean) => void;
  onStatusSaved: (email: string, enabled: boolean) => void;
}) {
  useDisplayLanguage();
  const [createOpen, setCreateOpen] = useState(false);
  const [extensionOpen, setExtensionOpen] = useState(false);
  const [editing, setEditing] = useState<ResellerUserRow | null>(null);
  const [renewing, setRenewing] = useState<ResellerUserRow | null>(null);
  const [editRenewalOpen, setEditRenewalOpen] = useState(false);
  const [changingUserStatus, setChangingUserStatus] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ResellerUserRow | null>(null);
  const [cancellingReset, setCancellingReset] = useState<string | null>(null);
  const [linksUser, setLinksUser] = useState<{ email: string; name: string | null } | null>(null);
  const [regenLoading, setRegenLoading] = useState(false);
  const [linkData, setLinkData] = useState<UserLinkData | null>(null);
  const v2boxLink = buildV2BoxSubscriptionLink(linkData?.subLink, linkData?.email);
  const [linksLoading, setLinksLoading] = useState(false);
  const [qrLink, setQrLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const tools = useCustomerMetadata('reseller', users, reload);
  const [selectedCustomers, setSelectedCustomers] = useState<Set<string>>(new Set());
  const [labelFilter, setLabelFilter] = useState('');
  const [groupFilter, setGroupFilter] = useState('');
  const [groups, setGroups] = useState<SubscriptionGroup[]>([]);
  const [groupsError, setGroupsError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void api<{ groups: SubscriptionGroup[] }>(groupsEndpoint, { signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      if (result.ok && result.data) setGroups(result.data.groups);
      else setGroupsError(uiText('گروه‌های اشتراک دریافت نشدند. صفحه را بازخوانی کنید.'));
    });
    return () => controller.abort();
  }, []);
  const currentEmails = new Set(users.map(user => user.email));
  const visibleGroups = groups.map(group => ({ ...group, emails: group.emails.filter(email => currentEmails.has(email)) }));
  const groupsByEmail = new Map<string, SubscriptionGroup[]>();
  for (const group of visibleGroups) for (const email of group.emails) {
    const membership = groupsByEmail.get(email) ?? [];
    membership.push(group);
    groupsByEmail.set(email, membership);
  }
  const [activityFilter, setActivityFilter] = useState('');

  // ---- مرتب‌سازی، صفحه‌بندی و خروجی CSV ----
  type SortKey = "email" | "traffic" | "expiry" | "enable";
  const [sortKey, setSortKey] = useState<SortKey | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [page, setPage] = useState(1);
  const PAGE_SIZE = 20;

  function toggleSort(k: SortKey) {
    if (sortKey === k) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(k);
      setSortDir("asc");
    }
    setPage(1);
  }

  function exportCsv() {
    const header = ["کاربر", "شناسه", "لوکیشن‌ها", "مصرف (GB)", "سهمیه (GB)", "درصد مصرف", "انقضا", "وضعیت", "آنلاین", "لینک ساب"];
    const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
    const lines = sorted.map((u) => {
      const pct = u.totalGB > 0 && u.usedGB !== null ? Math.round((u.usedGB / u.totalGB) * 100) : null;
      const exp = u.expiryTime === null ? "در حال دریافت" : u.expiryTime > 0 ? new Date(u.expiryTime).toISOString().slice(0, 10) : u.expiryTime < 0 ? `${Math.ceil(-u.expiryTime / 86400000)} روز از اولین اتصال` : "نامحدود";
      return [
        esc(u.name || ""), esc(u.email), esc(u.inboundTags.join(" + ")),
        esc(u.usedGB === null ? "" : Math.round(u.usedGB * 100) / 100), esc(u.totalGB > 0 ? u.totalGB : "نامحدود"),
        esc(pct === null ? "" : `${pct}%`), esc(exp),
        esc(u.enable === null ? "در حال دریافت" : u.enable ? "فعال" : "غیرفعال"), esc(onlineSet.has(u.email) ? "آنلاین" : "آفلاین"),
        esc(u.subLink || ""),
      ].join(",");
    });
    const csv = "\uFEFF" + [header.map(esc).join(","), ...lines].join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `users-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast({ title: uiText("خروجی CSV"), description: uiText("{0} کاربر دانلود شد", faNum(sorted.length)) });
  }

  // آنلاین‌ها، ساخت گروهی و IPهای کاربر
  const [onlineSet, setOnlineSet] = useState<Set<string>>(new Set());
  const [count, setCount] = useState("1"); // ۱ = تک‌کاربره؛ بیشتر = ساخت گروهی (رشته‌ای برای تایپ روان در موبایل)
  const [bulkResult, setBulkResult] = useState<{ created: { email: string; subLink: string | null }[]; failed: { name: string; error: string }[] } | null>(null);
  const [ipsUser, setIpsUser] = useState<{ email: string; name: string | null } | null>(null);
  const [ipsList, setIpsList] = useState<string[] | null>(null);

  // فرم ساخت کاربر — مقادیر عددی به‌صورت رشته نگه‌داری می‌شوند تا تایپ در موبایل درست کار کند
  const [name, setName] = useState("");
  const poolLimited = permissions.trafficPoolGB > 0;
  const [trafficGB, setTrafficGB] = useState("0");
  const pool = resellerPoolView(permissions.usageBilling ? { ...permissions, forfeitedGB: 0 } : permissions, currentUsageGB);
  const [expiryDate, setExpiryDate] = useState("");
  const [expiryMode, setExpiryMode] = useState<'from-now' | 'first-use'>('from-now');
  const [firstUseDays, setFirstUseDays] = useState('30');
  const [ipLimit, setIpLimit] = useState("0");
  const [selectedInbounds, setSelectedInbounds] = useState<InboundRefForm[]>([]);

  // فرم ویرایش
  const [editForm, setEditForm] = useState<EditForm | null>(null);

  const pickedLocation = useRef(false);
  useEffect(() => {
    const first = inbounds.find(i => !i.unavailable);
    if (createOpen && inboundsLoaded && !pickedLocation.current && selectedInbounds.length === 0 && first) {
      pickedLocation.current = true;
      setSelectedInbounds([{ panelId: first.panelId, inboundId: first.inboundId }]);
    }
  }, [createOpen, inbounds, inboundsLoaded, selectedInbounds]);

  // نظرسنجی لحظه‌ای کاربران آنلاین (هر ۳۰ ثانیه)
  useEffect(() => {
    let alive = true;
    async function poll() {
      const r = await api<{ online: string[]; onlineCount: number }>("/api/reseller/online");
      if (alive && r.ok && r.data) setOnlineSet(new Set(r.data.online || []));
    }
    void poll();
    const t = setInterval(poll, 30000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  function openEdit(u: ResellerUserRow) {
    setEditRenewalOpen(false);
    if (u.liveFresh === false || u.expiryTime === null || u.enable === null) return;
    // یافتن refs فعلی کاربر بر اساس تگ‌های اینباند و پنل‌ها
    const currentRefs: InboundRefForm[] = [...(u.inboundRefs || [])];
    for (const tag of u.inboundRefs ? [] : u.inboundTags) {
      const clean = tag.includes(" · ") ? tag.split(" · ")[1] : tag;
      const inb = inbounds.find((i) => (i.remark || i.tag) === clean || i.tag === clean);
      if (inb) currentRefs.push({ panelId: inb.panelId, inboundId: inb.inboundId });
    }
    setEditing(u);
    setEditForm({
      name: u.name || u.email.split("-")[0],
      trafficGB: String(tools.data.get(u.email)?.pendingUpdate?.trafficGB ?? u.trafficGB ?? u.totalGB ?? 0),
      expiryDate: u.expiryTime > 0 ? new Date(u.expiryTime).toISOString().slice(0, 10) : "",
      extraDays: "",
      ipLimit: "",
      enable: u.enable,
      inbounds: currentRefs,
    });
  }

  const createAttempt = useRef<{ payload: string; requestId: string } | null>(null);
  const createSubmitting = useRef(false);
  const selectableKeys = new Set(inbounds.map(i => refKey({ panelId: i.panelId, inboundId: i.inboundId })));
  const waitingKeys = new Set(inbounds.filter(i => i.unavailable).map(i => refKey(i)));
  const waitingSelection = selectedInbounds.some(r => waitingKeys.has(refKey(r)));
  const missingSelection = inboundsLoaded && selectedInbounds.some(r => !selectableKeys.has(refKey(r)));
  const expiryCalendarDays = expiryDate ? Math.round((Date.parse(expiryDate) - Date.parse(localDateValue(new Date()))) / 86400000) : 0;
  async function createUser() {
    if (createSubmitting.current || !inboundsLoaded || waitingSelection) return;
    if (missingSelection) { toast({ title: uiText('انتخاب لوکیشن تغییر کرده'), description: uiText('گزینه‌های ناموجود را از انتخاب حذف و دوباره بررسی کنید.'), variant: 'destructive' });void refreshInbounds();return; }
    if (!name.trim()) {
      toast({ title: uiText("خطا"), description: uiText("نام کاربر را وارد کنید"), variant: "destructive" });
      return;
    }
    if (selectedInbounds.length === 0) {
      toast({ title: uiText("خطا"), description: uiText("حداقل یک اینباند (لوکیشن) انتخاب کنید"), variant: "destructive" });
      return;
    }
    const nCount = Math.min(50, Math.max(1, Math.floor(parseNumberInput(count) || 1)));
    const nTraffic = Math.max(0, Math.floor(parseNumberInput(trafficGB)));
    const nIpLimit = Math.max(0, Math.floor(parseNumberInput(ipLimit)));
    if (poolLimited && nTraffic <= 0) {
      toast({ title: uiText("خطا"), description: uiText("پول ترافیک شما محدود است — سهمیه کاربر باید عددی مثبت باشد"), variant: "destructive" });
      return;
    }
    if (expiryMode === 'first-use' && (!Number.isInteger(parseNumberInput(firstUseDays)) || parseNumberInput(firstUseDays) <= 0 || parseNumberInput(firstUseDays) > 36500)) {
      toast({ title: uiText('خطا'), description: uiText('تعداد روز اعتبار را بین ۱ و ۳۶۵۰۰ وارد کنید'), variant: 'destructive' });return;
    }
    const validity = { expiryMode, expiryDate: expiryMode === 'first-use' ? undefined : expiryDate, expiryDays: expiryMode === 'first-use' ? parseNumberInput(firstUseDays) : undefined };
    // The server includes this attempt's existing reservation when checking a retry.
    // ---- ساخت گروهی (تعداد > ۱) ----
    const attemptPayload = JSON.stringify({ name, count: nCount, trafficGB: nTraffic, ...validity, ipLimit: nIpLimit, inbounds: selectedInbounds });
    if (createAttempt.current?.payload !== attemptPayload) {
      let storage: Storage | null = null;try { storage = window.sessionStorage; } catch { /* Private browsers may deny storage. */ }
      createAttempt.current = getCreateAttempt(storage, session.uid, attemptPayload, () => crypto.randomUUID());
    }
    createSubmitting.current = true;
    if (nCount > 1) {
      setBusy(true);
      const rb = await api<{
        createdCount: number;
        failedCount: number;
        pendingCount?: number;
        created: { email: string; subLink: string | null }[];
        failed: { name: string; error: string }[];
      }>("/api/reseller/users/bulk", {
        method: "POST",
        body: JSON.stringify({ prefix: name, count: nCount, trafficGB: nTraffic, ...validity, ipLimit: nIpLimit, inbounds: selectedInbounds, requestId: createAttempt.current.requestId }),
      });
      setBusy(false);
      createSubmitting.current = false;
      if (rb.ok && rb.data) {
        toast({
          title: rb.data.pendingCount ? uiText('حساب‌ها ثبت شدند') : uiText("ساخت گروهی انجام شد"),
          description: uiText("{0} آماده{1}{2}", faNum(rb.data.createdCount), rb.data.pendingCount ? uiText(" — {0} در انتظار آماده‌سازی لوکیشن‌ها", faNum(rb.data.pendingCount)) : '', rb.data.failedCount ? uiText(" — {0} ناموفق", faNum(rb.data.failedCount)) : ""),
        });
        if (!rb.data.failedCount) {
          try { finishCreateAttempt(window.sessionStorage, session.uid, createAttempt.current.requestId); } catch { /* Storage is optional. */ }
          setCreateOpen(false); createAttempt.current = null;
        }
        setBulkResult({ created: rb.data.created || [], failed: rb.data.failed || [] });
        if (!rb.data.failedCount) { setName(""); setExpiryDate(""); setSelectedInbounds([]); setTrafficGB("0"); setIpLimit("0"); pickedLocation.current = false; }
        reload();
      } else {
        toast({ title: uiText("خطا"), description: rb.error, variant: "destructive" });void refreshInbounds();
      }
      return;
    }
    setBusy(true);
    const payload = JSON.stringify({ name, trafficGB: nTraffic, ...validity, ipLimit: nIpLimit, inbounds: selectedInbounds });
    const r = await api<{ ok: boolean; email: string; subLink: string | null; pending?: boolean }>("/api/reseller/users", {
      method: "POST",
      body: JSON.stringify({ ...JSON.parse(payload), requestId: createAttempt.current.requestId }),
    });
    setBusy(false);
    createSubmitting.current = false;
    if (r.ok && r.data) {
      try { finishCreateAttempt(window.sessionStorage, session.uid, createAttempt.current.requestId); } catch { /* Storage is optional. */ }
      createAttempt.current = null;
      toast({
        title: r.data.pending ? uiText('حساب ثبت شد') : uiText("کاربر ساخته شد"),
        description: r.data.pending ? uiText('حساب در فهرست قرار گرفت؛ برخی لوکیشن‌ها هنوز آماده نیستند و خودکار پیگیری می‌شوند. ساخت را تکرار نکنید.') : r.data.subLink ? uiText("لینک سابسکریپشن آماده است") : uiText("شناسه کاربر: {0}", r.data.email),
      });
      setCreateOpen(false);
      setName("");
      setExpiryDate("");
      setSelectedInbounds([]);
      setTrafficGB("0"); setIpLimit("0"); pickedLocation.current = false;
      reload();
      // باز کردن خودکار پنجره لینک‌ها برای کاربر تازه‌ساخته
      if (!r.data.pending) void openLinks(r.data.email, name);
    } else {
      toast({ title: uiText("خطا"), description: r.error, variant: "destructive" });void refreshInbounds();
    }
  }

  const originalExpiryDate = editing?.expiryTime && editing.expiryTime > 0 ? new Date(editing.expiryTime).toISOString().slice(0, 10) : "";
  const extraDays = parseNumberInput(editForm?.extraDays ?? "");
  const invalidExtraDays = !!editForm?.extraDays.trim() && (!Number.isSafeInteger(extraDays) || extraDays < 1 || extraDays > 36500);

  async function saveEdit() {
    if (!editing || !editForm || invalidExtraDays) return;
    const extendExpiry = extraDays && editing.expiryTime ? { from: editing.expiryTime, days: extraDays } : undefined;
    const originalQuota = tools.data.get(editing.email)?.pendingUpdate?.trafficGB ?? editing.trafficGB ?? editing.totalGB ?? 0;
    const enteredQuota = parseNumberInput(editForm.trafficGB);
    const changes = {
      name: editForm.name === (editing.name || editing.email.split("-")[0]) ? undefined : editForm.name,
      inbounds: JSON.stringify(editForm.inbounds) === JSON.stringify(editing.inboundRefs) ? undefined : editForm.inbounds,
      expiryDate: extendExpiry || editForm.expiryDate === originalExpiryDate ? undefined : editForm.expiryDate,
      extendExpiry,
      enable: editForm.enable === editing.enable ? undefined : editForm.enable,
      trafficGB: enteredQuota === originalQuota ? undefined : Math.max(0, Math.floor(enteredQuota)),
      ipLimit: permissions.allowIpLimit && editForm.ipLimit.trim() !== "" ? Math.max(0, Math.floor(parseNumberInput(editForm.ipLimit) || 0)) : undefined,
    };
    // Only resume an unfinished edit with its intended memberships.
    if (tools.data.get(editing.email)?.pendingUpdate && Object.values(changes).every(value => value === undefined)) {
      changes.inbounds = editForm.inbounds;
    }
    const statusOnly = typeof changes.enable === "boolean" && Object.values(changes).filter(value => value !== undefined).length === 1;
    setBusy(true);
    const r = await api<{ ok: boolean; pending?: boolean; refundedGB?: number }>(`/api/reseller/users/${encodeURIComponent(editing.email)}`, {
      method: "PUT",
      body: JSON.stringify(changes),
    });
    setBusy(false);
    if (r.ok) {
      const refundedGB = r.data?.refundedGB ?? 0;
      const description = r.data?.pending
        ? uiText("تغییر ذخیره شد؛ همگام‌سازی لوکیشن‌ها خودکار پیگیری می‌شود و نیازی به تکرار ویرایش نیست.")
        : refundedGB > 0 ? uiText("{0} گیگ حجم مصرف‌نشده به موجودی پول شما برگشت.", faNum(refundedGB)) : undefined;
      toast({ title: uiText("کاربر ویرایش شد"), description });
      setEditing(null);
      setEditForm(null);
      if (statusOnly && typeof changes.enable === "boolean") {
        if (!r.data?.pending) onStatusSaved(editing.email, changes.enable);
        else reload();
      } else reload();
      void tools.reload();
    } else {
      toast({ title: uiText("خطا"), description: r.error, variant: "destructive" });
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    const r = await api<{ refundedGB?: number; pending?: boolean; message?: string }>(`/api/reseller/users/${encodeURIComponent(deleting.email)}`, { method: "DELETE" });
    if (r.ok) {
      toast({ title: r.data?.pending ? uiText('درخواست حذف ثبت شد') : uiText("کاربر حذف شد"), description: r.data?.message || uiText("{0} گیگ حجم مصرف‌نشده به موجودی شما برگشت. مصرف قبلی در حساب محفوظ ماند.", faNum(Math.round((r.data?.refundedGB || 0) * 100) / 100)) });
      void tools.reload();
      reload();
    } else {
      toast({ title: uiText("خطا"), description: r.error, variant: "destructive" });
    }
    setDeleting(null);
  }

  async function resetTraffic(u: ResellerUserRow) {
    const r = await api<{ pending?: boolean; message?: string }>(`/api/reseller/users/${encodeURIComponent(u.email)}/reset-traffic`, { method: "POST" });
    if (r.ok) {
      toast({ title: r.data?.pending ? uiText('درخواست ریست ثبت شد') : uiText("موفق"), description: r.data?.pending ? r.data.message : uiText("ترافیک کاربر ریست شد") });
      void tools.reload();
      reload();
    } else {
      toast({ title: uiText("خطا"), description: r.error, variant: "destructive" });
    }
  }

  async function cancelReset(u: ResellerUserRow, editAfter = false) {
    const operationId = tools.data.get(u.email)?.pendingOperationId;
    if (!operationId || cancellingReset) return;
    setCancellingReset(u.email);
    try {
      const r = await api<{ message?: string }>(`/api/reseller/users/${encodeURIComponent(u.email)}/pending-operation`, { method: 'DELETE', body: JSON.stringify({ operationId }) });
      toast(r.ok ? { title: uiText('درخواست اجرا‌نشده لغو شد'), description: r.data?.message } : { title: uiText('لغو درخواست انجام نشد'), description: r.error, variant: 'destructive' });
      await tools.reload();reload();
      if (r.ok && editAfter) {
        const fresh = await api<{ user: Partial<ResellerUserRow> }>(`/api/reseller/users/${encodeURIComponent(u.email)}`, { signal: AbortSignal.timeout(20000) });
        if (fresh.ok && fresh.data?.user.liveFresh) openEdit({ ...u, ...fresh.data.user });
        else toast({ title: uiText('درخواست قبلی لغو شد'), description: uiText('اطلاعات زنده هنوز تأیید نشد؛ پس از دریافت آمار، ویرایش را باز کنید.') });
      }
    } finally { setCancellingReset(null); }
  }

  async function toggleEnable(u: ResellerUserRow) {
    if (u.liveFresh === false || u.enable === null || changingUserStatus) return;
    setChangingUserStatus(u.email);
    const r = await api<{ pending?: boolean }>(`/api/reseller/users/${encodeURIComponent(u.email)}`, {
      method: "PUT",
      body: JSON.stringify({ enable: !u.enable }),
    });
    if (r.ok) {
      toast({ title: r.data?.pending ? uiText("تغییر ثبت شد") : uiText("موفق"), description: r.data?.pending ? uiText("وضعیت در مرجع ثبت شد؛ برخی لوکیشن‌ها هنوز در انتظار همگام‌سازی هستند.") : !u.enable ? uiText("کاربر فعال شد") : uiText("کاربر غیرفعال شد") });
      if (!r.data?.pending) onStatusSaved(u.email, !u.enable);
      else reload();
      void tools.reload();
    } else {
      toast({ title: uiText("خطا"), description: r.error, variant: "destructive" });
    }
    setChangingUserStatus(null);
  }

  function copyLink(link: string) {
    copyText(link, uiText("لینک سابسکریپشن"));
  }

  function copyText(text: string, label = uiText("لینک")) {
    navigator.clipboard.writeText(text).then(
      () => toast({ title: uiText("کپی شد"), description: uiText("{0} کپی شد", label) }),
      () => toast({ title: uiText("خطا"), description: uiText("کپی ناموفق بود"), variant: "destructive" })
    );
  }

  /** دریافت لینک‌های اتصال (ساب + لینک‌های V2Ray) یک کاربر */
  async function openLinks(email: string, displayName?: string | null) {
    setLinksUser({ email, name: displayName ?? null });
    setLinkData(null);
    setQrLink(null);
    setLinksLoading(true);
    const r = await api<UserLinkData>(`/api/reseller/users/${encodeURIComponent(email)}/links`);
    setLinksLoading(false);
    if (r.ok && r.data) {
      setLinkData(r.data);
    } else {
      toast({ title: uiText("خطا"), description: r.error || uiText("دریافت لینک‌ها ناموفق بود"), variant: "destructive" });
    }
  }

  /** دوباره‌سازی لینک اشتراک — subId جدید (وقتی لینک قبلی لو رفته) */
  async function regenSub() {
    if (!linksUser || regenLoading) return;
    if (!confirm(uiText("لینک قبلی باطل می‌شود و لینک جدید ساخته می‌شود. مطمئن هستید؟"))) return;
    setRegenLoading(true);
    const r = await api<{ ok: boolean; subId: string; subLink: string | null }>(
      `/api/reseller/users/${encodeURIComponent(linksUser.email)}/reset-sub`,
      { method: "POST" }
    );
    setRegenLoading(false);
    if (r.ok && r.data?.ok) {
      toast({ title: uiText("انجام شد"), description: uiText("لینک اشتراک جدید ساخته شد — لینک قبلی دیگر کار نمی‌کند.") });
      // بازخوانی لینک‌ها با subId جدید
      setLinksLoading(true);
      const lr = await api<UserLinkData>(`/api/reseller/users/${encodeURIComponent(linksUser.email)}/links`);
      setLinksLoading(false);
      if (lr.ok && lr.data) setLinkData(lr.data);
      reload(); // بازخوانی لیست کاربران با subId جدید
    } else {
      toast({ title: uiText("خطا"), description: r.error || uiText("دوباره‌سازی لینک ناموفق بود"), variant: "destructive" });
    }
  }

  /** دریافت IPهای ثبت‌شده/متصل یک کاربر */
  async function openIps(email: string, displayName?: string | null) {
    setIpsUser({ email, name: displayName ?? null });
    setIpsList(null);
    const r = await api<{ ips: string[] }>(`/api/reseller/users/${encodeURIComponent(email)}/ips`);
    if (r.ok && r.data) {
      setIpsList(r.data.ips || []);
    } else {
      setIpsUser(null);
      toast({ title: uiText("خطا"), description: r.error || uiText("دریافت IPها ناموفق بود"), variant: "destructive" });
    }
  }

  function toggleInboundSelection(panelId: string, inboundId: number) {
    pickedLocation.current = true;
    const key = refKey({ panelId, inboundId });
    if (!permissions.multiLocation) {
      setSelectedInbounds([{ panelId, inboundId }]);
      return;
    }
    setSelectedInbounds((s) =>
      s.some((x) => refKey(x) === key) ? s.filter((x) => refKey(x) !== key) : [...s, { panelId, inboundId }]
    );
  }

  const filtered = users.filter(u => {
    const meta = tools.data.get(u.email);
    const labels = meta?.labels || [];
    const stamp = meta?.lastOnline;
    const labelMatch = !labelFilter || (labelFilter === '__none' ? labels.length === 0 : labels.includes(labelFilter));
    const membership = groupsByEmail.get(u.email) || [];
    const groupMatch = !groupFilter || (groupFilter === 'ungrouped' ? membership.length === 0 : membership.some(g => g.id === groupFilter));
    const activityMatch = !activityFilter || (activityFilter === 'never' ? stamp === 0 : stamp != null && stamp > 0 && stamp < Date.now() - Number(activityFilter) * 86400000 && !onlineSet.has(u.email));
    const query = search.trim().toLowerCase();
    return groupMatch && labelMatch && activityMatch && (!query || `${u.email} ${u.name || ''} ${labels.join(' ')} ${membership.map(g => g.name).join(' ')}`.toLowerCase().includes(query));
  });

  // مرتب‌سازی
  const sorted = [...filtered].sort((a, b) => {
    if (!sortKey) return 0;
    let cmp = 0;
    if (sortKey === "email") cmp = (a.name || a.email).localeCompare(b.name || b.email);
    else if (sortKey === "traffic") cmp = (a.usedGB ?? -1) / (a.totalGB || Infinity) - (b.usedGB ?? -1) / (b.totalGB || Infinity);
    else if (sortKey === "expiry") cmp = (a.expiryTime || Infinity) - (b.expiryTime || Infinity);
    else if (sortKey === "enable") cmp = Number(a.enable) - Number(b.enable);
    return sortDir === "asc" ? cmp : -cmp;
  });

  // صفحه‌بندی
  const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paged = sorted.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  // نقشه هشدار هر کاربر
  const alertMap = new Map<string, UserAlert[]>();
  for (const a of alerts) {
    const arr = alertMap.get(a.email) || [];
    arr.push(a);
    alertMap.set(a.email, arr);
  }

  const renderSortIcon = (k: SortKey) => (
    <ArrowUpDown className={`h-3 w-3 inline-block ms-0.5 ${sortKey === k ? "text-[var(--brand)]" : "text-muted-foreground/40"}`} />
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h2 className="text-lg font-extrabold"><T text="کاربران من"/></h2>
          <Badge variant="outline" className="bg-[var(--brand-soft)] text-[var(--brand-deep)] border-[var(--brand)]/30">
            {faNum(users.length)} {uiText("کاربر")}
          </Badge>
          <Badge variant="outline" className="border-green-500/40 text-green-600 dark:text-green-400 text-xs">
            <span className="inline-block h-2 w-2 rounded-full bg-green-500 animate-pulse ml-1" />
            {faNum(onlineSet.size)} {uiText("آنلاین")}
          </Badge>
          {permissions.trafficPoolGB > 0 && (
            <Badge variant="outline" className="border-[var(--brand)]/40 text-[var(--brand-deep)] text-xs">
              {permissions.usageBilling ? uiText("ماندهٔ مصرفی") : uiText("قابل تخصیص")}: {faNum(permissions.remainingGB)} {uiText("گیگ")}
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            ref={searchRef}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder={uiText("جستجو...")}
            className="w-36 sm:w-52"
          />
          <Button variant="outline" onClick={exportCsv} disabled={sorted.length === 0} title={uiText("دانلود خروجی CSV")}>
            <Download className="h-4 w-4" /> <span className="hidden sm:inline">CSV</span>
          </Button>
          <Button variant="outline" onClick={() => setExtensionOpen(true)}>{uiText("افزایش گروهی حجم و زمان")}</Button>
          <Button onClick={() => { setCreateOpen(true); void refreshInbounds(); }} className="brand-gradient text-white hover:opacity-90 font-bold">
            <Plus className="h-4 w-4" /> {uiText("کاربر جدید")}
          </Button>
        </div>
      </div>

      <CustomerToolsBar users={users} visible={filtered} metadata={tools.data} selected={selectedCustomers} setSelected={setSelectedCustomers} labelFilter={labelFilter} setLabelFilter={setLabelFilter} activityFilter={activityFilter} setActivityFilter={setActivityFilter} reload={() => { void tools.reload();reload(); }}>
        <SubscriptionGroupTools groups={visibleGroups} filter={groupFilter}
          onFilter={id => { setGroupFilter(id); setPage(1); }} onChanged={next => { setGroups(next);setGroupsError(''); }}
          selected={users.filter(user => selectedCustomers.has(user.email)).map(user => user.email)} />
      </CustomerToolsBar>
      {groupsError && <p role="status" className="text-xs text-muted-foreground">{uiText(groupsError)}</p>}
      {tools.error && <p role="status" className="text-xs text-muted-foreground">{uiText(tools.error)}</p>}
      {panelError && (
        <p role="status" className={`text-sm border rounded-md px-3 py-2 ${livePending ? 'text-muted-foreground' : 'tone-danger'}`}>{uiText(panelError)}</p>
      )}
      {extensionOpen && <BulkExtensionDialog scope="reseller" reseller={{ id: session.uid, username: session.username }} onClose={() => setExtensionOpen(false)} onUpdated={reload} />}

      <Card className="bg-card card-soft">
        <CardContent className="p-0">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-muted-foreground">
              <RefreshCw className="h-5 w-5 animate-spin" /> {uiText("در حال دریافت اطلاعات...")}
            </div>
          ) : filtered.length === 0 ? (
            <div className="text-center py-16 text-muted-foreground">
              {users.length === 0 ? uiText("هنوز کاربری نساخته‌اید. با دکمه «کاربر جدید» شروع کنید.") : uiText("نتیجه‌ای برای جستجو پیدا نشد.")}
            </div>
          ) : (
            <div className="max-h-[68vh] overflow-auto">
              <Table className="min-w-[760px]">
                <TableHeader>
                  <TableRow>
                    <TableHead>
                      <button type="button" className="font-semibold inline-flex items-center" onClick={() => toggleSort("email")}>
                        {uiText("کاربر")} {renderSortIcon("email")}
                      </button>
                    </TableHead>
                    <TableHead><T text="پیگیری و گروه"/></TableHead>
                    <TableHead><T text="لوکیشن‌ها"/></TableHead>
                    <TableHead>
                      <button type="button" className="font-semibold inline-flex items-center" onClick={() => toggleSort("traffic")}>
                        {uiText("ترافیک")} {renderSortIcon("traffic")}
                      </button>
                    </TableHead>
                    <TableHead>
                      <button type="button" className="font-semibold inline-flex items-center" onClick={() => toggleSort("expiry")}>
                        {uiText("انقضا")} {renderSortIcon("expiry")}
                      </button>
                    </TableHead>
                    <TableHead>
                      <button type="button" className="font-semibold inline-flex items-center" onClick={() => toggleSort("enable")}>
                        {uiText("وضعیت")} {renderSortIcon("enable")}
                      </button>
                    </TableHead>
                    <TableHead className="text-left"><T text="عملیات"/></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paged.map((u) => (
                    <TableRow key={u.email}>
                      <TableCell>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            title={onlineSet.has(u.email) ? uiText("آنلاین — دیدن IPها") : uiText("آفلاین — دیدن IPها")}
                            onClick={() => openIps(u.email, u.name)}
                            className="shrink-0 cursor-pointer"
                          >
                            <span
                              className={`inline-block h-2.5 w-2.5 rounded-full ${
                                onlineSet.has(u.email) ? "bg-green-500 animate-pulse" : "bg-muted-foreground/30"
                              }`}
                            />
                          </button>
                          <RenewalPreferenceButton user={u} onOpen={() => setRenewing(u)} />
                          <div className="min-w-0 max-w-40 sm:max-w-48">
                            <div className="font-semibold flex items-center gap-1" dir="ltr">
                              <bdi className="truncate" title={u.name || u.email}>{u.name || u.email}</bdi>
                              {alertMap.get(u.email)?.some((a) => a.type === "usage") && (
                                <span
                                  className="inline-flex items-center h-4 px-1 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400 text-[9px] font-bold"
                                  title={uiText("مصرف {0}٪ — اعلان تلگرام ارسال شد", faNum(alertMap.get(u.email)!.find((a) => a.type === "usage")!.pct || 100))}
                                >
                                  {faNum(alertMap.get(u.email)!.find((a) => a.type === "usage")!.pct || 100)}{uiText("٪+")}
                                </span>
                              )}
                            </div>
                            <div className="truncate text-xs text-muted-foreground" dir="ltr" title={u.email}>{u.email}</div>
                            {!!groupsByEmail.get(u.email)?.length && <div className="mt-1 flex flex-wrap gap-1" aria-label={uiText("گروه‌های این اشتراک")}>
                              {groupsByEmail.get(u.email)?.map(group => <Badge key={group.id} variant="outline" title={group.name}
                                className="max-w-36 truncate text-[10px] text-teal-700 dark:text-teal-300">{group.name}</Badge>)}
                            </div>}
                          </div>
                        </div>
                      </TableCell>
                      <TableCell><CustomerRowTools user={u} meta={tools.data.get(u.email)} online={onlineSet.has(u.email)} onResume={() => openEdit(u)} resumeDisabled={u.liveFresh === false || u.expiryTime === null || u.enable === null || !!tools.data.get(u.email)?.pendingOperation} onCancelReset={() => cancelReset(u)} cancellingReset={cancellingReset === u.email} onCancelAndEdit={() => cancelReset(u, true)} checked={selectedCustomers.has(u.email)} onCheck={() => setSelectedCustomers(previous => { const next = new Set(previous);if (next.has(u.email)) next.delete(u.email);else if (next.size < 50) next.add(u.email);return next; })} /></TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1 max-w-40">
                          {u.inboundTags.slice(0, 3).map((t, idx) => (
                            <Badge key={idx} variant="secondary" className="text-xs" dir="ltr">{t}</Badge>
                          ))}
                          {u.inboundTags.length > 3 && <Badge variant="secondary" className="text-xs">+{faNum(u.inboundTags.length - 3)}</Badge>}
                        </div>
                      </TableCell>
                      <TableCell><TrafficBar used={u.usedGB} total={u.totalGB} /></TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1">
                          <ExpiryBadge expiryTime={u.expiryTime} />
                          {alertMap.get(u.email)?.some((a) => a.type === "expiry") && (
                            <span
                              className="inline-flex items-center h-4 px-1 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400 text-[9px] font-bold"
                              title={uiText("انقضای نزدیک — اعلان تلگرام ارسال شد")}
                            >
                              {uiText("نزدیک")}
                            </span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell><StatusBadge active={u.enable} /></TableCell>
                      <TableCell className="text-left">
                        <div className="flex items-center gap-0.5 justify-start" dir="ltr">
                          <Button
                            size="icon"
                            variant="ghost"
                            title={uiText("لینک‌ها و QR کاربر")}
                            className="text-[var(--brand)] hover:text-[var(--brand-deep)]"
                            onClick={() => openLinks(u.email, u.name)}
                          >
                            <Link2 className="h-4 w-4" />
                          </Button>
                          {u.subLink && (
                            <Button size="icon" variant="ghost" title={uiText("کپی لینک ساب")} onClick={() => copyLink(u.subLink!)}>
                              <Copy className="h-4 w-4" />
                            </Button>
                          )}
                          <Button size="icon" variant="ghost" title={tools.data.get(u.email)?.pendingOperation === 'RESET' ? uiText('ادامهٔ ریست ثبت‌شده') : uiText('ریست ترافیک')} disabled={tools.data.get(u.email)?.pendingOperation === 'DELETE'} onClick={() => resetTraffic(u)}>
                            <RotateCcw className="h-4 w-4" />
                          </Button>
                          <Button size="icon" variant="ghost" disabled={!!changingUserStatus || u.liveFresh === false || u.enable === null || !!tools.data.get(u.email)?.pendingOperation} aria-busy={changingUserStatus === u.email} title={changingUserStatus === u.email ? uiText("در حال تغییر وضعیت") : u.enable === null ? uiText("در انتظار وضعیت زنده") : u.enable ? uiText("غیرفعال‌سازی") : uiText("فعال‌سازی")} onClick={() => toggleEnable(u)}>
                            <UserX className={`h-4 w-4 ${u.enable ? "" : "text-[var(--brand)]"}`} />
                          </Button>
                          <Button size="icon" variant="ghost" disabled={u.liveFresh === false || u.expiryTime === null || u.enable === null || !!tools.data.get(u.email)?.pendingOperation} title={uiText("ویرایش")} aria-label={uiText("ویرایش {0}", u.email)} onClick={() => openEdit(u)}>
                            <Pencil className="h-4 w-4" />
                          </Button>
                          <Button size="icon" variant="ghost" title={uiText("حذف")} onClick={() => setDeleting(u)}>
                            <Trash2 className="h-4 w-4 text-red-400" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {/* صفحه‌بندی */}
          {!loading && sorted.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-t border-border/60 text-sm">
              <span className="text-xs text-muted-foreground">
                {faNum(sorted.length)} {uiText("کاربر — صفحه")} {faNum(safePage)} {uiText("از")} {faNum(totalPages)}
              </span>
              <div className="flex items-center gap-1.5">
                <Button size="sm" variant="outline" disabled={safePage <= 1} onClick={() => setPage(safePage - 1)}><T text="قبلی"/></Button>
                <Button size="sm" variant="outline" disabled={safePage >= totalPages} onClick={() => setPage(safePage + 1)}><T text="بعدی"/></Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* دیالوگ ساخت کاربر */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="w-[calc(100%-1rem)] max-w-lg max-h-[90dvh] overflow-y-auto overflow-x-hidden p-3 sm:p-6">
          <DialogHeader>
            <DialogTitle><T text="ساخت کاربر جدید"/></DialogTitle>
            <DialogDescription>
              {permissions.multiLocation
                ? uiText("حساب شما مولتی‌لوکیشن دارد — می‌توانید چند لوکیشن برای یک کاربر انتخاب کنید.")
                : uiText("حساب شما تک‌لوکیشن است — برای هر کاربر یک لوکیشن انتخاب کنید.")}
            </DialogDescription>
          </DialogHeader>
          <div className="grid min-w-0 grid-cols-1 gap-3 py-2">
            {/* پول ترافیک */}
            {poolLimited ? (
              <div className="rounded-xl border border-[var(--brand)]/30 bg-[var(--brand-soft)] px-3 py-2.5 text-sm space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-medium">{permissions.usageBilling ? uiText("ماندهٔ مصرفی از کل") : uiText("قابل تخصیص از کل")}:</span>
                  <span className="font-bold text-[var(--brand-deep)]" dir="ltr">{faNum(permissions.remainingGB)} / {faNum(permissions.trafficPoolGB)} GB</span>
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
                  <span>{uiText("مصرف واقعی:")} {pool.used === null ? uiText('در انتظار آمار') : faNum(pool.used) + uiText(' گیگ')}</span>
                  <span>{uiText("مانده بر اساس مصرف:")} {pool.balance === null ? '—' : faNum(pool.balance) + uiText(' گیگ')}</span>
                  {!permissions.usageBilling && <span>{uiText("رزرو مصرف‌نشده:")} {pool.unused === null ? '—' : faNum(pool.unused) + uiText(' گیگ')}</span>}
                </div>
                <p className="text-[11px] text-muted-foreground">{permissions.usageBilling
                  ? permissions.usageBlocked ? uiText("فروش متوقف است. اعتبار مصرفی یا وضعیت دریافت آمار را بررسی کنید.") : uiText("فروش بیشتر از مانده مجاز است. با اتمام اعتبار مصرفی، همهٔ اشتراک‌های شما قطع می‌شوند.")
                  : uiText("حجم بسته تا زمان مصرف رزرو است. ساخت اشتراک به‌خودی‌خود مصرف محسوب نمی‌شود.")}</p>
                {(permissions.reservedGB || 0) > 0 && <div className="text-[11px] text-muted-foreground">{uiText("حجم رزروشده برای عملیات باز:")} {faNum(Math.round(permissions.reservedGB! * 100) / 100)} {uiText("گیگ · جزئیات در پیگیری عملیات")}</div>}
                {permissions.consumedGB > 0 && (
                  <div className="text-[11px] text-muted-foreground">
                    {uiText("مصرف قطعی (کاربران حذف/ریست‌شده):")} {faNum(Math.round(permissions.consumedGB * 100) / 100)} {uiText("گیگ — به پول شما برنمی‌گردد")}
                  </div>
                )}
                {(permissions.forfeitedGB || 0) > 0 && <div className="text-[11px] text-muted-foreground">{uiText("حجم غیرقابل‌برگشت:")} {faNum(Math.round(permissions.forfeitedGB! * 100) / 100)} {uiText("گیگ — جدا از مصرف واقعی")}</div>}
              </div>
            ) : (
              <div className="rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                {uiText("پول ترافیک شما نامحدود است — هر سهمیه‌ای بخواهید بدهید.")}
              </div>
            )}
            <details className="min-w-0 rounded-lg border px-3 py-2">
              <summary className="cursor-pointer text-sm font-medium"><T text="بسته‌های آماده"/></summary>
              <SavedPlanPicker disabled={busy} draft={{ trafficGB: parseNumberInput(trafficGB),
                days: expiryMode === 'first-use' ? parseNumberInput(firstUseDays) : expiryCalendarDays,
                expiryMode, ipLimit: parseNumberInput(ipLimit) || 0, refs: selectedInbounds,
              }} onApply={plan => {
                setTrafficGB(String(plan.trafficGB));
                setExpiryMode(plan.expiryMode);
                setFirstUseDays(String(plan.days));
                setIpLimit(permissions.allowIpLimit ? String(plan.ipLimit) : '0');
                setSelectedInbounds(plan.refs);
                const date = new Date();
                date.setDate(date.getDate() + plan.days);
                setExpiryDate(plan.expiryMode === 'from-now' ? localDateValue(date) : '');
              }} />
            </details>
            <div className="space-y-2">
              <Label>{uiText("تعداد — بیشتر از ۱ یعنی ساخت گروهی (تا ۵۰)")}</Label>
              <NumberInput
                value={count}
                onValueChange={(v) => setCount(v)}
              />
              {parseNumberInput(count) > 1 && (
                <p className="text-xs text-muted-foreground" dir="ltr">
                  {name || "shop"}01 … {name || "shop"}{faNum(count)} {uiText("— شماره خودکار اضافه می‌شود")}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label>{parseNumberInput(count) > 1 ? uiText("پیشوند نام کاربرها (حروف انگلیسی)") : uiText("نام کاربر (حروف انگلیسی، عدد، - و _)")}</Label>
              <div className="flex min-w-0 gap-2">
                <Input dir="ltr" className="latin-input min-w-0 flex-1" aria-label={uiText("نام کاربر جدید")}
                  value={name} onChange={(e) => setName(e.target.value)} placeholder="Ali-Shop" />
                <Button type="button" variant="outline" size="icon" className="shrink-0" disabled={busy}
                  title={uiText("ساخت نام تصادفی شش‌رقمی")} aria-label={uiText("ساخت نام تصادفی شش‌رقمی")}
                  onClick={() => setName(randomCustomerName(name))}><Dices aria-hidden className="size-5" /></Button>
              </div>
              <p className="text-xs text-muted-foreground">{uiText("حروف بزرگ و کوچک انگلیسی، عدد، خط تیره و آندرلاین مجاز است")}</p>
            </div>
            <div className="grid grid-cols-2 gap-x-3 gap-y-2 min-w-0">
              <div className="min-w-0 space-y-2">
                <Label>{uiText("حجم (گیگ)")} {poolLimited ? uiText("— الزامی") : uiText("— ۰ = نامحدود")}</Label>
                <NumberInput
                  placeholder={uiText("مثلاً ۳۰")}
                  value={trafficGB}
                  onValueChange={setTrafficGB}
                />
              </div>
              {permissions.allowIpLimit && (
                <div className="space-y-2">
                  <Label>{uiText("دستگاه (۰ = نامحدود)")}</Label>
                  <NumberInput value={ipLimit} onValueChange={setIpLimit} />
                </div>
              )}
              <div aria-label={uiText("انتخاب سریع حجم")} className="col-span-2 flex min-w-0 gap-1.5 overflow-x-auto pb-1 overscroll-x-contain" tabIndex={0} role="group">
                {[5, 10, 15, 20, 30, 40, 50, 100]
                  .filter((g) => !poolLimited || permissions.usageBilling || g <= permissions.remainingGB)
                  .map((g) => (
                    <Button key={g} type="button" className="shrink-0 h-9 px-3" aria-pressed={parseNumberInput(trafficGB) === g} size="sm" variant="outline" onClick={() => setTrafficGB(String(g))}>
                      {faNum(g)} {uiText("گیگ")}
                    </Button>
                  ))}
              </div>
              {poolLimited && !permissions.usageBilling && (
                <p className="col-span-2 text-xs text-muted-foreground">{uiText("قابل تخصیص:")} {faNum(permissions.remainingGB)} {uiText("گیگ")}</p>
              )}
            </div>
            <div className="space-y-2">
              <Label><T text="شروع اعتبار"/></Label>
              <select aria-label={uiText("شروع اعتبار کاربر")} className="h-10 w-full rounded-lg border bg-background px-3 text-sm" value={expiryMode} onChange={e => setExpiryMode(e.target.value as 'from-now' | 'first-use')}><option value="from-now"><T text="از زمان ساخت / تاریخ ثابت"/></option><option value="first-use"><T text="از اولین اتصال"/></option></select>
              {expiryMode === 'first-use' ? <label className="block text-sm"><T text="تعداد روز از اولین اتصال"/><Input aria-label={uiText("روز اعتبار از اولین اتصال")} type="number" min={1} max={36500} value={firstUseDays} onChange={e => setFirstUseDays(e.target.value)} /></label> : <Input dir="ltr" className="latin-input" type="date" value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} /> }
              <p className="text-xs text-muted-foreground">{expiryMode === 'first-use' ? uiText('تا اولین اتصال، روزهای اعتبار کم نمی‌شود.') : uiText('تاریخ خالی = نامحدود')}</p>
              <div className="flex flex-wrap gap-1.5">
                {[
                  { d: 30, l: uiText("۱ ماه") },
                  { d: 60, l: uiText("۲ ماه") },
                  { d: 90, l: uiText("۳ ماه") },
                  { d: 180, l: uiText("۶ ماه") },
                ].map((p) => (
                  <Button
                    key={p.d}
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => expiryMode === 'first-use' ? setFirstUseDays(String(p.d)) : setExpiryDate(new Date(Date.now() + p.d * 86400000).toISOString().slice(0, 10))}
                  >
                    {p.l}
                  </Button>
                ))}
              </div>
            </div>
            <div className="space-y-2">
              <Label>{uiText("اینباندها (لوکیشن‌ها)")} {permissions.multiLocation ? uiText("— چندگانه") : ""}</Label>
              {!inboundsLoaded && <div role="status" className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"><span>{uiText("در حال بررسی لوکیشن‌ها… انتخاب‌ها محفوظ است.")}</span><Button type="button" size="sm" variant="outline" onClick={() => void refreshInbounds()}>{uiText("بازخوانی")}</Button></div>}
              {waitingSelection && inboundsLoaded && <p role="status" className="text-xs text-amber-700 dark:text-amber-300">{uiText("این انتخاب در حال همگام‌سازی است. کمی صبر کنید یا لوکیشن دیگری انتخاب کنید.")}</p>}
              {missingSelection && <div role="status" className="rounded-lg border border-amber-500/30 p-2 text-xs space-y-2"><p>{uiText("بعضی لوکیشن‌های انتخابی دیگر در دسترس نیستند. انتخاب شما بدون تأیید تغییر نمی‌کند.")}</p><Button type="button" size="sm" variant="outline" onClick={() => setSelectedInbounds(previous => previous.filter(r => selectableKeys.has(refKey(r))))}>{uiText("حذف گزینه‌های ناموجود از انتخاب")}</Button></div>}
              {inbounds.length === 0 ? (
                inboundsLoaded && <p className="text-sm text-muted-foreground">{uiText("فعلاً لوکیشن آنلاین و قابل استفاده‌ای در دسترس نیست؛ فهرست خودکار به‌روز می‌شود.")}</p>
              ) : (
                <div className="space-y-3 max-h-52 overflow-y-auto rounded-xl border border-border p-2.5">
                  {groupByPanel(inbounds).map((g) => (
                    <div key={g.panelId}>
                      <div className="text-[11px] font-bold text-[var(--brand-deep)] mb-1.5">{g.panelName === 'سرویس' ? uiText('سرویس') : g.panelName}</div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {g.items.map((i) => {
                          const selected = selectedInbounds.some((x) => refKey(x) === refKey({ panelId: g.panelId, inboundId: i.inboundId }));
                          return (
                            <button
                              key={`${g.panelId}-${i.inboundId}`}
                              type="button"
                              disabled={!inboundsLoaded || i.unavailable && !selected}
                              aria-pressed={selected}
                              onClick={() => toggleInboundSelection(g.panelId, i.inboundId)}
                              className={`rounded-lg border p-2 text-right transition-colors disabled:opacity-40 ${
                                selected
                                  ? "border-[var(--brand)]/50 bg-[var(--brand-soft)]"
                                  : "border-border hover:bg-muted/60"
                              }`}
                            >
                              <div className="text-sm truncate" dir="ltr">{i.remark || i.tag}</div>
                              <div className="text-xs text-muted-foreground" dir="ltr">{i.protocol} : {i.port}</div>
                              {i.syncing && <div className="text-xs text-amber-500"><T text="در حال همگام‌سازی"/></div>}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}><T text="انصراف"/></Button>
            <Button onClick={createUser} disabled={busy || permissions.usageBlocked || missingSelection || waitingSelection || !inboundsLoaded || !inbounds.length || !selectedInbounds.length || (poolLimited && !(parseNumberInput(trafficGB) > 0))} className="brand-gradient text-white hover:opacity-90 font-bold">
              {busy && <Spinner className="h-4 w-4" />} {parseNumberInput(count) > 1 ? uiText("ساخت {0} کاربر", faNum(parseNumberInput(count))) : uiText("ساخت کاربر")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* نتیجه ساخت گروهی */}
      <Dialog open={!!bulkResult} onOpenChange={(o) => !o && setBulkResult(null)}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{uiText("نتیجه ساخت گروهی")}</DialogTitle>
            <DialogDescription>
              {bulkResult &&
                uiText("{0} کاربر ساخته شد{1}", faNum(bulkResult.created.length), bulkResult.failed.length ? uiText(" — {0} ناموفق", faNum(bulkResult.failed.length)) : "")}
            </DialogDescription>
          </DialogHeader>
          {bulkResult && (
            <div className="space-y-3 py-1">
              <div className="flex justify-end">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const all = bulkResult.created.map((c) => c.subLink).filter(Boolean).join("\n");
                    if (all) copyText(all, uiText("همه لینک‌های ساب"));
                  }}
                >
                  <Copy className="h-4 w-4" /> {uiText("کپی همه لینک‌های ساب")}
                </Button>
              </div>
              <div className="rounded-xl border border-border max-h-72 overflow-y-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead><T text="کاربر"/></TableHead>
                      <TableHead className="text-left"><T text="لینک ساب"/></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {bulkResult.created.map((c) => (
                      <TableRow key={c.email}>
                        <TableCell className="text-xs" dir="ltr">{c.email}</TableCell>
                        <TableCell className="text-left">
                          <Button
                            size="icon"
                            variant="ghost"
                            title={uiText("کپی لینک ساب")}
                            onClick={() => c.subLink && copyText(c.subLink, uiText("لینک ساب"))}
                          >
                            <Copy className="h-4 w-4" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                    {bulkResult.failed.map((f) => (
                      <TableRow key={f.name}>
                        <TableCell className="text-xs text-red-400" dir="ltr">{f.name}</TableCell>
                        <TableCell className="text-xs text-red-400 text-left" dir={displayDirection()}>{uiText(f.error)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setBulkResult(null)}><T text="بستن"/></Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* دیالوگ IPهای کاربر */}
      <Dialog open={!!ipsUser} onOpenChange={(o) => !o && setIpsUser(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{uiText("IPهای کاربر:")} {ipsUser?.name || ipsUser?.email}</DialogTitle>
            <DialogDescription dir="ltr">{ipsUser?.email}</DialogDescription>
          </DialogHeader>
          <div className="py-2">
            {ipsList === null ? (
              <div className="flex items-center justify-center gap-2 py-8 text-muted-foreground">
                <RefreshCw className="h-5 w-5 animate-spin" /> {uiText("در حال دریافت...")}
              </div>
            ) : ipsList.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-6">
                {uiText("هنوز IPای برای این کاربر ثبت نشده — وقتی دستگاهی متصل شود اینجا نمایش داده می‌شود.")}
              </p>
            ) : (
              <div className="space-y-1.5">
                <p className="text-xs text-muted-foreground">{faNum(ipsList.length)} {uiText("IP ثبت‌شده:")}</p>
                {ipsList.map((ip) => (
                  <div key={ip} className="flex items-center justify-between rounded-lg border border-border px-3 py-1.5">
                    <span className="text-sm font-medium" dir="ltr">{ip}</span>
                    <Button size="icon" variant="ghost" onClick={() => copyText(ip, "IP")}>
                      <Copy className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIpsUser(null)}><T text="بستن"/></Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* دیالوگ ویرایش */}
      {renewing && <RenewalDialog email={renewing.email} quota={renewing.trafficGB ?? renewing.totalGB ?? 0} onClose={() => setRenewing(null)} onPreferenceSaved={enabled => onRenewalPreferenceSaved(renewing.email, enabled)} onRenewed={() => { reload(); void tools.reload(); }} />}
      <Dialog open={!!editing && !!editForm} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{uiText("ویرایش کاربر:")} {editing?.name || editing?.email}</DialogTitle>
            <DialogDescription dir="ltr">{editing?.email}</DialogDescription>
          </DialogHeader>
          {editing && (
            <details className="min-w-0 rounded-xl border px-3 py-2" open={editRenewalOpen}
              onToggle={event => setEditRenewalOpen(event.currentTarget.open)}>
              <summary className="cursor-pointer text-sm font-medium">{uiText("بستهٔ جدید و سهمیهٔ دورهٔ قبلی")}</summary>
              {editRenewalOpen && <EditRenewal key={editing.email} email={editing.email} quota={editing.trafficGB ?? editing.totalGB ?? 0} onRenewed={() => {
                setEditing(current => current?.email === editing.email ? null : current);
                reload();
                void tools.reload();
              }} />}
            </details>
          )}
          {editForm && (
            <div className="grid gap-4 py-2">
              {editing && tools.data.get(editing.email)?.pendingUpdate && <p role="status" className="rounded-lg border border-amber-500/30 p-3 text-xs text-amber-700 dark:text-amber-300">{uiText("ویرایش قبلی هنوز کامل نشده است. سهمیهٔ همان ویرایش در فرم قرار گرفته است؛ برای پیگیری دوباره ذخیره کنید. مصرف کاربر ریست نمی‌شود.")}</p>}
              <div className="space-y-2">
                <Label><T text="نام/یادداشت"/></Label>
                <Input value={editForm.name} onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>{uiText("سهمیه ترافیک (گیگ)")} {poolLimited ? uiText("— الزامی") : uiText("— ۰ = نامحدود")}</Label>
                  <NumberInput
                    aria-label={uiText("سهمیهٔ کاربر در ویرایش")}
                    value={editForm.trafficGB}
                    onValueChange={(v) => setEditForm({ ...editForm, trafficGB: v })}
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {[10, 20, 30, 40, 50, 100].map((g) => (
                      <Button key={g} type="button" size="sm" variant="outline" onClick={() => setEditForm({ ...editForm, trafficGB: String(g) })}>
                        {faNum(g)} {uiText("گیگ")}
                      </Button>
                    ))}
                  </div>
                  {poolLimited && !permissions.usageBilling && (
                    <p className="text-xs text-muted-foreground">
                      {uiText("سهمیه فعلی این کاربر:")} {faNum(editing?.trafficGB || 0)} {uiText("گیگ — حداکثر سهمیه با احتساب حجم فعلی:")} {faNum(Math.max(0, permissions.remainingGB + (editing?.trafficGB || 0)))} {uiText("گیگ")}
                    </p>
                  )}
                </div>
                {permissions.allowIpLimit && (
                  <div className="space-y-2">
                    <Label>{uiText("تعداد دستگاه (خالی = بدون تغییر)")}</Label>
                    <NumberInput
                      value={editForm.ipLimit}
                      onValueChange={(v) => setEditForm({ ...editForm, ipLimit: v })}
                    />
                    <p className="text-xs text-muted-foreground">{uiText("فقط برای تغییر پر کنید؛ ۰ یعنی بدون محدودیت")}</p>
                  </div>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="edit-expiry-date"><T text="تاریخ انقضا"/></Label>
                <Input id="edit-expiry-date" dir="ltr" className="latin-input" type="date" value={editForm.expiryDate} onChange={(e) => setEditForm({ ...editForm, expiryDate: e.target.value, extraDays: "" })} />
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { d: 30, l: uiText("۱ ماه") },
                    { d: 60, l: uiText("۲ ماه") },
                    { d: 90, l: uiText("۳ ماه") },
                  ].map((p) => (
                    <Button key={p.d} type="button" size="sm" variant="outline" onClick={() => setEditForm({ ...editForm, expiryDate: new Date(Date.now() + p.d * 86400000).toISOString().slice(0, 10), extraDays: "" })}>
                      {p.l}
                    </Button>
                  ))}
                </div>
                {!!editing?.expiryTime && <div className="space-y-2 rounded-lg border p-3">
                  <Label htmlFor="edit-extra-days"><T text="روز اضافه به همین اشتراک"/></Label>
                  <NumberInput id="edit-extra-days" value={editForm.extraDays} onValueChange={v => setEditForm({
                    ...editForm, extraDays: v,
                    expiryDate: originalExpiryDate,
                  })} placeholder={uiText("مثلاً ۵")} allowDecimal aria-invalid={invalidExtraDays} aria-describedby="edit-extra-days-help" />
                  <p id="edit-extra-days-help" className="text-xs leading-5 text-muted-foreground">
                    {invalidExtraDays ? uiText("تعداد روز باید عدد صحیح بین ۱ تا ۳۶۵۰۰ باشد.") : editing.expiryTime > 0
                      ? uiText("به تاریخ انقضای فعلی اضافه می‌شود. سهمیه و مصرف این دوره حفظ می‌شود.")
                      : uiText("به مدت اعتبار از اولین اتصال اضافه می‌شود.")}
                  </p>
                </div>}
              </div>
              <div className="flex items-center justify-between gap-4 rounded-xl border border-border p-3">
                <Label><T text="فعال بودن کاربر"/></Label>
                <Switch checked={editForm.enable} onCheckedChange={(v) => setEditForm({ ...editForm, enable: v })} />
              </div>
              <div className="space-y-2">
                <Label>{uiText("لوکیشن‌ها")} {permissions.multiLocation ? uiText("(چندگانه — حتی بین پنل‌ها)") : uiText("(تکی)")}</Label>
                <div className="space-y-2.5 max-h-44 overflow-y-auto rounded-xl border border-border p-2.5">
                  {groupByPanel(inbounds).map((g) => (
                    <div key={g.panelId}>
                      <div className="text-[11px] font-bold text-[var(--brand-deep)] mb-1">{g.panelName === 'سرویس' ? uiText('سرویس') : g.panelName}</div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {g.items.map((i) => {
                          const selected = editForm.inbounds.some((x) => refKey(x) === refKey({ panelId: g.panelId, inboundId: i.inboundId }));
                          return (
                            <button
                              key={`${g.panelId}-${i.inboundId}`}
                              type="button"
                              disabled={i.unavailable}
                              onClick={() => {
                                const k = refKey({ panelId: g.panelId, inboundId: i.inboundId });
                                if (!permissions.multiLocation) {
                                  setEditForm({ ...editForm, inbounds: [{ panelId: g.panelId, inboundId: i.inboundId }] });
                                  return;
                                }
                                setEditForm({
                                  ...editForm,
                                  inbounds: editForm.inbounds.some((x) => refKey(x) === k)
                                    ? editForm.inbounds.filter((x) => refKey(x) !== k)
                                    : [...editForm.inbounds, { panelId: g.panelId, inboundId: i.inboundId }],
                                });
                              }}
                              className={`rounded-lg border p-2 text-right transition-colors disabled:opacity-40 ${
                                selected
                                  ? "border-[var(--brand)]/50 bg-[var(--brand-soft)]"
                                  : "border-border hover:bg-muted/60"
                              }`}
                            >
                              <div className="text-sm truncate" dir="ltr">{i.remark || i.tag}</div>
                              <div className="text-xs text-muted-foreground" dir="ltr">{i.protocol} : {i.port}</div>
                              {i.syncing && <div className="text-xs text-amber-500"><T text="در حال همگام‌سازی"/></div>}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}><T text="انصراف"/></Button>
            <Button onClick={saveEdit} disabled={busy || invalidExtraDays} className="brand-gradient text-white hover:opacity-90 font-bold">
              {busy && <Spinner className="h-4 w-4" />} {uiText("ذخیره")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* لینک‌های کاربر (ساب + لینک‌های V2Ray) */}
      <Dialog
        open={!!linksUser}
        onOpenChange={(o) => {
          if (!o) {
            setLinksUser(null);
            setLinkData(null);
            setQrLink(null);
          }
        }}
      >
        <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{uiText("لینک‌های کاربر:")} {linksUser?.name || linksUser?.email}</DialogTitle>
            <DialogDescription dir="ltr" className="break-all">{linksUser?.email}</DialogDescription>
          </DialogHeader>
          {linksLoading ? (
            <div className="flex justify-center py-10 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" />
            </div>
          ) : linkData ? (
            <div className="space-y-4">
              {/* لینک سابسکریپشن */}
              {linkData.subLink ? (
                <div className="space-y-2">
                  <div className="text-sm font-bold flex items-center gap-1.5">
                    <Link2 className="h-4 w-4 text-[var(--brand)]" /> {uiText("لینک اصلی سابسکریپشن")}
                  </div>
                  <code dir="ltr" className="block bg-muted rounded-lg px-2.5 py-2 font-mono text-[10px] break-all border border-border">
                    {linkData.subLink}
                  </code>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" onClick={() => copyText(linkData.subLink!, uiText("لینک ساب"))}>
                      <Copy className="h-3.5 w-3.5" /> {uiText("کپی")}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setQrLink(qrLink === linkData.subLink ? null : linkData.subLink!)}>
                      <QrCode className="h-3.5 w-3.5" /> QR
                    </Button>
                    {v2boxLink && (
                      <Button size="sm" variant="outline" asChild>
                        <a href={v2boxLink}>{uiText("افزودن با نام در V2Box")}</a>
                      </Button>
                    )}
                    {linkData.subId && (
                      <Button size="sm" variant="outline" title={uiText("صفحه اختصاصی کاربر — آمار و QR و دانلود اپ")} onClick={() => window.open(`/s/${linkData.subId}`, "_blank")}>
                        <UserCircle className="h-3.5 w-3.5" /> {uiText("صفحه آمار کاربر")}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      className="tone-warn"
                      title={uiText("لینک قبلی باطل و لینک جدید ساخته می‌شود — برای وقتی لینک لو رفته")}
                      disabled={regenLoading}
                      onClick={regenSub}
                    >
                      {regenLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} {uiText("لینک جدید")}
                    </Button>
                  </div>
                  <p className="text-[11px] text-muted-foreground leading-5">
                    {uiText("برای ارسال گزینهٔ «افزودن با نام در V2Box» به مشتری، صفحهٔ آمار کاربر را بفرستید.")}
                  </p>
                  {qrLink === linkData.subLink && (
                    <div className="flex justify-center p-3 bg-card rounded-xl border border-border">
                      <QRCode value={linkData.subLink} size={192} />
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-xs tone-warn rounded-lg border border-border px-3 py-2">
                  {uiText("لینک ساب در دسترس نیست — از لینک‌های اتصال مستقیم زیر استفاده کنید.")}
                </p>
              )}

              {/* لینک‌های اتصال مستقیم */}
              <div className="space-y-2">
                <div className="text-sm font-bold flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5">
                    <Globe className="h-4 w-4 text-[var(--brand-orange)]" /> {uiText("لینک‌های اتصال (V2Ray)")}
                  </span>
                  {linkData.links.length > 0 && (
                    <Button size="sm" variant="outline" onClick={() => copyText(linkData.links.map((l) => l.uri).join("\n"), uiText("همه لینک‌ها"))}>
                      <Copy className="h-3.5 w-3.5" /> {uiText("کپی همه")}
                    </Button>
                  )}
                </div>
                {linkData.links.length === 0 ? (
                  <p className="text-xs text-muted-foreground rounded-lg border border-border p-3">
                    {uiText("لینکی برای این کاربر یافت نشد — اگر تازه ساخته شده چند لحظه بعد دوباره باز کنید.")}
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {linkData.links.map((l, i) => (
                      <div key={i} className="rounded-xl border border-border p-2.5 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <Badge variant="secondary" className="text-[10px]" dir="ltr">{l.protocol}</Badge>
                            <span className="text-xs font-semibold truncate" dir="ltr">{l.remark}</span>
                          </div>
                          <div className="flex gap-1 shrink-0">
                            <Button size="icon" variant="ghost" className="h-7 w-7" title={uiText("کپی لینک")} onClick={() => copyText(l.uri, uiText("لینک اتصال"))}>
                              <Copy className="h-3.5 w-3.5" />
                            </Button>
                            <Button size="icon" variant="ghost" className="h-7 w-7" title="QR" onClick={() => setQrLink(qrLink === l.uri ? null : l.uri)}>
                              <QrCode className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </div>
                        <code dir="ltr" className="block bg-muted rounded-md px-2 py-1.5 font-mono text-[9px] break-all border border-border max-h-20 overflow-y-auto">
                          {l.uri}
                        </code>
                        {qrLink === l.uri && (
                          <div className="flex justify-center p-2 bg-card rounded-lg border border-border">
                            <QRCode value={l.uri} size={180} />
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground text-center py-6">{uiText("اطلاعاتی برای نمایش نیست")}</p>
          )}
        </DialogContent>
      </Dialog>

      {/* حذف */}
      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{uiText("حذف کاربر")} {deleting?.name || deleting?.email}؟</AlertDialogTitle>
            <AlertDialogDescription>
              {uiText("کاربر از همه لوکیشن‌های سامانه حذف می‌شود و دسترسی او قطع خواهد شد. این عمل قابل بازگشت نیست.")}
              {' '}{uiText("فقط حجم مصرف‌نشدهٔ حساب با بیش از ۷ روز اعتبار باقی‌مانده، پس از تأیید حذف کامل برمی‌گردد. حسابِ هفتهٔ آخر یا منقضی‌شده برگشت حجم ندارد.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel><T text="انصراف"/></AlertDialogCancel>
            <AlertDialogAction onClick={confirmDelete} className="bg-red-600 hover:bg-red-500 text-white"><T text="حذف کن"/></AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ---------- سرعت لحظه‌ای شبکه ----------
type ServerStatus = {
  ok: boolean;
  up: number; // بایت/ثانیه
  down: number;
  cpu: number;
  memUsed: number;
  memTotal: number;
  tcpCount: number;
  xrayRunning: boolean;
};

function formatSpeed(bps: number): string {
  if (bps >= 1048576) return `${faNum(Math.round((bps / 1048576) * 10) / 10)} MB/s`;
  if (bps >= 1024) return `${faNum(Math.round(bps / 1024))} KB/s`;
  return `${faNum(bps)} B/s`;
}

function LiveSpeedCard() {
  useDisplayLanguage();
  const [status, setStatus] = useState<ServerStatus | null>(null);
  const [err, setErr] = useState("");
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    async function poll() {
      const r = await api<ServerStatus>("/api/reseller/server-status");
      if (!alive) return;
      if (r.ok && r.data) {
        setStatus(r.data);
        setErr("");
      } else {
        setErr(r.error || uiText("عدم دسترسی به سرور"));
      }
    }
    void poll();
    const t = setInterval(poll, 3000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [tick]);

  return (
    <Card className="bg-card card-soft">
      <CardContent className="p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <span className="h-10 w-10 rounded-xl bg-[var(--brand-soft)] flex items-center justify-center text-[var(--brand-deep)]">
            <Activity className="h-5 w-5" />
          </span>
          <div>
            <div className="text-sm font-bold flex items-center gap-1.5">
              {uiText("سرعت لحظه‌ای شبکه")}
              <span className="inline-block h-2 w-2 rounded-full bg-green-500 animate-pulse" title={uiText("به‌روزرسانی هر ۳ ثانیه")} />
            </div>
            <div className="text-xs text-muted-foreground">{uiText("مجموع ترافیک زنده سرور — به‌روزرسانی خودکار")}</div>
          </div>
        </div>
        {err ? (
          <span className="text-xs tone-danger">{uiText(err)}</span>
        ) : !status ? (
          <Spinner className="text-muted-foreground" />
        ) : (
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm" dir="ltr">
            <div className="flex items-center gap-1.5">
              <span className="text-emerald-500 font-bold">↑</span>
              <span className="font-extrabold">{formatSpeed(status.up)}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-[var(--brand-orange)] font-bold">↓</span>
              <span className="font-extrabold">{formatSpeed(status.down)}</span>
            </div>
            <div className="text-xs text-muted-foreground">
              CPU: {faNum(Math.round(status.cpu))}{uiText("٪ · TCP:")} {faNum(status.tcpCount)} ·{" "}
              {status.xrayRunning ? <span className="text-emerald-500">{uiText("Xray فعال")}</span> : <span className="text-red-500">{uiText("Xray متوقف!")}</span>}
            </div>
            <Button size="icon" variant="ghost" className="h-7 w-7" title={uiText("به‌روزرسانی")} onClick={() => setTick((t) => t + 1)}>
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ---------- تنظیمات حساب نماینده (رمز + 2FA + تلگرام) ----------
function AccountSettingsTab({ username }: { username: string }) {
  useDisplayLanguage();
  // ---- رمز ----
  const [curPass, setCurPass] = useState("");
  const [newPass, setNewPass] = useState("");
  const [newPass2, setNewPass2] = useState("");
  const [passBusy, setPassBusy] = useState(false);

  // ---- 2FA ----
  const [totpEnabled, setTotpEnabled] = useState<boolean | null>(null);
  const [otpauth, setOtpauth] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [totpBusy, setTotpBusy] = useState(false);
  const [disablePass, setDisablePass] = useState("");
  const [showDisable, setShowDisable] = useState(false);

  // ---- تلگرام ----
  const [tgChatId, setTgChatId] = useState("");
  const [tgToken, setTgToken] = useState("");
  const [tgHasToken, setTgHasToken] = useState(false);
  const [tgEnabled, setTgEnabled] = useState(false);
  const [tgBusy, setTgBusy] = useState(false);

  const load2fa = useCallback(async () => {
    const r = await api<{ totpEnabled: boolean }>("/api/reseller/2fa");
    if (r.ok && r.data) setTotpEnabled(r.data.totpEnabled);
  }, []);

  const loadTg = useCallback(async () => {
    const r = await api<{ telegram: { enabled: boolean; chatId: string; hasToken: boolean } }>("/api/reseller/telegram");
    if (r.ok && r.data) {
      setTgEnabled(r.data.telegram.enabled);
      setTgChatId(r.data.telegram.chatId);
      setTgHasToken(r.data.telegram.hasToken);
    }
  }, []);

  // ---- ربات میرزا پنل ----
  const [mirzaChatId, setMirzaChatId] = useState("");
  const [mirzaToken, setMirzaToken] = useState("");
  const [mirzaHasToken, setMirzaHasToken] = useState(false);
  const [mirzaEnabled, setMirzaEnabled] = useState(false);
  const [mirzaSavedEnabled, setMirzaSavedEnabled] = useState(false);
  const [mirzaBusy, setMirzaBusy] = useState(false);
  const [bridgeUrl, setBridgeUrl] = useState("");
  const [bridgeSubBase, setBridgeSubBase] = useState('');
  const [bridgeApiToken, setBridgeApiToken] = useState('');
  const [bridgeHasApiToken, setBridgeHasApiToken] = useState(false);
  const [bridgeKeyBusy, setBridgeKeyBusy] = useState(false);
  const [bridgeKeyAction, setBridgeKeyAction] = useState<'rotate' | 'revoke' | null>(null);
  const [bridgeTestBusy, setBridgeTestBusy] = useState(false);
  const [bridgeTestResult, setBridgeTestResult] = useState<{ ok: boolean; msg: string; steps?: { label: string; state: "ready" | "action" | "unknown"; detail: string }[] } | null>(null);
  const [bridgeTestList, setBridgeTestList] = useState<{ id: number; tag: string; protocol: string; port: number }[]>([]);

  // آدرس پل 3x-ui برای اتصال ربات — پس از اولین رندر (دسترسی به location)
  useEffect(() => {
    setBridgeUrl(`${window.location.origin}/api/bridge/${encodeURIComponent(username)}`);
    setBridgeSubBase(`${window.location.origin}/api/s`);
  }, [username]);

  function copyBridgeUrl() {
    navigator.clipboard.writeText(bridgeUrl).then(
      () => toast({ title: uiText("کپی شد"), description: uiText("آدرس پنل برای ربات کپی شد") }),
      () => toast({ title: uiText("خطا"), description: uiText("کپی ناموفق بود"), variant: "destructive" })
    );
  }

  async function copyBridgeValue(value: string) {
    try { await navigator.clipboard.writeText(value);toast({ title: uiText('کپی شد') }); }
    catch { toast({ title: uiText('کپی ناموفق بود'), variant: 'destructive' }); }
  }

  async function changeBridgeKey(action: 'rotate' | 'revoke') {
    setBridgeKeyBusy(true);
    const result = await api<{ token?: string }>('/api/reseller/mirza/api-token', { method: action === 'rotate' ? 'POST' : 'DELETE', body: action === 'rotate' ? '{}' : undefined });
    setBridgeKeyBusy(false);setBridgeKeyAction(null);
    if (!result.ok) { toast({ title: uiText('خطا'), description: result.error, variant: 'destructive' });return; }
    setBridgeApiToken(result.data?.token || '');setBridgeHasApiToken(action === 'rotate');
    toast({ title: action === 'rotate' ? uiText('توکن API ساخته شد') : uiText('توکن API لغو شد'), description: action === 'rotate' ? uiText('همین حالا آن را کپی و در تنظیمات اتصال پنلِ میرزا وارد کنید.') : undefined });
  }

  async function testBridge() {
    setBridgeTestBusy(true);
    setBridgeTestResult(null);
    setBridgeTestList([]);
    const r = await api<{ ok: boolean; msg: string; inbounds: number; steps?: NonNullable<typeof bridgeTestResult>["steps"]; list?: { id: number; tag: string; protocol: string; port: number }[] }>(
      "/api/reseller/mirza/bridge-test",
      { method: "POST" }
    );
    setBridgeTestBusy(false);
    if (r.ok && r.data) {
      setBridgeTestResult({ ok: r.data.ok, msg: r.data.msg, steps: r.data.steps });
      setBridgeTestList(r.data.list || []);
      if (r.data.ok) toast({ title: uiText("پیش‌نیازها آماده‌اند"), description: r.data.msg });
      else toast({ title: uiText("آماده نیست"), description: r.data.msg, variant: "destructive" });
    } else {
      toast({ title: uiText("خطا"), description: r.error, variant: "destructive" });
    }
  }

  const loadMirza = useCallback(async () => {
    const r = await api<{ mirza: { enabled: boolean; chatId: string; hasToken: boolean } }>("/api/reseller/mirza");
    if (r.ok && r.data) {
      setMirzaEnabled(r.data.mirza.enabled);
      setMirzaSavedEnabled(r.data.mirza.enabled);
      setMirzaChatId(r.data.mirza.chatId);
      setMirzaHasToken(r.data.mirza.hasToken);
      if (!r.data.mirza.enabled) setBridgeApiToken('');
    }
    const key = await api<{ hasToken: boolean }>('/api/reseller/mirza/api-token');
    if (key.ok && key.data) setBridgeHasApiToken(key.data.hasToken);
  }, []);

  useEffect(() => {
    void load2fa();
    void loadTg();
    void loadMirza();
  }, [load2fa, loadTg, loadMirza]);

  async function changePassword() {
    if (!curPass || !newPass) {
      toast({ title: uiText("خطا"), description: uiText("رمز فعلی و رمز جدید الزامی است"), variant: "destructive" });
      return;
    }
    if (newPass !== newPass2) {
      toast({ title: uiText("خطا"), description: uiText("تکرار رمز جدید مطابقت ندارد"), variant: "destructive" });
      return;
    }
    setPassBusy(true);
    const r = await api("/api/reseller/account", { method: "POST", body: JSON.stringify({ currentPassword: curPass, newPassword: newPass }) });
    setPassBusy(false);
    if (r.ok) {
      toast({ title: uiText("موفق"), description: uiText("رمز عبور تغییر کرد") });
      setCurPass("");
      setNewPass("");
      setNewPass2("");
    } else {
      toast({ title: uiText("خطا"), description: r.error, variant: "destructive" });
    }
  }

  async function setup2fa() {
    setTotpBusy(true);
    const r = await api<{ otpauth: string }>("/api/reseller/2fa", { method: "POST", body: JSON.stringify({ action: "setup" }) });
    setTotpBusy(false);
    if (r.ok && r.data) {
      setOtpauth(r.data.otpauth);
      setTotpCode("");
    } else {
      toast({ title: uiText("خطا"), description: r.error, variant: "destructive" });
    }
  }

  async function enable2fa() {
    if (totpCode.replace(/\D/g, "").length !== 6) {
      toast({ title: uiText("خطا"), description: uiText("کد ۶ رقمی را از اپ Authenticator وارد کنید"), variant: "destructive" });
      return;
    }
    setTotpBusy(true);
    const r = await api("/api/reseller/2fa", { method: "POST", body: JSON.stringify({ action: "enable", code: totpCode }) });
    setTotpBusy(false);
    if (r.ok) {
      toast({ title: uiText("موفق"), description: uiText("ورود دومرحله‌ای فعال شد — از دفعه بعد کد لازم است") });
      setOtpauth("");
      setTotpCode("");
      setTotpEnabled(true);
    } else {
      toast({ title: uiText("خطا"), description: r.error, variant: "destructive" });
    }
  }

  async function disable2fa() {
    if (!disablePass) {
      toast({ title: uiText("خطا"), description: uiText("رمز عبور برای خاموش‌سازی الزامی است"), variant: "destructive" });
      return;
    }
    setTotpBusy(true);
    const r = await api("/api/reseller/2fa", { method: "DELETE", body: JSON.stringify({ password: disablePass }) });
    setTotpBusy(false);
    if (r.ok) {
      toast({ title: uiText("موفق"), description: uiText("ورود دومرحله‌ای خاموش شد") });
      setTotpEnabled(false);
      setShowDisable(false);
      setDisablePass("");
    } else {
      toast({ title: uiText("خطا"), description: r.error, variant: "destructive" });
    }
  }

  async function saveTg() {
    setTgBusy(true);
    const r = await api("/api/reseller/telegram", { method: "PUT", body: JSON.stringify({ botToken: tgToken, chatId: tgChatId, enabled: tgEnabled }) });
    setTgBusy(false);
    if (r.ok) {
      toast({ title: uiText("موفق"), description: uiText("تنظیمات تلگرام ذخیره شد") });
      setTgToken("");
      void loadTg();
    } else {
      toast({ title: uiText("خطا"), description: r.error, variant: "destructive" });
    }
  }

  async function testTg() {
    setTgBusy(true);
    const r = await api<{ ok: boolean; msg: string }>("/api/reseller/telegram", { method: "POST" });
    setTgBusy(false);
    if (r.ok) {
      toast({ title: uiText("ارسال شد"), description: uiText("پیام تست به تلگرام شما ارسال شد") });
    } else {
      toast({ title: uiText("خطا"), description: r.error, variant: "destructive" });
    }
  }

  async function saveMirza() {
    setMirzaBusy(true);
    const r = await api("/api/reseller/mirza", { method: "PUT", body: JSON.stringify({ botToken: mirzaToken, chatId: mirzaChatId, enabled: mirzaEnabled }) });
    setMirzaBusy(false);
    if (r.ok) {
      toast({ title: uiText("موفق"), description: uiText("تنظیمات ربات میرزا ذخیره شد") });
      setMirzaToken("");
      void loadMirza();
    } else {
      toast({ title: uiText("خطا"), description: r.error, variant: "destructive" });
    }
  }

  async function testMirza() {
    setMirzaBusy(true);
    const r = await api<{ ok: boolean; msg: string }>("/api/reseller/mirza", { method: "POST" });
    setMirzaBusy(false);
    if (r.ok) {
      toast({ title: uiText("ارسال شد"), description: uiText("پیام تست به ربات میرزا شما ارسال شد") });
    } else {
      toast({ title: uiText("خطا"), description: r.error, variant: "destructive" });
    }
  }

  return (
    <div className="space-y-4 max-w-3xl">
      <div>
        <h2 className="text-lg font-extrabold flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-[var(--brand)]" />
          {uiText("تنظیمات حساب")}
        </h2>
        <p className="text-sm text-muted-foreground mt-1">
          {uiText("رمز عبور، ورود دومرحله‌ای و اعلان‌های تلگرام — حساب:")} <b dir="ltr">{username}</b>
        </p>
      </div>

      {/* تغییر رمز */}
      <Card className="bg-card card-soft">
        <CardContent className="p-5 space-y-4">
          <h3 className="font-bold text-sm flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[var(--brand-orange)]" />
            {uiText("تغییر رمز عبور")}
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <Label>{uiText("رمز فعلی")}</Label>
              <Input dir="ltr" className="latin-input" type="password" value={curPass} onChange={(e) => setCurPass(e.target.value)} autoComplete="current-password" />
            </div>
            <div className="space-y-1.5">
              <Label>{uiText("رمز جدید (حداقل ۶ کاراکتر)")}</Label>
              <Input dir="ltr" className="latin-input" type="password" value={newPass} onChange={(e) => setNewPass(e.target.value)} autoComplete="new-password" />
            </div>
            <div className="space-y-1.5">
              <Label>{uiText("تکرار رمز جدید")}</Label>
              <Input dir="ltr" className="latin-input" type="password" value={newPass2} onChange={(e) => setNewPass2(e.target.value)} autoComplete="new-password" />
            </div>
          </div>
          <Button onClick={changePassword} disabled={passBusy} className="brand-gradient text-white hover:opacity-90 font-bold">
            {passBusy && <Spinner className="h-4 w-4" />} {uiText("تغییر رمز عبور")}
          </Button>
        </CardContent>
      </Card>

      {/* ورود دومرحله‌ای */}
      <Card className="bg-card card-soft">
        <CardContent className="p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-bold text-sm flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[var(--brand)]" />
              {uiText("ورود دومرحله‌ای (Google Authenticator)")}
            </h3>
            {totpEnabled !== null && (
              <Badge variant="outline" className={totpEnabled ? "tone-ok" : "tone-muted"}>
                {totpEnabled ? uiText("فعال") : uiText("غیرفعال")}
              </Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground leading-5">
            {uiText("با فعال‌سازی این گزینه، بعد از وارد کردن رمز، یک کد ۶ رقمی از اپ Authenticator هم لازم می‌شود — حتی اگر رمز لو برود کسی وارد حساب شما نمی‌شود.")}
          </p>

          {totpEnabled ? (
            <div className="space-y-3">
              {!showDisable ? (
                <Button variant="outline" onClick={() => setShowDisable(true)} className="hover:border-red-300 hover:text-red-500">
                  {uiText("خاموش‌سازی ورود دومرحله‌ای")}
                </Button>
              ) : (
                <div className="flex flex-wrap items-end gap-2">
                  <div className="space-y-1.5">
                    <Label>{uiText("رمز عبور برای تأیید")}</Label>
                    <Input dir="ltr" className="latin-input" type="password" value={disablePass} onChange={(e) => setDisablePass(e.target.value)} />
                  </div>
                  <Button variant="outline" onClick={() => { setShowDisable(false); setDisablePass(""); }}><T text="انصراف"/></Button>
                  <Button onClick={disable2fa} disabled={totpBusy} className="bg-red-600 hover:bg-red-500 text-white">
                    {totpBusy && <Spinner className="h-4 w-4" />} {uiText("خاموش کن")}
                  </Button>
                </div>
              )}
            </div>
          ) : otpauth ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-start gap-4">
                <div className="p-2.5 bg-white rounded-xl border border-border shrink-0">
                  <QRCode value={otpauth} size={160} />
                </div>
                <div className="text-xs space-y-1.5 text-muted-foreground leading-5">
                  <p><b className="text-foreground">۱.</b> {uiText("اپ Google Authenticator / Authy را باز کنید")}</p>
                  <p><b className="text-foreground">۲.</b> {uiText("QR بالا را اسکن کنید (یا + و «Enter a setup key»)")}</p>
                  <p><b className="text-foreground">۳.</b> {uiText("کد ۶ رقمی فعلی را وارد و تأیید کنید")}</p>
                  <code dir="ltr" className="block bg-muted rounded-md px-2 py-1 font-mono text-[9px] break-all max-w-64 overflow-hidden">{otpauth}</code>
                </div>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <div className="space-y-1.5">
                  <Label><T text="کد ۶ رقمی"/></Label>
                  <Input dir="ltr" className="latin-input w-32" inputMode="numeric" maxLength={6} value={totpCode} onChange={(e) => setTotpCode(e.target.value)} placeholder="۱۲۳۴۵۶" />
                </div>
                <Button onClick={enable2fa} disabled={totpBusy} className="brand-gradient text-white hover:opacity-90 font-bold">
                  {totpBusy && <Spinner className="h-4 w-4" />} {uiText("تأیید و فعال‌سازی")}
                </Button>
                <Button variant="outline" onClick={() => setOtpauth("")}><T text="انصراف"/></Button>
              </div>
            </div>
          ) : (
            <Button onClick={setup2fa} disabled={totpBusy} className="brand-gradient text-white hover:opacity-90 font-bold">
              {totpBusy && <Spinner className="h-4 w-4" />} {uiText("فعال‌سازی ورود دومرحله‌ای")}
            </Button>
          )}
        </CardContent>
      </Card>

      {/* تلگرام */}
      <Card className="bg-card card-soft">
        <CardContent className="p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-bold text-sm flex items-center gap-2">
              <Send className="h-4 w-4 text-[var(--brand-orange)]" />
              {uiText("اعلان‌های تلگرام")}
            </h3>
            <Switch checked={tgEnabled} onCheckedChange={setTgEnabled} />
          </div>
          <p className="text-xs text-muted-foreground leading-5">
            {uiText("خبرساز شوید: ساخت کاربر، مصرف ۸۰٪ به بالا و انقضای نزدیک — همه به تلگرام شما پیام می‌دهند. بات خودتان را از")} <b dir="ltr">@BotFather</b> {uiText("بسازید، توکن را اینجا بگذارید و شناسه چت را از")} <b dir="ltr">@userinfobot</b> {uiText("بگیرید. (قبل از استفاده یک پیام به بات خودتان بدهید)")}
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>{uiText("توکن بات")} {tgHasToken && <span className="text-[10px] tone-ok">{uiText("(ذخیره شده — برای تغییر پر کنید)")}</span>}</Label>
              <Input dir="ltr" className="latin-input" type="password" value={tgToken} onChange={(e) => setTgToken(e.target.value)} placeholder={tgHasToken ? "••••••••••••" : "123456789:AAE..."} />
            </div>
            <div className="space-y-1.5">
              <Label>{uiText("شناسه چت (Chat ID)")}</Label>
              <Input dir="ltr" className="latin-input" value={tgChatId} onChange={(e) => setTgChatId(e.target.value)} placeholder={uiText("123456789 یا @channel")} />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={saveTg} disabled={tgBusy} className="brand-gradient text-white hover:opacity-90 font-bold">
              {tgBusy && <Spinner className="h-4 w-4" />} {uiText("ذخیره تنظیمات")}
            </Button>
            <Button variant="outline" onClick={testTg} disabled={tgBusy}>
              <SendIcon2 className="h-4 w-4" /> {uiText("ارسال پیام تست")}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* ربات میرزا پنل */}
      <Card className="bg-card card-soft">
        <CardContent className="p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-bold text-sm flex items-center gap-2">
              <Bot className="h-4 w-4 text-[var(--brand-orange)]" />
              {uiText("اتصال فروش به میرزا")}
              {mirzaEnabled && (
                <Badge variant="outline" className="tone-ok">{mirzaSavedEnabled ? uiText('فعال') : uiText('ذخیره نشده')}</Badge>
              )}
            </h3>
            <Switch checked={mirzaEnabled} onCheckedChange={setMirzaEnabled} />
          </div>
          <p className="text-xs text-muted-foreground leading-5">
            {uiText("میرزا با")} <b>{uiText("توکن API همین نمایندگی")}</b> {uiText("به فروش و تمدید کاربران شما دسترسی می‌گیرد؛ فقط روی لوکیشن‌های مجاز و تا سقف پول ترافیک شما. ابتدا سوییچ را روشن و ذخیره کنید، سپس توکن اتصال را بسازید. اعلان‌های تلگرام در بخش جداگانه اختیاری‌اند.")}
          </p>
          <details data-testid="mirza-inline-guide" className="rounded-xl border border-[var(--brand)]/40 bg-[var(--brand-soft)] p-3.5">
            <summary className="cursor-pointer text-xs font-bold leading-6 text-[var(--brand-deep)]">{uiText("📖 آموزش تصویری و قدم‌به‌قدم اتصال میرزا")}</summary>
            <div className="mt-4"><MirzaSetupGuide /></div>
            <a href="/guide/mirza-bot" target="_blank" rel="noreferrer" className="mt-4 inline-block text-xs font-bold text-[var(--brand-deep)] underline underline-offset-4">{uiText("باز کردن آموزش در صفحهٔ جدا")}</a>
          </details>

          {mirzaEnabled && (
            <div className="rounded-xl border border-[var(--brand)]/40 bg-[var(--brand-soft)] p-3.5 space-y-2.5">
              <div className="text-xs font-bold text-[var(--brand-deep)]">{uiText("تنظیمات اتصال ربات به این پنل (فروش)")}</div>
              <p className="text-[11px] text-muted-foreground leading-5">
                {uiText("در میرزا نوع پنل «ثنایی / 3x-ui» را انتخاب کنید و این آدرس و توکن API را وارد کنید:")}
              </p>
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2">
                  <div className="min-w-0">
                    <div className="text-[10px] text-muted-foreground">{uiText("آدرس پنل (Panel URL)")}</div>
                    <div className="text-xs font-mono truncate" dir="ltr">{bridgeUrl}</div>
                  </div>
                  <Button size="icon" variant="ghost" title={uiText("کپی")} onClick={copyBridgeUrl}>
                    <Copy className="h-3.5 w-3.5" />
                  </Button>
                </div>
                <p className="text-[11px] leading-5 text-muted-foreground">{uiText("با توکن API فروش، آدرس اصلی پنل نیز برای اتصال معتبر است. آدرس بالا برای نسخه‌های قدیمی‌تر میرزا هم کار می‌کند.")}</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div className="rounded-lg border border-border bg-card px-3 py-2">
                    <div className="text-[10px] text-muted-foreground"><T text="نام کاربری"/></div>
                    <div className="text-xs font-mono" dir="ltr">{username}</div>
                  </div>
                  <div className="rounded-lg border border-border bg-card px-3 py-2">
                    <div className="text-[10px] text-muted-foreground">{uiText("نوع اتصال در میرزا")}</div>
                    <div className="text-xs" dir="ltr">3x-ui / x-ui_single</div>
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-card p-3 space-y-2">
                  <Label htmlFor="bridge-api-token">{uiText("توکن API اتصال فروش")}</Label>
                  <div className="flex items-center gap-2">
                    <Input id="bridge-api-token" aria-label={uiText("توکن API اتصال فروش")} dir="ltr" type="password" readOnly autoComplete="off" value={bridgeApiToken} placeholder={bridgeHasApiToken ? uiText('توکن ساخته شده؛ برای جایگزینی، تعویض کنید') : uiText('ابتدا توکن API را بسازید')} />
                    <Button type="button" size="icon" variant="outline" title={uiText("کپی توکن API فروش")} aria-label={uiText("کپی توکن API فروش")} disabled={!bridgeApiToken} onClick={() => void copyBridgeValue(bridgeApiToken)}><Copy className="h-4 w-4" /></Button>
                  </div>
                  <p className="text-[11px] text-muted-foreground leading-5">{uiText("این توکن را در فیلد «توکن پنل» میرزا وارد کنید. فقط هنگام ساخت قابل کپی است؛ لغو، تعویض یا تغییر تنظیمات ورود، کلید قبلی را از کار می‌اندازد.")}</p>
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" size="sm" disabled={bridgeKeyBusy || !mirzaSavedEnabled} onClick={() => bridgeHasApiToken ? setBridgeKeyAction('rotate') : void changeBridgeKey('rotate')}>
                      {bridgeKeyBusy && <Spinner className="h-4 w-4" />}{bridgeHasApiToken ? uiText('تعویض توکن API') : uiText('ساخت توکن API')}
                    </Button>
                    {bridgeHasApiToken && <Button type="button" size="sm" variant="outline" disabled={bridgeKeyBusy} onClick={() => setBridgeKeyAction('revoke')}>{uiText("لغو توکن API")}</Button>}
                  </div>
                  {!mirzaSavedEnabled && <p className="text-[11px] text-muted-foreground">{uiText("ابتدا سوییچ اتصال را روشن و تنظیمات را ذخیره کنید.")}</p>}
                </div>
                <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2">
                  <div className="min-w-0"><div className="text-[10px] text-muted-foreground">{uiText("لینک ساب در میرزا (linksubx)")}</div><div className="text-xs font-mono break-all" dir="ltr">{bridgeSubBase}</div></div>
                  <Button type="button" size="icon" variant="ghost" title={uiText("کپی آدرس ساب میرزا")} aria-label={uiText("کپی آدرس ساب میرزا")} onClick={() => void copyBridgeValue(bridgeSubBase)}><Copy className="h-3.5 w-3.5" /></Button>
                </div>
              </div>
              <ol className="text-[11px] text-muted-foreground leading-5 list-decimal ps-4 space-y-0.5">
                <li>{uiText("سوییچ بالا روشن باشد و تنظیمات ذخیره شده باشد")}</li>
                <li>{uiText("در میرزا، پنل ثنایی با نوع")} <b dir="ltr">x-ui_single</b> {uiText("اضافه کنید")}</li>
                <li>{uiText("آدرس بالا و توکن API فروش را وارد کنید؛ اگر نام کاربری هم خواست، نام همین نمایندگی را بگذارید")}</li>
                <li>{uiText("در میرزا «تنظیم پروتکل و اینباند» را بزنید و نام کاربری داخلی یک کاربر نمونهٔ خودتان را ارسال کنید تا لوکیشن‌هایش انتخاب شوند")}</li>
                <li>{uiText("در «دامنه لینک ساب» میرزا، لینک کامل ساب همان کاربر نمونه را بفرستید؛ میرزا پایهٔ ساب را خودش ذخیره می‌کند")}</li>
                <li>{uiText("حجم بستهٔ پولی را به گیگابایت و حجم اکانت تست را به مگابایت وارد کنید")}</li>
                <li>{uiText("ربات را ذخیره کنید — از این به بعد فروش‌ها از همین پنل انجام می‌شود")}</li>
              </ol>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="outline" onClick={testBridge} disabled={bridgeTestBusy}>
                  {bridgeTestBusy ? <Spinner className="h-4 w-4" /> : <Plug className="h-4 w-4" />} {uiText("بررسی اتصال و لوکیشن‌ها")}
                </Button>
                {bridgeTestResult && (
                  <span className={`text-[11px] font-medium ${bridgeTestResult.ok ? "tone-ok" : "tone-danger"}`} dir="auto">
                    {uiText(bridgeTestResult.msg)}
                  </span>
                )}
              </div>
              {bridgeTestResult?.steps && <ul className="space-y-2" aria-label={uiText("نتیجه بررسی اتصال فروش")}>
                {bridgeTestResult.steps.map(step => <li key={step.label} className="rounded-lg border border-border p-2 text-[11px] [overflow-wrap:anywhere]">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="font-bold">{uiText(step.label)}</span>
                    <Badge variant="outline" className={step.state === "ready" ? "tone-ok" : step.state === "action" ? "tone-warn" : "text-muted-foreground"}>{step.state === "ready" ? uiText("تأیید شد") : step.state === "action" ? uiText("نیاز به اقدام") : uiText("بررسی در ربات")}</Badge>
                  </div>
                  <p className="mt-1 text-muted-foreground">{mirzaStepDetail(step.detail)}</p>
                </li>)}
              </ul>}
              {bridgeTestList.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[10px] text-muted-foreground">{uiText("لوکیشن‌های آنلاین و مجاز فروش — در میرزا ۰٫۸٫۱ انتخاب با نام کاربری نمونه انجام می‌شود؛ مراحل ۶ و ۷ آموزش را ببینید:")}</div>
                  <div className="flex flex-wrap gap-1.5">
                    {bridgeTestList.map((i) => (
                      <Badge key={i.id} variant="outline" className="text-[10px] gap-1" dir="ltr">
                        {i.tag} · port {i.port} — id {i.id}
                      </Badge>
                    ))}
                  </div>
                </div>
              )}
              <p className="text-[11px] text-muted-foreground leading-5">
                {uiText("ربات از اینباندهای مجاز شما کاربر می‌سازد، سهمیه هر فروش از پول ترافیک شما کسر می‌شود و مصرف کاربران حتی بعد از حذف یا ریست، به‌عنوان مصرف قطعی ثبت می‌ماند.")}
              </p>
            </div>
          )}

          <Dialog open={bridgeKeyAction !== null} onOpenChange={open => { if (!open) setBridgeKeyAction(null); }}>
            <DialogContent className="max-w-sm"><DialogHeader><DialogTitle>{bridgeKeyAction === 'rotate' ? uiText('تعویض توکن اتصال فروش') : uiText('لغو توکن اتصال فروش')}</DialogTitle><DialogDescription>{uiText("توکن فعلی بلافاصله از کار می‌افتد. برای ادامهٔ فروش، توکن جدید را در اتصال میرزا جایگزین کنید.")}</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" onClick={() => setBridgeKeyAction(null)}><T text="انصراف"/></Button><Button disabled={bridgeKeyBusy} onClick={() => bridgeKeyAction && void changeBridgeKey(bridgeKeyAction)}>{uiText("تأیید")} {bridgeKeyAction === 'rotate' ? uiText('تعویض') : uiText('لغو')}</Button></DialogFooter></DialogContent>
          </Dialog>
          <div className="text-xs font-bold">{uiText("اعلان‌های تلگرام (اختیاری)")}</div>
          <p className="text-[11px] text-muted-foreground leading-5">{uiText("برای دریافت هشدار ماندهٔ ۱۰٪ و ۵٪ اعتبار در تلگرام، توکن بات خودتان و شناسهٔ چت را اینجا وارد کنید. اتصال فروش با توکن API بخش بالا کار می‌کند.")}</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="mirza-notification-token">{uiText("توکن تلگرام اعلان‌ها (اختیاری)")} {mirzaHasToken && <span className="text-[10px] tone-ok">{uiText("(ذخیره شده — برای تغییر پر کنید)")}</span>}</Label>
              <Input id="mirza-notification-token" dir="ltr" className="latin-input" type="password" value={mirzaToken} onChange={(e) => setMirzaToken(e.target.value)} placeholder={mirzaHasToken ? "••••••••••••" : "123456789:AAE..."} autoComplete="off" />
            </div>
            <div className="space-y-1.5">
              <Label>{uiText("شناسه چت (Chat ID)")}</Label>
              <Input dir="ltr" className="latin-input" value={mirzaChatId} onChange={(e) => setMirzaChatId(e.target.value)} placeholder={uiText("123456789 یا @channel")} />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={saveMirza} disabled={mirzaBusy} className="brand-gradient text-white hover:opacity-90 font-bold">
              {mirzaBusy && <Spinner className="h-4 w-4" />} {uiText("ذخیره و اتصال ربات")}
            </Button>
            <Button variant="outline" onClick={testMirza} disabled={mirzaBusy}>
              <SendIcon2 className="h-4 w-4" /> {uiText("ارسال پیام تست")}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
