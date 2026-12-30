'use client';

import { translate as uiText, useLanguage as useDisplayLanguage, T as LocalizedText, displayDirection, displayLocale } from "@/components/panel/language";

import { useId, useState, type ReactNode } from 'react';
import { ArrowDown, BookOpen, Bot, Check, ChevronLeft, ChevronRight, Copy, Server, Terminal } from 'lucide-react';
import { Button } from '@/components/ui/button';

const number = (n: number) => n.toLocaleString(displayLocale());
const samplePanel = 'https://npanel.softarg.ir/api/bridge/YOUR_USERNAME';
const sampleSubBase = 'https://subscription.example/sub';
const sampleSub = sampleSubBase + '/EXAMPLE_SUB_ID';
const sampleUser = 'SAMPLE_CUSTOMER_ID';
type Tone = 'address' | 'token' | 'subscription';
const tones: Record<Tone, string> = {
  address: 'border-sky-500/60 bg-sky-500/10 text-sky-700 dark:text-sky-300',
  token: 'border-emerald-500/60 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  subscription: 'border-violet-500/60 bg-violet-500/10 text-violet-700 dark:text-violet-300',
};
function Picture({ title, label, children }: { title: string; label: string; children: ReactNode }) {
  useDisplayLanguage();
  return <figure className="min-w-0 overflow-hidden rounded-2xl border border-border bg-background shadow-sm">
    <div role="img" aria-label={label}>
      <div aria-hidden="true" className="flex items-center justify-between gap-2 border-b border-border bg-muted/50 px-4 py-2.5 text-xs"><span className="font-bold">{title}</span><span className="text-[10px] text-muted-foreground">{uiText("تصویر آموزشی")}</span></div>
      <div aria-hidden="true" className="space-y-3 p-4 sm:p-5">{children}</div>
    </div>
    <figcaption className="border-t border-border px-4 py-2 text-[11px] leading-5 text-muted-foreground">{uiText("اطلاعات تصویر نمونه است.")}</figcaption>
  </figure>;
}
function PaintedButton({ children, marked = false }: { children: ReactNode; marked?: boolean }) {
  return <span className={`inline-flex min-h-9 items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-bold ${marked ? 'border-orange-500 bg-orange-500/15 ring-2 ring-orange-400/40' : 'border-border bg-muted/50'}`}>{children}</span>;
}
function Point({ children }: { children: ReactNode }) {
  return <div className="flex items-center gap-2 text-xs font-bold text-orange-700 dark:text-orange-300"><ArrowDown className="h-5 w-5 shrink-0" />{children}</div>;
}
function Field({ title, value, tone = 'address' }: { title: string; value: string; tone?: Tone }) {
  return <div className={`min-w-0 rounded-xl border-2 p-3 ${tones[tone]}`}><div className="mb-1 flex items-center justify-between gap-2 text-[11px] font-bold"><span>{title}</span><Copy className="h-4 w-4 shrink-0" /></div><div className="break-all text-xs leading-6 [overflow-wrap:anywhere]" dir="ltr">{value}</div></div>;
}
function Chat({ ask, answer, tone = 'address', sender = uiText('میرزا') }: { ask: string; answer: string; tone?: Tone; sender?: string }) {
  useDisplayLanguage();
  return <div className="space-y-2 text-xs leading-6"><div className="me-5 rounded-xl rounded-ss-sm border border-border bg-muted/50 p-2.5">{sender}: {ask}</div><div className={`ms-5 rounded-xl rounded-se-sm border p-2.5 break-all [overflow-wrap:anywhere] ${tones[tone]}`} dir="ltr">{answer}</div></div>;
}

const installGuide = 'https://github.com/mahdiMGF2/mirzabot#-installation';
const idCommand = [
  "read -rsp 'Bot token: ' BOT_TOKEN; printf '\\n'",
  'curl -fsS "https://api.telegram.org/bot${BOT_TOKEN}/getUpdates?timeout=0"',
  'unset BOT_TOKEN',
].join('\n');
const commandStyle = 'my-2 whitespace-pre-wrap rounded-lg border border-border bg-muted/50 p-2.5 text-left text-xs [overflow-wrap:anywhere]';

