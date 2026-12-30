"use client";

import { translate as uiText, useLanguage as useDisplayLanguage } from "@/components/panel/language";

import { useEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";

/** دکمه تغییر تم روشن/تاریک (مبتنی بر کوکی — بدون فلش) */
export function ThemeToggle({ className = "" }: { className?: string }) {
  useDisplayLanguage();
  const [dark, setDark] = useState(true);

  useEffect(() => {
    const sync = () => {
      const root = document.documentElement;
      setDark(root.classList.contains("dark"));
      const color = getComputedStyle(root).getPropertyValue("--background").trim();
      document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach(meta => {
        if (color) meta.content = color;
      });
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  function toggle() {
    const next = !document.documentElement.classList.contains("dark");
    setDark(next);
    try {
      document.cookie = `theme=${next ? "dark" : "light"}; path=/; max-age=31536000; SameSite=Lax`;
    } catch { /* Keep the in-page control usable when cookies are disabled. */ }
    document.documentElement.classList.toggle("dark", next);
  }

  return (
    <button
      type="button"
      data-theme-toggle=""
      onClick={toggle}
      className={`inline-flex h-9 w-9 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground transition-colors hover:text-[var(--brand)] hover:border-[var(--brand)]/40 ${className}`}
      aria-label={dark ? uiText("حالت روشن") : uiText("حالت تاریک")}
      title={dark ? uiText("حالت روشن") : uiText("حالت تاریک")}
    >
      {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
    </button>
  );
}
