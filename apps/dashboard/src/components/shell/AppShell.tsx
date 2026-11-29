"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Bell,
  Bot,
  ChevronsUpDown,
  Command,
  Compass,
  FlaskConical,
  Inbox,
  Keyboard,
  LogIn,
  LogOut,
  Menu,
  Plug,
  ScrollText,
  Search,
  Settings,
  UserSearch,
  X,
} from "lucide-react";
import { ParachuteLogo } from "@/components/NightwatchLogo";
import { ThemeToggle } from "@/components/ThemeToggle";
import { SkyModal, SkyToastProvider } from "@/components/ui/sky";
import { CommandPalette } from "./CommandPalette";
import { JumpmasterDrawer } from "./JumpmasterDrawer";
import { FirstRunTour } from "./FirstRunTour";
import {
  fetchParachuteSession,
  notifySessionChanged,
  parachuteFetch,
  type ParachuteSessionState,
} from "@/lib/parachuteAuth";

const NAV = [
  { href: "/", label: "Inbox", icon: Inbox },
  { href: "/releases", label: "Releases", icon: Compass },
  { href: "/runs", label: "Jumpmaster runs", icon: Bot },
  { href: "/explain-user", label: "Explain user", icon: UserSearch },
  { href: "/settings", label: "Settings", icon: Settings },
];
const NAV_MORE = [
  { href: "/setup", label: "Connect", icon: Plug },
  { href: "/audit", label: "Audit log", icon: ScrollText },
  { href: "/judge", label: "Judge Mode", icon: FlaskConical },
  { href: "/design", label: "Design system", icon: FlaskConical },
];

