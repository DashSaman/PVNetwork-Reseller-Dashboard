'use client';

import { translate as uiText, useLanguage as useDisplayLanguage, displayDirection } from "@/components/panel/language";

import { T } from "./language";
import { useState } from 'react';
import { Folder, Pencil, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, faNum } from './shared';

export type SubscriptionGroup = { id: string; name: string; emails: string[] };
export const groupsEndpoint = '/api/reseller/subscription-groups';

type Props = {
  groups: SubscriptionGroup[];
  filter: string;
  onFilter: (id: string) => void;
  selected: string[];
  onChanged: (groups: SubscriptionGroup[]) => void;
};

export function SubscriptionGroupTools({ groups, filter, onFilter, selected, onChanged }: Props) {
  useDisplayLanguage();
  const [open, setOpen] = useState(false);
  const [groupId, setGroupId] = useState('');
  const [newName, setNewName] = useState('');
  const [rename, setRename] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const current = groups.find(g => g.id === groupId) ?? groups[0];
  const members = new Set(current?.emails);
  const toAdd = selected.filter(email => !members.has(email));
  const toRemove = selected.filter(email => members.has(email));

  async function change(action: 'create' | 'rename' | 'delete' | 'add' | 'remove') {
    if (busy) return;
    setBusy(true);
    setFeedback('');
    setError('');
    const response = await api<{ groups: SubscriptionGroup[] }>(groupsEndpoint, {
      method: 'POST',
      body: JSON.stringify({ action, id: current?.id, name: action === 'create' ? newName : rename,
        emails: action === 'add' ? toAdd : action === 'remove' ? toRemove : undefined }),
    });
    setBusy(false);
    if (!response.ok || !response.data) {
      setError(response.error || uiText('تغییر گروه ذخیره نشد'));
      return;
    }
    const next = response.data.groups;
    onChanged(next);
    if (action === 'create') {
      setGroupId(next.find(g => !groups.some(old => old.id === g.id))?.id ?? '');
      setNewName('');
    }
    if (action === 'delete' && current?.id === filter) onFilter('');
    setRename(null);
    setConfirmDelete(false);
    setFeedback(action === 'create' ? uiText('گروه ساخته شد.') : action === 'delete' ? uiText('گروه حذف شد.') : uiText('تغییر گروه ذخیره شد.'));
  }

  return <>
    <Button size="sm" variant="outline" onClick={() => {
      setGroupId(filter); setError(''); setFeedback(''); setRename(null); setConfirmDelete(false); setOpen(true);
    }}><Folder className="size-4" /> <T text="گروه‌های اشتراک"/></Button>
    <select aria-label={uiText("فیلتر گروه اشتراک")} className="h-9 max-w-full rounded-lg border bg-background px-2 text-xs"
      value={filter} onChange={event => onFilter(event.target.value)}>
      <option value="">{uiText("همهٔ گروه‌های اشتراک")}</option>
      <option value="ungrouped">{uiText("اشتراک‌های بدون گروه")}</option>
      {groups.map(g => <option key={g.id} value={g.id}>{g.name} ({faNum(g.emails.length)})</option>)}
    </select>
    <Dialog open={open} onOpenChange={value => { if (!busy) setOpen(value); }}>
      <DialogContent dir={displayDirection()} className="max-h-[90dvh] overflow-y-auto" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle><T text="گروه‌های اشتراک"/></DialogTitle>
          <DialogDescription>{uiText("با تیک‌زدن ردیف اشتراک‌ها، می‌توانید آن‌ها را به یک یا چند گروه اضافه کنید.")}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-2" onSubmit={event => { event.preventDefault(); void change('create'); }}>
          <Label htmlFor="subscription-group-name">{uiText("نام گروه جدید")}</Label>
          <div className="flex flex-wrap gap-2">
            <Input id="subscription-group-name" className="min-w-24 flex-1" maxLength={40} value={newName} disabled={busy}
              onChange={event => setNewName(event.target.value)} />
            <Button disabled={busy || !newName.trim()}>{uiText("ساخت گروه")}</Button>
          </div>
        </form>
        {current && <section className="grid min-w-0 gap-3 border-t pt-3">
          <Label htmlFor="subscription-group-id">{uiText("گروه برای مدیریت")}</Label>
          <select id="subscription-group-id" className="h-10 min-w-0 w-full rounded-md border bg-background px-2 text-sm"
            value={current.id} disabled={busy} onChange={event => {
              setGroupId(event.target.value); setRename(null); setConfirmDelete(false); setFeedback(''); setError('');
            }}>
            {groups.map(g => <option key={g.id} value={g.id}>{g.name} ({faNum(g.emails.length)})</option>)}
          </select>
          <p className="text-sm text-muted-foreground">{faNum(selected.length)} {uiText("اشتراک انتخاب شده است.")}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" className="h-auto whitespace-normal py-2" disabled={busy || !toAdd.length} onClick={() => void change('add')}>{uiText("افزودن انتخاب‌شده‌ها")}</Button>
            <Button size="sm" variant="outline" className="h-auto whitespace-normal py-2" disabled={busy || !toRemove.length} onClick={() => void change('remove')}>{uiText("خارج‌کردن انتخاب‌شده‌ها")}</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => { onFilter(current.id); setOpen(false); }}>{uiText("نمایش اعضا")}</Button>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setRename(current.name); setConfirmDelete(false); }}><Pencil className="size-4" /> {uiText("تغییر نام")}</Button>
            <Button size="sm" variant="ghost" className="text-destructive" disabled={busy} onClick={() => { setConfirmDelete(true); setRename(null); }}><Trash2 className="size-4" /> {uiText("حذف گروه")}</Button>
          </div>
          {rename !== null && <form className="grid gap-2" onSubmit={event => { event.preventDefault(); void change('rename'); }}>
            <Label htmlFor="subscription-group-rename">{uiText("نام تازهٔ گروه")}</Label>
            <Input id="subscription-group-rename" maxLength={40} value={rename} disabled={busy} onChange={event => setRename(event.target.value)} />
            <Button className="w-fit" disabled={busy || !rename.trim() || rename.trim() === current.name}>{uiText("ذخیرهٔ نام")}</Button>
          </form>}
          {confirmDelete && <div className="grid gap-2">
            <p className="text-sm break-words">{uiText("گروه «")}{current.name}{uiText("» حذف می‌شود و اشتراک‌های آن در فهرست کاربران باقی می‌مانند.")}</p>
            <Button variant="destructive" className="w-fit" disabled={busy} onClick={() => void change('delete')}>{uiText("تأیید حذف گروه")}</Button>
          </div>}
        </section>}
        {feedback && <p className="text-sm" role="status">{feedback}</p>}
        {error && <p className="text-sm text-destructive" role="alert">{uiText(error)}</p>}
        <DialogFooter><Button variant="outline" disabled={busy} onClick={() => setOpen(false)}><T text="بستن"/></Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
