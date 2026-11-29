import React from "react";
import { Inter } from "next/font/google";
import { AppShell } from "@/components/shell/AppShell";
import { WakeGate } from "@/components/shell/WakeGate";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

export const metadata = {
  title: "Parachute — Rehearse. Release. Rescue.",
  description:
    "Every Flagsmith flag gets a parachute. Wrap risky code once; Parachute protects users on failure and uses Flagsmith for asymmetric control.",
};

const themeInitScript = `
(function() {
  try {
    var stored = localStorage.getItem('nw-theme');
    var dark = stored ? stored === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
    document.documentElement.classList.toggle('dark', dark);
  } catch (e) {}
})();
`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} dark`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body className="min-h-screen bg-[var(--sky-bg)] text-[var(--sky-ink)] antialiased transition-colors duration-200">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-lg focus:bg-sky-700 focus:px-3 focus:py-2 focus:text-sm focus:font-semibold focus:text-white"
        >
          Skip to content
        </a>
        <WakeGate>
          <AppShell>{children}</AppShell>
        </WakeGate>
      </body>
    </html>
  );
}
