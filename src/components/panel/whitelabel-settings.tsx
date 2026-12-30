"use client";

import { useEffect, useState } from "react";
import { BadgeCheck, Check, Copy, ExternalLink, Globe, Loader2, Palette } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/browser-api";
import { translate as uiText, useLanguage } from "./language";
import type { Provider } from "@/lib/whitelabel-domain";

const endpoint = '/api/reseller/whitelabel';
type Settings = {
  brandName: string | null; customDomain: string | null; activeDomain: string | null; hasApprovedDomain: boolean;
  verifyToken: string | null; domainVerified: boolean; provider: Provider; canVerify: boolean;
  subHost?: string; subPort?: number; subPrefix?: string;
};
type Saved = { whitelabel: Settings };

// Keep leading underscores and trailing punctuation in their DNS order in RTL text.
function withLiteral(message: string, value: string) {
  const [before, after] = message.split('{0}');
  return <>{before}<bdi dir="ltr">{value}</bdi>{after}</>;
}

function SetupGuide({ direct }: { direct: boolean }) {
  const steps = [
    withLiteral(uiText('یک زیردامنهٔ آزاد از دامنهٔ خودتان بنویسید، مثلاً {0}. فقط نام را وارد کنید، بدون پورت و مسیر.'), 'sub.example.com'),
    uiText('جایی را انتخاب کنید که رکوردهای DNS شما در آن مدیریت می‌شوند. «ذخیره تنظیمات برند» را بزنید تا دو کارت مخصوص شما ظاهر شود.'),
    uiText('در پنل سرویس‌دهنده، دامنهٔ اصلی را باز کنید. یک رکورد TXT و یک CNAME بسازید. زیر هر کادر نوشته‌ایم متن را کجا بچسبانید. هر رکورد را جدا ذخیره کنید.'),
    direct ? uiText('پروکسی خاموش باشد. مبدأ باید گواهی معتبر همین زیردامنه را داشته باشد.')
      : uiText('در تنظیمات CDN فقط برای همین زیردامنه، HTTPS و پروکسی را روشن کنید. میزبان و پورت را از بخش «اتصال امن» بردارید و کش را خاموش کنید.'),
    uiText('بعد از انتشار رکوردها به همین صفحه برگردید و «بررسی و تأیید دامنه» را بزنید. وقتی «دامنهٔ فعال» را کنار نام دامنه دیدید، لینک یک اشتراک آزمایشی را امتحان کنید.'),
  ];
  return <details className="rounded-xl border border-brand/30 bg-brand-soft px-4">
    <summary className="cursor-pointer py-3 font-semibold text-brand-deep">
      {uiText('راهنمای قدم‌به‌قدم اتصال دامنه')}
    </summary>
    <div className="space-y-3 pb-4">
      <p>{uiText('فقط نام برند را عوض می‌کنید؟ نام جدید را بنویسید و ذخیره کنید. کادر دامنه را تغییر ندهید.')}</p>
      <ol className="list-decimal space-y-2 ps-5 marker:font-bold marker:text-brand-deep">
        {steps.map((step, index) => <li key={index}>{step}</li>)}
      </ol>
      <GuideLink />
    </div>
  </details>;
}

function GuideLink() {
  return <a className="inline-flex items-center gap-1 font-semibold text-brand-deep underline underline-offset-4"
    href="/guide/reseller-operations#برند-و-دامنه-اختصاصی" target="_blank" rel="noopener noreferrer">
    {uiText('نمونهٔ تکمیل فرم آروان و پارس‌پک (فارسی)')}<ExternalLink aria-hidden className="size-4 shrink-0" />
  </a>;
}

function CopyField({ label, value, destination, record }: {
  label: string; value: string; destination?: string; record?: 'TXT' | 'CNAME';
}) {
  const [copied, setCopied] = useState<boolean | null>(null);
  useEffect(() => { setCopied(null); }, [value]);
  return <div className="min-w-0 space-y-1">
    <div className="text-xs text-muted-foreground">{label}</div>
    <div className="flex items-center rounded-lg border bg-background ps-3">
      <code className="min-w-0 flex-1 select-all break-all py-2 text-left text-xs" dir="ltr">{value}</code>
      <Button variant="ghost" size="icon" className="shrink-0" aria-label={[uiText('کپی'), record, label].filter(Boolean).join(' ')}
        onClick={async () => {
          try { await navigator.clipboard.writeText(value); setCopied(true); }
          catch { setCopied(false); }
        }}>{copied ? <Check className="size-4 tone-ok" /> : <Copy className="size-4" />}</Button>
    </div>
    {destination && <p className="text-xs font-medium text-brand-deep">{destination}</p>}
    {copied === true && <span role="status" className="sr-only">{uiText('کپی شد')}</span>}
    {copied === false && <p role="status" className="text-xs tone-warn">{uiText('متن را انتخاب و کپی کنید.')}</p>}
  </div>;
}

