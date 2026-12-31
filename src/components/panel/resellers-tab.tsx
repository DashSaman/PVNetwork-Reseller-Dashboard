"use client";

import { translate as uiText, useLanguage as useDisplayLanguage } from "@/components/panel/language";

import { T } from "./language";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Checkbox } from "@/components/ui/checkbox";
import { ScrollArea } from "@/components/ui/scroll-area";
import { OpenVPNSettings } from "./openvpn";
import { ResellerHandoverDialog } from "./reseller-handover-dialog";
import { DEACTIVATE_ACCOUNTS_LABEL, ResellerAccountDeactivationDialog } from "./reseller-account-deactivation-dialog";
import { toast } from "@/hooks/use-toast";
import { api, StatusBadge, Spinner, gbLabel, faNum, PasswordInput, NumberInput, parseNumberInput } from "./shared";
import type { InboundInfo, ResellerInfo, InboundRefForm } from "./types";
import { BulkExtensionDialog } from "./bulk-extension-dialog";
import { UserCog, Plus, Pencil, Trash2, Loader2, Globe, BadgeCheck, Server, ShieldOff } from "lucide-react";
import type { AdminTrafficLedger } from "@/lib/admin-traffic-ledger";
import { TrafficQuotaChart } from "./traffic-quota-chart";

import type { Location } from '@/lib/openvpn-client';

function hasNode(nodes: Location[], node: Location) {
  return nodes.some(n => n.id === node.id && n.name === node.name);
}

type FormState = {
  openvpnNodes: Location[];
  username: string;
  password: string;
  name: string;
  active: boolean;
  usageBilling: boolean;
  multiLocation: boolean;
  trafficPoolGB: string; // رشته‌ای برای تایپ روان در موبایل — هنگام ذخیره به عدد تبدیل می‌شود
  allowIpLimit: boolean;
  allowWhitelabel: boolean;
  inbounds: InboundRefForm[];
};

const emptyForm: FormState = {
  username: "",
  password: "",
  name: "",
  active: true,
  usageBilling: true,
  multiLocation: false,
  trafficPoolGB: "2048",
  allowIpLimit: true,
  allowWhitelabel: true,
  inbounds: [],
  openvpnNodes: [],
};

/** گروه‌بندی اینباندها بر اساس پنل */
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

