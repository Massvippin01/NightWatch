import React from "react";
import { Inter } from "next/font/google";
import { AppHeader } from "@/components/AppHeader";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

export const metadata = {
  title: "Parachute — Every Flagsmith flag gets a parachute",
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
      <body className="min-h-screen bg-zinc-50 text-zinc-900 dark:bg-[#090d16] dark:text-slate-100 antialiased transition-colors">
        <AppHeader />
        <main className="max-w-6xl mx-auto px-4 sm:px-8 py-8 sm:py-10 pb-16">{children}</main>
      </body>
    </html>
  );
}
