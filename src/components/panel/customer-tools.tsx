'use client';

import { translate as uiText, useLanguage as useDisplayLanguage } from "@/components/panel/language";
import { T } from "./language";
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Tags, Bell } from 'lucide-react';
import { api, faDate, faNum } from './shared';
import { toast } from '@/hooks/use-toast';

type Metadata = { id: string; email: string; labels: string[]; lastOnline: number | null; deleted?: boolean; pendingUpdate?: { trafficGB: number; localCommitted: boolean } | null; pendingCreate?: boolean; pendingRenewal?: boolean; pendingOperation?: 'DELETE' | 'RESET' | null; pendingOperationId?: string | null; canCancelReset?: boolean; canCancelOperation?: boolean };
type Customer = { id?: string; email: string; name?: string | null; usedGB?: number | null; lastSubFetch?: number | null };
type Batch = { emails: string[]; enable: boolean; requestId: string };
type ItemResult = { email: string; ok: boolean; error?: string };
export function useCustomerMetadata(scope: 'admin' | 'reseller', users: Customer[], onDeleted?: () => void) {
  const [data, setData] = useState<Map<string, Metadata>>(new Map());
  const [error, setError] = useState('');
  const deletedCallback = useRef(onDeleted);
  useEffect(() => { deletedCallback.current = onDeleted; }, [onDeleted]);
  const pendingRecovery = [...data.values()].some(m => m.pendingOperation === 'DELETE' || m.pendingRenewal);
  const signature = users.map(u => scope==='admin' ? u.id || '' : u.email).sort().join('|');
  const sequence = useRef(0);
  const needsFollowup = useRef(false);
  const reload = useCallback(async () => {
    const current = ++sequence.current;
    if (!signature) { setData(new Map()); return; }
    const r = await api<{ users: Metadata[] }>(scope === 'admin' ? '/api/admin/customer-observations?ids='+encodeURIComponent(signature) : `/api/reseller/customer-tools?live=1&passive=${needsFollowup.current?'0':'1'}`, { signal: AbortSignal.timeout(20000) });
    if (current!==sequence.current) return;
    if (r.ok && Array.isArray(r.data?.users)) {
      needsFollowup.current = r.data.users.some(m=>m.pendingOperation==='DELETE' || m.pendingUpdate || m.pendingCreate);
      setData(new Map(r.data.users.map(u => [scope==='admin'?u.id:u.email, u]))); setError('');if (r.data.users.some(u => u.deleted)) deletedCallback.current?.(); }
    else setError(uiText('اطلاعات گروه‌ها و آخرین اتصال فعلاً دریافت نشد.'));
  }, [scope, signature]);
  useEffect(() => { let alive = true; const run = () => { if (alive && document.visibilityState === 'visible') void reload(); };run();const t = setInterval(run, pendingRecovery ? 5000 : 60000);return () => { alive = false;clearInterval(t); }; }, [reload, signature, pendingRecovery]);
  return { data, reload, error };
}

