import React from "react";
import Link from "next/link";
import { Lock } from "lucide-react";
import "./globals.css";

export const metadata = {
  title: "Nightwatch — Canary Telemetry & Safety Console",
  description: "Brake fast, accelerate carefully. Guarded feature rollouts for self-hosted Flagsmith.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen text-slate-100 antialiased selection:bg-sky-500/30 selection:text-sky-100">
        <header className="border-b border-slate-800/80 bg-[#06080d]/85 backdrop-blur-md sticky top-0 z-30">
          <div className="max-w-7xl mx-auto px-5 sm:px-6 h-16 flex items-center justify-between gap-4">
            <Link
              href="/"
              className="flex items-center gap-3 group focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 rounded-lg pr-2"
            >
              <div className="h-9 w-9 rounded-lg bg-slate-900 border border-slate-700/80 flex items-center justify-center shadow-inner relative overflow-hidden">
                <svg
                  viewBox="0 0 24 24"
                  className="h-5 w-5 text-sky-400 group-hover:text-sky-300 transition-colors"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle
                    cx="12"
                    cy="12"
                    r="9.5"
                    strokeDasharray="10 50"
                    className="nw-radar-ring opacity-35"
                  />
                  <path d="M12 2.5L4.5 5.8v5.9c0 4.9 3.2 9.4 7.5 10.8 4.3-1.4 7.5-5.9 7.5-10.8V5.8L12 2.5z" />
                  <path d="M8 12.5h2.2l1.3-3 2 5.5 1.3-2.5H16.5" />
                </svg>
              </div>
              <div className="flex flex-col">
                <div className="flex items-center gap-2.5">
                  <span className="text-base font-bold tracking-tight text-white group-hover:text-sky-200 transition-colors">
                    Nightwatch
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-300 border border-emerald-500/25">
                    <span className="relative flex h-1.5 w-1.5">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                      <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-emerald-400" />
                    </span>
                    Live · 2s sync
                  </span>
                </div>
                <span className="text-xs text-slate-400 hidden sm:inline">
                  Brake fast, accelerate carefully
                </span>
              </div>
            </Link>

            <div className="flex items-center gap-3">
              <div className="hidden md:flex items-center gap-2 text-xs text-slate-300 bg-slate-900/90 border border-slate-800 px-3 py-1.5 rounded-lg">
                <Lock className="h-3.5 w-3.5 text-emerald-400" />
                <span>Read-Only Telemetry</span>
                <span className="text-slate-600">|</span>
                <span className="text-slate-400">Promotions via GitHub</span>
              </div>
            </div>
          </div>
        </header>

        <main className="max-w-7xl mx-auto px-5 sm:px-6 py-7 pb-14">{children}</main>
      </body>
    </html>
  );
}