export function BrandTab({ reload }: { reload: () => void }) {
  useLanguage();
  const [saved, setSaved] = useState<Settings>();
  const [name, setName] = useState('');
  const [domain, setDomain] = useState('');
  const [provider, setProvider] = useState<Provider>('arvan');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [zone, setZone] = useState('');
  const [checking, setChecking] = useState(false);
  const [attempt, setAttempt] = useState(0);

  function accept(settings: Settings) {
    setSaved(settings); setName(settings.brandName || '');
    setDomain(settings.customDomain || ''); setZone(settings.customDomain?.split('.').slice(1).join('.') || ''); setProvider(settings.provider);
  }
  useEffect(() => {
    const controller = new AbortController();
    void api<Saved>(endpoint, { signal: controller.signal, cache: 'no-store' }).then(r => {
      if (controller.signal.aborted) return;
      if (r.ok && r.data?.whitelabel) accept(r.data.whitelabel);
      else setError(r.error || 'خطا در دریافت داده‌ها');
    });
    return () => controller.abort();
  }, [attempt]);

  if (!saved) return <div className="grid justify-items-center gap-3 p-8 text-center">
    {error ? <><p role="alert">{uiText(error)}</p>
      {error === 'وایت‌لیبل برای حساب شما غیرفعال است' && <><p>{uiText('برای فعال‌سازی برند و دامنه اختصاصی با مدیر سامانه تماس بگیرید.')}</p><GuideLink /></>}
      <Button variant="outline" onClick={() => {setError(''); setAttempt(n => n + 1);}}>{uiText('تلاش مجدد')}</Button></>
      : <Loader2 className="size-5 animate-spin"/>}
  </div>;

  const dirty = domain.trim() !== (saved.customDomain || '') || provider !== saved.provider;
  const changed = dirty || name.trim() !== (saved.brandName || '');
  const active = saved.activeDomain;
  const host = saved.customDomain;
  const shortName = host && zone && host.endsWith('.' + zone) ? host.slice(0, -zone.length - 1) : host;
  const direct = provider === 'direct';
  const nameHint = provider === 'arvan' ? uiText('در کادر «عنوان» آروان بچسبانید.')
    : provider === 'parspack' ? uiText('در کادر «نام هاست» پارس‌پک بچسبانید.')
    : uiText('در کادر نام (Name) بچسبانید.');
  const valueHint = provider === 'arvan' ? uiText('در کادر «مقدار» آروان بچسبانید.')
    : provider === 'parspack' ? uiText('در کادر Data پارس‌پک بچسبانید.')
    : uiText('در کادر محتوا یا مقصد (Content / Target) بچسبانید.');
  const choices = {
    arvan: uiText('ابر آروان'), parspack: uiText('پارس‌پک'), cloudflare: 'Cloudflare', direct: uiText('فقط DNS'),
  };
  const doc = provider === 'arvan' ? 'https://docs.arvancloud.ir/fa/cdn/dns-records/adding-records/'
    : provider === 'parspack' ? 'https://docs.parspack.com/cdn/change-domain-dns/' : null;
  function reset() { setError(''); setNotice(''); }
  async function submit(verify: boolean) {
    if (busy || !saved) return;
    const remove = !verify && !domain.trim() && saved.hasApprovedDomain;
    if (remove && !window.confirm(uiText('دامنهٔ فعال حذف شود و لینک‌ها به آدرس اصلی برگردند؟'))) return;
    reset(); setChecking(verify); setBusy(true);
    const response = await api<Saved>(endpoint, {
      method: verify ? 'POST' : 'PUT',
      body: JSON.stringify(verify ? { customDomain: saved.customDomain, verifyToken: saved.verifyToken }
        : { brandName: name, customDomain: domain, provider, previousToken: saved.verifyToken, remove }),
    });
    setBusy(false);
    if (!response.ok || !response.data?.whitelabel) {
      setError(response.error || 'خطا در دریافت داده‌ها'); return;
    }
    accept(response.data.whitelabel);
    setNotice(verify ? 'وایت‌لیبل فعال' : 'تنظیمات برند ذخیره شد');
    reload();
  }

  return <section className="mx-auto max-w-3xl space-y-4 text-sm leading-6 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 text-lg font-bold"><Palette className="size-5 text-brand-deep" />{uiText('برند و دامنه اختصاصی (وایت‌لیبل)')}</h2>
      {active && <span className="inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2 py-1 text-xs tone-ok">
        <BadgeCheck className="size-4 shrink-0"/>{uiText('دامنهٔ فعال')} <bdi dir="ltr">{active}</bdi>
      </span>}
    </div>
    <SetupGuide direct={direct} />
    <div className="card-soft space-y-4 rounded-2xl border bg-card p-4 sm:p-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="min-w-0 space-y-2">
          <Label htmlFor="brand-name">{uiText('نام برند پنل شما')}</Label>
          <Input id="brand-name" disabled={busy} maxLength={60} placeholder={uiText('فروشگاه نت برتر')}
            value={name} onChange={e => {reset(); setName(e.target.value);}}/>
          <p className="text-xs text-muted-foreground">{uiText('پیش‌نمایش:')} <bdi>{name || uiText('پنل نمایندگی')}</bdi></p>
        </div>
        <div className="min-w-0 space-y-2">
          <Label htmlFor="brand-domain">{uiText('زیردامنهٔ اشتراک (اختیاری)')}</Label>
          <Input id="brand-domain" className="latin-input" dir="ltr" spellCheck={false} autoCapitalize="none" inputMode="url"
            disabled={busy} value={domain} onChange={e => {reset(); setDomain(e.target.value);}} placeholder="sub.myshop.ir"/>
          <p className="text-xs text-muted-foreground">{uiText('برای تغییر نام برند نیازی به دامنه نیست.')}</p>
        </div>
      </div>
      {domain.trim() && <fieldset disabled={busy} className="min-w-0 space-y-2">
        <legend className="font-semibold">{uiText('DNS دامنه را کجا مدیریت می‌کنید؟')}</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {(Object.keys(choices) as Provider[]).map(id => <button key={id} type="button" aria-pressed={provider === id}
            onClick={() => {reset(); setProvider(id);}}
            className="min-h-11 rounded-xl border px-1 text-sm font-medium aria-pressed:border-brand aria-pressed:bg-brand-soft aria-pressed:text-brand-deep">
            {provider === id && <Check className="me-1 inline size-3.5"/>}{choices[id]}
          </button>)}
        </div>
      </fieldset>}
      <Button className="brand-gradient w-full font-bold text-white" disabled={busy} onClick={() => submit(false)}>
        {busy && <Loader2 className="size-4 animate-spin"/>}{uiText('ذخیره تنظیمات برند')}
      </Button>
      {(dirty || (!saved.canVerify && !saved.domainVerified)) && !!domain.trim() && <p className="text-xs tone-warn">{uiText('برای دیدن رکوردهای جدید، ابتدا ذخیره کنید.')}</p>}
      {error && !checking && <p role="alert" className="rounded-xl border p-3 tone-danger">{uiText(error)}</p>}
      {notice && <p role="status" className="tone-ok">{uiText(notice)}</p>}
    </div>
    {host && !dirty && saved.subHost && (saved.domainVerified || saved.canVerify) && <>
      <div className="space-y-1 rounded-xl border bg-brand-soft p-3 text-xs">
        <p className="font-semibold">{uiText('نمونهٔ لینک اشتراک')}</p>
        <code dir="ltr" className="block break-all text-left">https://{host}{direct && saved.subPort !== 443 ? ':' + saved.subPort : ''}{saved.subPrefix}/xxxxxxxx</code>
      </div>
      {!saved.domainVerified && saved.verifyToken && <div className="card-soft space-y-4 rounded-2xl border bg-card p-4 sm:p-5">
        <h3 className="flex items-center gap-2 font-bold"><Globe className="size-4 shrink-0"/>{uiText('این دو رکورد را در DNS بسازید')}</h3>
        <p>{provider === 'arvan' ? uiText('شبکه توزیع محتوا ← دامنه ← رکوردهای DNS ← افزودن رکورد')
          : provider === 'parspack' ? uiText('CDN ← مدیریت CDN ← DNS ← ایجاد DNS جدید')
          : uiText('دامنه را باز کنید و به بخش رکوردهای DNS بروید.')}</p>
        <p className="text-sm">{uiText('دامنهٔ انتخابی در پنل DNS')} <bdi dir="ltr" className="font-semibold">{zone}</bdi></p>
        {doc && <a className="inline-flex items-center gap-1 font-semibold text-brand-deep underline" href={doc} target="_blank" rel="noopener noreferrer">
          {uiText('راهنمای سرویس‌دهنده')}<ExternalLink className="size-3.5"/></a>}
        <p className="text-xs text-muted-foreground">{uiText('اگر پنل پسوند دامنه را اضافه می‌کند، فقط نام کوتاه را وارد کنید. نام کامل زیر هر رکورد آمده است.')}</p>
        {host.split('.').length > 3 && <label className="block space-y-1">
          <span>{uiText('دامنه‌ای که در پنل DNS ثبت کرده‌اید')}</span>
          <select className="block min-h-10 w-full rounded-md border bg-background px-2" dir="ltr"
            value={zone} onChange={e => setZone(e.target.value)}>
            {host.split('.').slice(1, -1).map((_, i) => {
              const suffix = host.split('.').slice(i + 1).join('.');
              return <option key={suffix}>{suffix}</option>;
            })}
          </select>
        </label>}
        {(['TXT', 'CNAME'] as const).map(type => {
          const prefix = type === 'TXT' ? '_pvnet.' : '';
          return <div key={type} className="space-y-2 rounded-xl border bg-muted/30 p-3">
            <h4 className="font-bold">{type === 'TXT' ? uiText('۱. تأیید مالکیت با TXT') : uiText('۲. اتصال زیردامنه با CNAME')}</h4>
            <p className="text-xs">{type === 'TXT'
              ? withLiteral(uiText('نوع رکورد را TXT بگذارید. مقدار را از ابتدای {0} تا آخر کپی کنید.'), 'pvnet-verify=')
              : withLiteral(uiText('رکورد دیگری از نوع CNAME بسازید. فقط نام میزبان را کپی کنید، بدون {0} و پورت.'), 'https://')}</p>
            <div className="grid min-w-0 gap-3 sm:grid-cols-[1fr_2fr]">
              <CopyField record={type} destination={nameHint} label={uiText('نام کوتاه')} value={prefix + shortName}/>
              <CopyField record={type} destination={valueHint} label={uiText('مقدار')} value={type === 'TXT' ? 'pvnet-verify=' + saved.verifyToken : saved.subHost!}/>
            </div>
            <CopyField record={type} destination={uiText('فقط اگر پسوند دامنه خودکار اضافه نمی‌شود، این را به‌جای نام کوتاه بگذارید.')} label={uiText('نام کامل')} value={prefix + host}/>
          </div>;
        })}
        <div className="space-y-2">
          <h4 className="font-bold">{uiText('۳. اتصال امن')}</h4>
          <p>{direct ? uiText('پروکسی خاموش باشد. مبدأ باید گواهی معتبر همین زیردامنه را داشته باشد.')
            : uiText('پروکسی CNAME و گواهی HTTPS را روشن کنید. کش اشتراک را خاموش کنید. مسیر را تغییر ندهید.')}</p>
          {!direct && <>
            <CopyField destination={uiText('در تنظیمات مبدأ، این نام را برای Host و در صورت وجود برای SNI وارد کنید.')} label={uiText('نام میزبان مبدأ (Host / SNI)')} value={saved.subHost}/>
            <CopyField destination={uiText('در کادر پورت مبدأ (Origin Port) وارد کنید.')} label={uiText('پورت HTTPS مبدأ')} value={String(saved.subPort)}/>
            <p className="text-xs text-muted-foreground">{uiText('پورت عمومی ۴۴۳ است. اگر تغییر پورت مبدأ در طرح شما ممکن نیست، با پشتیبانی تماس بگیرید.')}</p>
          </>}
        </div>
        <h4 className="font-bold">{uiText('۴. بعد از انتشار DNS، اتصال را بررسی کنید')}</h4>
        <Button className="w-full" disabled={busy || changed} onClick={() => submit(true)}>
          {busy ? <Loader2 className="size-4 animate-spin"/> : <BadgeCheck className="size-4"/>}{uiText('بررسی و تأیید دامنه')}
        </Button>
        <p className="text-xs text-muted-foreground">{uiText('تا پایان تأیید، لینک‌های فعلی تغییر نمی‌کنند.')}</p>
      </div>}
    </>}
    {error && checking && <div className="space-y-2 rounded-xl border p-3">
      <p role="alert" className="tone-danger">{uiText(error)}</p>
      <GuideLink />
    </div>}
  </section>;
}
