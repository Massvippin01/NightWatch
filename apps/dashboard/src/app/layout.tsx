import React from "react";
import { Bricolage_Grotesque } from "next/font/google";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import { AppShell } from "@/components/shell/AppShell";
import { WakeGate } from "@/components/shell/WakeGate";
import "./globals.css";

const display = Bricolage_Grotesque({
  subsets: ["latin"],
  weight: ["600", "700", "800"],
  variable: "--font-display",
  display: "swap",
});

export const metadata = {
  title: "Parachute — Rehearse. Release. Rescue.",
  description:
    "Every Flagsmith flag gets a parachute. Wrap risky code once; Parachute protects users on failure and uses Flagsmith for asymmetric control.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable} ${display.variable}`}>
      <body className="min-h-screen bg-[var(--sky-bg)] font-sans text-[var(--sky-ink)] antialiased transition-colors duration-200">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-lg focus:bg-sky-600 focus:px-3 focus:py-2 focus:text-sm focus:font-semibold focus:text-white"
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
