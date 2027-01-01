"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, ShieldCheck, RefreshCw, Server, Trash2, Archive } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogTrigger } from '@/components/ui/dialog';
import { api, faNum } from './shared';
import { translate as t, useLanguage } from './language';
import type { ResellerInfo } from './types';
import type { Location } from '@/lib/openvpn-client';
import type { details } from '@/lib/openvpn-ledger';

const admin = '/api/admin/openvpn', seller = '/api/reseller/openvpn';
const gib = 1073741824;
type Settings = { origin: string; nodes: Location[]; grants: Record<string, Location[]> };
type User = ReturnType<typeof details>;
type Data = { multiLocation: boolean; nodes: Location[]; users: User[]; remaining: number | null; usageBilling: boolean; blocked: boolean; usagePending?: boolean };
const selectStyle = 'h-10 w-full min-w-0 rounded-xl border bg-background px-3 text-sm';
function Message({ children }: { children: string }) {
  return children ? <p role="status" className="rounded-xl border bg-muted p-3 text-sm break-words">{children}</p> : null;
}
export function downloadFile(blob: Blob, filename: string) {
  const anchor = document.createElement('a');
  anchor.href = URL.createObjectURL(blob);
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(anchor.href), 30000);
}

export function OpenVPNSettings({ resellers, onChanged }: { resellers: ResellerInfo[]; onChanged: () => void }) {
  useLanguage();
  const [data, setData] = useState<Settings>();
  const [origin, setOrigin] = useState('');
  const [secret, setSecret] = useState('');
  const [owner, setOwner] = useState('');
  const [ids, setIds] = useState<number[]>([]);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  function choose(id: string, config?: Settings) {
    setOwner(id);
    setIds(config?.nodes.filter(n => config.grants[id]?.some(g => g.id === n.id && g.name === n.name)).map(n => n.id) ?? []);
  }
  async function load(op?: 'connect' | 'grant') {
    setStatus(''); setBusy(true);
    const payload = op === 'grant' ? { op, owner, nodes: ids, expected: data?.grants[owner] ?? [], selected: data?.nodes.filter(n => ids.includes(n.id)) } : { op, origin, key: secret };
    const result = await api<Settings>(admin, op ? { method: 'POST', body: JSON.stringify(payload) } : undefined);
    setSecret(''); setBusy(false);
    if (!result.data) { setStatus(result.error || t('خطا')); return; }
    setData(result.data); setOrigin(result.data.origin); choose(op ? owner : '', result.data);
    if (op) { setStatus(t('تغییرات ذخیره شد')); onChanged(); }
  }
  return <Dialog onOpenChange={open => { setSecret(''); if (open) void load(); }}>
    <DialogTrigger asChild><Button variant="outline"><Server className="size-4" />OpenVPN</Button></DialogTrigger>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
      <DialogTitle>OpenVPN</DialogTitle>
      <DialogDescription>{t('آدرس اصلی پنل OV را بدون مسیر ورود وارد کنید. کلید در فایل تنظیمات همان سرور است.')}</DialogDescription>
      <fieldset className="grid min-w-0 gap-3" disabled={busy}>
        <label className="grid gap-1 text-sm">{t('آدرس پنل')}<Input dir="ltr" value={origin} disabled={!!data?.origin} placeholder="https://vpn.example.com" onChange={e => setOrigin(e.target.value)} /></label>
        <label className="grid gap-1 text-sm"><bdi>MIRZA_API_KEY</bdi><Input dir="ltr" type="password" autoComplete="new-password" placeholder={data?.origin ? '••••••••' : ''} value={secret} onChange={e => setSecret(e.target.value)} /></label>
        <Button disabled={!origin || (!secret && !data?.origin)} onClick={() => void load('connect')}><RefreshCw className="size-4" />{t('بررسی اتصال و ذخیره')}</Button>
        {data?.origin && <div className="grid min-w-0 gap-3 rounded-2xl border p-3">
          <select className={selectStyle} value={owner} aria-label={t('انتخاب نماینده')} onChange={e => { choose(e.target.value, data); setStatus(''); }}>
            <option value="">{t('انتخاب نماینده')}</option>{resellers.filter(r => r.active).map(r => <option key={r.id} value={r.id}>{r.username}</option>)}
          </select>
          {owner && <>
            <p className="text-xs leading-6 text-muted-foreground">{t('فقط نودهای انتخاب‌شده مجازند. برداشتن دسترسی، اشتراک‌های آن نود را متوقف می‌کند.')}</p>
            {data.nodes.map(n => <label key={n.id} className="flex min-h-10 items-center gap-2 rounded-lg bg-muted px-3 text-sm">
              <input type="checkbox" checked={ids.includes(n.id)} onChange={e => setIds(e.target.checked ? [...ids, n.id] : ids.filter(x => x !== n.id))} /><bdi className="break-all">{n.name}</bdi>
            </label>)}
            <Button variant="outline" onClick={() => {
              if (data.grants[owner]?.some(g => !data.nodes.some(n => n.id === g.id && n.name === g.name && ids.includes(n.id))) && !window.confirm(t('دسترسی حذف و اشتراک‌های مربوط متوقف شوند؟'))) return;
              void load('grant');
            }}>{t('ذخیره دسترسی')}</Button>
          </>}
        </div>}
      </fieldset>
      <Message>{status}</Message>
    </DialogContent>
  </Dialog>;
}

