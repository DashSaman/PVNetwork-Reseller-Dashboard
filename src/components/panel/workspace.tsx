"use client";

import { useState, type ReactNode } from "react";
import { ChevronLeft, LogOut, Menu } from "lucide-react";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { LanguagePicker, displayDirection, translate as uiText, useLanguage } from "./language";
import { PanelGuideLink, PvLogo } from "./shared";
import { ThemeToggle } from "./theme";
import type { Session } from "./types";

type Section<Id extends string> = { id: Id; label: string; icon: ReactNode };

type WorkspaceProps<Id extends string> = {
  session: Session;
  brand: string;
  subtitle: ReactNode;
  sections: Section<Id>[];
  selected: Id;
  onSelect: (id: Id) => void;
  onLogout: () => void;
  children: ReactNode;
};

export function Workspace<Id extends string>({
  session, brand, subtitle, sections, selected, onSelect, onLogout, children,
}: WorkspaceProps<Id>) {
  useLanguage();
  const [drawer, setDrawer] = useState(false);
  const current = sections.find(item => item.id === selected);
  const title = current ? uiText(current.label) : uiText("پشتیبانی نماینده");
  const navigation = (
    <>
      <div className="pv-identity">
        <PvLogo size={42} className="shrink-0" />
        <div>
          <strong><bdi translate="no">{brand}</bdi></strong>
          <div>{subtitle}</div>
        </div>
      </div>
      {sections.length > 0 && <nav className="pv-sections" aria-label={uiText("منوی اصلی")}>
        {sections.map(item => (
          <button key={item.id} type="button" aria-current={item.id === selected ? "page" : undefined}
            onClick={() => {
              setDrawer(false);
              if (item.id !== selected) window.scrollTo({ top: 0, behavior: "instant" });
              onSelect(item.id);
            }}>
            {item.icon}
            <span>{uiText(item.label)}</span>
            {item.id === selected && <ChevronLeft className="pv-chevron" aria-hidden />}
          </button>
        ))}
      </nav>}
      <div className="pv-account">
        <span className="pv-avatar" aria-hidden>{Array.from(session.username)[0]?.toUpperCase()}</span>
        <bdi dir="auto" translate="no">{session.username}</bdi>
        <button type="button" onClick={onLogout} aria-label={uiText("خروج")} title={uiText("خروج")}>
          <LogOut aria-hidden />
        </button>
      </div>
    </>
  );

  return (
    <div className="pv-workspace" data-view={selected}>
      <a href="#pv-content" className="pv-skip">{uiText("رفتن به محتوا")}</a>
      <aside className="pv-rail">{navigation}</aside>
      <div className="pv-stage">
        <header className="pv-toolbar">
          <div className="pv-width">
            <Sheet open={drawer} onOpenChange={setDrawer}>
              <SheetTrigger className="pv-trigger" aria-label={uiText("منوی اصلی")}><Menu aria-hidden /></SheetTrigger>
              <SheetContent side={displayDirection() === "rtl" ? "right" : "left"} className="pv-drawer" aria-describedby={undefined}>
                <SheetTitle className="sr-only">{uiText("منوی اصلی")}</SheetTitle>
                {navigation}
              </SheetContent>
            </Sheet>
            <h1 aria-live="polite">{title}</h1>
            <div className="pv-utility">
              {session.role !== "SUPPORT" && <PanelGuideLink />}
              <LanguagePicker owner={session.role + ":" + session.uid} />
              <ThemeToggle />
            </div>
          </div>
        </header>
        <main className="pv-width pv-content" id="pv-content" tabIndex={-1}>{children}</main>
      </div>
    </div>
  );
}
