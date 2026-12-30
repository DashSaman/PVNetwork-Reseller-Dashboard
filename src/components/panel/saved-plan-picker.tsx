"use client";

import { translate as uiText, useLanguage as useDisplayLanguage } from "@/components/panel/language";

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api } from './shared';
import type { SavedResellerPlan } from '@/lib/reseller-plan-model';

export function SavedPlanPicker({ onApply, draft, disabled }: {
  onApply: (plan: SavedResellerPlan) => void; draft: Omit<SavedResellerPlan, 'id' | 'name'>; disabled: boolean;
}) {
  useDisplayLanguage();
  const [plans, setPlans] = useState<SavedResellerPlan[]>([]);
  const [selected, setSelected] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const reload = useCallback(async () => {
    const r = await api<{ plans: SavedResellerPlan[] }>('/api/reseller/plans');
    if (r.ok && Array.isArray(r.data?.plans)) setPlans(r.data.plans);
    else setNotice(r.error || uiText('بسته‌ها دریافت نشدند'));
  }, []);
  useEffect(() => { void reload(); }, [reload]);

  async function save() {
    if (plans.some(plan => plan.name === label.trim()) && !window.confirm(uiText('تنظیمات این بسته به‌روزرسانی شود؟'))) return;
    setBusy(true);
    const r = await api<{ plan: SavedResellerPlan }>('/api/reseller/plans', { method: 'POST',
      body: JSON.stringify({ ...draft, name: label }) });
    if (r.ok && r.data) { setSelected(r.data.plan.id); await reload(); }
    setNotice(r.ok ? uiText('بسته ذخیره شد') : r.error || uiText('بسته ذخیره نشد'));
    setBusy(false);
  }

  async function remove() {
    if (!window.confirm(uiText('این بسته از فهرست بسته‌های آماده برداشته شود؟'))) return;
    setBusy(true);
    const r = await api('/api/reseller/plans?id=' + encodeURIComponent(selected), { method: 'DELETE' });
    if (r.ok) { setSelected(''); await reload(); }
    setNotice(r.ok ? uiText('بسته حذف شد') : r.error || uiText('بسته حذف نشد'));
    setBusy(false);
  }

  return <section className="space-y-2 pt-2 min-w-0">
    {plans.length > 0 && <div className="flex flex-wrap gap-2">
      <select aria-label={uiText("انتخاب بستهٔ آماده")} className="min-w-32 grow rounded-md border bg-background p-2 text-sm" value={selected} disabled={disabled || busy} onChange={e => {
        const plan = plans.find(item => item.id === e.target.value);
        setSelected(e.target.value);
        if (plan) { setLabel(plan.name); onApply(plan); }
      }}>
        <option value="">{uiText("انتخاب بسته")}</option>
        {plans.map(plan => <option key={plan.id} value={plan.id}>{plan.name} · {plan.trafficGB} {uiText("گیگ ·")} {plan.days} {uiText("روز")}</option>)}
      </select>
      <Button type="button" variant="outline" size="sm" disabled={disabled || busy || !selected} onClick={() => void remove()}>{uiText("حذف بسته")}</Button>
    </div>}
    <div className="flex flex-wrap gap-2">
      <Input aria-label={uiText("نام بستهٔ آماده")} placeholder={uiText("نام بسته")} className="min-w-32 flex-1" value={label} maxLength={60} onChange={e => setLabel(e.target.value)} />
      <Button type="button" size="sm" variant="outline" disabled={disabled || busy || !label.trim() || !(draft.days > 0) || !(draft.trafficGB > 0) || !draft.refs.length} onClick={() => void save()}>{uiText("ذخیره از فرم")}</Button>
    </div>
    {notice && <p role="status" className="text-xs">{uiText(notice)}</p>}
  </section>;
}
