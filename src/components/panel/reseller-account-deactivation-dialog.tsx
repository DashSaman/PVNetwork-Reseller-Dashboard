"use client";

import { translate as uiText, useLanguage as useDisplayLanguage, displayDirection } from "@/components/panel/language";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, faNum, Spinner } from "./shared";
import type { ResellerInfo } from "./types";

export const DEACTIVATE_ACCOUNTS_LABEL = "غیرفعال‌سازی تمام اکانت‌های نمایندگی";
type Result = { email: string; status: "disabled" | "pending" | "absent"; reason?: string };
type Batch = { results: Result[]; next: string | null };

export function ResellerAccountDeactivationDialog({ reseller, onClose, onChanged }: {
  reseller: ResellerInfo; onClose: () => void; onChanged: () => void;
}) {
  useDisplayLanguage();
  const confirmId = useId();
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState(false);
  const [results, setResults] = useState<Result[]>([]);
  const [error, setError] = useState("");
  const disabled = results.filter(r => r.status === "disabled").length;
  const pending = results.filter(r => r.status === "pending");

  async function run() {
    if (busy || username !== reseller.username) return;
    setBusy(true);
    setFinished(false);
    setResults([]);
    setError("");
    let after: string | null = null;
    do {
      const response = await api<Batch>(
        "/api/admin/resellers/" + encodeURIComponent(reseller.id) + "/deactivate-accounts", {
          method: "POST", body: JSON.stringify({ username, after: after || undefined }),
        },
      );
      if (!response.ok || !response.data) {
        setError(response.error || uiText("ارتباط قطع شد. برای بررسی نتیجه و ادامه، دوباره تلاش کنید."));
        setBusy(false);
        onChanged();
        return;
      }
      const received = response.data.results;
      setResults(current => [...current, ...received]);
      after = response.data.next;
    } while (after);
    setBusy(false);
    setFinished(true);
    onChanged();
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto" dir={displayDirection()} showCloseButton={!busy}>
      <DialogHeader>
        <DialogTitle>{uiText(DEACTIVATE_ACCOUNTS_LABEL)}</DialogTitle>
        <DialogDescription>
          {uiText("اتصال کاربران")} <bdi>{reseller.username}</bdi> {uiText("قطع می‌شود و تمدید خودکارشان متوقف می‌شود. حساب‌ها، سهمیه، مصرف و تاریخ انقضا حفظ می‌شوند.")}
        </DialogDescription>
      </DialogHeader>
      {(!finished || pending.length > 0) && <div className="space-y-2">
        <p className="text-sm text-muted-foreground">{faNum(reseller.usersCount)} {uiText("حساب در فهرست پنل")}</p>
        <Label htmlFor={confirmId}>{uiText("نام کاربری نماینده برای تأیید")}</Label>
        <Input id={confirmId} dir="ltr" autoComplete="off" disabled={busy} placeholder={reseller.username}
          value={username} onChange={event => setUsername(event.target.value)} />
      </div>}
      {(busy || finished || results.length > 0) && <p className="text-sm" role="status">
        {busy && uiText("در حال بررسی و غیرفعال‌سازی… ")}
        {finished && disabled === 0 && pending.length === 0 ? uiText("حسابی برای غیرفعال‌سازی پیدا نشد.") : faNum(disabled) + uiText(" حساب غیرفعال تأیید شد.")}
        {pending.length > 0 && uiText(" وضعیت ") + faNum(pending.length) + uiText(" حساب هنوز تأیید نشده است.")}
      </p>}
      {error && <p className="text-sm text-destructive" role="alert">{uiText(error)}</p>}
      {finished && pending.length > 0 && <ul className="max-h-32 space-y-2 overflow-auto rounded-md border p-3 text-xs">
        {pending.map((r, i) => <li key={r.email + i}><bdi className="break-all font-medium">{r.email}</bdi> <span className="text-muted-foreground">{uiText(r.reason ?? '')}</span></li>)}
      </ul>}
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={onClose}>{finished || error ? uiText("بستن") : uiText("انصراف")}</Button>
        {(!finished || pending.length > 0) && <Button variant="destructive" disabled={busy || username !== reseller.username} onClick={() => void run()}>
          {busy && <Spinner className="h-4 w-4" />}
          {pending.length > 0 || error ? uiText("تلاش دوباره") : uiText("تأیید غیرفعال‌سازی")}
        </Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