export function CustomerRowTools({ user, meta, checked, onCheck, online, onResume, resumeDisabled, onCancelReset, cancellingReset, onCancelAndEdit }: { user: Customer; meta?: Metadata; checked?: boolean; onCheck?: () => void; online?: boolean; onResume?: () => void; resumeDisabled?: boolean; onCancelReset?: () => void; cancellingReset?: boolean; onCancelAndEdit?: () => void }) {
  useDisplayLanguage();
  const pendingName = meta?.pendingOperation === 'DELETE' ? uiText('حذف') : uiText('ریست');
  return <div className="space-y-1.5 min-w-36 max-w-56">
    <div className="flex items-center gap-2">
      {onCheck && <input type="checkbox" aria-label={uiText("انتخاب {0}", user.email)} checked={checked || false} onChange={onCheck} className="h-4 w-4 accent-teal-500" />}
      <span className="text-[11px] text-muted-foreground">{online ? uiText('اکنون آنلاین') : meta?.lastOnline == null ? uiText('آخرین اتصال: نامشخص') : meta.lastOnline === 0 ? uiText('اتصالی ثبت نشده') : uiText("آخرین اتصال: {0}", faDate(meta.lastOnline))}</span>
    </div>
    <p className="text-[11px] text-muted-foreground" title={uiText("دریافت موفق از پنل مبدأ، شامل دریافت برای نمایش کانفیگ نیز می‌شود.")}>{user.lastSubFetch ? uiText("آخرین دریافت ساب ") + faDate(user.lastSubFetch) : user.lastSubFetch === 0 ? uiText("دریافت ساب ثبت نشده") : uiText("آخرین دریافت ساب نامشخص")}</p>
    <div className="flex flex-wrap gap-1">{meta?.labels.map(label => <Badge variant="outline" className="text-[10px] border-violet-500/30 text-violet-600 dark:text-violet-300" key={label}>{label}</Badge>)}</div>
    {meta?.pendingCreate && <Badge variant="outline" className="text-[10px] text-muted-foreground">{uiText("حساب ثبت‌شده؛ برخی لوکیشن‌ها در انتظار آماده‌سازی")}</Badge>}
    {meta?.pendingRenewal && <Badge variant="outline" className="text-[10px] text-amber-700 dark:text-amber-300">{uiText("تمدید در انتظار تأیید لوکیشن‌ها")}</Badge>}
    {meta?.pendingOperation && <Badge variant="outline" className="text-[10px] text-amber-700 dark:text-amber-300">{meta.pendingOperation === 'DELETE' ? uiText('حذف') : uiText('ریست')} {uiText("در انتظار پاسخ لوکیشن؛ سهمیه محفوظ است")}</Badge>}
    {(meta?.canCancelOperation || meta?.canCancelReset) && onCancelReset && <div className="space-y-1"><p className="text-[10px] text-muted-foreground">{pendingName} {uiText("هنوز اجرا نشده؛ می‌توانید لغوش کنید و تمدید را انجام دهید. مصرف و سهمیهٔ فعلی حفظ می‌شوند.")}</p><Button size="sm" variant="outline" className="h-7 text-[11px]" disabled={cancellingReset} onClick={onCancelReset} aria-label={uiText("لغو {0} اجرا‌نشدهٔ {1}", pendingName, user.email)}>{cancellingReset ? uiText('در حال لغو…') : uiText("لغو {0} اجرا‌نشده", pendingName)}</Button>{onCancelAndEdit && <Button size="sm" variant="outline" className="h-7 text-[11px]" disabled={cancellingReset} onClick={onCancelAndEdit} aria-label={uiText("لغو درخواست و ویرایش {0}", user.email)}>{uiText("لغو درخواست و ویرایش")}</Button>}</div>}
    {meta?.pendingUpdate && (!meta.pendingUpdate.localCommitted ? <div className="space-y-1"><Badge variant="outline" className="text-[10px] text-amber-600 dark:text-amber-300">{uiText("ویرایش در انتظار تکمیل")}</Badge>{onResume && <Button size="sm" variant="ghost" disabled={resumeDisabled} className="h-6 px-1 text-[11px]" aria-label={uiText("ادامهٔ ویرایش {0}", user.email)} onClick={onResume}>{uiText("ادامهٔ ویرایش (")}{faNum(meta.pendingUpdate.trafficGB)} {uiText("گیگ)")}</Button>}</div> : !onResume && <Badge variant="outline" className="text-[10px] text-muted-foreground">{uiText("ذخیره‌شده؛ همگام‌سازی خودکار")}</Badge>)}
  </div>;
}

