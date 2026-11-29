"use client";

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, Copy, RotateCcw, X } from "lucide-react";
import type { UnifiedStatusPresentation } from "@/lib/statusModel";

/* Shared motion presets: quick, ease-out, springs without wobble */
export const SKY_EASE = [0.22, 1, 0.36, 1] as const;
export const SKY_SPRING = { type: "spring", stiffness: 420, damping: 36, mass: 0.8 } as const;

/* Page header: display title + one-line description, primary action on the right */
export function PageHeader({
  title,
  description,
  actions,
  eyebrow,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  eyebrow?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
      <div className="min-w-0 space-y-2">
        {eyebrow && <div className="text-xs font-medium text-[var(--sky-muted)]">{eyebrow}</div>}
        <h1 className="sky-title text-[28px] text-[var(--sky-ink)] sm:text-[34px]">{title}</h1>
        {description && <p className="max-w-2xl text-sm leading-relaxed text-[var(--sky-muted)]">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/* Live status dot: breathes while something is actively running */
export function SkyLiveDot({ className = "bg-emerald-500 text-emerald-500", live = true }: { className?: string; live?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`relative inline-block h-1.5 w-1.5 shrink-0 rounded-full ${live ? "sky-breathe" : ""} ${className}`}
    />
  );
}

/* Dialog a11y: focus in, Tab trap, Escape closes, focus restored */
export function useDialogA11y<T extends HTMLElement>(open: boolean, onClose: () => void) {
  const ref = useRef<T>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const el = ref.current;
    const focusables = () =>
      Array.from(
        el?.querySelectorAll<HTMLElement>(
          'button:not([disabled]),[href],input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])'
        ) ?? []
      );
    (focusables()[0] ?? el)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeRef.current();
      } else if (e.key === "Tab") {
        const f = focusables();
        if (!f.length) return;
        const first = f[0];
        const last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      prev?.focus?.();
    };
  }, [open]);
  return ref;
}

/* 1. Button */
export type SkyButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "canopy";
export function SkyButton({
  variant = "secondary",
  size = "md",
  className = "",
  children,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: SkyButtonVariant;
  size?: "sm" | "md" | "lg";
}) {
  const sizes = {
    sm: "px-2.5 py-1.5 text-xs rounded-lg",
    md: "px-3.5 py-2 text-xs sm:text-sm rounded-lg",
    lg: "px-5 py-2.5 text-sm rounded-lg",
  };
  const variants: Record<SkyButtonVariant, string> = {
    primary:
      "bg-sky-600 hover:bg-sky-700 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_1px_2px_rgba(37,73,184,0.25),0_4px_12px_-4px_rgba(59,108,246,0.45)]",
    secondary:
      "border border-[var(--sky-border)] bg-[var(--sky-surface)] shadow-[0_1px_2px_rgba(16,24,64,0.05)] hover:border-[var(--sky-border-strong)] hover:bg-[var(--sky-surface-muted)] text-[var(--sky-ink)]",
    ghost:
      "hover:bg-[var(--sky-surface-muted)] text-[var(--sky-muted)] hover:text-[var(--sky-ink)]",
    danger:
      "bg-red-600 hover:bg-red-500 text-white",
    canopy:
      "bg-orange-500 hover:bg-orange-400 text-slate-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.25)]",
  };
  return (
    <button
      {...rest}
      className={`sky-press inline-flex items-center justify-center gap-1.5 font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--sky-bg)] disabled:opacity-50 disabled:cursor-not-allowed ${sizes[size]} ${variants[variant]} ${className}`}
    >
      {children}
    </button>
  );
}

