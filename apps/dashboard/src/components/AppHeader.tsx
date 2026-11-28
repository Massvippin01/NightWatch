"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Keyboard, ShieldCheck, UserCheck, X } from "lucide-react";
import { ParachuteLogo } from "@/components/NightwatchLogo";
import { ThemeToggle } from "@/components/ThemeToggle";

export interface TeamMember {
  id: string;
  name: string;
  email: string;
  role: "owner" | "approver" | "viewer";
}

export function AppHeader() {
  const pathname = usePathname();
  const router = useRouter();
  const [team, setTeam] = useState<TeamMember[]>([]);
  const [activeMemberId, setActiveMemberId] = useState<string>("member-alice");
  const [showShortcuts, setShowShortcuts] = useState(false);
  const lastGPress = useRef<number>(0);

  const loadSession = async () => {
    try {
      const res = await fetch("/api/parachute/project-settings", { cache: "no-store" });
      if (!res.ok) return;
      const json = await res.json();
      if (json.projectSettings) {
        setTeam(Array.isArray(json.projectSettings.team) ? json.projectSettings.team : []);
        if (json.projectSettings.activeMemberId) {
          setActiveMemberId(json.projectSettings.activeMemberId);
        }
      }
    } catch {
      // keep fallback
    }
  };

  useEffect(() => {
    loadSession();
    const handler = () => loadSession();
    window.addEventListener("parachute-session-changed", handler);
    return () => window.removeEventListener("parachute-session-changed", handler);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === "Escape") {
        setShowShortcuts(false);
        return;
      }
      if (e.key === "?") {
        e.preventDefault();
        setShowShortcuts((v) => !v);
        return;
      }
      if (e.key.toLowerCase() === "t") {
        const next = !document.documentElement.classList.contains("dark");
        document.documentElement.classList.toggle("dark", next);
        try {
          localStorage.setItem("nw-theme", next ? "dark" : "light");
        } catch {}
        return;
      }
      const now = Date.now();
      if (e.key.toLowerCase() === "g") {
        lastGPress.current = now;
        return;
      }
      if (now - lastGPress.current < 900) {
        const ch = e.key.toLowerCase();
        lastGPress.current = 0;
        if (ch === "o") router.push("/");
        else if (ch === "c") router.push("/setup");
        else if (ch === "s") router.push("/settings");
        else if (ch === "a") router.push("/audit");
        else if (ch === "h") router.push("/history");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [router]);

  const handleMemberChange = async (memberId: string) => {
    setActiveMemberId(memberId);
    try {
      const res = await fetch("/api/parachute/project-settings/team", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ activeMemberId: memberId }),
      });
      if (res.ok) {
        window.dispatchEvent(new CustomEvent("parachute-session-changed"));
      }
    } catch {
      // ignore offline
    }
  };

  const navItems = [
    { href: "/", label: "Overview" },
    { href: "/setup", label: "Connect" },
    { href: "/settings", label: "Project Settings" },
    { href: "/audit", label: "Audit Log" },
    { href: "/history", label: "History" },
  ];

  const activeMember = team.find((m) => m.id === activeMemberId) ?? {
    id: "member-alice",
    name: "Alice",
    role: "approver" as const,
  };

  return (
    <>
      <header className="border-b border-zinc-200 dark:border-slate-800/80 bg-white/95 dark:bg-[#090d16]/95 backdrop-blur-md sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-4 sm:px-8 h-16 flex items-center justify-between gap-3">
          <Link
            href="/"
            className="flex items-center gap-3 group focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 rounded-lg pr-2 shrink-0"
          >
            <ParachuteLogo className="h-9 w-9 shrink-0" />
            <div className="flex flex-col leading-tight">
              <div className="flex items-center gap-2">
                <span className="text-lg font-bold tracking-tight text-zinc-950 dark:text-white">
                  Parachute
                </span>
                <span className="hidden sm:inline-flex items-center gap-1.5 text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-500/30">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  Live
                </span>
              </div>
              <span className="hidden lg:block text-[11px] text-zinc-600 dark:text-slate-400">
                Every Flagsmith flag gets a parachute
              </span>
            </div>
          </Link>

          <nav aria-label="Primary navigation" className="flex items-center gap-1 overflow-x-auto">
            {navItems.map((item) => {
              const isActive =
                item.href === "/" ? pathname === "/" : pathname?.startsWith(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`text-xs sm:text-sm font-medium px-2.5 py-1.5 rounded-lg whitespace-nowrap transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                    isActive
                      ? "bg-zinc-900 text-white dark:bg-slate-800 dark:text-white"
                      : "text-zinc-700 hover:text-zinc-950 hover:bg-zinc-100 dark:text-slate-300 dark:hover:text-white dark:hover:bg-slate-800/60"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <div className="hidden md:flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-900 px-2 py-1">
              <UserCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <label htmlFor="session-member-select" className="sr-only">
                Logged-in user session
              </label>
              <select
                id="session-member-select"
                aria-label="Logged-in user session"
                value={activeMember.id}
                onChange={(e) => handleMemberChange(e.target.value)}
                className="bg-transparent text-xs font-medium text-zinc-800 dark:text-slate-200 focus:outline-none cursor-pointer"
              >
                {(team.length > 0 ? team : [activeMember]).map((m) => (
                  <option
                    key={m.id}
                    value={m.id}
                    className="bg-white dark:bg-slate-900 text-zinc-900 dark:text-slate-100"
                  >
                    {m.name} ({m.role})
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={() => setShowShortcuts(true)}
              aria-label="Keyboard shortcuts"
              title="Keyboard shortcuts (?)"
              className="hidden sm:inline-flex items-center justify-center rounded-lg border border-zinc-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-1.5 text-zinc-700 dark:text-slate-300 hover:bg-zinc-100 dark:hover:bg-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
            >
              <Keyboard className="h-4 w-4" />
            </button>
            <ThemeToggle />
          </div>
        </div>
      </header>

      {showShortcuts && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Keyboard shortcuts"
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-zinc-200 dark:border-slate-800 bg-white dark:bg-[#101622] p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 font-semibold text-zinc-950 dark:text-white">
                <ShieldCheck className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
                Keyboard Shortcuts
              </div>
              <button
                type="button"
                aria-label="Close shortcuts dialog"
                onClick={() => setShowShortcuts(false)}
                className="p-1 rounded-lg hover:bg-zinc-100 dark:hover:bg-slate-800 text-zinc-600 dark:text-slate-300"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-2 text-xs text-zinc-700 dark:text-slate-300">
              <div className="flex justify-between py-1 border-b border-zinc-100 dark:border-slate-800">
                <span>Overview</span>
                <kbd className="font-mono px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-slate-800">g o</kbd>
              </div>
              <div className="flex justify-between py-1 border-b border-zinc-100 dark:border-slate-800">
                <span>Connect Wizard</span>
                <kbd className="font-mono px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-slate-800">g c</kbd>
              </div>
              <div className="flex justify-between py-1 border-b border-zinc-100 dark:border-slate-800">
                <span>Project Settings</span>
                <kbd className="font-mono px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-slate-800">g s</kbd>
              </div>
              <div className="flex justify-between py-1 border-b border-zinc-100 dark:border-slate-800">
                <span>Audit Log</span>
                <kbd className="font-mono px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-slate-800">g a</kbd>
              </div>
              <div className="flex justify-between py-1 border-b border-zinc-100 dark:border-slate-800">
                <span>Release Room tabs (inside release)</span>
                <kbd className="font-mono px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-slate-800">1 – 7</kbd>
              </div>
              <div className="flex justify-between py-1">
                <span>Toggle Light / Dark theme</span>
                <kbd className="font-mono px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-slate-800">t</kbd>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
