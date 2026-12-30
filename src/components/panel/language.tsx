"use client";

import {useEffect, useState, useSyncExternalStore} from 'react';
import {Languages} from 'lucide-react';
import {Dialog, DialogContent, DialogTitle, DialogTrigger} from '@/components/ui/dialog';
import {Button} from '@/components/ui/button';
import { formatMessage, type Messages } from './messages/format';

const languages = ['fa','en','ar','tr','ru'] as const;
const names = ['فارسی','English','العربية','Türkçe','Русский'];
const locales = ['fa-IR','en-US','ar-EG','tr-TR','ru-RU'];
type Language = typeof languages[number];
const loaders = {
  en: () => import('./messages/en.json'),
  ar: () => import('./messages/ar.json'),
  tr: () => import('./messages/tr.json'),
  ru: () => import('./messages/ru.json'),
};
const fallback = 'fa:persian';
const listeners = new Set<()=>void>();
let preference = fallback;
let messages: Messages = {};
let generation = 0;
const subscribe = (fn:()=>void) => {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
};
export const useLanguage = () => useSyncExternalStore(subscribe, () => preference, () => fallback);
function index() { return Math.max(0, languages.findIndex(l=>l===preference.split(':')[0])); }
export const displayLocale = () => locales[index()];
export const displayDirection = () => ['fa','ar'].includes(languages[index()]) ? 'rtl' : 'ltr';
export const displayCalendar = () => preference.endsWith(':gregory') ? 'gregory' : 'persian';

// Only UI-owned strings are passed here. Dynamic values are never looked up.
export function translate(text: string, ...args: unknown[]): string {
  return formatMessage(messages, text, args);
}
export function T({text}:{text:string}) {
  useLanguage();
  return <>{translate(text)}</>;
}

async function apply(value:string) {
  const request = ++generation;
  if (!/^(fa|en|ar|tr|ru):(gregory|persian)$/.test(value)) value=fallback;
  const lang = value.split(':')[0] as Language;
  const next = lang==='fa' ? {} : (await loaders[lang]()).default;
  if (request!==generation) return false;
  messages=next;
  preference=value;
  document.documentElement.lang=lang;
  document.documentElement.dir=displayDirection();
  listeners.forEach(fn=>fn());
  return true;
}

export function LanguagePicker({owner='guest'}:{owner?:string}) {
  const value=useLanguage(), key='pv-display-v1:'+owner;
  const [failed,setFailed]=useState(false);
  const [pending,setPending]=useState('');
  useEffect(()=>{
    let stored=fallback;
    try {
      stored=localStorage.getItem(key) || localStorage.getItem('pv-display-v1:guest') || fallback;
    } catch { /* Storage is optional. */ }
    void apply(stored).catch(()=>setFailed(true));
    return ()=>{ ++generation; };
  },[key]);
  async function choose(next:string) {
    setFailed(false);
    setPending(next);
    try {
      if (await apply(next)) {
        try { localStorage.setItem(key,next); } catch { /* Keep in-memory preference. */ }
      }
    } catch { setFailed(true); }
    finally { setPending(prev=>prev===next?'':prev); }
  }
  return <Dialog>
    <DialogTrigger asChild><Button variant="outline" size="icon" className="shrink-0 h-9 w-9" aria-label="زبان / Language"><Languages className="h-4 w-4"/></Button></DialogTrigger>
    <DialogContent className="w-[min(92vw,24rem)]">
      <DialogTitle>زبان / Language</DialogTitle>
      <div className="grid gap-2" aria-busy={!!pending}>
        {languages.map((lang,i)=><Button key={lang} lang={lang} aria-pressed={i===index()} variant={i===index()?'default':'outline'}
          onClick={()=>choose(lang+':'+(lang==='fa'?'persian':'gregory'))}>{names[i]}{pending.startsWith(lang+':')?'…':''}</Button>)}
        <select className="min-w-0 max-w-full rounded border bg-background p-2" disabled={!!pending} aria-label="تقویم / Calendar" value={displayCalendar()} onChange={e=>choose(value.split(':')[0]+':'+e.target.value)}>
          <option value="persian">{translate('تقویم شمسی')}</option><option value="gregory">{translate('تقویم میلادی')}</option>
        </select>
        {failed && <p role="alert" className="text-sm tone-danger">بارگیری زبان ناموفق بود. دوباره تلاش کنید. / Language unavailable. Please retry.</p>}
      </div>
    </DialogContent>
  </Dialog>;
}
