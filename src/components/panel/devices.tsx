"use client";

import { translate as uiText, useLanguage as useDisplayLanguage } from "@/components/panel/language";
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {api,faDate} from './shared';
import {T} from './language';
type Device={id:string;device:string;current:boolean;createdAt:number};
export function Devices() {
  useDisplayLanguage();
  const [devices,setDevices]=useState<Device[]>([]);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  async function load(id?:string) {
    if(busy)return;
    setBusy(true);setError('');
    try {
      if(id) {
        const r=await api('/api/auth/devices',{method:'DELETE',body:JSON.stringify({id})});
        if(!r.ok){setError(r.error || uiText('عملیات تأیید نشد'));return;}
      }
      const result=await api<{devices:Device[]}>('/api/auth/devices');
      if(!result.ok || !Array.isArray(result.data?.devices)){setError(uiText('فهرست نشست‌ها دریافت نشد'));return;}
      setDevices(result.data.devices);
    } finally {setBusy(false);}
  }
  return <details className="rounded-xl border p-4 text-sm" onToggle={e=>{if(e.currentTarget.open)void load();}}>
    <summary className="cursor-pointer font-semibold"><T text="نشست‌های ورود"/></summary>
    <p className="my-2 text-xs text-muted-foreground">{uiText("نشست‌های ثبت‌شده پس از این به‌روزرسانی تا زمان خروج یا انقضا نمایش داده می‌شوند.")}</p>
    {devices.map(d=><div key={d.id} className="flex flex-wrap gap-2 items-center justify-between border-t py-2">
      <span>{d.device} · {faDate(d.createdAt)}</span>
      {d.current?<T text="همین دستگاه"/>:<Button size="sm" disabled={busy} variant="outline" onClick={()=>void load(d.id)}><T text="خروج دستگاه دیگر"/></Button>}
    </div>)}
    {error && <p role="alert">{uiText(error)}</p>}
    <Button size="sm" disabled={busy} variant="outline" onClick={()=>void load()}><T text="به‌روزرسانی"/></Button>
  </details>
}