const SHORTCUTS: Array<[string, string]> = [
  ["Command palette", "Ctrl/⌘ K"],
  ["Ask Jumpmaster", "Ctrl/⌘ J"],
  ["Inbox", "g o"],
  ["Releases", "g r"],
  ["Connect wizard", "g c"],
  ["Settings", "g s"],
  ["Audit log", "g a"],
  ["Release tabs (inside a release)", "1 – 8"],
  ["Toggle light / dark", "t"],
  ["This help", "?"],
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [session, setSession] = useState<ParachuteSessionState | null>(null);
  const [pending, setPending] = useState(0);
  const [envs, setEnvs] = useState<Array<{ name: string; active: boolean }>>([]);
  const [navOpen, setNavOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const lastG = useRef(0);

  const loadSession = useCallback(async () => {
    try {
      const s = await fetchParachuteSession();
      setSession(s);
      if (s.user) {
        const r = await fetch("/api/parachute/project-settings", { cache: "no-store" });
        if (r.ok) {
          const j = await r.json();
          setEnvs(
            (j.projectSettings?.environments ?? []).map((e: any) => ({ name: e.name, active: Boolean(e.active) }))
          );
        }
      } else {
        setEnvs([]);
      }
    } catch {
      /* offline: keep previous */
    }
  }, []);

  const loadPending = useCallback(async () => {
    try {
      const r = await fetch("/api/parachute/agent/inbox", { cache: "no-store" });
      if (!r.ok) return;
      const j = await r.json();
      setPending((j.proposals ?? []).filter((p: any) => p.status === "pending").length);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    loadSession();
    const h = () => {
      loadSession();
      loadPending();
    };
    window.addEventListener("parachute-session-changed", h);
    return () => window.removeEventListener("parachute-session-changed", h);
  }, [loadSession, loadPending]);

  useEffect(() => {
    loadPending();
    const t = setInterval(loadPending, 4000);
    return () => clearInterval(t);
  }, [loadPending]);

  useEffect(() => {
    setNavOpen(false);
    setAccountOpen(false);
    setSwitcherOpen(false);
  }, [pathname]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        const k = e.key.toLowerCase();
        if (k === "k") {
          e.preventDefault();
          setChatOpen(false);
          setPaletteOpen((v) => !v);
          return;
        }
        if (k === "j") {
          e.preventDefault();
          setPaletteOpen(false);
          setChatOpen((v) => !v);
          return;
        }
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if ((e.target as HTMLElement | null)?.isContentEditable) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Escape") {
        setAccountOpen(false);
        setSwitcherOpen(false);
        setNavOpen(false);
        return;
      }
      if (e.key === "?") {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        return;
      }
      if (e.key.toLowerCase() === "t") {
        const next = !document.documentElement.classList.contains("dark");
        document.documentElement.classList.toggle("dark", next);
        try {
          localStorage.setItem("nw-theme", next ? "dark" : "light");
        } catch {
          /* ignore */
        }
        return;
      }
      const now = Date.now();
      if (e.key.toLowerCase() === "g") {
        lastG.current = now;
        return;
      }
      if (now - lastG.current < 900) {
        const ch = e.key.toLowerCase();
        lastG.current = 0;
        const to: Record<string, string> = { o: "/", r: "/releases", c: "/setup", s: "/settings", a: "/audit" };
        if (to[ch]) router.push(to[ch]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router]);

  const user = session?.user ?? null;
  const activeEnv = envs.find((e) => e.active)?.name ?? "Production";

  const signOut = async () => {
    await parachuteFetch("/api/parachute/auth/logout", { method: "POST", body: "{}" }).catch(() => {});
    notifySessionChanged();
    setAccountOpen(false);
    router.push("/login");
  };

  const isActive = (href: string) => (href === "/" ? pathname === "/" : pathname?.startsWith(href));

  const NavLinks = (
    <>
      <nav aria-label="Primary navigation" className="space-y-0.5">
        {NAV.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            aria-current={isActive(item.href) ? "page" : undefined}
            className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
              isActive(item.href)
                ? "bg-sky-500/12 text-sky-800 dark:bg-sky-400/15 dark:text-sky-200"
                : "text-[var(--sky-muted)] hover:bg-[var(--sky-surface-muted)] hover:text-[var(--sky-ink)]"
            }`}
          >
            <item.icon className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="flex-1">{item.label}</span>
            {item.href === "/" && pending > 0 && (
              <span
                data-testid="pending-approvals-badge"
                aria-label={`${pending} pending approval${pending === 1 ? "" : "s"}`}
                className="min-w-[1.25rem] rounded-full bg-amber-500 px-1.5 py-0.5 text-center text-[11px] font-bold leading-none text-amber-950"
              >
                {pending}
              </span>
            )}
          </Link>
        ))}
      </nav>
      <nav aria-label="Workspace" className="mt-6 space-y-0.5">
        <div className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--sky-muted)]">
          Workspace
        </div>
        {NAV_MORE.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            aria-current={isActive(item.href) ? "page" : undefined}
            className={`flex items-center gap-2.5 rounded-lg px-3 py-1.5 text-sm transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
              isActive(item.href)
                ? "bg-sky-500/12 font-medium text-sky-800 dark:bg-sky-400/15 dark:text-sky-200"
                : "text-[var(--sky-muted)] hover:bg-[var(--sky-surface-muted)] hover:text-[var(--sky-ink)]"
            }`}
          >
            <item.icon className="h-4 w-4 shrink-0" aria-hidden="true" />
            {item.label}
          </Link>
        ))}
      </nav>
    </>
  );

  return (
    <SkyToastProvider>
      {session?.demoMode && (
        <div
          data-testid="demo-mode-banner"
          className="border-b border-amber-400/40 bg-amber-500/15 px-4 py-1.5 text-center text-xs font-medium text-amber-950 dark:text-amber-200"
        >
          Judge Mode — a sandbox with real passkey and role enforcement. Nothing here touches your production flags.
        </div>
      )}

      <div className="flex min-h-screen">
        {/* Desktop sidebar */}
        <div className="hidden w-60 shrink-0 border-r border-[var(--sky-border)] bg-[var(--sky-surface)] lg:block">
        <aside className="sticky top-0 flex h-screen flex-col px-3 py-4">
          <Link
            href="/"
            className="mb-4 flex items-center gap-2.5 rounded-lg px-2 py-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
          >
            <ParachuteLogo className="h-8 w-8 shrink-0" />
            <span className="text-lg font-bold tracking-tight">Parachute</span>
          </Link>
          <div className="relative mb-4">
            <button
              type="button"
              data-testid="project-switcher"
              aria-haspopup="listbox"
              aria-expanded={switcherOpen}
              onClick={() => setSwitcherOpen((v) => !v)}
              className="flex w-full items-center justify-between rounded-lg border border-[var(--sky-border)] bg-[var(--sky-surface-muted)] px-3 py-2 text-left text-xs focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
            >
              <span className="min-w-0">
                <span className="block truncate font-semibold">Project 1</span>
                <span className="block truncate text-[var(--sky-muted)]">{activeEnv}</span>
              </span>
              <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-[var(--sky-muted)]" aria-hidden="true" />
            </button>
            {switcherOpen && (
              <ul
                role="listbox"
                aria-label="Environment"
                className="absolute left-0 right-0 top-full z-40 mt-1 rounded-lg border border-[var(--sky-border)] bg-[var(--sky-surface)] p-1 text-xs shadow-lg"
              >
                {(envs.length ? envs : [{ name: "Production", active: true }]).map((e) => (
                  <li
                    key={e.name}
                    role="option"
                    aria-selected={e.active}
                    aria-disabled={!e.active}
                    className={`flex items-center justify-between rounded-md px-2.5 py-1.5 ${
                      e.active ? "font-semibold" : "text-[var(--sky-muted)]"
                    }`}
                  >
                    <span>{e.name}</span>
                    <span className="text-[11px]">{e.active ? "connected" : "not connected"}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {NavLinks}
          <div className="mt-auto space-y-2 pt-4 text-xs text-[var(--sky-muted)]">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="flex w-full items-center justify-between rounded-lg border border-[var(--sky-border)] px-3 py-2 hover:bg-[var(--sky-surface-muted)] focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
            >
              <span className="flex items-center gap-2">
                <Search className="h-3.5 w-3.5" aria-hidden="true" />
                Search
              </span>
              <kbd className="rounded bg-[var(--sky-surface-muted)] px-1.5 py-0.5 font-mono text-[10px]">Ctrl K</kbd>
            </button>
          </div>
        </aside>
        </div>

        <div className="flex min-w-0 flex-1 flex-col">
          {/* Top bar */}
          <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-[var(--sky-border)] bg-[var(--sky-surface)]/95 px-3 backdrop-blur-md sm:px-6">
            <button
              type="button"
              aria-label="Open navigation"
              onClick={() => setNavOpen(true)}
              className="inline-flex items-center justify-center rounded-lg border border-[var(--sky-border)] p-2 lg:hidden focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
            >
              <Menu className="h-4 w-4" />
            </button>
            <Link href="/" className="flex items-center gap-2 lg:hidden">
              <ParachuteLogo className="h-7 w-7" />
              <span className="sr-only">Parachute</span>
            </Link>
            <div className="flex-1" />
            <button
              type="button"
              aria-label="Open command palette"
              onClick={() => setPaletteOpen(true)}
              className="hidden items-center gap-2 rounded-lg border border-[var(--sky-border)] px-2.5 py-1.5 text-xs text-[var(--sky-muted)] hover:bg-[var(--sky-surface-muted)] focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 sm:inline-flex"
            >
              <Command className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Command</span>
            </button>
            <button
              type="button"
              data-testid="open-jumpmaster-chat"
              aria-label="Ask Jumpmaster"
              onClick={() => setChatOpen(true)}
              className="inline-flex items-center gap-2 rounded-lg bg-sky-700 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 dark:bg-sky-500 dark:text-slate-950"
            >
              <Bot className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Ask Jumpmaster</span>
            </button>
            <Link
              href="/"
              aria-label={`${pending} pending approvals`}
              className="relative inline-flex items-center rounded-lg border border-[var(--sky-border)] p-2 hover:bg-[var(--sky-surface-muted)] focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
            >
              <Bell className="h-4 w-4" />
              {pending > 0 && (
                <span className="absolute -right-1 -top-1 rounded-full bg-amber-500 px-1 text-[10px] font-bold text-amber-950">
                  {pending}
                </span>
              )}
            </Link>
            <button
              type="button"
              onClick={() => setShortcutsOpen(true)}
              aria-label="Keyboard shortcuts"
              title="Keyboard shortcuts (?)"
              className="hidden items-center justify-center rounded-lg border border-[var(--sky-border)] p-2 hover:bg-[var(--sky-surface-muted)] focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 sm:inline-flex"
            >
              <Keyboard className="h-4 w-4" />
            </button>
            <ThemeToggle />
            <div className="relative">
              {user ? (
                <button
                  type="button"
                  data-testid="session-user-badge"
                  aria-haspopup="menu"
                  aria-expanded={accountOpen}
                  onClick={() => setAccountOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--sky-border)] px-2.5 py-1.5 text-xs font-medium hover:bg-[var(--sky-surface-muted)] focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
                >
                  <span className="grid h-5 w-5 place-items-center rounded-full bg-sky-700 text-[10px] font-bold text-white">
                    {user.username.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="hidden sm:inline">
                    @{user.username} ({user.role})
                  </span>
                  <span className="sr-only sm:hidden">
                    @{user.username} ({user.role})
                  </span>
                </button>
              ) : (
                <Link
                  href="/login"
                  data-testid="header-signin-link"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-800 dark:bg-sky-500 dark:text-slate-950"
                >
                  <LogIn className="h-3.5 w-3.5" />
                  {session?.needsBootstrap ? "Set up owner" : "Sign in"}
                </Link>
              )}
              {accountOpen && user && (
                <div
                  role="menu"
                  aria-label="Account"
                  className="absolute right-0 top-full z-40 mt-1 w-56 rounded-lg border border-[var(--sky-border)] bg-[var(--sky-surface)] p-1 text-xs shadow-lg"
                >
                  <div className="px-2.5 py-2">
                    <div className="font-semibold">{user.displayName}</div>
                    <div className="text-[var(--sky-muted)]">
                      {user.role} · {user.passkeys.length} passkey{user.passkeys.length === 1 ? "" : "s"}
                    </div>
                  </div>
                  <Link
                    role="menuitem"
                    href="/login"
                    className="block rounded-md px-2.5 py-1.5 hover:bg-[var(--sky-surface-muted)]"
                  >
                    Account &amp; passkeys
                  </Link>
                  <button
                    role="menuitem"
                    type="button"
                    onClick={signOut}
                    data-testid="menu-signout"
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-[var(--sky-surface-muted)]"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    Sign out
                  </button>
                </div>
              )}
            </div>
          </header>

          <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 pb-16 sm:px-8 sm:py-8">
            {children}
          </main>
        </div>
      </div>

      {/* Mobile nav drawer */}
      {navOpen && (
        <div className="fixed inset-0 z-50 lg:hidden" onClick={() => setNavOpen(false)}>
          <div className="absolute inset-0 bg-black/50" />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Navigation"
            className="absolute inset-y-0 left-0 w-72 max-w-[85%] overflow-y-auto border-r border-[var(--sky-border)] bg-[var(--sky-surface)] p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between">
              <span className="flex items-center gap-2 font-bold">
                <ParachuteLogo className="h-7 w-7" /> Parachute
              </span>
              <button
                type="button"
                aria-label="Close navigation"
                onClick={() => setNavOpen(false)}
                className="rounded-lg p-1.5 hover:bg-[var(--sky-surface-muted)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mb-4 rounded-lg border border-[var(--sky-border)] bg-[var(--sky-surface-muted)] px-3 py-2 text-xs">
              <div className="font-semibold">Project 1</div>
              <div className="text-[var(--sky-muted)]">{activeEnv}</div>
            </div>
            {NavLinks}
          </aside>
        </div>
      )}

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onAskJumpmaster={() => {
          setPaletteOpen(false);
          setChatOpen(true);
        }}
        onShortcuts={() => {
          setPaletteOpen(false);
          setShortcutsOpen(true);
        }}
      />
      <JumpmasterDrawer open={chatOpen} onClose={() => setChatOpen(false)} />
      <SkyModal open={shortcutsOpen} title="Keyboard shortcuts" onClose={() => setShortcutsOpen(false)}>
        <dl className="space-y-1 text-xs">
          {SHORTCUTS.map(([name, keys]) => (
            <div key={name} className="flex justify-between border-b border-[var(--sky-border)] py-1.5 last:border-0">
              <dt>{name}</dt>
              <dd>
                <kbd className="rounded bg-[var(--sky-surface-muted)] px-1.5 py-0.5 font-mono">{keys}</kbd>
              </dd>
            </div>
          ))}
        </dl>
      </SkyModal>
      <FirstRunTour />
    </SkyToastProvider>
  );
}