function MirzaInstallInstructions() {
  useDisplayLanguage();
  const linkStyle = 'font-bold text-[var(--brand-deep)] underline underline-offset-4';

  return (
    <details className="rounded-2xl border border-border bg-card p-4">
      <summary className="cursor-pointer text-sm font-bold">{uiText("هنوز ربات ندارم — آموزش نصب از صفر")}</summary>
      <p className="mt-3 text-sm leading-7">{uiText("برای نصب تازه، یک حساب تلگرام، دسترسی SSH به یک سرور اوبونتوی تازه و یک زیردامنه برای ربات لازم داری. اگر رباتت از قبل به")} <code dir="ltr">/start</code> {uiText("جواب می‌دهد، مستقیم به مراحل اتصال پایین برو.")}</p>
      <ol className="mt-4 space-y-3 text-sm leading-7">
        <li className="rounded-xl border border-border p-3 sm:p-4">
          <h4 className="flex items-center gap-2 font-bold"><Bot aria-hidden="true" className="h-4 w-4" />{uiText("۱. در تلگرام یک ربات بساز")}</h4>
          <p className="mt-2">{uiText("در")} <a className={linkStyle} href="https://t.me/BotFather" dir="ltr">@BotFather</a> {uiText("فرمان")} <code dir="ltr">/newbot</code> {uiText("را بفرست. اول اسم نمایشی و بعد یک نام کاربری یکتا که به")} <code dir="ltr">bot</code> {uiText("ختم می‌شود بده. توکن تلگرام را از پاسخ BotFather بردار و خصوصی نگه دار.")}</p>
          <p className="mt-2 text-muted-foreground">{uiText("نمونهٔ اسم نمایشی «فروشگاه من» و نمونهٔ نام کاربری")} <code dir="ltr">my_shop_example_bot</code> {uiText("است. در پایان باید لینک ربات و توکن تلگرام را داشته باشی.")}</p>
          <div className="mt-3">
            <Picture title={uiText("گفت‌وگو با BotFather")} label={uiText("تصویر نصب ۱: فرمان newbot، نام نمایشی و نام کاربری ربات")}>
              <PaintedButton marked><code dir="ltr">/newbot</code></PaintedButton>
              <Chat sender="BotFather" ask={uiText("اسم نمایشی ربات را بفرست")} answer={uiText("فروشگاه من")} />
              <Chat sender="BotFather" ask={uiText("نام کاربری ربات را بفرست")} answer="my_shop_example_bot" />
              <Field tone="token" title={uiText("توکن تلگرام برای نصب ربات")} value="•••••••••:••••••••••••••••" />
            </Picture>
          </div>
        </li>
        <li className="rounded-xl border border-border p-3 sm:p-4">
          <h4 className="flex items-center gap-2 font-bold"><Server aria-hidden="true" className="h-4 w-4" />{uiText("۲. سرور و آدرس ربات را آماده کن")}</h4>
          <p className="mt-2">{uiText("یک سرور جدا با Ubuntu 22.04 یا 24.04 بگیر. در تنظیمات DNS دامنه‌ات، یک رکورد")} <code dir="ltr">A</code> {uiText("بساز که زیردامنهٔ ربات را به IPv4 همان سرور وصل کند. نصب‌کننده وب‌سرور و پایگاه داده نصب می‌کند، پس از یک سرور تازه برای ربات استفاده کن.")}</p>
          <p className="mt-2">{uiText("در Windows Terminal یا PowerShell به سرور ربات وصل شو. IP و نام ورود را از شرکت میزبان بگیر و در فرمان نمونه جایگزین کن. اگر نام ورودت")} <code dir="ltr">root</code> {uiText("نیست، بعد از اتصال و با دسترسی مجاز")} <code dir="ltr">sudo -i</code> {uiText("را بزن.")}</p>
          <pre dir="ltr" className={commandStyle}><code>ssh root@203.0.113.10</code></pre>
          <p className="text-muted-foreground">{uiText("مثلاً اگر زیردامنه‌ات")} <code dir="ltr">bot.example.com</code> {uiText("است، برای نصب همین نام را وارد کن. آدرس پنل نمایندگی را در مرحلهٔ اتصال از داخل حساب خودت کپی می‌کنی.")}</p>
          <div className="mt-3">
            <Picture title={uiText("رکورد DNS ربات")} label={uiText("تصویر نصب ۲: رکورد A زیردامنه با آی‌پی نمونهٔ سرور")}>
              <PaintedButton marked><code dir="ltr">A</code></PaintedButton>
              <Field title={uiText("زیردامنهٔ ربات")} value="bot.example.com" />
              <Point>{uiText("آی‌پی سرور تازه را وارد کن")}</Point>
              <Field title={uiText("مقدار IPv4")} value="203.0.113.10" />
            </Picture>
          </div>
        </li>
        <li className="rounded-xl border border-border p-3 sm:p-4">
          <h4 className="flex items-center gap-2 font-bold"><Terminal aria-hidden="true" className="h-4 w-4" />{uiText("۳. آیدی عددی حساب مدیر را پیدا کن")}</h4>
          <p className="mt-2">{uiText("اگر آیدی عددی حساب تلگرامت را داری، به مرحلهٔ بعد برو. اگر نداری، پیش از نصب، از حسابی که قرار است مدیر شود به ربات تازهٔ خودت")} <code dir="ltr">/start</code> {uiText("بفرست. فرمان‌های زیر را در ترمینال همان سرور اجرا کن. خط اول توکن تلگرام را می‌پرسد و هنگام وارد کردن چیزی روی صفحه نمایش داده نمی‌شود.")}</p>
          <pre dir="ltr" className={commandStyle}><code>{idCommand}</code></pre>
          <p>{uiText("در پاسخ، عددِ")} <code dir="ltr">message.from.id</code> {uiText("را بردار. اگر")} <code dir="ltr">result</code> {uiText("خالی بود، در چت خصوصی ربات یک پیام تازه بفرست و مراحل را دوباره انجام بده. توکن یا متن کامل پاسخ را برای کسی نفرست.")} <a className={linkStyle} href="https://core.telegram.org/bots/api#getupdates">{uiText("مرجع Telegram Bot API")}</a></p>
          <div className="mt-3">
            <Picture title={uiText("پاسخ نمونهٔ ترمینال")} label={uiText("تصویر نصب ۳: عدد آیدی مدیر در message.from.id پاسخ تلگرام")}>
              <pre className={commandStyle} dir="ltr"><code>{'{ "message": { "from": { "id": 123456789 } } }'}</code></pre>
              <Point>{uiText("فقط عدد را بردار")}</Point>
              <Field title={uiText("آیدی نمونهٔ مدیر")} value="123456789" />
            </Picture>
          </div>
        </li>
        <li className="rounded-xl border border-border p-3 sm:p-4">
          <h4 className="flex items-center gap-2 font-bold"><Check aria-hidden="true" className="h-4 w-4" />{uiText("۴. میرزا را نصب کن و جواب ربات را ببین")}</h4>
          <p className="mt-2">{uiText("در")} <a className={linkStyle} href={installGuide}>{uiText("صفحهٔ رسمی نصب میرزا")}</a> {uiText("دستور نصب را کپی کن و در ترمینال سرور تازه اجرا کن. در منو گزینهٔ")} <code dir="ltr">1 (Install)</code> {uiText("را بزن. هر جا نصب‌کننده خواست، توکن BotFather، آیدی عددی مدیر و زیردامنهٔ آماده را وارد کن.")}</p>
          <p className="mt-2">{uiText("بعد از پایان، با همان حساب مدیر به ربات")} <code dir="ltr">/start</code> {uiText("بفرست. وقتی ربات جواب داد،")} <code dir="ltr">/panel</code> {uiText("را برای بازکردن منوی مدیریت بفرست و از مرحلهٔ ۱ اتصال در پایین صفحه ادامه بده. اگر")} <code dir="ltr">/start</code> {uiText("جواب نداد، از ترمینال سرور دستور")} <code dir="ltr">mirza</code> {uiText("را اجرا و وضعیت وب‌هوک و SSL را بررسی کن.")}</p>
          <div className="mt-3">
            <Picture title={uiText("منوی نصب و ورود به مدیریت")} label={uiText("تصویر نصب ۴: انتخاب Install و سپس فرمان‌های start و panel")}>
              <div className="flex flex-wrap gap-2">
                <PaintedButton marked><code dir="ltr">1 (Install)</code></PaintedButton>
                <PaintedButton><code dir="ltr">2 (Update)</code></PaintedButton>
              </div>
              <Point>{uiText("پس از پایان نصب، به ربات پیام بده")}</Point>
              <div className="flex flex-wrap gap-2">
                <PaintedButton><code dir="ltr">/start</code></PaintedButton>
                <PaintedButton marked><code dir="ltr">/panel</code></PaintedButton>
              </div>
            </Picture>
          </div>
        </li>
      </ol>
    </details>
  );
}

