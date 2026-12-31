import type { Metadata, Viewport } from "next";
import "./globals.css";
import "./workspace.css";
import "./screens.css";
import "./records.css";
import "./insights.css";
import { Toaster } from "@/components/ui/toaster";
import { InstallPanel } from '@/components/panel/install-panel';

export const metadata: Metadata = {
  title: "سامانه نمایندگی PvNetWork",
  description: "پنل نمایندگی PvNetWork — مدیریت نماینده‌ها و کاربران با زیرساخت اختصاصی",
  icons: {
    icon: "/logo.webp",
    apple: "/logo.webp",
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f8f7f4" },
    { media: "(prefers-color-scheme: dark)", color: "#070707" },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="fa" dir="rtl" suppressHydrationWarning>
      <head>
        <link
          rel="preload"
          href="/fonts/Vazirmatn-var.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
        {/* اعمال تم ذخیره‌شده قبل از رندر برای جلوگیری از فلش */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var m=document.cookie.match(/(?:^|; )theme=(light|dark)/);var t=m?m[1]:null;if(!t&&window.matchMedia&&window.matchMedia('(prefers-color-scheme: light)').matches){t='light';}if(t==='light'){document.documentElement.classList.remove('dark');}else{document.documentElement.classList.add('dark');}}catch(e){}})();`,
          }}
        />
      </head>
      <body className="antialiased bg-background text-foreground min-h-screen flex flex-col [font-family:Vazirmatn,system-ui,sans-serif]">
        <InstallPanel />
        {children}
        <Toaster />
      </body>
    </html>
  );
}
