'use client';

import { translate as uiText, useLanguage as useDisplayLanguage } from "@/components/panel/language";
import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
type InstallEvent = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> };
export function InstallPanel() {
  useDisplayLanguage();
  const [prompt, setPrompt] = useState<InstallEvent | null>(null);
  useEffect(() => {
    if (window.location.pathname !== '/') return;
    if ('serviceWorker' in navigator && window.isSecureContext) void navigator.serviceWorker.register('/panel-sw.js', { scope: '/' }).catch(() => undefined);
    const ready = (e: Event) => { e.preventDefault(); setPrompt(e as InstallEvent); };
    const installed = () => setPrompt(null);
    window.addEventListener('beforeinstallprompt', ready);window.addEventListener('appinstalled', installed);
    return () => { window.removeEventListener('beforeinstallprompt', ready);window.removeEventListener('appinstalled', installed); };
  }, []);
  if (!prompt) return null;
  return <button type="button" className="flex items-center justify-center gap-2 border-b bg-card py-2.5 text-sm font-medium text-[var(--brand-deep)] hover:bg-muted" onClick={async () => { await prompt.prompt(); await prompt.userChoice; setPrompt(null); }}><Download className="h-4 w-4" />{uiText("نصب پنل")}</button>;
}
