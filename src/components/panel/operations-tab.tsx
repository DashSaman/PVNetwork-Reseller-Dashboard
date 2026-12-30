"use client";

import { translate as uiText, useLanguage as useDisplayLanguage, displayDirection } from "@/components/panel/language";

import { T } from "./language";
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { api, faDate, gbLabel } from './shared';

type Row = {
  id: string; customer: string; owner?: string; kind: string; status: string; createdAt?: string; updatedAt: string; reviewReason?: string;
  canViewSubscription?: boolean;
  reservedGB: number; accounted: boolean; retry?: 'review' | 'automatic' | 'unknown' | null; targets: { number: number; label?: string; status: string }[];
};
type Feed = { operations: Row[]; next?: string };
const kinds: Record<string, string> = { CREATE: 'ساخت', UPDATE: 'ویرایش', DELETE: 'حذف', RESET: 'ریست مصرف', RENEW: 'تمدید' };
const statuses: Record<string, string> = {
  PENDING: 'در انتظار', RUNNING: 'در حال اجرا', PARTIAL: 'تکمیل جزئی', NEEDS_REPAIR: 'نیاز به بررسی', SUCCESS: 'انجام‌شده', FAILED: 'ناموفق',
};
const stages: Record<string, string> = { failed: 'پاسخ ناموفق', done: 'تکمیل‌شده', confirmed: 'یک مرحله تأیید شده', waiting: 'در انتظار تأیید' };

function OperationSubscription({ id }: { id: string }) {
  useDisplayLanguage();
  const [link, setLink] = useState<{ subLink: string; archived: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');

  async function show() {
    setBusy(true);
    setError('');
    setCopied('');
    const result = await api<{ subLink: string; archived: boolean }>('/api/reseller/operations/' + encodeURIComponent(id) + '/subscription');
    if (result.ok && result.data) setLink(result.data);
    else setError(result.error || uiText('دریافت لینک ناموفق بود'));
    setBusy(false);
  }

  async function copy(subLink: string) {
    try {
      await navigator.clipboard.writeText(subLink);
      setCopied(uiText('لینک کپی شد'));
    } catch {
      setCopied(uiText('برای کپی دستی، متن لینک را انتخاب کنید.'));
    }
  }

  return <div className="space-y-2">
    {link ? <>
      {link.archived && <p className="text-xs text-muted-foreground">{uiText("اشتراک حذف شده. لینک زمان ساخت فقط برای پیگیری است.")}</p>}
      <Input aria-label={link.archived ? uiText('لینک بایگانی‌شدهٔ اشتراک') : uiText('لینک فعلی اشتراک')} readOnly dir="ltr"
        className="min-w-0 text-xs" value={link.subLink} onFocus={event => event.currentTarget.select()} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => void copy(link.subLink)}>{uiText("کپی لینک")}</Button>
        <Button size="sm" variant="ghost" onClick={() => setLink(null)}>{uiText("پنهان کردن لینک")}</Button>
      </div>
      {copied && <p role="status" className="text-xs">{copied}</p>}
    </> : <Button size="sm" variant="outline" disabled={busy} onClick={() => void show()}>
      {busy ? uiText('در حال دریافت لینک…') : uiText('نمایش لینک اشتراک')}
    </Button>}
    {error && <p role="alert" className="tone-danger text-xs">{uiText(error)}</p>}
  </div>;
}

export function OperationsTab({ scope }: { scope: 'admin' | 'reseller' }) {
  useDisplayLanguage();
  const [pending, setPending] = useState(true);
  const [feed, setFeed] = useState<Feed | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const load = useCallback(async (before?: string) => {
    const id = ++sequence.current;
    setBusy(true);
    setError('');
    const query = new URLSearchParams({ pending: pending ? '1' : '0' });
    if (before) query.set('before', before);
    const result = await api<Feed>('/api/' + scope + '/operations?' + query);
    if (id !== sequence.current) return;
    setBusy(false);
    if (!result.ok || !result.data) {
      setError(result.error || uiText('دریافت وضعیت عملیات ناموفق بود'));
      return;
    }
    const next = result.data;
    setFeed(previous => before && previous ? { ...next, operations: [...previous.operations, ...next.operations] } : next);
  }, [pending, scope]);
  useEffect(() => { void load(); return () => { sequence.current++; }; }, [load]);

  return <section className="space-y-4" dir={displayDirection()}>
    <div className="flex flex-wrap justify-between gap-3">
      <h2 className="text-lg font-bold">{uiText("پیگیری عملیات کاربران")}</h2>
      <div className="flex gap-2">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={pending} onChange={e => { setFeed(null); setPending(e.target.checked); }} /> {uiText("فقط عملیات باز")}</label>
        <Button variant="outline" disabled={busy} onClick={() => void load()}><T text="به‌روزرسانی"/></Button>
      </div>
    </div>
    {error && <p role="alert" className="tone-danger text-sm">{uiText(error)}</p>}
    {!feed && busy && <p role="status">{uiText("در حال دریافت وضعیت…")}</p>}
    {feed?.operations.length === 0 && <p className="rounded-lg border p-4 text-sm text-muted-foreground">{uiText("عملیاتی در این فهرست وجود ندارد.")}</p>}
    {feed?.operations.map(row => <article key={row.id} className="rounded-lg border bg-card p-4 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <strong dir="ltr">{row.customer}</strong>
        {row.owner && <bdi className="text-muted-foreground text-xs">{row.owner}</bdi>}
        <Badge variant="outline">{uiText(kinds[row.kind] || row.kind)}</Badge>
        <Badge variant={row.status === 'SUCCESS' ? 'default' : 'secondary'}>{uiText(statuses[row.status] || row.status)}</Badge>
      </div>
      <p className="text-xs text-muted-foreground">{row.createdAt && <>{uiText("زمان ثبت")} {faDate(row.createdAt)} · </>}{uiText("آخرین تغییر")} {faDate(row.updatedAt)} · {row.accounted ? uiText('حسابداری ثبت شده') : row.reservedGB > 0 ? uiText('حجم رزروشده ') + gbLabel(row.reservedGB) : uiText('رزرو حجم ثبت نشده')}</p>
      {row.retry && <p className="text-xs text-muted-foreground">{row.retry === 'review' ? row.reviewReason || uiText('این عملیات به بررسی نیاز دارد.') : row.retry === 'automatic' ? uiText('ادامهٔ خودکار در بررسی بعدی؛ ساعت دقیق ثبت نشده است.') : uiText('زمان تلاش بعدی ثبت نشده است.')}</p>}
      {row.targets.length > 0 && <ul className="flex flex-wrap gap-2 text-xs">
        {row.targets.map(target => <li key={target.number} className="rounded border px-2 py-1">{target.label || uiText('مقصد ') + target.number} · {uiText(stages[target.status])}</li>)}
      </ul>}
      {scope === 'reseller' && row.canViewSubscription && <OperationSubscription id={row.id} />}
    </article>)}
    {feed?.next && <Button variant="outline" disabled={busy} onClick={() => void load(feed.next)}>{uiText("نمایش بیشتر")}</Button>}
  </section>;
}