const steps: { title: string; place: string; action: ReactNode; expected: string }[] = [
  { title: 'تنظیمات حساب را باز کن', place: 'پنل نمایندگی', action: <><LocalizedText text={"وارد حساب نمایندگی خودت شو. بالای صفحه روی"}/> <b><LocalizedText text={"«تنظیمات حساب»"}/></b> <LocalizedText text={"بزن و کارت"}/> <b><LocalizedText text={"«اتصال فروش به میرزا»"}/></b> <LocalizedText text={"را پیدا کن."}/></>, expected: 'کارت اتصال فروش به میرزا را می‌بینی.' },
  { title: 'اتصال را روشن و ذخیره کن', place: 'پنل نمایندگی', action: <><LocalizedText text={"سوییچ کارت را روشن کن. سپس پایین همان کارت روی"}/> <b><LocalizedText text={"«ذخیره و اتصال ربات»"}/></b> <LocalizedText text={"بزن. برای فروش لازم نیست بخش اعلان‌های تلگرام را پر کنی."}/></>, expected: 'برچسب «فعال» و دکمهٔ ساخت توکن API دیده می‌شوند.' },
  { title: 'برای اتصال تازه، توکن فروش را بساز', place: 'پنل نمایندگی', action: <><LocalizedText text={"اگر اتصال تازه است، روی"}/> <b><LocalizedText text={"«ساخت توکن API»"}/></b> <LocalizedText text={"و بعد"}/> <b><LocalizedText text={"کپی کنار توکن"}/></b> <LocalizedText text={"بزن. توکن فقط همان بار قابل کپی است؛ امن نگهش دار."}/> <b><LocalizedText text={"اگر میرزا قبلاً پنل را می‌خواند، توکن جدید نساز"}/></b><LocalizedText text={"؛ ساخت توکن جدید کلید قبلی را باطل می‌کند. این مقدار با توکن تلگرام و رمز ورود پنل فرق دارد."}/></>, expected: 'برای اتصال تازه کلید فروش داری؛ برای اتصال موجود، کلید معتبر قبلی را حفظ کرده‌ای.' },
  { title: 'در مدیریت ربات میرزا، پنل اضافه کن', place: 'ربات میرزا در تلگرام', action: <><LocalizedText text={"با حساب مدیر وارد ربات میرزا شو."}/> <b><LocalizedText text={"«🖥 اضافه کردن پنل»"}/></b> <LocalizedText text={"و سپس"}/> <b dir="ltr">3x-ui</b> <LocalizedText text={"را بزن. یک نام دلخواه، مثلاً"}/> <b><LocalizedText text={"«فروش من»"}/></b> <LocalizedText text={"بفرست. اگر اتصال را قبلاً ساخته‌ای، از"}/> <b><LocalizedText text={"«✏️ مدیریت پنل»"}/></b> <LocalizedText text={"همان اتصال را ویرایش کن."}/></>, expected: 'میرزا آدرس پنل و سپس توکن را از تو می‌خواهد.' },
  { title: 'آدرس پنل و توکن را به میرزا بده', place: 'از پنل نمایندگی به میرزا', action: <><LocalizedText text={"در کارت اتصال نمایندگی،"}/> <b><LocalizedText text={"«آدرس پنل (Panel URL)»"}/></b> <LocalizedText text={"را کپی و برای میرزا بفرست. آدرس اصلی"}/> <b dir="ltr">https://npanel.softarg.ir</b> <LocalizedText text={"نیز با توکن API فروش قابل استفاده است. وقتی گفت"}/> <b><LocalizedText text={"«توکن را ارسال نمایید»"}/></b><LocalizedText text={"، همان"}/> <b><LocalizedText text={"توکن API فروش مرحلهٔ ۳"}/></b> <LocalizedText text={"را بفرست. نوع اتصال در میرزا"}/> <b dir="ltr">x-ui_single</b> <LocalizedText text={"است."}/></>, expected: 'پنل در فهرست مدیریت میرزا اضافه می‌شود. این نسخه نام کاربری و رمز ورود داشبورد را جداگانه نمی‌خواهد.' },
  { title: 'یک کاربر نمونه از پنل خودت بردار', place: 'پنل نمایندگی ← کاربران من', action: <><LocalizedText text={"کاربر نمونه باید فقط لوکیشن‌های آنلاین و مجازی را داشته باشد که می‌خواهی بفروشی. از یک کاربر موجودِ خودت با همین شرایط استفاده کن؛ وگرنه یک کاربر آزمایشی با حداقل"}/> <b><LocalizedText text={"۱ گیگ"}/></b> <LocalizedText text={"بساز. حجم کاربر آزمایشی از موجودی تو تخصیص می‌یابد. سپس"}/> <b><LocalizedText text={"نام کاربری ریزِ زیر نام"}/></b> <LocalizedText text={"و"}/> <b><LocalizedText text={"لینک کامل ساب"}/></b> <LocalizedText text={"او را کپی کن؛ کاربر قدیمی با لوکیشن آفلاین را نمونه نگذار."}/></>, expected: 'دو مقدار جدا داری: نام کاربری داخلی و لینک کامل ساب همان کاربر.' },
  { title: 'لوکیشن‌های فروش را از کاربر نمونه بگیر', place: 'میرزا ← مدیریت پنل ← اتصال خودت', action: <><LocalizedText text={"گزینهٔ"}/> <b><LocalizedText text={"«⚙️ تنظیم پروتکل و اینباند»"}/></b> <LocalizedText text={"را بزن. وقتی نام کاربری کانفیگ خواست،"}/> <b><LocalizedText text={"متن ریزِ زیر نام یک مشتریِ خودت"}/></b> <LocalizedText text={"را کپی و بفرست؛ نام نمایندگی و نام دلخواه پنل را نفرست. عبارت"}/> <b dir="ltr">SAMPLE_CUSTOMER_ID</b> <LocalizedText text={"در تصویر فقط مثال است. این مرحله لوکیشن‌های فروش را انتخاب می‌کند."}/></>, expected: 'میرزا پیام ذخیره‌شدن اینباندها را نشان می‌دهد؛ این پیام هنوز نتیجهٔ ساخت کاربر یا خرید نیست.' },
  { title: 'لینک کامل سابِ نمونه را بفرست', place: 'میرزا ← مدیریت پنل ← اتصال خودت', action: <><LocalizedText text={"روی"}/> <b><LocalizedText text={"«🔗 دامنه لینک ساب»"}/></b> <LocalizedText text={"بزن و"}/> <b><LocalizedText text={"لینک کامل ساب کاربر نمونه"}/></b> <LocalizedText text={"را از پنل کپی و ارسال کن. لینک اصلی از پنجرهٔ «لینک‌ها و QR کاربر» کپی می‌شود و باید شناسهٔ اشتراک را در انتها داشته باشد. میرزا لینک را بررسی می‌کند و خودش آدرس پایه را نگه می‌دارد؛ فقط آدرس پایه را به این پیام نفرست."}/></>, expected: 'میرزا لینک را قبول می‌کند و پایهٔ ساب را ذخیره می‌کند.' },
  { title: 'حجم و زمان تست را با واحد درست وارد کن', place: 'مدیریت محصولات و تست در میرزا', action: <><LocalizedText text={"حجم بستهٔ پولی به"}/> <b><LocalizedText text={"گیگابایت"}/></b> <LocalizedText text={"است. در بخش"}/> <b><LocalizedText text={"حجم اکانت تست"}/></b> <LocalizedText text={"یک عدد صحیح مثبت به مگابایت وارد کن؛ مثلاً"}/> <b><LocalizedText text="۱۰۰"/></b><LocalizedText text={". ۱۰۲۴ مگابایت برابر ۱ گیگ است. زمان تست به"}/> <b><LocalizedText text={"ساعت"}/></b> <LocalizedText text={"است (۱ یعنی یک ساعت، ۲۴ یعنی یک روز). مدت بستهٔ پولی را به روز وارد کن."}/></>, expected: 'مثال: بستهٔ ۱۰ گیگ / ۳۰ روز، تستِ ۱۰۰ مگابایت / ۱ ساعت. همان مقدار از موجودی نماینده تخصیص می‌یابد.' },
  { title: 'یک اشتراک آزمایشی بساز و نتیجه را بررسی کن', place: 'پنل نمایندگی و میرزا', action: <><LocalizedText text={"در کارت اتصال نمایندگی"}/> <b><LocalizedText text={"«بررسی اتصال و لوکیشن‌ها»"}/></b> <LocalizedText text={"را بزن. وضعیت کلید فروش، دسترسی، لوکیشن‌ها و نام کاربر نمونه را بررسی کن. بعد در میرزا یک اشتراک آزمایشی از همین پنل بگیر؛ پرداخت واقعی لازم نیست و حجم تست از موجودی نمایندگی تخصیص می‌یابد. در"}/> <b><LocalizedText text={"«کاربران من»"}/></b> <LocalizedText text={"دنبال همان حساب تازه بگرد. لینک ساب آن را در برنامهٔ کاربر وارد کن و فهرست لوکیشن‌ها را ببین. اگر پاسخ ساخت نامعلوم بود، قبل از تکرار فهرست کاربران را دوباره بررسی کن."}/></>, expected: 'یک حساب آزمایشی در پنل ثبت شده و لینک ساب آن کانفیگ‌های مورد انتظار را نشان می‌دهد.' },
];

function Illustration({ step }: { step: number }) {
  useDisplayLanguage();
  switch (step) {
    case 0: return <Picture title={uiText("پنل نمایندگی")} label={uiText("تصویر مرحله ۱: محل دکمه تنظیمات حساب و کارت اتصال میرزا")}><div className="grid grid-cols-2 gap-2"><PaintedButton>{uiText("کاربران من")}</PaintedButton><PaintedButton marked>{uiText("تنظیمات حساب")}</PaintedButton></div><Point>{uiText("این کارت را پیدا کن")}</Point><div className="rounded-xl border-2 border-orange-400 bg-muted/30 p-4 text-sm font-bold">{uiText("اتصال فروش به میرزا")}</div></Picture>;
    case 1: return <Picture title={uiText("اتصال فروش به میرزا")} label={uiText("تصویر مرحله ۲: سوییچ روشن و دکمه ذخیره و اتصال ربات")}><div className="flex items-center justify-between gap-3"><b className="text-xs">{uiText("اتصال فروش به میرزا")}</b><span className="flex h-6 w-11 items-center justify-end rounded-full bg-emerald-500 p-1 ring-2 ring-orange-400"><span className="h-4 w-4 rounded-full bg-white" /></span></div><Point>{uiText("روشن کن، سپس ذخیره کن")}</Point><PaintedButton marked>{uiText("ذخیره و اتصال ربات")}</PaintedButton><div className="text-xs text-muted-foreground">{uiText("توکن تلگرام اعلان‌ها: اختیاری")}</div></Picture>;
    case 2: return <Picture title={uiText("ساخت کلید فروش")} label={uiText("تصویر مرحله ۳: ساخت توکن API و علامت کپی کنار آن")}><PaintedButton marked>{uiText("ساخت توکن API")}</PaintedButton><Point>{uiText("بعد از ساخت، این علامت کپی را بزن")}</Point><Field tone="token" title={uiText("توکن API اتصال فروش")} value="pvnet_bridge_••••••••••••••••" /><div className="text-xs font-bold text-orange-700 dark:text-orange-300">{uiText("توکن واقعی فقط هنگام ساخت قابل کپی است.")}</div></Picture>;
    case 3: return <Picture title={uiText("مدیریت ربات میرزا")} label={uiText("تصویر مرحله ۴: اضافه کردن پنل، انتخاب 3x-ui و نام دلخواه")}><div className="grid grid-cols-2 gap-2"><PaintedButton>{uiText("✏️ مدیریت پنل")}</PaintedButton><PaintedButton marked>{uiText("🖥 اضافه کردن پنل")}</PaintedButton></div><Point>{uiText("نوع پنل را انتخاب کن")}</Point><PaintedButton marked><span dir="ltr">3x-ui</span></PaintedButton><Chat ask={uiText("نام پنل را بفرست")} answer={uiText("فروش من")} /></Picture>;
    case 4: return <Picture title={uiText("پیام‌های میرزا هنگام افزودن پنل")} label={uiText("تصویر مرحله ۵: آدرس پنل در پاسخ آدرس و توکن فروش در پاسخ توکن")}><Chat ask={uiText("آدرس پنل را بفرست")} answer={samplePanel} /><Point>{uiText("توکن فروش را در پاسخ بعدی بفرست")}</Point><Chat ask={uiText("توکن را ارسال نمایید")} answer="pvnet_bridge_••••••••••••••••" tone="token" /><div className="text-[11px] text-muted-foreground">{uiText("YOUR_USERNAME فقط نمونه است؛ آدرس حساب خودت را کپی کن.")}</div></Picture>;
    case 5: return <Picture title={uiText("کاربران من در پنل نمایندگی")} label={uiText("تصویر مرحله ۶: نام کاربری زیر عنوان و لینک کامل ساب همان کاربر")}><div className="rounded-xl border border-border p-3"><b className="text-sm">{uiText("کاربر نمونه")}</b><div className="mt-2 rounded-lg border-2 border-orange-400 p-2 text-xs" dir="ltr">{sampleUser}</div><div className="mt-2 flex flex-wrap gap-2"><PaintedButton>{uiText("لوکیشن ۱ ✓")}</PaintedButton><PaintedButton>{uiText("لوکیشن ۲ ✓")}</PaintedButton></div></div><Field tone="subscription" title={uiText("لینک کامل ساب همین کاربر")} value={sampleSub} /></Picture>;
    case 6: return <Picture title={uiText("میرزا ← مدیریت پنل ← فروش من")} label={uiText("تصویر مرحله ۷: گزینه تنظیم پروتکل و اینباند و ارسال نام کاربری نمونه")}><PaintedButton marked>{uiText("⚙️ تنظیم پروتکل و اینباند")}</PaintedButton><Point>{uiText("نام کاربری زیر نام کاربر را بفرست")}</Point><Chat ask={uiText("نام کاربری کانفیگ نمونه را بفرست")} answer={sampleUser} /><div className="flex items-center gap-2 text-xs font-bold text-emerald-700 dark:text-emerald-300"><Check className="h-4 w-4" />{uiText("اینباندها ذخیره شدند")}</div></Picture>;
    case 7: return <Picture title={uiText("میرزا ← مدیریت پنل ← فروش من")} label={uiText("تصویر مرحله ۸: ارسال لینک کامل دارای شناسه و ذخیره خودکار پایه ساب")}><PaintedButton marked>{uiText("🔗 دامنه لینک ساب")}</PaintedButton><Chat ask={uiText("یک لینک ساب کاربر را بفرست")} answer={sampleSub} tone="subscription" /><Point>{uiText("میرزا خودش قسمت آخر را جدا می‌کند")}</Point><Field tone="subscription" title={uiText("پایه‌ای که ذخیره می‌شود")} value={sampleSubBase} /></Picture>;
    case 8: return <Picture title={uiText("نمونهٔ بسته و اکانت تست")} label={uiText("تصویر مرحله ۹: بسته ۱۰ گیگ و ۳۰ روز و تست ۱۰۰ مگابایت و یک ساعت")}><div className="grid grid-cols-2 gap-2"><Field title={uiText("حجم بسته: گیگابایت")} value="10 GB" /><Field title={uiText("مدت بسته: روز")} value="30" /></div><Point>{uiText("واحد تست با بستهٔ پولی فرق دارد")}</Point><Field tone="token" title={uiText("حجم تست: مگابایت")} value="100 MB" /><Field tone="subscription" title={uiText("زمان تست: ساعت")} value="1 = 1 hour / 24 = 1 day" /></Picture>;
    default: return <Picture title={uiText("نمونهٔ نتیجهٔ صحیح")} label={uiText("تصویر مرحله ۱۰: فهرست لوکیشن‌های قابل فروش و ساب دارای کانفیگ")}><PaintedButton marked>{uiText("بررسی اتصال و لوکیشن‌ها")}</PaintedButton><div className="space-y-1 text-xs"><div>{uiText("✓ اتصال فروش و کلید معتبر")}</div><div>{uiText("✓ دسترسی و لوکیشن‌های آماده")}</div><div>{uiText("✓ کاربر نمونه: demo-user")}</div><div className="text-muted-foreground">{uiText("بررسی نهایی در ربات")}</div></div><div className="grid grid-cols-2 gap-2 text-xs"><span className="rounded-xl border border-emerald-500/50 bg-emerald-500/10 p-3">{uiText("✓ لوکیشن ۱")}</span><span className="rounded-xl border border-emerald-500/50 bg-emerald-500/10 p-3">{uiText("✓ لوکیشن ۲")}</span></div><div className="rounded-xl border border-violet-500/60 bg-violet-500/10 p-3 text-xs">{uiText("لینک ساب در برنامه باز می‌شود و فهرست کانفیگ‌ها را نشان می‌دهد.")}</div></Picture>;
  }
}

export function MirzaSetupGuide() {
  useDisplayLanguage();
  const [step, setStep] = useState(0);
  const titleId = useId();
  const current = steps[step];
  return <section data-testid="mirza-setup-guide" className="min-w-0 space-y-5 text-foreground" dir={displayDirection()} aria-label={uiText("آموزش تصویری اتصال میرزا")}>
    <MirzaInstallInstructions />
    <div className="rounded-2xl border border-[var(--brand)]/30 bg-[var(--brand-soft)] p-4 text-xs leading-6"><div className="mb-1 flex items-center gap-2 text-sm font-bold"><BookOpen className="h-4 w-4" />{uiText("اتصال تازه است یا قبلاً وصلش کرده‌ای؟")}</div>{uiText("برای اتصال تازه از مرحلهٔ ۱ شروع کن. اگر میرزا قبلاً پنلت را می‌خواند، همان اتصال و توکن را نگه دار؛ از انتخاب کاربر نمونه ادامه بده. تصاویر نمونه‌اند و تنظیمی را خودکار تغییر نمی‌دهند.")}<div className="mt-3"><Button type="button" size="sm" variant="outline" onClick={() => setStep(5)}>{uiText("اتصال دارم؛ ادامه از کاربر نمونه")}</Button></div></div>
    <div className="grid gap-2 text-xs leading-6 sm:grid-cols-3" aria-label={uiText("تفاوت نام‌ها")}><div className="rounded-xl border border-sky-500/40 p-3"><b>{uiText("نام پنل در میرزا")}</b><p>{uiText("یک عنوان دلخواه، مثلاً «فروش من».")}</p></div><div className="rounded-xl border border-emerald-500/40 p-3"><b>{uiText("نام حساب نمایندگی")}</b><p>{uiText("داخل آدرس Panel URL حساب خودت است.")}</p></div><div className="rounded-xl border border-violet-500/40 p-3"><b>{uiText("نام کاربری کانفیگ نمونه")}</b><p>{uiText("متن ریز زیر نام مشتری؛ فقط این را در «تنظیم پروتکل و اینباند» بفرست.")}</p></div></div>
    <nav className="grid grid-cols-5 gap-2 sm:grid-cols-10" aria-label={uiText("انتخاب مرحله آموزش")}>
      {steps.map((item, index) => <button key={item.title} type="button" aria-label={uiText("رفتن به مرحله {0}", number(index + 1))} aria-current={step === index ? 'step' : undefined} onClick={() => setStep(index)} className={`min-h-10 rounded-xl border text-sm font-bold transition-colors ${step === index ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand-deep)] ring-1 ring-[var(--brand)]' : 'border-border bg-card text-muted-foreground hover:bg-muted'}`}>{number(index + 1)}</button>)}
    </nav>
    <div role="region" aria-labelledby={titleId} className="space-y-4" data-testid="mirza-guide-step">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs"><span className="font-bold text-[var(--brand-deep)]">{uiText("مرحلهٔ")} {number(step + 1)} {uiText("از")} {number(steps.length)}</span><span className="rounded-full border border-border bg-muted/40 px-3 py-1">{uiText("کجا؟")} {uiText(current.place)}</span></div>
      <h3 id={titleId} className="text-base font-extrabold sm:text-lg" aria-live="polite">{uiText(current.title)}</h3><p className="text-sm leading-8">{current.action}</p><Illustration step={step} />
      <div className="flex gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3 text-xs leading-6"><Check className="mt-1 h-4 w-4 shrink-0 text-emerald-600" /><div><b>{uiText("بعد از این مرحله باید چه ببینی؟")} </b>{uiText(current.expected)}</div></div>
    </div>
    <div className="flex items-center justify-between gap-2 border-t border-border pt-4"><Button type="button" variant="outline" size="sm" disabled={step === 0} onClick={() => setStep(step - 1)}><ChevronRight className="h-4 w-4" />{uiText("قبلی")}</Button><Button type="button" size="sm" onClick={() => setStep(step === steps.length - 1 ? 0 : step + 1)}>{step === steps.length - 1 ? uiText('مرور از ابتدا') : uiText('مرحله بعد')}<ChevronLeft className="h-4 w-4" /></Button></div>
    <details className="rounded-2xl border border-border bg-card p-4"><summary className="cursor-pointer text-sm font-bold">{uiText("خطا دیدم؛ کدام مرحله را درست کنم؟")}</summary><dl className="mt-4 space-y-4 text-xs leading-7">
      <div><dt className="font-bold">{uiText("توکن نامعتبر یا دسترسی غیرمجاز")}</dt><dd>{uiText("مرحلهٔ ۳ و ۵: توکن API فروش همین نمایندگی و آدرس مخصوص همان حساب را بگذار. پس از تعویض توکن یا تغییر تنظیمات ورود، کلید جدید را در میرزا جایگزین کن.")}</dd></div>
      <div><dt className="font-bold">{uiText("کاربر پیدا نشد / اینباندها تنظیم نشدند")}</dt><dd>{uiText("مرحلهٔ ۶ و ۷: نام کاربری ریز زیر نام کاربرِ متعلق به خودت را بفرست؛ نام نمایشی، شمارهٔ تلگرام و عدد اینباند جای آن نیستند.")}</dd></div>
      <div><dt className="font-bold">{uiText("لینک ساب فعال نیست یا قبول نمی‌شود")}</dt><dd>{uiText("مرحلهٔ ۸: لینک کامل یک کاربر معتبر را بفرست؛ آدرس پایه به‌تنهایی کافی نیست. شناسهٔ کاربر باید انتهای لینک باشد.")}</dd></div>
      <div><dt className="font-bold">{uiText("هیچ لوکیشن قابل فروشی ندارم")}</dt><dd>{uiText("لوکیشن باید هم آنلاین و هم از طرف مدیر برایت مجاز باشد. با مدیر بررسی کن؛ شناسهٔ تصادفی وارد نکن.")}</dd></div>
      <div><dt className="font-bold">{uiText("ساخت اکانت تست یا بسته خطا می‌دهد")}</dt><dd>{uiText("در مرحلهٔ ۹، واحد حجم، عدد مثبت و موجودی نمایندگی را بررسی کن. در فیلد مگابایتِ تست، ۱۰۲۴ برابر ۱ گیگ است.")}</dd></div>
      <div><dt className="font-bold">{uiText("فقط کد ۴۰۰ می‌بینم")}</dt><dd>{uiText("نام داخلیِ مشتری، موجودی، واحد حجم و لوکیشن‌های قابل فروش را بررسی کن. اگر پیام علت دقیق را نشان می‌دهد، همان مورد را رفع کن. همین اتصال و کلید معتبر را نگه دار.")}</dd></div>
      <div><dt className="font-bold">{uiText("اینباندها ذخیره شدند؛ آیا فروش هم آماده است؟")}</dt><dd>{uiText("این پیام فقط انتخاب لوکیشن‌ها را تأیید می‌کند. مرحلهٔ ۸ و ۹ را انجام بده؛ در پایان ساخت تست باید یک کاربر در «کاربران من» و یک ساب دارای کانفیگ بدهد. در پاسخ نامعلوم، پیش از تکرار ساخت، فهرست کاربران را بررسی کن.")}</dd></div>
    </dl></details>
  </section>;
}
