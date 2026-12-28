"use client";

import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { api } from "./shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

type Warning = { level: number; text: string };

export function CreditAlerts() {
  const [warnings, setWarnings] = useState<Warning[]>([]);
  useEffect(() => {
    let alive = true;
    let busy = false;
    async function refresh() {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const response = await api<{ warnings: Warning[] }>('/api/credit-alerts');
        if (alive) setWarnings(response.data?.warnings || []);
      } finally { busy = false; }
    }
    void refresh();
    const timer = setInterval(refresh, 15000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  return warnings.length ? <div role="status" className="mb-4 space-y-2">
    {warnings.map(w => <div key={w.text} className={'flex items-start gap-2 rounded-xl border p-3 text-sm leading-6 break-words ' +
      (w.level === 5 ? 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300' : 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300')}>
      <AlertTriangle className="mt-1 h-4 w-4 shrink-0" /><span className="min-w-0 break-all">{w.text}</span>
    </div>)}
  </div> : null;
}

type Config = { chatId: string; configured: boolean };
const route = '/api/admin/credit-telegram';

export function CreditTelegramSettings() {
  const [config, setConfig] = useState<Config>();
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    void api<Config>(route).then(r => {
      if (r.ok) setConfig(r.data);
      else setNotice('دریافت تنظیمات ناموفق بود. صفحه را تازه کنید.');
    });
  }, []);
  async function save(enabled: boolean) {
    if (!config || busy) return;
    setBusy(true);
    setNotice('');
    const r = await api<Config>(route, { method: 'PUT', body: JSON.stringify({ enabled, token, chatId: config.chatId }) });
    if (r.ok && r.data) {
      setConfig(r.data);
      setToken('');
      setNotice(enabled ? 'پیام آزمایشی ارسال و تنظیمات ذخیره شد.' : 'ارسال به مدیر خاموش شد.');
    } else setNotice(r.error || 'ذخیره انجام نشد.');
    setBusy(false);
  }
  return <Card className="card-soft">
    <CardHeader><CardTitle className="text-base">هشدار اعتبار نماینده‌ها در تلگرام مدیر</CardTitle></CardHeader>
    <CardContent className="space-y-3">
      <p className="text-sm leading-6">برای دریافت هشدار ۱۰٪ و ۵٪، ابتدا در ربات خودتان Start بزنید. هر نماینده مقصد خودش را در تنظیمات حساب ثبت می‌کند.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">توکن ربات
          <Input type="password" dir="ltr" autoComplete="new-password" value={token} disabled={busy || !config}
            placeholder={config?.configured ? 'برای حفظ توکن خالی بگذارید' : 'توکن از BotFather'} onChange={e => setToken(e.target.value)} />
        </label>
        <label className="text-sm">شناسهٔ عددی چت خصوصی مدیر
          <Input dir="ltr" inputMode="numeric" value={config?.chatId || ''} disabled={busy || !config}
            onChange={e => config && setConfig({ ...config, chatId: e.target.value })} />
        </label>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button disabled={!config || busy} onClick={() => void save(true)}>ارسال آزمایشی و ذخیره</Button>
        {config?.configured && <Button variant="outline" disabled={busy} onClick={() => void save(false)}>قطع اعلان مدیر</Button>}
      </div>
      {notice && <p role="status" className="text-sm">{notice}</p>}
    </CardContent>
  </Card>;
}
