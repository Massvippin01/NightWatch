"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AnimatePresence, LayoutGroup, MotionConfig, motion } from "framer-motion";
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
import { SKY_SPRING, SkyModal, SkyToastProvider } from "@/components/ui/sky";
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

  const navItemClass = (active: boolean) =>
    `relative flex items-center gap-2.5 rounded-lg px-3 py-[7px] text-sm transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
      active ? "font-semibold text-sky-700" : "text-[var(--sky-muted)] hover:bg-[var(--sky-surface-muted)] hover:text-[var(--sky-ink)]"
    }`;
  const activeIndicator = (
    <motion.span
      layoutId="nav-active"
      aria-hidden="true"
      transition={SKY_SPRING}
      className="absolute inset-0 rounded-lg bg-sky-100"
    />
  );
  const renderNav = (group: string) => (
    <LayoutGroup id={group}>
      <nav aria-label="Primary navigation" className="space-y-0.5">
        {NAV.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            aria-current={isActive(item.href) ? "page" : undefined}
            className={navItemClass(Boolean(isActive(item.href)))}
          >
            {isActive(item.href) && activeIndicator}
            <item.icon className="relative h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="relative flex-1">{item.label}</span>
            {item.href === "/" && pending > 0 && (
              <span
                data-testid="pending-approvals-badge"
                aria-label={`${pending} pending approval${pending === 1 ? "" : "s"}`}
                className="sky-attention relative min-w-[1.25rem] rounded-full bg-amber-400 px-1.5 py-0.5 text-center text-[11px] font-bold leading-none text-amber-950"
              >
                {pending}
              </span>
            )}
          </Link>
        ))}
      </nav>
      <nav aria-label="Workspace" className="mt-7 space-y-0.5">
        <div className="px-3 pb-1.5 text-[11px] font-medium text-[var(--sky-muted)]">Workspace</div>
        {NAV_MORE.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            aria-current={isActive(item.href) ? "page" : undefined}
            className={navItemClass(Boolean(isActive(item.href)))}
          >
            {isActive(item.href) && activeIndicator}
            <item.icon className="relative h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="relative">{item.label}</span>
          </Link>
        ))}
      </nav>
    </LayoutGroup>
  );

  return (
    <MotionConfig reducedMotion="user">
    <SkyToastProvider>
      {session?.demoMode && (
        <div
          data-testid="demo-mode-banner"
          className="border-b border-amber-500/20 bg-amber-500/10 px-4 py-1.5 text-center text-xs font-medium text-amber-900"
        >
          Judge Mode — a sandbox with real passkey and role enforcement. Nothing here touches your production flags.
        </div>
      )}

      <div className="flex min-h-screen">
        {/* Desktop sidebar */}
        <div className="hidden w-60 shrink-0 border-r border-[var(--sky-border)] bg-[linear-gradient(180deg,#FFFFFF_0%,#F8FAFF_100%)] lg:block">
        <aside className="sticky top-0 flex h-screen flex-col px-3 py-4">
          <Link
            href="/"
            className="mb-4 flex items-center gap-2.5 rounded-lg px-2 py-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
          >
            <ParachuteLogo className="h-8 w-8 shrink-0" />
            <span className="sky-title text-lg">Parachute</span>
          </Link>
          <div className="relative mb-4">
            <button
              type="button"
              data-testid="project-switcher"
              aria-haspopup="listbox"
              aria-expanded={switcherOpen}
              onClick={() => setSwitcherOpen((v) => !v)}
              className="sky-surface sky-press flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs hover:border-[var(--sky-border-strong)] focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
            >
              <span className="min-w-0">
                <span className="block truncate font-semibold">Project 1</span>
                <span className="block truncate text-[var(--sky-muted)]">{activeEnv}</span>
              </span>
              <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-[var(--sky-muted)]" aria-hidden="true" />
            </button>
            <AnimatePresence>
            {switcherOpen && (
              <motion.ul
                role="listbox"
                aria-label="Environment"
                initial={{ opacity: 0, y: -4, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -4, transition: { duration: 0.1 } }}
                transition={SKY_SPRING}
                className="absolute left-0 right-0 top-full z-40 mt-1.5 origin-top rounded-xl border border-[var(--sky-border)] bg-[var(--sky-surface)] p-1 text-xs shadow-float"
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
              </motion.ul>
            )}
            </AnimatePresence>
          </div>
          {renderNav("desktop")}
          <div className="mt-auto space-y-2 pt-4 text-xs text-[var(--sky-muted)]">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="sky-press flex w-full items-center justify-between rounded-lg border border-[var(--sky-border)] px-3 py-2 hover:border-[var(--sky-border-strong)] hover:text-[var(--sky-ink)] focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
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

        <div className="relative flex min-w-0 flex-1 flex-col">
          <div aria-hidden="true" className="sky-altitude pointer-events-none absolute inset-x-0 top-0 h-[300px]" />
          {/* Top bar */}
          <header className="sticky top-0 z-30 flex h-14 items-center gap-1.5 border-b border-[var(--sky-border)] bg-white/80 px-3 backdrop-blur-xl backdrop-saturate-150 sm:px-6">
            <button
              type="button"
              aria-label="Open navigation"
              onClick={() => setNavOpen(true)}
              className="sky-press inline-flex items-center justify-center rounded-lg border border-[var(--sky-border)] p-2 hover:bg-[var(--sky-surface-muted)] lg:hidden focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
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
              className="sky-press mr-1 hidden min-w-[200px] items-center gap-2 rounded-lg border border-[var(--sky-border)] bg-[var(--sky-surface-muted)] px-2.5 py-1.5 text-xs text-[var(--sky-muted)] hover:border-[var(--sky-border-strong)] hover:text-[var(--sky-ink)] focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 md:inline-flex"
            >
              <Command className="h-3.5 w-3.5" />
              <span className="flex-1 text-left">Command</span>
              <kbd className="rounded-md border border-[var(--sky-border)] px-1.5 py-px text-[10px]">Ctrl K</kbd>
            </button>
            <button
              type="button"
              data-testid="open-jumpmaster-chat"
              aria-label="Ask Jumpmaster"
              onClick={() => setChatOpen(true)}
              className="sky-press inline-flex items-center gap-2 rounded-lg bg-sky-600 px-2.5 py-1.5 text-xs font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18)] hover:bg-sky-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--sky-bg)]"
            >
              <Bot className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Ask Jumpmaster</span>
            </button>
            <Link
              href="/"
              aria-label={`${pending} pending approvals`}
              className="sky-press relative inline-flex items-center rounded-lg p-2 text-[var(--sky-muted)] hover:bg-[var(--sky-surface-muted)] hover:text-[var(--sky-ink)] focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
            >
              <Bell className="h-4 w-4" />
              {pending > 0 && (
                <span className="sky-attention absolute -right-0.5 -top-0.5 min-w-[16px] rounded-full bg-amber-400 px-1 text-center text-[10px] font-bold leading-4 text-amber-950">
                  {pending}
                </span>
              )}
            </Link>
            <button
              type="button"
              onClick={() => setShortcutsOpen(true)}
              aria-label="Keyboard shortcuts"
              title="Keyboard shortcuts (?)"
              className="sky-press hidden items-center justify-center rounded-lg p-2 text-[var(--sky-muted)] hover:bg-[var(--sky-surface-muted)] hover:text-[var(--sky-ink)] focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 sm:inline-flex"
            >
              <Keyboard className="h-4 w-4" />
            </button>
            <div className="relative">
              {user ? (
                <button
                  type="button"
                  data-testid="session-user-badge"
                  aria-haspopup="menu"
                  aria-expanded={accountOpen}
                  onClick={() => setAccountOpen((v) => !v)}
                  className="sky-press inline-flex items-center gap-2 rounded-full border border-[var(--sky-border)] p-1 text-xs font-medium hover:border-[var(--sky-border-strong)] hover:bg-[var(--sky-surface-muted)] focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 sm:pr-3"
                >
                  <span className="grid h-6 w-6 place-items-center rounded-full bg-gradient-to-br from-sky-600 to-indigo-700 text-[10px] font-bold text-white">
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
                  className="sky-press inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
                >
                  <LogIn className="h-3.5 w-3.5" />
                  {session?.needsBootstrap ? "Set up owner" : "Sign in"}
                </Link>
              )}
              <AnimatePresence>
              {accountOpen && user && (
                <motion.div
                  role="menu"
                  aria-label="Account"
                  initial={{ opacity: 0, y: -4, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -4, transition: { duration: 0.1 } }}
                  transition={SKY_SPRING}
                  className="absolute right-0 top-full z-40 mt-2 w-56 origin-top-right rounded-xl border border-[var(--sky-border)] bg-[var(--sky-surface)] p-1 text-xs shadow-float"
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
                </motion.div>
              )}
              </AnimatePresence>
            </div>
          </header>

          <main id="main" className="relative mx-auto w-full max-w-6xl flex-1 px-4 py-6 pb-16 sm:px-8 sm:py-10">
            {children}
          </main>
        </div>
      </div>

      {/* Mobile nav drawer */}
      <AnimatePresence>
      {navOpen && (
        <motion.div
          key="mobile-nav"
          className="fixed inset-0 z-50 lg:hidden"
          onClick={() => setNavOpen(false)}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.15 } }}
        >
          <div className="absolute inset-0 bg-slate-950/25 backdrop-blur-[2px]" />
          <motion.aside
            role="dialog"
            aria-modal="true"
            aria-label="Navigation"
            initial={{ x: -40 }}
            animate={{ x: 0 }}
            exit={{ x: -40, transition: { duration: 0.15 } }}
            transition={SKY_SPRING}
            className="absolute inset-y-0 left-0 w-72 max-w-[85%] overflow-y-auto border-r border-[var(--sky-border)] bg-white p-4 shadow-float"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between">
              <span className="sky-title flex items-center gap-2 text-base">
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
            <div className="sky-surface mb-4 rounded-xl px-3 py-2 text-xs">
              <div className="font-semibold">Project 1</div>
              <div className="text-[var(--sky-muted)]">{activeEnv}</div>
            </div>
            {renderNav("mobile")}
          </motion.aside>
        </motion.div>
      )}
      </AnimatePresence>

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
    </MotionConfig>
  );
}
