import React from "react";
import Link from "next/link";
import { Inter } from "next/font/google";
import { ShieldCheck } from "lucide-react";
import { ThemeToggle } from "@/components/ThemeToggle";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

export const metadata = {
  title: "Nightwatch — Guarded Feature Releases",
  description: "Approve the plan once. Nightwatch drives the rollout and stops it the moment it hurts users.",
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
      <body className="min-h-screen bg-zinc-50 text-zinc-900 dark:bg-[#090d16] dark:text-slate-100 antialiased transition-colors">
        <header className="border-b border-zinc-200 dark:border-slate-800/80 bg-white/90 dark:bg-[#090d16]/90 backdrop-blur-md sticky top-0 z-30">
          <div className="max-w-5xl mx-auto px-5 sm:px-8 h-16 flex items-center justify-between gap-4">
            <Link
              href="/"
              className="flex items-center gap-3 group focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 rounded-lg pr-2"
            >
              <div className="h-9 w-9 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 flex items-center justify-center">
                <ShieldCheck className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
              </div>
              <div className="flex items-center gap-2.5">
                <span className="text-lg font-bold tracking-tight text-zinc-950 dark:text-white">
                  Nightwatch
                </span>
                <span className="hidden sm:inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-500/30">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  Live
                </span>
              </div>
            </Link>

            <nav className="flex items-center gap-2 sm:gap-3">
              <Link
                href="/"
                className="text-sm font-medium text-zinc-600 hover:text-zinc-950 dark:text-slate-300 dark:hover:text-white px-2.5 py-1.5 rounded-lg transition-colors"
              >
                Releases
              </Link>
              <Link
                href="/setup"
                className="text-sm font-medium text-zinc-600 hover:text-zinc-950 dark:text-slate-300 dark:hover:text-white px-2.5 py-1.5 rounded-lg transition-colors"
              >
                Setup
              </Link>
              <ThemeToggle />
            </nav>
          </div>
        </header>

        <main className="max-w-5xl mx-auto px-5 sm:px-8 py-8 sm:py-10 pb-16">{children}</main>
      </body>
    </html>
  );
}