/* 2. StatusPill */
export function SkyStatusPill({
  label,
  tone = "neutral",
}: {
  label: string;
  tone?: "green" | "sky" | "amber" | "orange" | "red" | "neutral";
}) {
  const styles: Record<string, string> = {
    green: "bg-emerald-500/10 text-emerald-800 border-emerald-500/25 ",
    sky: "bg-sky-500/10 text-sky-800 border-sky-500/25 ",
    amber: "bg-amber-500/12 text-amber-900 border-amber-500/30 ",
    orange: "bg-orange-500/12 text-orange-900 border-orange-500/35 ",
    red: "bg-red-500/12 text-red-800 border-red-500/30 ",
    neutral: "bg-slate-100 text-slate-700 border-slate-200 ",
  };
  const dotColors: Record<string, string> = {
    green: "bg-emerald-500",
    sky: "bg-sky-500",
    amber: "bg-amber-500",
    orange: "bg-orange-500",
    red: "bg-red-500",
    neutral: "bg-slate-400",
  };
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium ${styles[tone]}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${dotColors[tone]}`} />
      {label}
    </span>
  );
}

/* 3. Card — page panels: 16px radius, hairline + top highlight */
export function SkyCard({
  children,
  className = "",
  ...rest
}: React.HTMLAttributes<HTMLElement>) {
  return (
    <section {...rest} className={`sky-surface rounded-2xl transition-colors duration-200 ${className}`}>
      {children}
    </section>
  );
}

/* 4. Stat */
const STAT_TONES = {
  default: "text-[var(--sky-ink)]",
  green: "text-emerald-700 ",
  orange: "text-orange-700 ",
  amber: "text-amber-700 ",
  red: "text-red-700 ",
};
export type SkyStatTone = keyof typeof STAT_TONES;

export function SkyStat({
  label,
  value,
  hint,
  tone = "default",
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  tone?: SkyStatTone;
}) {
  return (
    <div className="space-y-1 p-4 sm:p-5">
      <div className="text-xs font-medium text-[var(--sky-muted)]">{label}</div>
      <div className={`sky-title text-2xl tabular-nums sm:text-3xl ${STAT_TONES[tone]}`}>{value}</div>
      {hint && <div className="text-[11px] text-[var(--sky-muted)]">{hint}</div>}
    </div>
  );
}

/* 4b. Stat group: one panel, stats split by hairline dividers (not a row of identical boxes) */
export function SkyStatGroup({
  items,
  className = "",
  columns = "grid-cols-2 lg:grid-cols-4",
  ...rest
}: {
  items: Array<{ label: string; value: React.ReactNode; hint?: string; tone?: SkyStatTone }>;
  className?: string;
  columns?: string;
} & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...rest}
      className={`grid gap-px overflow-hidden rounded-2xl border border-[var(--sky-border)] bg-[var(--sky-border)] shadow-card ${columns} ${className}`}
    >
      {items.map((it) => (
        <div key={it.label} className="bg-[var(--sky-surface)]">
          <SkyStat {...it} />
        </div>
      ))}
    </div>
  );
}

/* 5. Tabs — sliding indicator shared via layoutId */
export function SkyTabs({
  tabs,
  activeId,
  onSelect,
  label,
  testIdPrefix,
}: {
  tabs: Array<{ id: string; label: string; badge?: React.ReactNode }>;
  activeId: string;
  onSelect: (id: string) => void;
  label?: string;
  testIdPrefix?: string;
}) {
  const indicatorId = `sky-tabs-${label ?? testIdPrefix ?? "tabs"}`;
  return (
    <div
      role="tablist"
      aria-label={label}
      className="sky-scroll -mx-1 flex items-center gap-0.5 overflow-x-auto border-b border-[var(--sky-border)] px-1"
      onKeyDown={(e) => {
        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
        const i = tabs.findIndex((t) => t.id === activeId);
        const n = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
        onSelect(n.id);
        const list = e.currentTarget;
        requestAnimationFrame(() => (list.querySelector('[aria-selected="true"]') as HTMLElement | null)?.focus());
      }}
    >
      {tabs.map((t) => {
        const active = t.id === activeId;
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={active}
            data-testid={testIdPrefix ? `${testIdPrefix}${t.id}` : undefined}
            tabIndex={active ? 0 : -1}
            onClick={() => onSelect(t.id)}
            className={`relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-t-lg px-3 pb-3 pt-2 text-sm font-medium transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-500 ${
              active ? "text-[var(--sky-ink)]" : "text-[var(--sky-muted)] hover:text-[var(--sky-ink)]"
            }`}
          >
            <span>{t.label}</span>
            {t.badge}
            {active && (
              <motion.span
                layoutId={indicatorId}
                aria-hidden="true"
                transition={SKY_SPRING}
                className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-sky-600"
              />
            )}
          </button>
        );
      })}
    </div>
  );
}

/* 6. Table */
export function SkyTable({
  headers,
  rows,
}: {
  headers: string[];
  rows: Array<Array<React.ReactNode>>;
}) {
  return (
    <div className="overflow-x-auto rounded-xl border border-[var(--sky-border)]">
      <table className="w-full text-left text-xs border-collapse">
        <thead className="bg-[var(--sky-surface-muted)] text-[11px] text-[var(--sky-muted)]">
          <tr>
            {headers.map((h, i) => (
              <th key={i} className="px-3.5 py-2.5 font-semibold">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--sky-border)] bg-[var(--sky-surface)]">
          {rows.map((cells, ri) => (
            <tr key={ri} className="hover:bg-[var(--sky-surface-muted)] transition-colors duration-150">
              {cells.map((cell, ci) => (
                <td key={ci} className="px-3.5 py-2.5 align-middle">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* 7. EmptyState — always gives the next step */
export function SkyEmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="space-y-3 rounded-2xl border border-dashed border-[var(--sky-border-strong)] bg-white px-6 py-10 text-center">
      {icon && (
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl border border-sky-500/20 bg-sky-500/10 text-sky-700">
          {icon}
        </div>
      )}
      <h3 className="text-sm font-semibold text-[var(--sky-ink)]">{title}</h3>
      <p className="mx-auto max-w-md text-xs leading-relaxed text-[var(--sky-muted)]">{description}</p>
      {action && <div className="pt-1">{action}</div>}
    </div>
  );
}

/* 8. Toast (with Undo support) */
export interface SkyToastItem {
  id: string;
  message: string;
  undoLabel?: string;
  onUndo?: () => void;
}
const ToastCtx = createContext<{ pushToast: (t: Omit<SkyToastItem, "id">) => void }>({
  pushToast: () => {},
});
export function useSkyToast() {
  return useContext(ToastCtx);
}
export function SkyToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<SkyToastItem[]>([]);
  const pushToast = useCallback((t: Omit<SkyToastItem, "id">) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-2), { id, ...t }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 5500);
  }, []);
  return (
    <ToastCtx.Provider value={{ pushToast }}>
      {children}
      <div
        aria-live="polite"
        className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm w-full pointer-events-none px-4 sm:px-0"
      >
        <AnimatePresence initial={false}>
        {toasts.map((t) => (
          <motion.div
            key={t.id}
            layout
            initial={{ opacity: 0, y: 12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, x: 24, transition: { duration: 0.15 } }}
            transition={SKY_SPRING}
            className="pointer-events-auto flex items-center justify-between gap-3 rounded-xl border border-[var(--sky-border)] bg-[var(--sky-surface)] px-4 py-3 text-xs shadow-float"
          >
            <span className="text-[var(--sky-ink)] font-medium">{t.message}</span>
            <div className="flex items-center gap-2 shrink-0">
              {t.onUndo && (
                <button
                  type="button"
                  onClick={() => {
                    t.onUndo?.();
                    setToasts((prev) => prev.filter((x) => x.id !== t.id));
                  }}
                  className="inline-flex items-center gap-1 font-semibold text-sky-700 hover:underline"
                >
                  <RotateCcw className="h-3 w-3" />
                  {t.undoLabel || "Undo"}
                </button>
              )}
              <button
                type="button"
                aria-label="Dismiss notification"
                onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))}
                className="text-[var(--sky-muted)] hover:text-[var(--sky-ink)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </motion.div>
        ))}
        </AnimatePresence>
      </div>
    </ToastCtx.Provider>
  );
}

/* 9. Modal — spring scale-in over a blurred backdrop */
export function SkyModal({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useDialogA11y<HTMLDivElement>(open, onClose);
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="sky-modal"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.12 } }}
          transition={{ duration: 0.18 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/30 p-4 backdrop-blur-sm"
          onClick={onClose}
        >
          <motion.div
            ref={ref}
            role="dialog"
            aria-modal="true"
            aria-label={title}
            tabIndex={-1}
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.12 } }}
            transition={SKY_SPRING}
            className="w-full max-w-lg overflow-hidden rounded-2xl border border-[var(--sky-border)] bg-[var(--sky-surface)] shadow-float"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[var(--sky-border)] px-5 py-3.5">
              <h3 className="text-sm font-semibold text-[var(--sky-ink)]">{title}</h3>
              <button
                type="button"
                aria-label="Close modal"
                onClick={onClose}
                className="rounded-lg p-1 text-[var(--sky-muted)] hover:bg-[var(--sky-surface-muted)] hover:text-[var(--sky-ink)] focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5">{children}</div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/* 10. Drawer — springs in from the right */
export function SkyDrawer({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useDialogA11y<HTMLElement>(open, onClose);
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="sky-drawer"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.15 } }}
          transition={{ duration: 0.18 }}
          className="fixed inset-0 z-50 flex justify-end bg-slate-950/25 backdrop-blur-[2px]"
          onClick={onClose}
        >
          <motion.aside
            ref={ref}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={title}
            initial={{ x: 48, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: 32, opacity: 0, transition: { duration: 0.15 } }}
            transition={SKY_SPRING}
            className="flex h-full w-full max-w-md flex-col border-l border-[var(--sky-border)] bg-[var(--sky-surface)] shadow-float"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[var(--sky-border)] px-5 py-4">
              <h3 className="text-sm font-semibold text-[var(--sky-ink)]">{title}</h3>
              <button
                type="button"
                aria-label="Close drawer"
                onClick={onClose}
                className="rounded-lg p-1.5 text-[var(--sky-muted)] hover:bg-[var(--sky-surface-muted)] hover:text-[var(--sky-ink)] focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="sky-scroll flex-1 overflow-y-auto p-5">{children}</div>
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/* 11. CodeBlock (with copy) */
export function SkyCodeBlock({
  code,
  label,
}: {
  code: string;
  label?: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="rounded-xl border border-[var(--sky-border)] bg-slate-950 text-slate-100 overflow-hidden text-xs">
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-slate-800 bg-slate-900/90 text-[11px] text-slate-400">
        <span className="font-mono">{label || "command"}</span>
        <button
          type="button"
          onClick={() => {
            navigator.clipboard?.writeText(code).catch(() => {});
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
          }}
          className="inline-flex items-center gap-1 hover:text-white transition-colors"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="p-3 font-mono overflow-x-auto leading-relaxed">{code}</pre>
    </div>
  );
}

/* 12. Timeline */
export function SkyTimeline({
  items,
}: {
  items: Array<{ id: string; title: string; subtitle?: string; timestamp?: string; tone?: "green" | "amber" | "orange" | "sky" | "neutral" }>;
}) {
  const dot = {
    green: "bg-emerald-500",
    amber: "bg-amber-500",
    orange: "bg-orange-500",
    sky: "bg-sky-500",
    neutral: "bg-slate-400",
  };
  return (
    <ol className="space-y-3 border-l-2 border-[var(--sky-border)] pl-4 ml-2">
      {items.map((item) => (
        <li key={item.id} className="relative text-xs space-y-0.5">
          <span
            className={`absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full ring-4 ring-[var(--sky-surface)] ${dot[item.tone ?? "neutral"]}`}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-[var(--sky-ink)]">{item.title}</span>
            {item.timestamp && (
              <span className="font-mono text-[11px] text-[var(--sky-muted)]">{item.timestamp}</span>
            )}
          </div>
          {item.subtitle && <div className="text-[var(--sky-muted)]">{item.subtitle}</div>}
        </li>
      ))}
    </ol>
  );
}

/* 13. DiffView (GitHub-style grouped diff viewer) */
export function SkyDiffView({
  path,
  currentValue,
  nextValue,
}: {
  path: string;
  currentValue: unknown;
  nextValue: unknown;
}) {
  return (
    <div className="rounded-xl border border-[var(--sky-border)] overflow-hidden font-mono text-[11px]">
      <div className="px-3 py-1 bg-[var(--sky-surface-muted)] border-b border-[var(--sky-border)] font-semibold text-[var(--sky-ink)]">
        {path}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-[var(--sky-border)]">
        <div className="p-2.5 bg-red-500/8 text-red-900 break-all">
          <span className="font-bold mr-1.5">- current:</span>
          {JSON.stringify(currentValue)}
        </div>
        <div className="p-2.5 bg-emerald-500/8 text-emerald-900 break-all">
          <span className="font-bold mr-1.5">+ next:</span>
          {JSON.stringify(nextValue)}
        </div>
      </div>
    </div>
  );
}

/* 14. Skeleton (shimmer) */
export function SkySkeleton({ className = "h-4 w-full" }: { className?: string }) {
  return <div aria-hidden="true" className={`sky-shimmer rounded-lg ${className}`} />;
}

/* 15. StageBar (Rehearse -> Release -> Rescue) as a connected stepper */
export function SkyStageBar({
  mode,
  hasPassingProof,
  contained,
  exposurePct,
}: {
  mode: "off" | "shadow" | "live" | "released" | string;
  hasPassingProof?: boolean;
  contained?: boolean;
  exposurePct?: number;
}) {
  const stages = [
    {
      id: "rehearse",
      n: 1,
      label: "Rehearse",
      detail: hasPassingProof ? "Proof passed" : mode === "shadow" ? "Shadow active" : "Proof not passed yet",
      active: mode === "shadow" || Boolean(hasPassingProof),
      done: Boolean(hasPassingProof),
    },
    {
      id: "release",
      n: 2,
      label: "Release",
      detail: mode === "released" ? "100% shipped" : mode === "live" ? `${exposurePct ?? 100}% exposed` : "Awaiting budget",
      active: mode === "live" || mode === "released",
      done: mode === "released",
    },
    {
      id: "rescue",
      n: 3,
      label: "Rescue",
      detail: contained ? "Canopy deployed" : "Auto-rescue armed",
      active: Boolean(contained) || mode === "live",
      done: Boolean(contained),
    },
  ];
  const reached = stages.reduce((last, s, i) => (s.active ? i : last), -1);
  const progress = reached <= 0 ? 0 : reached / (stages.length - 1);
  return (
    <div data-testid="release-stage-bar" className="relative">
      {/* connector track + animated progress line, centred on the step nodes (desktop) */}
      <div aria-hidden="true" className="absolute left-[16.66%] right-[16.66%] top-4 hidden h-px bg-[var(--sky-border-strong)] sm:block">
        <motion.div
          className={`h-full origin-left ${contained ? "bg-gradient-to-r from-sky-500 via-sky-500 to-orange-500" : "bg-sky-500"}`}
          initial={{ scaleX: 0 }}
          animate={{ scaleX: progress }}
          transition={{ duration: 0.6, ease: SKY_EASE, delay: 0.1 }}
        />
      </div>
      <ol className="relative grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-2">
        {stages.map((s) => {
          const rescue = s.id === "rescue" && contained;
          const node = rescue
            ? "border-orange-500 bg-orange-500 text-slate-950"
            : s.done
              ? "border-sky-600 bg-sky-600 text-white "
              : s.active
                ? "border-sky-600 bg-[var(--sky-surface)] text-sky-700 "
                : "border-[var(--sky-border-strong)] bg-[var(--sky-surface)] text-[var(--sky-muted)]";
          return (
            <li key={s.id} className="flex items-center gap-3 sm:flex-col sm:gap-2 sm:text-center">
              <span
                className={`relative grid h-8 w-8 shrink-0 place-items-center rounded-full border-2 text-xs font-bold transition-colors duration-300 ${node}`}
              >
                {s.active && !s.done && <span aria-hidden="true" className="sky-breathe absolute inset-0 rounded-full text-sky-500/60" />}
                {s.done ? <Check className="h-4 w-4" strokeWidth={3} /> : <span className="relative">{s.n}</span>}
              </span>
              <span className="min-w-0">
                <span className={`block text-sm font-semibold ${rescue ? "text-orange-700" : "text-[var(--sky-ink)]"}`}>
                  {s.label}
                </span>
                <span className="block text-xs text-[var(--sky-muted)]">{s.detail}</span>
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/* 16. Compact Sky BudgetBar */
export function SkyBudgetBar({
  exposurePct,
  maxPct,
  status,
}: {
  exposurePct: number;
  maxPct: number;
  status: string;
}) {
  return (
    <div className="space-y-1.5 text-xs">
      <div className="flex items-center justify-between font-mono text-[11px]">
        <span className="text-[var(--sky-muted)]">Budget status: {status}</span>
        <span className="font-bold text-[var(--sky-ink)]">
          {exposurePct}% / {maxPct}% cap
        </span>
      </div>
      <div className="relative h-2 rounded-full bg-[var(--sky-surface-muted)] overflow-hidden">
        <div
          className="absolute inset-y-0 left-0 bg-sky-500/25 rounded-full"
          style={{ width: `${Math.min(100, Math.max(0, maxPct))}%` }}
        />
        <div
          className="relative h-full rounded-full bg-gradient-to-r from-sky-500 to-sky-600 transition-all duration-500"
          style={{ width: `${Math.min(100, Math.max(0, exposurePct))}%` }}
        />
      </div>
    </div>
  );
}

/* 17. Unified release status pill (single status model everywhere) */
export function UnifiedStatusPill({ presentation }: { presentation: UnifiedStatusPresentation }) {
  const live = presentation.status === "Protecting" || presentation.status === "Shadow testing";
  const needsYou = presentation.status === "Needs you";
  return (
    <span
      data-testid="unified-status"
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium ${presentation.badgeClass} ${
        needsYou ? "sky-attention" : ""
      }`}
    >
      <span aria-hidden="true" className={`relative h-1.5 w-1.5 rounded-full bg-current ${live ? "sky-breathe" : ""}`} />
      {presentation.status}
    </span>
  );
}
