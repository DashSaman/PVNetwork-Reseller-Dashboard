import { GuideMotion } from "@/components/panel/guide-motion";
import { ThemeToggle } from "@/components/panel/theme";
import type { Metadata } from 'next';
import { LanguagePicker, T } from '@/components/panel/language';
import { PvLogo } from '@/components/panel/shared';
import { MirzaSetupGuide } from '@/components/panel/mirza-setup-guide';

export const metadata: Metadata = {
  title: 'آموزش نصب و اتصال ربات میرزا | سامانه نمایندگی',
  description: 'آموزش قدم‌به‌قدم ساخت ربات تلگرام، نصب میرزا روی سرور جدا، اتصال به پنل نمایندگی و ساخت اولین اشتراک آزمایشی.',
};

export default function MirzaGuidePage() {
  return <main className="pv-handbook min-h-screen bg-background text-foreground">
    <div className="mx-auto max-w-3xl space-y-7 px-4 py-8 sm:py-12">
      <header className="space-y-3">
        <div className="flex items-center gap-2"><PvLogo size={44} /><div className="ms-auto flex gap-2"><LanguagePicker /><ThemeToggle /></div></div>
        <div className="min-w-0"><h1 className="text-xl font-extrabold"><T text="آموزش نصب و اتصال ربات میرزا"/></h1><p className="mt-2 text-xs leading-6 text-muted-foreground"><T text="از ساخت ربات در تلگرام تا اولین اشتراک آزمایشی. مراحل اتصال با میرزا ۰٫۸٫۱ بررسی شده‌اند."/></p></div>
      </header>
      <GuideMotion />
      <MirzaSetupGuide />
      <footer className="border-t border-border pt-5 text-center text-xs leading-7 text-muted-foreground"><T text="همین آموزش در تنظیمات حساب ← اتصال فروش به میرزا هم در دسترس است."/><div><a href="/" className="font-bold text-[var(--brand-deep)] underline underline-offset-4"><T text="بازگشت به پنل نمایندگی"/></a></div></footer>
    </div>
  </main>;
}
