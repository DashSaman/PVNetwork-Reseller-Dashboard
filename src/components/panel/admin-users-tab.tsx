"use client";

import { translate as uiText, useLanguage as useDisplayLanguage } from "@/components/panel/language";

import { T } from "./language";
import { useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, expiryLabel, faNum, gbLabel, Spinner, StatusBadge } from "./shared";
import { Copy, RefreshCw } from "lucide-react";
import { CustomerRowTools, useCustomerMetadata } from "./customer-tools";
import { toast } from "@/hooks/use-toast";

type UserRow = {
  id: string; email: string; name: string | null; ownerId: string; ownerName: string;
  sourceUsername: string; adminManaged: boolean; trafficGB: number; subLink: string;
  usedGB: number | null; expiryTime: number | null; enable: boolean | null; lastSubFetch?: number | null;
};
type Result = { total:number;all:number;managed:number;page:number;owners:[string,string][];labels:string[];users: UserRow[]; pending: boolean; stale: boolean };

export function AdminUsersTab() {
  useDisplayLanguage();
  const [users, setUsers] = useState<UserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [owner, setOwner] = useState("");
  const reload = useRef<() => void>(() => {});
  const tools = useCustomerMetadata('admin', users, () => reload.current());
  const [labelFilter, setLabelFilter] = useState('');
  const [page, setPage] = useState(0);
  const [counts,setCounts] = useState({total:0,all:0,managed:0});
  const [owners,setOwners] = useState<[string,string][]>([]);
  const [labels,setLabels] = useState<string[]>([]);
  useEffect(() => {
    let disposed = false, running = false;
    async function load(live: boolean) {
      if (running) return;
      running = true;
      try {
        const r = await api<Result>(`/api/admin/users?${new URLSearchParams({page:String(page),q:query,owner,label:labelFilter,live:live?'1':'0'})}`, { signal: AbortSignal.timeout(15000) });
        if (disposed) return;
        if (!r.ok || !r.data) { setUsers(prev=>prev.map(u=>({...u,enable:null,expiryTime:null,usedGB:null,lastSubFetch:null}))); setError(r.error || uiText("اطلاعات دریافت نشد")); return; }
        const data = r.data;
        if (!Array.isArray(data.owners) || !Array.isArray(data.labels) || !Number.isInteger(data.total)) {
          setError(uiText('نسخهٔ فهرست به‌روز نیست. صفحه را دوباره بارگذاری کنید.')); return;
        }
        setUsers(data.users);
        setCounts({total:data.total,all:data.all,managed:data.managed});
        setOwners(data.owners); setLabels(data.labels);
        if (data.page !== page) setPage(data.page);
        setError(live && data.users.some(u=>u.enable===null) ? uiText("آمار بعضی حساب‌ها هنوز تأیید نشده است.") : "");
      } finally { running = false; if (!disposed) setLoading(false); }
    }
    reload.current = () => { void load(true); };
    const start = setTimeout(()=>{ void load(false).then(() => { if (!disposed) void load(true); }); }, query ? 250 : 0);
    const timer = setInterval(() => { if (document.visibilityState === "visible") void load(true); }, 15000);
    return () => { disposed = true; clearTimeout(start);clearInterval(timer); reload.current = () => {}; };
  }, [page, query, owner, labelFilter]);

  const lastPage = Math.max(0, Math.ceil(counts.total/15)-1), currentPage = Math.min(page,lastPage);

  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="font-bold"><T text="همهٔ کاربران"/></h2><p className="text-xs text-muted-foreground">{faNum(counts.all)} {uiText("کاربر ·")} {faNum(counts.managed)} {uiText("کاربر تحت مدیریت ادمین")}</p></div>
      <div className="flex flex-wrap gap-2">
        <Input aria-label={uiText("جستجوی کاربران")} placeholder={uiText("جستجوی نام یا کاربر...")} className="w-48" value={query} onChange={e => { setQuery(e.target.value); setPage(0); }} />
        <select aria-label={uiText("فیلتر مالک کاربران")} className="h-9 rounded-md border bg-background px-2 text-sm" value={owner} onChange={e => { setOwner(e.target.value); setPage(0); }}>
          <option value=""><T text="همهٔ مالک‌ها"/></option><option value="admin"><T text="تحت مدیریت ادمین"/></option>
          {owners.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <select aria-label={uiText("فیلتر گروه کاربران ادمین")} className="h-9 rounded-md border bg-background px-2 text-sm" value={labelFilter} onChange={e => { setLabelFilter(e.target.value);setPage(0); }}><option value=""><T text="همهٔ گروه‌ها"/></option>{labels.map(label => <option key={label} value={label}>{label}</option>)}</select>
        <Button variant="outline" size="icon" aria-label={uiText("به‌روزرسانی کاربران")} onClick={() => reload.current()}><RefreshCw className="h-4 w-4" /></Button>
      </div>
    </div>
    {error && <p className="text-sm text-muted-foreground" role="status">{uiText(error)}</p>}
    {loading ? <div className="flex justify-center p-10"><Spinner /></div> : <div className="rounded-xl border overflow-hidden">
      <Table className="pv-directory"><TableHeader><TableRow><TableHead><T text="کاربر"/></TableHead><TableHead><T text="پیگیری و گروه"/></TableHead><TableHead><T text="مدیریت"/></TableHead><TableHead><T text="مصرف / سهمیه"/></TableHead><TableHead><T text="انقضا"/></TableHead><TableHead><T text="وضعیت"/></TableHead><TableHead><T text="اشتراک"/></TableHead></TableRow></TableHeader>
        <TableBody>{users.map(u => <TableRow key={u.id}>
          <TableCell><div className="font-bold">{u.name || u.email}</div><div className="text-xs text-muted-foreground" dir="ltr">{u.email}</div></TableCell>
          <TableCell><CustomerRowTools user={u} meta={tools.data.get(u.id)} /></TableCell>
          <TableCell data-caption={uiText("مدیریت")}>{u.adminManaged ? <div className="space-y-1"><Badge variant="outline"><T text="تحت مدیریت ادمین"/></Badge><div className="text-xs text-muted-foreground">{uiText("از")} {u.sourceUsername}</div></div> : u.ownerName}</TableCell>
          <TableCell data-caption={uiText("مصرف / سهمیه")} className="whitespace-nowrap">{u.usedGB === null ? uiText("در حال دریافت") : gbLabel(u.usedGB)} / {u.trafficGB > 0 ? gbLabel(u.trafficGB) : uiText("نامحدود")}</TableCell>
          <TableCell data-caption={uiText("انقضا")} className="whitespace-nowrap">{u.expiryTime !== null && u.expiryTime < 0 ? uiText("پس از اولین اتصال") : expiryLabel(u.expiryTime).text}</TableCell>
          <TableCell><StatusBadge active={u.enable} /></TableCell>
          <TableCell><Button variant="ghost" size="icon" disabled={!u.subLink} aria-label={uiText("کپی اشتراک {0}", u.email)} onClick={async () => {
            try { await navigator.clipboard.writeText(u.subLink); toast({ title: uiText("لینک اشتراک کپی شد") }); }
            catch { toast({ title: uiText("کپی انجام نشد"), variant: "destructive" }); }
          }}><Copy className="h-4 w-4" /></Button></TableCell>
        </TableRow>)}{!users.length && <TableRow><TableCell colSpan={7} className="text-center py-8 text-muted-foreground">{uiText("کاربری پیدا نشد.")}</TableCell></TableRow>}</TableBody>
      </Table>
      <div className="flex flex-wrap justify-between items-center gap-2 border-t p-3 text-xs text-muted-foreground"><span>{faNum(counts.total)} {uiText("کاربر · صفحهٔ")} {faNum(currentPage + 1)} {uiText("از")} {faNum(lastPage + 1)}</span><div className="flex gap-2"><Button size="sm" variant="outline" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}><T text="قبلی"/></Button><Button size="sm" variant="outline" disabled={currentPage >= lastPage} onClick={() => setPage(currentPage + 1)}><T text="بعدی"/></Button></div></div>
    </div>}
  </div>;
}