export function ResellersTab({ inbounds, panelConnected }: { inbounds: InboundInfo[]; panelConnected: boolean | null }) {
  useDisplayLanguage();
  const [openvpnNodes, setOpenvpnNodes] = useState<Location[]>([]);
  const [resellers, setResellers] = useState<ResellerInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<ResellerInfo | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [changingStatus, setChangingStatus] = useState<string | null>(null);
  const [disabling2fa, setDisabling2fa] = useState(false);
  const [deleting, setDeleting] = useState<ResellerInfo | null>(null);
  const [extending, setExtending] = useState<ResellerInfo | null>(null);
  const [deactivatingAccounts, setDeactivatingAccounts] = useState<ResellerInfo | null>(null);
  const [trafficLedger, setTrafficLedger] = useState<AdminTrafficLedger | null>(null);
  const [trafficPending, setTrafficPending] = useState(true);

  const loadTraffic = useCallback(async () => {
    const result = await api<{ trafficLedger: AdminTrafficLedger; pending: boolean }>("/api/admin/panel-summary");
    if (result.ok && result.data) {
      setTrafficLedger(result.data.trafficLedger);
      setTrafficPending(result.data.pending);
    } else {
      setTrafficLedger(null);
      setTrafficPending(false);
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    const r = await api<{ resellers: ResellerInfo[]; openvpnNodes?: Location[] }>("/api/admin/resellers");
    setLoading(false);
    if (r.ok && r.data) { setResellers(r.data.resellers); setOpenvpnNodes(r.data.openvpnNodes ?? []); void loadTraffic(); }
    else toast({ title: uiText("خطا"), description: r.error, variant: "destructive" });
  }, [loadTraffic]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const timer = setInterval(() => { void loadTraffic(); }, trafficPending ? 3000 : 15000);
    return () => clearInterval(timer);
  }, [loadTraffic, trafficPending]);

  function openCreate() {
    setEditing(null);
    setForm({ ...emptyForm, inbounds: [] });
    setDialogOpen(true);
  }

  function openEdit(r: ResellerInfo) {
    setEditing(r);
    setForm({
      username: r.username,
      openvpnNodes: r.openvpnNodes ?? [],
      password: "",
      name: r.name || "",
      active: r.active,
      usageBilling: !!r.usageBilling,
      multiLocation: r.multiLocation,
      trafficPoolGB: String(r.trafficPoolGB),
      allowIpLimit: r.allowIpLimit,
      allowWhitelabel: r.allowWhitelabel,
      inbounds: r.inbounds.map((i) => ({ panelId: i.panelId, inboundId: i.inboundId })),
    });
    setDialogOpen(true);
  }

  function toggleInbound(panelId: string, inboundId: number) {
    setForm((f) => {
      const key = refKey({ panelId, inboundId });
      const exists = f.inbounds.some((x) => refKey(x) === key);
      return {
        ...f,
        inbounds: exists ? f.inbounds.filter((x) => refKey(x) !== key) : [...f.inbounds, { panelId, inboundId }],
      };
    });
  }

  async function save() {
    if (!editing) {
      if (!/^[a-zA-Z0-9_-]{3,32}$/.test(form.username)) {
        toast({ title: uiText("خطا"), description: uiText("نام کاربری: ۳ تا ۳۲ کاراکتر — حروف انگلیسی (بزرگ/کوچک)، عدد، خط تیره و آندرلاین"), variant: "destructive" });
        return;
      }
      if (form.password.length < 4) {
        toast({ title: uiText("خطا"), description: uiText("رمز عبور حداقل ۴ کاراکتر باشد"), variant: "destructive" });
        return;
      }
    }
    if (!form.inbounds.length && !form.openvpnNodes.length && (!editing || editing.inbounds.length)) {
      toast({ title: uiText("خطا"), description: uiText("حداقل یک اینباند یا نود OpenVPN انتخاب کنید."), variant: "destructive" });
      return;
    }
    const { openvpnNodes: selected, inbounds: refs, ...fields } = form;
    const expected = editing?.openvpnNodes ?? [];
    const removing = expected.some(n => !hasNode(selected, n));
    if (removing && !window.confirm(uiText("دسترسی حذف و اشتراک‌های مربوط متوقف شوند؟"))) return;
    const trafficPoolGB = Math.max(0, Math.floor(parseNumberInput(form.trafficPoolGB)));
    const values = { ...fields, trafficPoolGB, usageBilling: trafficPoolGB > 0 && form.usageBilling };
    // Only send changes. Editing OV alone must not trigger X-UI reconciliation
    // or overwrite unrelated changes made since this dialog opened.
    const payload: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(values)) {
      if (!editing || (key === "password" ? !!value : (editing[key as keyof ResellerInfo] ?? "") !== value)) {
        payload[key] = value;
      }
    }
    if (!editing || editing.inbounds.length !== refs.length || refs.some(ref => !editing.inbounds.some(i => refKey(i) === refKey(ref)))) {
      payload.inbounds = refs;
    }
    if (removing || expected.length !== selected.length) payload.openvpn = { expected, selected };
    setSaving(true);
    const r = editing
      ? await api(`/api/admin/resellers/${editing.id}`, { method: "PUT", body: JSON.stringify(payload) })
      : await api("/api/admin/resellers", { method: "POST", body: JSON.stringify(payload) });
    setSaving(false);
    if (r.ok) {
      toast({ title: uiText("موفق"), description: editing ? uiText("نماینده ویرایش شد") : uiText("نماینده ایجاد شد") });
      setDialogOpen(false);
      void load();
    } else {
      toast({ title: uiText("خطا"), description: r.error, variant: "destructive" });
    }
  }

  async function disableReseller2fa() {
    if (!editing) return;
    setDisabling2fa(true);
    const r = await api(`/api/admin/resellers/${editing.id}`, {
      method: "PUT",
      body: JSON.stringify({ name: form.name, disable2fa: true }),
    });
    setDisabling2fa(false);
    if (r.ok) {
      toast({ title: uiText("موفق"), description: uiText("ورود دومرحله‌ای این نماینده خاموش شد") });
    } else {
      toast({ title: uiText("خطا"), description: r.error, variant: "destructive" });
    }
  }

  async function toggleActive(r: ResellerInfo) {
    setChangingStatus(r.id);
    const active = !r.active;
    const res = await api(`/api/admin/resellers/${r.id}`, { method: "PUT", body: JSON.stringify({ active }) });
    if (res.ok) {
      setResellers((rows) => rows.map((row) => row.id === r.id ? { ...row, active } : row));
      toast({ title: active ? uiText("نماینده فعال شد") : uiText("نماینده غیرفعال شد"), description: r.username });
    } else {
      toast({ title: uiText("تغییر وضعیت انجام نشد"), description: res.error, variant: "destructive" });
    }
    setChangingStatus(null);
  }

  const grouped = groupByPanel(inbounds);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-extrabold flex items-center gap-2">
            <UserCog className="h-5 w-5 text-[var(--brand)]" />
            {uiText("مدیریت نماینده‌ها")}
          </h2>
          <p className="text-sm text-muted-foreground mt-1">
            {uiText("سهمیه، دسترسی و وضعیت حساب نماینده‌ها را مدیریت کنید.")}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
        <OpenVPNSettings resellers={resellers} onChanged={() => void load()} />
        <Button onClick={openCreate} className="brand-gradient text-white hover:opacity-90 font-bold">
          <Plus className="h-4 w-4" /> {uiText("نماینده جدید")}
        </Button>
        </div>
      </div>

      <Card className="bg-card card-soft">
        <CardContent className="p-0">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" /> {uiText("در حال بارگذاری...")}
            </div>
          ) : resellers.length === 0 ? (
            <div className="text-center py-16 text-muted-foreground">
              {uiText("هنوز نماینده‌ای ساخته نشده است. با دکمه «نماینده جدید» اولین نماینده را بسازید.")}
            </div>
          ) : (
            <div className="pv-records">
              <Table className="pv-partners">
                <TableHeader>
                  <TableRow>
                    <TableHead><T text="کاربر"/></TableHead>
                    <TableHead><T text="وضعیت"/></TableHead>
                    <TableHead className="hidden md:table-cell">{uiText("اینباندهای مجاز")}</TableHead>
                    <TableHead className="hidden lg:table-cell">{uiText("پول ترافیک")}</TableHead>
                    <TableHead className="hidden xl:table-cell">{uiText("وایت‌لیبل")}</TableHead>
                    <TableHead><T text="کاربران"/></TableHead>
                    <TableHead className="text-left"><T text="عملیات"/></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {resellers.map((r) => {
                    const ovCount = openvpnNodes.filter(n => hasNode(r.openvpnNodes ?? [], n)).length;
                    const traffic = trafficLedger?.resellers.find((row) => row.id === r.id);
                    const remaining = r.usageBilling ? (r.usageStopped ? uiText("اعتبار تمام شده") : faNum(Math.max(0, r.trafficPoolGB - (r.meteredGB || 0))) + uiText(" GB مصرفی")) : r.trafficPoolGB <= 0 ? uiText("نامحدود") : traffic?.unsoldGB == null ? uiText("نامشخص") : `${faNum(traffic.unsoldGB)} GB`;
                    const sold = `${faNum(traffic?.soldGB ?? r.allocatedGB)} GB${traffic?.unlimitedUsers ? uiText(" + نامحدود") : ""}`;
                    const used = traffic?.actualUsedGB == null ? (trafficPending ? uiText("در حال دریافت") : uiText("نامشخص")) : `${faNum(traffic.actualUsedGB)} GB`;
                    const unused = traffic?.unlimitedUsers ? uiText("شامل نامحدود") : traffic?.soldButUnusedGB == null ? (trafficPending ? uiText("در حال دریافت") : uiText("نامشخص")) : `${faNum(traffic.soldButUnusedGB)} GB`;
                    return (
                      <TableRow key={r.id}>
                        <TableCell>
                          <div className="flex flex-wrap items-center gap-2 font-semibold"><bdi dir="ltr">{r.username}</bdi>
                            {ovCount > 0 && <Badge variant="outline" className="text-xs text-primary" dir="ltr">OpenVPN · {faNum(ovCount)}</Badge>}
                          </div>
                          {r.name && r.name !== r.username && <div className="text-xs text-muted-foreground">{r.name}</div>}
                          <div className="mt-2 flex flex-wrap gap-1.5 max-w-80" aria-label={uiText("آمار حجم {0}", r.username)}>
                            <Badge variant="outline" className="border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-[11px]" title={uiText("ماندهٔ قابل تخصیص پس از کسر سهمیه کاربران، مصرف تاریخی و رزرو عملیات")}>
                              {uiText("باقی‌مانده:")} <span dir="ltr" className="ms-1">{remaining}</span>
                            </Badge>
                            <Badge variant="outline" className="border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300 text-[11px]" title={uiText("سهمیهٔ واگذارشده به کاربران فعلی؛ مصرف بخشی از همین حجم است")}>
                              {uiText("فروخته‌شده:")} <span dir="ltr" className="ms-1">{sold}</span>
                            </Badge>
                            <Badge variant="outline" className="border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 text-[11px]" title={uiText("مصرف واقعی زندهٔ کاربران فعلی همین نماینده")}>
                              {uiText("استفاده‌شده:")} <span dir="ltr" className="ms-1">{used}</span>
                            </Badge>
                            <Badge variant="outline" className="border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300 text-[11px]" title={uiText("بخش مصرف‌نشدهٔ سهمیهٔ فروخته‌شده به کاربران فعلی")}>
                              {uiText("فروخته، مصرف‌نشده:")} <span dir="ltr" className="ms-1">{unused}</span>
                            </Badge>
                          </div>
                          {traffic && <details className="mt-2">
                            <summary className="cursor-pointer py-1 text-xs font-medium text-[var(--brand-deep)]">
                              {uiText("توزیع سهمیه")}
                            </summary>
                            <TrafficQuotaChart compact data={traffic} label={uiText("نمودار حجم {0}", r.username)} />
                          </details>}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <StatusBadge active={r.active} />
                            {r.multiLocation && (
                              <Badge variant="outline" className="border-[var(--brand)]/40 text-[var(--brand-deep)] text-xs">
                                {uiText("مولتی‌لوکیشن")}
                              </Badge>
                            )}
                          </div>
                          <Button
                            size="sm"
                            variant="outline"
                            className="mt-2"
                            aria-label={r.active ? uiText("غیرفعال کردن نماینده {0}", r.username) : uiText("فعال کردن نماینده {0}", r.username)}
                            disabled={changingStatus !== null}
                            onClick={() => void toggleActive(r)}
                          >
                            {changingStatus === r.id && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                            {r.active ? uiText("غیرفعال کردن") : uiText("فعال کردن")}
                          </Button>
                        </TableCell>
                        <TableCell className="hidden md:table-cell" data-caption={uiText("اینباندهای مجاز")}>
                          <div className="flex flex-wrap gap-1 max-w-64">
                            {r.inbounds.slice(0, 4).map((i) => (
                              <Badge key={`${i.panelId}-${i.inboundId}`} variant="secondary" className="text-xs" dir="ltr">
                                {i.inboundTag || `#${i.inboundId}`}
                              </Badge>
                            ))}
                            {r.inbounds.length > 4 && <Badge variant="secondary" className="text-xs">+{faNum(r.inbounds.length - 4)}</Badge>}
                          </div>
                        </TableCell>
                        <TableCell className="hidden lg:table-cell">
                          <div className="space-y-1.5 min-w-40">
                            {r.trafficPoolGB > 0 ? (
                              <>
                                <div className="text-xs font-bold" dir="ltr">
                                  {faNum(r.trafficPoolGB)} {uiText("GB کل")}
                                </div>
                                {/* Progress bar: allocated + consumed */}
                                <div className="h-2 w-full rounded-full bg-muted overflow-hidden flex" dir="ltr">
                                  <div
                                    className="h-full bg-[var(--brand)] transition-all"
                                    style={{ width: `${Math.max(0, Math.min(100, (r.allocatedGB / r.trafficPoolGB) * 100))}%` }}
                                  />
                                  <div
                                    className="h-full bg-amber-500 transition-all"
                                    style={{ width: `${Math.max(0, Math.min(100, (r.consumedGB / r.trafficPoolGB) * 100))}%` }}
                                  />
                                </div>
                                <div className="grid grid-cols-1 gap-0.5 text-[10px]">
                                  <div className="flex items-center gap-1.5">
                                    <span className="h-2 w-2 rounded-full bg-[var(--brand)] shrink-0"></span>
                                    <span className="text-muted-foreground">{uiText("تخصیص‌یافته:")}</span>
                                    <span className="font-semibold" dir="ltr">{faNum(r.allocatedGB)} GB</span>
                                  </div>
                                  {r.consumedGB > 0 && (
                                    <div className="flex items-center gap-1.5">
                                      <span className="h-2 w-2 rounded-full bg-amber-500 shrink-0"></span>
                                      <span className="text-muted-foreground">{uiText("مصرف قطعی:")}</span>
                                      <span className="font-semibold text-amber-600 dark:text-amber-400" dir="ltr">{faNum(Math.round(r.consumedGB * 100) / 100)} GB</span>
                                    </div>
                                  )}
                                  <div className="flex items-center gap-1.5">
                                    <span className="h-2 w-2 rounded-full bg-emerald-500 shrink-0"></span>
                                    <span className="text-muted-foreground">{uiText("باقیمانده:")}</span>
                                    <span className="font-bold text-emerald-600 dark:text-emerald-400" dir="ltr">
                                      {remaining}
                                    </span>
                                  </div>
                                </div>
                                <div className="text-[10px] text-muted-foreground">
                                  {faNum(r.usersCount)} {uiText("کاربر")}
                                </div>
                              </>
                            ) : (
                              <div className="space-y-1">
                                <div className="text-xs font-bold text-emerald-600 dark:text-emerald-400"><T text="نامحدود"/></div>
                                <div className="text-[10px] text-muted-foreground" dir="ltr">
                                  {uiText("تخصیص: ")}{faNum(r.allocatedGB)} GB{r.consumedGB > 0 ? uiText(" · مصرف: {0} GB", faNum(Math.round(r.consumedGB * 100) / 100)) : ""}
                                </div>
                                <div className="text-[10px] text-muted-foreground">
                                  {faNum(r.usersCount)} {uiText("کاربر")}
                                </div>
                              </div>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="hidden xl:table-cell">
                          {r.allowWhitelabel ? (
                            <div className="space-y-1">
                              {r.brandName && (
                                <div className="flex items-center gap-1 text-xs">
                                  <BadgeCheck className="h-3.5 w-3.5 text-[var(--brand)]" />
                                  <span className="font-medium">{r.brandName}</span>
                                </div>
                              )}
                              {r.customDomain ? (
                                <div className="flex items-center gap-1 text-xs" dir="ltr">
                                  <Globe className={`h-3.5 w-3.5 ${r.domainVerified ? "text-emerald-500" : "text-amber-500"}`} />
                                  {r.customDomain}
                                  {!r.domainVerified && <span className="text-amber-500">{uiText("(تأییدنشده)")}</span>}
                                </div>
                              ) : (
                                <div className="text-xs text-muted-foreground">{uiText("دامنه ثبت نشده")}</div>
                              )}
                            </div>
                          ) : (
                            <Badge variant="outline" className="text-xs text-muted-foreground">{uiText("مجوز ندارد")}</Badge>
                          )}
                        </TableCell>
                        <TableCell data-caption={uiText("کاربران")}>
                          <Badge variant="outline" className="bg-[var(--brand-soft)] text-[var(--brand-deep)] border-[var(--brand)]/30">
                            {faNum(r.usersCount)}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-left">
                          <div className="flex items-center gap-1 justify-start" dir="ltr">
                            <Button size="icon" variant="ghost" title={uiText("ویرایش")} disabled={changingStatus === r.id} onClick={() => openEdit(r)}>
                              <Pencil className="h-4 w-4" />
                            </Button>
                            <Button size="sm" variant="outline" onClick={() => setExtending(r)}>
                              {uiText("افزایش گروهی")}
                            </Button>
                            <Button size="icon" variant="ghost" title={uiText("حذف")} aria-label={uiText("حذف نماینده {0}", r.username)} onClick={() => setDeleting(r)}>
                              <Trash2 className="h-4 w-4 text-red-400" />
                            </Button>
                          </div>
                          <Button size="sm" variant="ghost" className="mt-1 h-auto whitespace-normal px-2 py-1 text-destructive"
                            onClick={() => setDeactivatingAccounts(r)}>
                            <ShieldOff className="h-4 w-4" /> {uiText(DEACTIVATE_ACCOUNTS_LABEL)}
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* دیالوگ ساخت/ویرایش */}
      {extending && <BulkExtensionDialog key={extending.id} reseller={extending} onClose={() => setExtending(null)} onUpdated={() => { void load(); }} />}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing ? uiText("ویرایش نماینده: {0}", editing.username) : uiText("ایجاد نماینده جدید")}</DialogTitle>
            <DialogDescription>
              {uiText("پول ترافیک و اینباندهای مجاز را تعیین کنید. نماینده آزاد است هر تعداد کاربر بسازد و سهمیه هر کاربر را خودش از پول تعیین کند.")}
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4 py-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>{uiText("نام کاربری")} {editing && uiText("(غیرقابل تغییر)")}</Label>
                <Input
                  dir="ltr"
                  className="latin-input"
                  value={form.username}
                  disabled={!!editing}
                  onChange={(e) => setForm({ ...form, username: e.target.value })}
                  placeholder="Reseller1"
                />
                <p className="text-xs text-muted-foreground">{uiText("حروف انگلیسی بزرگ/کوچک، عدد، خط تیره و آندرلاین مجاز است")}</p>
              </div>
              <div className="space-y-2">
                <Label>{editing ? uiText("رمز جدید (اختیاری)") : uiText("رمز عبور")}</Label>
                <PasswordInput
                  dir="ltr"
                  className="latin-input"
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                  placeholder={editing ? uiText("برای تغییر وارد کنید") : uiText("رمز عبور")}
                  autoComplete="new-password"
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label>{uiText("نام/عنوان نمایشی (اختیاری)")}</Label>
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder={uiText("مثلاً: فروشگاه تهران")} />
            </div>

            <div className="space-y-2 rounded-xl border p-3">
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor="usage-pool">{uiText("فروش بیشتر از اعتبار بر اساس مصرف واقعی")}</Label>
                <Switch id="usage-pool" checked={form.usageBilling} onCheckedChange={v => setForm({ ...form, usageBilling: v })} />
              </div>
              {form.usageBilling && parseNumberInput(form.trafficPoolGB) > 0 && <p className="text-xs leading-6 text-muted-foreground">
                {uiText("حجم فروخته‌شده سقف ندارد. مصرف قبلی و فعلی حساب می‌شود. با رسیدن مصرف به اعتبار، قطع همهٔ اشتراک‌های این نماینده آغاز می‌شود. گزارش لوکیشن‌ها تأخیر دارد و مصرف اضافه ممکن است. پس از شارژ و تأیید آمار، فقط اشتراک‌هایی که به دلیل اتمام اعتبار قطع شده‌اند و زمان و حجم دارند، خودکار وصل می‌شوند.")}
              </p>}
              {editing?.usageBilling && <p className="text-xs">{uiText("مصرف ثبت‌شده:")} {faNum(editing.meteredGB || 0)} {uiText("گیگ")} {editing.usageStopped && uiText(' · اعتبار تمام شده')}</p>}
              {parseNumberInput(form.trafficPoolGB) === 0 && <p className="text-xs">{uiText("اعتبار صفر یعنی نامحدود و بدون قطع بر اساس مصرف.")}</p>}
            </div>
            {/* پول ترافیک */}
            <div className="rounded-xl border border-[var(--brand)]/30 bg-[var(--brand-soft)] p-4 space-y-2">
              <Label className="text-sm font-bold">{uiText("پول ترافیک نماینده (گیگابایت)")}</Label>
              <div className="flex items-center gap-3">
                <NumberInput
                  className="max-w-40"
                  value={form.trafficPoolGB}
                  onValueChange={(v) => setForm({ ...form, trafficPoolGB: v })}
                />
                <div className="flex flex-wrap gap-1.5">
                  {[512, 1024, 2048, 4096].map((g) => (
                    <Button key={g} type="button" size="sm" variant="outline" onClick={() => setForm({ ...form, trafficPoolGB: String(g) })}>
                      {faNum(g)} {uiText("گیگ")}
                    </Button>
                  ))}
                  <Button type="button" size="sm" variant="outline" onClick={() => setForm({ ...form, trafficPoolGB: "0" })}>
                    {uiText("نامحدود")}
                  </Button>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                {editing && editing.trafficPoolGB > 0 && (
                  <>{uiText("تخصیص‌یافته فعلی به کاربران:")} {faNum(editing.allocatedGB)} {uiText("گیگ —")} </>
                )}
                {uiText("۰ = نامحدود. مثال: با ۲۰۴۸ گیگ، نماینده می‌تواند ۲۰ کاربر ۱۰۰ گیگی یا ۱۰۰ کاربر ۲۰ گیگی بسازد.")}
              </p>
            </div>

            <div className="rounded-xl border border-border bg-muted/40 p-4 space-y-3">
              <Label className="text-sm font-bold">{uiText("دسترسی‌ها")}</Label>
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-medium">{uiText("مولتی‌لوکیشن")}</div>
                  <div className="text-xs text-muted-foreground">{uiText("نماینده بتواند برای یک کاربر چند اینباند (لوکیشن) انتخاب کند")}</div>
                </div>
                <Switch aria-label={uiText("مولتی‌لوکیشن")} checked={form.multiLocation} onCheckedChange={(v) => setForm({ ...form, multiLocation: v })} />
              </div>
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-medium">{uiText("اجازه محدودیت دستگاه")}</div>
                  <div className="text-xs text-muted-foreground">{uiText("نماینده بتواند تعداد دستگاه هر کاربر را تعیین کند")}</div>
                </div>
                <Switch aria-label={uiText("اجازه محدودیت دستگاه")} checked={form.allowIpLimit} onCheckedChange={(v) => setForm({ ...form, allowIpLimit: v })} />
              </div>
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-medium">{uiText("وایت‌لیبل (برند و دامنه اختصاصی)")}</div>
                  <div className="text-xs text-muted-foreground">{uiText("نماینده بتواند نام برند و دامنه خودش را برای سابسکریپشن ثبت کند")}</div>
                </div>
                <Switch aria-label={uiText("وایت‌لیبل (برند و دامنه اختصاصی)")} checked={form.allowWhitelabel} onCheckedChange={(v) => setForm({ ...form, allowWhitelabel: v })} />
              </div>
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-medium">{uiText("حساب فعال")}</div>
                  <div className="text-xs text-muted-foreground">{uiText("نماینده غیرفعال نتواند وارد شود")}</div>
                </div>
                <Switch aria-label={uiText("حساب فعال")} checked={form.active} onCheckedChange={(v) => setForm({ ...form, active: v })} />
              </div>
            </div>

            <fieldset className="min-w-0 space-y-2 rounded-xl border p-3" disabled={saving}>
              <legend className="px-1 text-sm font-semibold">{uiText("نودهای مجاز OpenVPN")}</legend>
              {openvpnNodes.length ? <>
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <Badge variant="secondary" dir="ltr">OpenVPN · {faNum(openvpnNodes.filter(n => hasNode(form.openvpnNodes, n)).length)} / {faNum(openvpnNodes.length)}</Badge>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setForm(f => ({
                    ...f, openvpnNodes: openvpnNodes.every(n => hasNode(f.openvpnNodes, n)) ? [] : [...openvpnNodes],
                  }))}>{openvpnNodes.every(n => hasNode(form.openvpnNodes, n)) ? uiText("لغو انتخاب همه") : uiText("انتخاب همه")}</Button>
                </div>
                <div className="grid max-h-60 grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2">
                  {openvpnNodes.map(node => {
                    const checked = hasNode(form.openvpnNodes, node);
                    return <label key={node.id} className={`flex min-h-11 min-w-0 cursor-pointer items-center gap-2 rounded-lg border p-2 text-sm transition-colors ${checked ? "border-[var(--brand)]/50 bg-[var(--brand-soft)]" : "border-border hover:bg-muted/60"}`}>
                      <Checkbox aria-label={"OpenVPN · " + node.name} checked={checked}
                        onCheckedChange={on => setForm(f => {
                          const rest = f.openvpnNodes.filter(n => n.id !== node.id);
                          return { ...f, openvpnNodes: on === true ? [...rest, node] : rest };
                        })} />
                      <bdi className="min-w-0 break-words">{node.name}</bdi>
                    </label>;
                  })}
                </div>
                <p className="text-xs leading-6 text-muted-foreground">{uiText("فقط نودهای انتخاب‌شده مجازند. برداشتن دسترسی، اشتراک‌های آن نود را متوقف می‌کند.")}</p>
              </> : <p className="text-xs leading-6 text-muted-foreground">{uiText("از دکمهٔ OpenVPN بالای فهرست نماینده‌ها، اتصال را بررسی کنید.")}</p>}
              {form.openvpnNodes.filter(n => !hasNode(openvpnNodes, n)).map(n =>
                <div key={n.id} className="flex flex-wrap items-center justify-between gap-2 text-xs tone-warn">
                  <bdi className="break-all">{n.name}</bdi>{uiText("نود در دسترس نیست")}
                  <Button type="button" variant="outline" size="sm" onClick={() => setForm(f => ({
                    ...f, openvpnNodes: f.openvpnNodes.filter(g => g.id !== n.id),
                  }))}>{uiText("حذف")}</Button>
                </div>)}
            </fieldset>

            <div className="space-y-2">
              <Label>{uiText("اینباندهای مجاز")} {form.multiLocation ? uiText("(قابل انتخاب چندگانه)") : uiText("(فقط یک اینباند برای هر کاربر)")}</Label>
              {!panelConnected && (
                <p className="text-xs tone-warn border rounded-md px-3 py-2">
                  {uiText("پنل متصل نیست؛ لیست اینباندها از آخرین داده‌های ذخیره‌شده نمایش داده می‌شود. ابتدا اتصال پنل را تنظیم کنید.")}
                </p>
              )}
              {grouped.length === 0 ? (
                <p className="text-sm text-muted-foreground py-4 text-center">
                  {uiText("اینباندی یافت نشد. از تب «تنظیمات» پنل ثنایی را متصل کنید.")}
                </p>
              ) : (
                <ScrollArea className="h-52 rounded-xl border border-border p-3">
                  <div className="space-y-3">
                    {grouped.map((g) => (
                      <div key={g.panelId}>
                        <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--brand-deep)] mb-1.5">
                          <Server className="h-3.5 w-3.5" />
                          {g.panelName}
                          <span className="text-muted-foreground font-normal">({faNum(g.items.length)} {uiText("اینباند)")}</span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {g.items.map((i) => {
                            const checked = form.inbounds.some((x) => refKey(x) === refKey({ panelId: g.panelId, inboundId: i.inboundId }));
                            return (
                              <label
                                key={`${g.panelId}-${i.inboundId}`}
                                className={`flex items-center gap-2 rounded-lg border p-2 cursor-pointer transition-colors ${
                                  checked ? "border-[var(--brand)]/50 bg-[var(--brand-soft)]" : "border-border hover:bg-muted/60"
                                }`}
                              >
                                <Checkbox checked={checked} onCheckedChange={() => toggleInbound(g.panelId, i.inboundId)} />
                                <div className="min-w-0">
                                  <div className="text-sm truncate" dir="ltr">{i.remark || i.tag}</div>
                                  <div className="text-xs text-muted-foreground" dir="ltr">
                                    {i.protocol} : {i.port} · {faNum(i.clientsCount ?? 0)} {uiText("کاربر")}
                                  </div>
                                </div>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </ScrollArea>
              )}
            </div>
          </div>

          <DialogFooter className="flex-wrap gap-2">
            {editing && (
              <Button type="button" variant="outline" disabled={disabling2fa} title={uiText("اگر نماینده اپ Authenticator را از دست داده باشد")} onClick={disableReseller2fa} className="me-auto hover:border-amber-300 hover:text-amber-600">
                <ShieldOff className="h-4 w-4" /> {uiText("خاموشی 2FA نماینده")}
              </Button>
            )}
            <Button variant="outline" onClick={() => setDialogOpen(false)}><T text="انصراف"/></Button>
            <Button onClick={save} disabled={saving} className="brand-gradient text-white hover:opacity-90 font-bold">
              {saving && <Spinner className="h-4 w-4" />}
              {editing ? uiText("ذخیره تغییرات") : uiText("ایجاد نماینده")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {deactivatingAccounts && <ResellerAccountDeactivationDialog reseller={deactivatingAccounts}
        onClose={() => setDeactivatingAccounts(null)} onChanged={() => { void load(); }} />}
      {/* تایید حذف */}
      {deleting && <ResellerHandoverDialog reseller={deleting} onClose={() => setDeleting(null)} onChanged={() => { void load(); }} />}
    </div>
  );
}