export function CustomerToolsBar({ users, visible, metadata, selected, setSelected, labelFilter, setLabelFilter, activityFilter, setActivityFilter, reload, children }: {
  users: Customer[]; visible: Customer[]; metadata: Map<string, Metadata>; selected: Set<string>; setSelected: (value: Set<string>) => void;
  labelFilter: string; setLabelFilter: (value: string) => void; activityFilter: string; setActivityFilter: (value: string) => void; reload: () => void; children?: ReactNode;
}) {
  useDisplayLanguage();
  const [action, setAction] = useState<'labels' | 'status' | 'alerts' | null>(null);
  const [labels, setLabels] = useState('');const [busy, setBusy] = useState(false);
  const [enable, setEnable] = useState(true);const [results, setResults] = useState<ItemResult[] | null>(null);
  const attempt = useRef<Batch | null>(null);const [pending, setPending] = useState<Batch | null>(null);
  const [usagePercent, setUsagePercent] = useState('80');const [expiryDays, setExpiryDays] = useState('3');
  const chosen = users.filter(u => selected.has(u.email));
  const allLabels = [...new Set([...metadata.values()].flatMap(m => m.labels))].sort();
  useEffect(() => { void api<{ batch: Batch | null }>('/api/reseller/customer-tools/status').then(r => { if (r.ok && r.data?.batch) { setPending(r.data.batch);attempt.current = r.data.batch; } }); }, []);
  async function save() {
    setBusy(true);
    try {
      if (action === 'labels') {
        const r = await api('/api/reseller/customer-tools', { method: 'PATCH', body: JSON.stringify({ emails: chosen.map(u => u.email), labels: labels.split(/[,،\n]/).map(v => v.trim()).filter(Boolean) }) });
        if (!r.ok) throw Error(r.error);setAction(null);reload();
      } else if (action === 'alerts') {
        const r = await api('/api/reseller/customer-tools/alerts', { method: 'PUT', body: JSON.stringify({ usagePercent: Number(usagePercent), expiryDays: Number(expiryDays) }) });
        if (!r.ok) throw Error(r.error);setAction(null);toast({ title: uiText('آستانه‌های هشدار ذخیره شد') });
      } else {
        const batch = attempt.current || { emails: chosen.map(u => u.email), enable, requestId: crypto.randomUUID() };attempt.current = batch;
        const r = await api<{ results: ItemResult[]; complete: boolean }>('/api/reseller/customer-tools/status', { method: 'POST', body: JSON.stringify(batch) });
        if (!r.ok || !r.data) throw Error(r.error);setResults(r.data.results);setPending(r.data.complete ? null : batch);reload();
        if (r.data.complete) { attempt.current = null;setSelected(new Set()); }
      }
    } catch (e) { if (action === 'status' && attempt.current) setPending(attempt.current);toast({ title: uiText('عملیات انجام نشد'), description: (e as Error).message, variant: 'destructive' }); }
    finally { setBusy(false); }
  }
  async function closeUnattempted() {
    if (!pending) return;setBusy(true);
    const r = await api('/api/reseller/customer-tools/status', { method: 'DELETE', body: JSON.stringify({ requestId: pending.requestId }) });
    setBusy(false);
    if (r.ok) { setPending(null);attempt.current = null;setResults(null);setAction(null); }
    else toast({ title: uiText('بستن عملیات مجاز نیست'), description: r.error, variant: 'destructive' });
  }
  return <div className="pv-filters space-y-3">
    <div className="flex flex-wrap gap-2 items-center">
      {children}
      <select aria-label={uiText("فیلتر برچسب کاربران")} className="h-9 rounded-lg border bg-background px-2 text-xs max-w-44" value={labelFilter} onChange={e => setLabelFilter(e.target.value)}><option value="">{uiText("همهٔ برچسب‌ها")}</option><option value="__none">{uiText("بدون برچسب")}</option>{allLabels.map(v => <option key={v} value={v}>{v}</option>)}</select>
      <select aria-label={uiText("فیلتر آخرین اتصال")} className="h-9 rounded-lg border bg-background px-2 text-xs" value={activityFilter} onChange={e => setActivityFilter(e.target.value)}><option value="">{uiText("همهٔ اتصال‌ها")}</option><option value="never">{uiText("بدون اتصال ثبت‌شده")}</option><option value="7">{uiText("بدون اتصال در ۷ روز")}</option><option value="30">{uiText("بدون اتصال در ۳۰ روز")}</option></select>
      <Button size="sm" variant="outline" disabled={!visible.length || !!pending} onClick={() => setSelected(new Set(visible.slice(0, 50).map(u => u.email)))}>{uiText("انتخاب نتایج (تا ۵۰)")}</Button>
      <Button size="sm" variant="ghost" onClick={() => { void api<{ usagePercent: number; expiryDays: number }>('/api/reseller/customer-tools/alerts').then(r => { if (r.ok && r.data) { setUsagePercent(String(r.data.usagePercent));setExpiryDays(String(r.data.expiryDays)); } });setAction('alerts'); }}><Bell className="h-3 w-3" />{uiText("آستانهٔ هشدار")}</Button>
      {(!!chosen.length || pending) && <>
        <span className="text-xs text-muted-foreground">{faNum(chosen.length)} {uiText("انتخاب‌شده")}</span>
        {!!chosen.length && <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>{uiText("پاک‌کردن انتخاب")}</Button>}
        <Button size="sm" variant="outline" disabled={!chosen.length || chosen.length > 50 || !!pending} onClick={() => { setLabels(chosen.length === 1 ? (metadata.get(chosen[0].email)?.labels || []).join('، ') : '');setAction('labels'); }}><Tags className="h-3 w-3" />{uiText("برچسب‌ها")}</Button>
        <Button size="sm" variant="outline" disabled={!pending && (!chosen.length || chosen.length > 50)} onClick={() => { setResults(null);if (pending) { attempt.current = pending;setEnable(pending.enable); } else attempt.current = null;setAction('status'); }}>{pending ? uiText('ادامهٔ تغییر وضعیت ناقص') : uiText('فعال / غیرفعال گروهی')}</Button>
      </>}
    </div>
    <Dialog open={action !== null} onOpenChange={o => !o && !busy && setAction(null)}><DialogContent><DialogHeader><DialogTitle>{action === 'labels' ? uiText('برچسب کاربران انتخابی') : action === 'alerts' ? uiText('هشدار مصرف و انقضا') : uiText('تغییر گروهی وضعیت')}</DialogTitle><DialogDescription>{action === 'alerts' ? uiText('ارسال با بات فعال در تنظیمات حساب؛ بررسی مستقل هر ۳۰ دقیقه و فاصلهٔ تکرار ۱۲ ساعت.') : uiText("{0} کاربر از همین نماینده", faNum(pending && action === 'status' ? pending.emails.length : chosen.length))}</DialogDescription></DialogHeader>
      {action === 'labels' ? <div className="space-y-2"><Input aria-label={uiText("برچسب‌های کاربران")} placeholder={uiText("فروشگاه، پکیج A")} value={labels} onChange={e => setLabels(e.target.value)} /><p className="text-xs text-muted-foreground">{uiText("برچسب‌های قبلی با این فهرست جایگزین می‌شوند. خالی = حذف برچسب‌ها؛ حداکثر ۱۰ برچسب، هر کدام ۴۰ حرف.")}</p></div> : action === 'alerts' ? <div className="space-y-3"><label className="block text-sm">{uiText("درصد مصرف")}<Input aria-label={uiText("درصد هشدار مصرف")} type="number" min={1} max={100} value={usagePercent} onChange={e => setUsagePercent(e.target.value)} /></label><label className="block text-sm">{uiText("روز مانده تا انقضا")}<Input aria-label={uiText("روز هشدار انقضا")} type="number" min={0} max={30} value={expiryDays} onChange={e => setExpiryDays(e.target.value)} /></label></div> : <div className="space-y-3">
        <select disabled={busy || !!pending || !!results} aria-label={uiText("وضعیت گروهی جدید")} className="h-10 w-full rounded-lg border bg-background px-3" value={enable ? 'on' : 'off'} onChange={e => { setEnable(e.target.value === 'on');attempt.current = null; }}><option value="on">{uiText("فعال‌کردن")}</option><option value="off">{uiText("غیرفعال‌کردن")}</option></select>
        <p className="text-xs text-muted-foreground">{uiText("حجم، مصرف، انقضا و مشخصات اتصال حفظ می‌شوند؛ حساب منقضی یا بدون حجم با این دکمه تمدید نمی‌شود.")}</p>
        <div className="max-h-48 overflow-y-auto text-xs space-y-1">{(results || (pending?.emails || chosen.map(u => u.email)).map(email => ({ email, ok: true }))).map(r => <div key={r.email} className="flex justify-between gap-2 rounded border p-2"><span dir="ltr">{r.email}</span><span className={r.ok ? 'text-teal-500' : 'text-rose-500'}>{results ? r.ok ? uiText('موفق') : r.error : uiText('انتخاب‌شده')}</span></div>)}</div>
      </div>}
      <DialogFooter className="flex-wrap gap-2">{action === 'status' && pending && <Button variant="outline" disabled={busy} onClick={() => void closeUnattempted()}>{uiText("بستن موارد اجرا‌نشده")}</Button>}<Button variant="outline" disabled={busy} onClick={() => setAction(null)}><T text="بستن"/></Button>{!(action === 'status' && results?.every(r => r.ok)) && <Button disabled={busy} onClick={() => void save()}>{busy ? uiText('در حال انجام…') : action === 'status' ? results ? uiText('ادامهٔ موارد ناموفق') : uiText('تأیید تغییر وضعیت') : uiText('ذخیره')}</Button>}</DialogFooter>
    </DialogContent></Dialog>
  </div>;
}