export function OpenVPNUsers({ reload }: { reload: () => void }) {
  useLanguage();
  const [data, setData] = useState<Data>();
  const [alias, setAlias] = useState('');
  const [gb, setGB] = useState('');
  const [days, setDays] = useState('30');
  const [selection, setSelection] = useState<number[] | null>(null);
  const [open, setOpen] = useState(false);
  const selected = selection ?? (data?.multiLocation ? data.nodes : data?.nodes.slice(0,1))?.map(n => n.id) ?? [];
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [attempt, setAttempt] = useState({ key: '', id: '' });
  const load = useCallback(async () => {
    setBusy(true);
    const result = await api<Data>(seller);
    if (result.data) {
      const nodes = result.data.nodes;
      setData(result.data);
      setSelection(prev => prev?.filter(id => nodes.some(n => n.id === id)).slice(0, result.data!.multiLocation ? undefined : 1) ?? null);
    } else setMessage(result.error || t('خطا'));
    setBusy(false);
  }, []);
  const deleting = data?.users.some(u => u.status === 'deleting');
  const wasDeleting = useRef(false);
  useEffect(() => {
    if (wasDeleting.current && !deleting) reload();
    wasDeleting.current = !!deleting;
  }, [deleting, reload]);
  useEffect(() => {
    if (!open || (!deleting && !data?.usagePending) || busy) return;
    const timer = setTimeout(() => { void load(); }, 12000);
    return () => clearTimeout(timer);
  }, [open, deleting, data?.usagePending, busy, load]);
  async function submit(payload: Record<string, unknown>) {
    setBusy(true); setMessage('');
    const result = await api<{ account?: User; deleted?: boolean }>(seller, { method: 'POST', body: JSON.stringify(payload) });
    if (!result.data) setMessage(result.error || t('خطا'));
    else if (result.data.account?.status === 'pending') setMessage(t('در انتظار تأیید سرور. همین درخواست را دوباره بررسی کنید.'));
    else if (payload.op === 'create') { setAlias(''); setGB(''); setSelection(null); setAttempt({ key: '', id: '' }); }
    await load(); reload();
  }
  async function download(user: User, node?: number) {
    setBusy(true); setMessage('');
    try {
      const r = await fetch(seller, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ op: node ? 'file' : 'bundle', node, request: user.request }) });
      if (!r.ok || !r.headers.get('Content-Type')?.includes(node ? 'application/x-openvpn-profile' : 'application/zip')) {
        setMessage((await r.json().catch(() => null))?.error || t('دانلود انجام نشد')); return;
      }
      downloadFile(await r.blob(), user.alias + (node ? (user.locations.length > 1 ? '-' + node : '') + '.ovpn' : '.zip'));
    } catch { setMessage(t('دانلود انجام نشد')); }
    finally { setBusy(false); }
  }
  const states: Record<string, string> = { deleting: t('در حال حذف و بررسی مصرف'), pending: t('در انتظار تأیید'), active: t('فعال'), expired: t('منقضی'),
    disabled: t('غیرفعال'), limited: t('اتمام حجم'), review: t('نیاز به بررسی'), held: t('توقف به علت اتمام اعتبار') };
  return <Dialog onOpenChange={open => { setOpen(open); if (open) { setMessage(''); setSelection(null); void load(); } }}>
    <DialogTrigger asChild><Button variant="outline"><ShieldCheck className="size-4 text-primary" />OpenVPN</Button></DialogTrigger>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
      <DialogTitle>OpenVPN</DialogTitle>
      <DialogDescription>{t('هر فایل مخصوص یک کاربر است. آن را فقط به صاحب اشتراک بدهید.')}</DialogDescription>
      {data && <>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/20 bg-primary/5 p-3 text-sm">
          <div>{t('اعتبار مشترک')} · <bdi>{data.usagePending ? '—' : data.remaining === null ? '∞' : faNum(Number(data.remaining.toFixed(3))) + ' GB'}</bdi>
            <p className="mt-1 text-xs text-muted-foreground">{data.usageBilling ? t('محاسبه بر اساس مصرف واقعی') : t('محاسبه بر اساس حجم بسته')}</p></div>
          <Button variant="outline" size="icon" disabled={busy} aria-label={t('به‌روزرسانی')} onClick={() => void load()}><RefreshCw className="size-4" /></Button>
        </div>
        <form className="grid min-w-0 grid-cols-2 gap-3 text-sm" onSubmit={e => {
          e.preventDefault();
          const body = { op: 'create', alias, gb: Number(gb), days: Number(days), nodes: selected.slice().sort((a,b) => a-b) };
          const key = JSON.stringify(body), id = attempt.key === key ? attempt.id : crypto.randomUUID();
          setAttempt({ key, id }); void submit({ ...body, request: id });
        }}>
          <label className="col-span-2 grid gap-1">{t('نام کاربر')}<Input dir="ltr" pattern="[a-zA-Z0-9_\-]{1,32}" required maxLength={32} value={alias} onChange={e => setAlias(e.target.value)} /></label>
          <label className="grid gap-1">{t('حجم (گیگابایت)')}<Input type="number" dir="ltr" required min="0.25" step="0.25" value={gb} onChange={e => setGB(e.target.value)} /></label>
          <label className="grid gap-1">{t('مدت (روز)')}<Input type="number" dir="ltr" required min="1" max="3650" value={days} onChange={e => setDays(e.target.value)} /></label>
          <fieldset className="col-span-2 grid min-w-0 gap-2" disabled={busy}>
            <legend className="sr-only">{t('لوکیشن')}</legend>
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="font-medium">{t('لوکیشن')} · {faNum(selected.length)} / {faNum(data.nodes.length)}</span>
              {data.multiLocation && data.nodes.length > 1 && <Button type="button" variant="ghost" size="sm"
                onClick={() => setSelection(selected.length === data.nodes.length ? [] : data.nodes.map(n => n.id))}>
                {selected.length === data.nodes.length ? t('لغو انتخاب همه') : t('انتخاب همه')}
              </Button>}
            </div>
            <div className="grid min-w-0 gap-2 sm:grid-cols-2">
              {data.nodes.map(n => <label key={n.id} className={`flex min-h-11 min-w-0 cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 ${selected.includes(n.id) ? 'border-primary/50 bg-primary/5' : ''}`}>
                <input className="size-4 shrink-0 accent-primary" type={data.multiLocation ? 'checkbox' : 'radio'} name="location"
                  checked={selected.includes(n.id)} onChange={e => setSelection(!data.multiLocation ? [n.id] :
                    e.target.checked ? [...selected, n.id] : selected.filter(x => x !== n.id))} />
                <bdi className="break-all">{n.name}</bdi>
              </label>)}
            </div>
            {data.multiLocation && <p className="text-xs leading-5 text-muted-foreground">{t('همهٔ پروفایل‌ها یک حجم و تاریخ انقضای مشترک دارند.')}</p>}
          </fieldset>
          <Button type="submit" className="col-span-2 brand-gradient text-white" disabled={busy || !selected.length || data.blocked}>{t('ساخت اشتراک OpenVPN')}</Button>
        </form>
        {data.blocked && <Message>{data.usagePending ? t('در حال دریافت آمار زنده…') : t('اعتبار تمام شده')}</Message>}
      </>}
      <Message>{message}</Message>
      {data?.users.map(u => <div key={u.request} className="min-w-0 space-y-2 rounded-2xl border p-3 text-sm">
        <div className="flex flex-wrap justify-between gap-2"><bdi className="break-all font-semibold">{u.alias}</bdi><span>{states[u.status]}</span></div>
        <div className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground"><bdi className="break-all">{u.locations.map(n => n.name).join(' · ')}</bdi><bdi dir="ltr">{Number((u.used / gib).toFixed(3))} / {u.limit / gib} GB</bdi><bdi dir="ltr">{new Date(u.expire * 1000).toISOString().slice(0,10)}</bdi></div>
        <div className="flex flex-wrap items-center gap-2">
          {u.status === 'pending' && <Button variant="outline" disabled={busy} onClick={() => void submit({ op: 'create', alias: u.alias, request: u.request, days: u.days, gb: u.limit / gib, nodes: u.locations.map(n => n.id) })}>{t('بررسی مجدد')}</Button>}
          {u.status === 'deleting' && <p className="text-xs leading-6 text-muted-foreground">{t('تسویه پس از بررسی مصرف و تأیید حذف انجام می‌شود. این کار چند دقیقه طول می‌کشد.')}</p>}
          {u.status === 'active' && !u.manual && <>
            {u.locations.length > 1 && <Button disabled={busy || data.blocked} onClick={() => void download(u)}><Archive className="size-4" />{t('دانلود همه (ZIP)')}</Button>}
            {u.locations.map(n => <Button key={n.id} className="h-auto min-h-10 max-w-full whitespace-normal break-all"
              variant={u.locations.length > 1 ? 'outline' : 'default'} disabled={busy || data.blocked} onClick={() => void download(u, n.id)}>
              <Download className="size-4" /><bdi>{u.locations.length > 1 ? n.name + ' · .ovpn' : '.ovpn'}</bdi></Button>)}
          </>}
          {['active','disabled','held'].includes(u.status) && <Button variant="outline" disabled={busy || (!u.enabled && data.blocked)} onClick={() => void submit({ op: 'status', request: u.request, enabled: !u.enabled })}>{u.enabled ? t('غیرفعال کردن') : t('فعال کردن')}</Button>}
          {!['pending','deleting'].includes(u.status) && <Button variant="outline" className="text-destructive" disabled={busy}
            onClick={() => {
              const policy = data.usageBilling || data.remaining === null
                ? t('مصرف ثبت‌شده باقی می‌ماند. اعتبار اضافه نمی‌شود.')
                : t('فقط حجم مصرف‌نشده پس از تأیید حذف به اعتبار برمی‌گردد.');
              if (window.confirm(u.alias + '\n' + t('اشتراک و همهٔ پروفایل‌های آن حذف شوند؟') + '\n' + policy))
                void submit({ op: 'delete', request: u.request });
            }}><Trash2 className="size-4" />{t('حذف')}</Button>}
        </div>
      </div>)}
    </DialogContent>
  </Dialog>;
}
