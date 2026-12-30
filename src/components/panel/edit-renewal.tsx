"use client";

import { translate as uiText, useLanguage as useDisplayLanguage } from "@/components/panel/language";

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { toast } from '@/hooks/use-toast';
import { parseRenewalPlan, type AutomaticRenewalEntry, type ManualRenewalDraft, type ManualRenewalOutcome, type PreviousRenewalPeriod } from '@/lib/renewal-plan';
import { isTrafficQuotaGB } from '@/lib/traffic-quota';
import { api, faNum, faDate, NumberInput, parseNumberInput } from './shared';

type SavedPackage = { draft: ManualRenewalDraft | null; inProgress: boolean };
type EditRenewalState = SavedPackage & { previousPeriod: PreviousRenewalPeriod | null; automaticRenewals: AutomaticRenewalEntry[] };

export function EditRenewal({ email, quota, onRenewed }: { email: string; quota: number; onRenewed: () => void }) {
  useDisplayLanguage();
  const endpoint = `/api/reseller/users/${encodeURIComponent(email)}/renew/edit`;
  const [state, setState] = useState<EditRenewalState | null>(null);
  const [traffic, setTraffic] = useState(quota > 0 ? String(quota) : '');
  const [days, setDays] = useState('30');
  const [previousQuota, setPreviousQuota] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [checking, setChecking] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<string | null>(null);
  const onRenewedRef = useRef(onRenewed);
  useEffect(() => { onRenewedRef.current = onRenewed; }, [onRenewed]);

  useEffect(() => {
    let current = true;
    void api<EditRenewalState>(endpoint).then(response => {
      if (!current) return;
      if (!response.ok || !response.data) {
        setError(response.error || uiText('بسته و سابقهٔ کاربر قابل دریافت نیست'));
        return;
      }
      setState(response.data);
      setPreviousQuota(response.data.previousPeriod?.trafficGB.toString() ?? '');
      if (response.data.draft) {
        setTraffic(String(response.data.draft.trafficGB));
        setDays(String(response.data.draft.days));
        if (response.data.inProgress) setChecking(response.data.draft.requestId);
      }
    });
    return () => { current = false; };
  }, [endpoint]);

  useEffect(() => {
    if (!checking) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;
    async function lookup() {
      const result = await api<{ outcome: ManualRenewalOutcome }>(endpoint + '?requestId=' + checking, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
      });
      if (controller.signal.aborted) return;
      const outcome = result.data?.outcome;
      if (outcome === 'completed') {
        setChecking(null);
        setUnconfirmed(null);
        toast({ title: uiText('بستهٔ جدید شروع شد') });
        onRenewedRef.current();
      } else if (outcome === 'pending') {
        attempts = 0;
        setState(current => current ? { ...current, inProgress: true } : current);
        setStatus(uiText('درخواست ثبت شده و در انتظار تأیید لوکیشن‌هاست. نتیجه همین‌جا به‌روز می‌شود.'));
        timer = setTimeout(lookup, 5000);
      } else if (outcome === 'failed' || result.status === 404) {
        setChecking(null);
        setUnconfirmed(null);
        setState(current => current ? { ...current, draft: null, inProgress: false } : current);
        setStatus('');
        setError(uiText('این درخواست قابل ادامه نیست. حجم و مدت بسته را دوباره ثبت کنید.'));
      } else if (++attempts < 4) {
        timer = setTimeout(lookup, 2500);
      } else {
        setChecking(null);
        setStatus('');
        setUnconfirmed(outcome === 'not_started' ? null : checking);
        if (outcome === 'not_started') setState(current => current ? { ...current, inProgress: false } : current);
        setError(outcome === 'not_started'
          ? uiText('عملیات شروع این بسته هنوز ثبت نشده است. حجم و مدت ذخیره‌شده‌اند.')
          : uiText('وضعیت درخواست دریافت نشد. برای دیدن نتیجه، «بررسی وضعیت بسته» را بزنید.'));
      }
    }
    void lookup();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [checking, endpoint]);

  const plan = parseRenewalPlan({ trafficGB: parseNumberInput(traffic), days: parseNumberInput(days) });
  const draft = state?.draft;
  const matchesDraft = !!plan && plan.trafficGB === draft?.trafficGB && plan.days === draft.days;
  const previous = state?.previousPeriod;
  const correctedQuota = parseNumberInput(previousQuota);

  async function savePackage() {
    if (!state || !plan || busy || checking || unconfirmed || state.inProgress) return;
    setBusy(true);
    setError('');
    setStatus('');
    const response = await api<SavedPackage>(endpoint, { method: 'PUT', body: JSON.stringify(plan) });
    setBusy(false);
    if (!response.ok || !response.data?.draft) {
      setError(response.error || uiText('ثبت حجم و مدت بسته ناموفق بود'));
      return;
    }
    setState({ ...state, ...response.data });
    setStatus(uiText('حجم و مدت بسته ذخیره شد. برای اعمال آن «شروع بستهٔ جدید» را بزنید.'));
  }

  async function startPackage() {
    if (!draft || !matchesDraft || busy || checking || unconfirmed) return;
    setBusy(true);
    setError('');
    setStatus('');
    const response = await api<{ ok?: boolean; pending?: boolean; message?: string }>(endpoint, {
      method: 'POST', body: JSON.stringify({ requestId: draft.requestId }), signal: AbortSignal.timeout(35000),
    });
    setBusy(false);
    if (!response.ok && response.status && response.status < 500 && response.error !== 'خطای نامشخص') {
      setError(response.error || uiText('شروع بسته انجام نشد.'));
      return;
    }
    if (!response.ok || response.data?.ok !== true || response.data.pending) {
      setStatus(uiText('در حال بررسی نتیجهٔ همان درخواست…'));
      setChecking(draft.requestId);
      return;
    }
    toast({ title: uiText('بستهٔ جدید شروع شد') });
    onRenewed();
  }

  async function savePreviousQuota() {
    if (!state || !previous || !previousQuota.trim() || !isTrafficQuotaGB(correctedQuota) || busy) return;
    setBusy(true);
    setError('');
    setStatus('');
    const response = await api<{ previousPeriod: PreviousRenewalPeriod }>(endpoint, {
      method: 'PATCH', body: JSON.stringify({ periodId: previous.id, trafficGB: correctedQuota }),
    });
    setBusy(false);
    if (!response.ok || !response.data) {
      setError(response.error || uiText('ثبت سهمیهٔ دورهٔ قبلی ناموفق بود'));
      return;
    }
    setState({ ...state, previousPeriod: response.data.previousPeriod });
    setStatus(uiText('سهمیهٔ نمایشی دورهٔ قبلی در سابقه ثبت شد.'));
  }

  return (
    <div className="mt-3 grid min-w-0 gap-4">
      {state && (
        <>
          <details className="min-w-0 rounded-lg border px-3 py-2">
            <summary className="cursor-pointer text-sm font-medium">{uiText("تاریخچهٔ تمدید خودکار")}</summary>
            {(state.automaticRenewals || []).length === 0 ? <p className="mt-2 text-sm text-muted-foreground">{uiText("تمدید خودکار تکمیل‌شده‌ای برای این حساب ثبت نشده است.")}</p>
              : <ul className="mt-2 max-h-52 divide-y overflow-auto text-sm">
                {state.automaticRenewals.map(entry => <li key={entry.id} className="grid gap-1 py-2 sm:flex sm:flex-wrap sm:justify-between">
                  <time dateTime={new Date(entry.startedAt).toISOString()}>{faDate(entry.startedAt)}</time>
                  <span className="text-muted-foreground">{faNum(entry.trafficGB)} {uiText("گیگ ·")} {faNum(entry.days)} {uiText("روز")}</span>
                </li>)}
              </ul>}
          </details>
          {previous ? (
            <div className="grid gap-2">
              <label className="grid gap-1 text-sm">
                {uiText("سهمیهٔ ثبت‌شدهٔ دورهٔ قبلی (گیگابایت)")}
                <NumberInput value={previousQuota} onValueChange={setPreviousQuota} allowDecimal disabled={busy} />
              </label>
              {previous.usedGB !== null && <p className="text-sm text-muted-foreground">{uiText("مصرف ثبت‌شدهٔ دورهٔ قبلی")} {faNum(previous.usedGB)} {uiText("گیگ")}</p>}
              <Button type="button" variant="outline" className="w-fit max-w-full"
                disabled={busy || !previousQuota.trim() || !isTrafficQuotaGB(correctedQuota) || correctedQuota === previous.trafficGB}
                onClick={() => void savePreviousQuota()}>{uiText("ذخیرهٔ سهمیهٔ دورهٔ قبلی")}</Button>
            </div>
          ) : <p className="text-sm text-muted-foreground">{uiText("سهمیهٔ دورهٔ قبلی بعد از نخستین شروع بسته در اینجا ثبت می‌شود.")}</p>}
          <div className="grid min-w-0 gap-2 border-t pt-3">
            <p className="text-sm text-muted-foreground">{uiText("پس از اتمام حجم یا انقضا، حجم کل و مدت را ثبت کنید و شروع بسته را جداگانه تأیید کنید.")}</p>
            <div className="grid min-w-0 gap-2 sm:grid-cols-2">
              <label className="grid min-w-0 gap-1 text-sm">{uiText("حجم کل بستهٔ جدید (گیگابایت)")}
                <NumberInput value={traffic} onValueChange={setTraffic} allowDecimal disabled={busy || !!checking || !!unconfirmed || state.inProgress} />
              </label>
              <label className="grid min-w-0 gap-1 text-sm">{uiText("مدت بستهٔ جدید (روز)")}
                <NumberInput value={days} onValueChange={setDays} disabled={busy || !!checking || !!unconfirmed || state.inProgress} />
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" onClick={() => void savePackage()} disabled={!plan || matchesDraft || busy || !!checking || !!unconfirmed || state.inProgress}>
                {uiText("ثبت حجم و مدت بسته")}
              </Button>
              <Button type="button" onClick={() => void startPackage()} disabled={!matchesDraft || busy || !!checking || !!unconfirmed}>
                {state.inProgress ? uiText('ادامهٔ شروع بسته') : uiText('شروع بستهٔ جدید')}
              </Button>
              {unconfirmed && !checking && <Button type="button" variant="outline" onClick={() => {
                setError('');
                setStatus(uiText('در حال بررسی نتیجهٔ همان درخواست…'));
                setChecking(unconfirmed);
              }}>{uiText("بررسی وضعیت بسته")}</Button>}
            </div>
          </div>
        </>
      )}
      {!state && !error && <p role="status" className="text-sm text-muted-foreground">{uiText("در حال دریافت سابقه و بستهٔ ثبت‌شده…")}</p>}
      {status && <p role="status" className="text-sm text-muted-foreground">{uiText(status)}</p>}
      {error && <p role="alert" className="text-sm tone-danger">{uiText(error)}</p>}
    </div>
  );
}