"use client";

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Check, Copy, RotateCcw, X } from "lucide-react";
import type { UnifiedStatusPresentation } from "@/lib/statusModel";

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
    md: "px-4 py-2 text-xs sm:text-sm rounded-xl",
    lg: "px-5 py-2.5 text-sm rounded-xl",
  };
  const variants: Record<SkyButtonVariant, string> = {
    primary:
      "bg-sky-700 hover:bg-sky-800 text-white shadow-sm dark:bg-sky-500 dark:hover:bg-sky-400 dark:text-slate-950",
    secondary:
      "border border-[var(--sky-border)] bg-[var(--sky-surface)] hover:bg-[var(--sky-surface-muted)] text-[var(--sky-ink)]",
    ghost:
      "hover:bg-[var(--sky-surface-muted)] text-[var(--sky-muted)] hover:text-[var(--sky-ink)]",
    danger:
      "bg-red-600 hover:bg-red-500 text-white",
    canopy:
      "bg-orange-500 hover:bg-orange-400 text-slate-950 shadow-sm",
  };
  return (
    <button
      {...rest}
      className={`inline-flex items-center justify-center gap-1.5 font-semibold transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:opacity-50 disabled:cursor-not-allowed ${sizes[size]} ${variants[variant]} ${className}`}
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
    green: "bg-emerald-500/12 text-emerald-800 border-emerald-500/30 dark:text-emerald-300",
    sky: "bg-sky-500/12 text-sky-800 border-sky-500/30 dark:text-sky-300",
    amber: "bg-amber-500/15 text-amber-900 border-amber-500/35 dark:text-amber-300",
    orange: "bg-orange-500/15 text-orange-900 border-orange-500/40 dark:text-orange-300",
    red: "bg-red-500/15 text-red-800 border-red-500/35 dark:text-red-300",
    neutral: "bg-slate-200/70 text-slate-800 border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700",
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
      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-xs font-semibold ${styles[tone]}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${dotColors[tone]}`} />
      {label}
    </span>
  );
}

/* 3. Card */
export function SkyCard({
  children,
  className = "",
  ...rest
}: React.HTMLAttributes<HTMLElement>) {
  return (
    <section
      {...rest}
      className={`rounded-2xl border border-[var(--sky-border)] bg-[var(--sky-surface)] shadow-sm transition-colors duration-200 ${className}`}
    >
      {children}
    </section>
  );
}

/* 4. Stat */
export function SkyStat({
  label,
  value,
  hint,
  tone = "default",
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  tone?: "default" | "green" | "orange" | "amber" | "red";
}) {
  const colorMap = {
    default: "text-[var(--sky-ink)]",
    green: "text-emerald-600 dark:text-emerald-400",
    orange: "text-orange-600 dark:text-orange-400",
    amber: "text-amber-600 dark:text-amber-400",
    red: "text-red-600 dark:text-red-400",
  };
  return (
    <div className="rounded-2xl border border-[var(--sky-border)] bg-[var(--sky-surface)] p-4 sm:p-5 space-y-1">
      <div className="text-xs font-medium text-[var(--sky-muted)]">{label}</div>
      <div className={`text-2xl sm:text-3xl font-bold tracking-tight tabular-nums ${colorMap[tone]}`}>
        {value}
      </div>
      {hint && <div className="text-[11px] text-[var(--sky-muted)]">{hint}</div>}
    </div>
  );
}

/* 5. Tabs */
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
  return (
    <div
      role="tablist"
      aria-label={label}
      className="flex flex-wrap items-center gap-1.5 border-b border-[var(--sky-border)] pb-3"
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
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
              active
                ? "bg-sky-700 text-white dark:bg-sky-400 dark:text-slate-950"
                : "text-[var(--sky-muted)] hover:bg-[var(--sky-surface-muted)] hover:text-[var(--sky-ink)]"
            }`}
          >
            <span>{t.label}</span>
            {t.badge}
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
        <thead className="bg-[var(--sky-surface-muted)] text-[var(--sky-muted)] uppercase text-[10px] tracking-wider">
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
            <tr key={ri} className="hover:bg-[var(--sky-surface-muted)]/60 transition-colors duration-150">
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

/* 7. EmptyState */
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
    <div className="rounded-2xl border border-dashed border-[var(--sky-border)] bg-[var(--sky-surface)] p-8 text-center space-y-2.5">
      {icon && (
        <div className="mx-auto h-10 w-10 rounded-xl bg-sky-500/10 text-sky-700 dark:text-sky-400 flex items-center justify-center">
          {icon}
        </div>
      )}
      <h3 className="text-sm font-semibold text-[var(--sky-ink)]">{title}</h3>
      <p className="text-xs text-[var(--sky-muted)] max-w-md mx-auto leading-relaxed">{description}</p>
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
        {toasts.map((t) => (
          <div
            key={t.id}
            className="pointer-events-auto rounded-xl border border-[var(--sky-border)] bg-[var(--sky-surface)] px-4 py-3 shadow-lg flex items-center justify-between gap-3 text-xs"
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
                  className="inline-flex items-center gap-1 font-semibold text-sky-700 dark:text-sky-400 hover:underline"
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
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/* 9. Modal */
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
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="w-full max-w-lg rounded-2xl border border-[var(--sky-border)] bg-[var(--sky-surface)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-[var(--sky-border)] flex items-center justify-between">
          <h3 className="text-sm font-bold text-[var(--sky-ink)]">{title}</h3>
          <button
            type="button"
            aria-label="Close modal"
            onClick={onClose}
            className="p-1 rounded-lg text-[var(--sky-muted)] hover:bg-[var(--sky-surface-muted)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

/* 10. Drawer */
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
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[2px]" onClick={onClose}>
      <aside
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-full max-w-md h-full border-l border-[var(--sky-border)] bg-[var(--sky-surface)] shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[var(--sky-border)] flex items-center justify-between">
          <h3 className="text-sm font-bold text-[var(--sky-ink)]">{title}</h3>
          <button
            type="button"
            aria-label="Close drawer"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[var(--sky-muted)] hover:bg-[var(--sky-surface-muted)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5">{children}</div>
      </aside>
    </div>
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
        <div className="p-2.5 bg-red-500/8 text-red-900 dark:text-red-300 break-all">
          <span className="font-bold mr-1.5">- current:</span>
          {JSON.stringify(currentValue)}
        </div>
        <div className="p-2.5 bg-emerald-500/8 text-emerald-900 dark:text-emerald-300 break-all">
          <span className="font-bold mr-1.5">+ next:</span>
          {JSON.stringify(nextValue)}
        </div>
      </div>
    </div>
  );
}

/* 14. Skeleton */
export function SkySkeleton({ className = "h-4 w-full" }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`animate-pulse rounded-lg bg-[var(--sky-surface-muted)] ${className}`}
    />
  );
}

/* 15. StageBar (Rehearse -> Release -> Rescue) */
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
      label: "1. Rehearse",
      detail: hasPassingProof ? "Proof passed" : mode === "shadow" ? "Shadow active" : "Proof not passed yet",
      active: mode === "shadow" || Boolean(hasPassingProof),
      done: Boolean(hasPassingProof),
      tone: "sky",
    },
    {
      id: "release",
      label: "2. Release",
      detail: mode === "released" ? "100% shipped" : mode === "live" ? `${exposurePct ?? 100}% exposed` : "Awaiting budget",
      active: mode === "live" || mode === "released",
      done: mode === "released",
      tone: "green",
    },
    {
      id: "rescue",
      label: "3. Rescue",
      detail: contained ? "Canopy deployed" : "Auto-rescue armed",
      active: Boolean(contained) || mode === "live",
      done: Boolean(contained),
      tone: contained ? "orange" : "neutral",
    },
  ];
  return (
    <div
      data-testid="release-stage-bar"
      className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 rounded-2xl border border-[var(--sky-border)] bg-[var(--sky-surface)] p-3"
    >
      {stages.map((s) => (
        <div
          key={s.id}
          className={`rounded-xl px-3.5 py-2.5 border transition-colors duration-150 ${
            s.id === "rescue" && contained
              ? "border-orange-500/40 bg-orange-500/10"
              : s.active
                ? "border-sky-500/35 bg-sky-500/8"
                : "border-transparent bg-[var(--sky-surface-muted)]/60"
          }`}
        >
          <div className="flex items-center justify-between text-xs font-bold text-[var(--sky-ink)]">
            <span>{s.label}</span>
            {s.done && <span className="text-emerald-500">✓</span>}
          </div>
          <div className="text-[11px] text-[var(--sky-muted)] mt-0.5">{s.detail}</div>
        </div>
      ))}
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
          className="relative h-full bg-emerald-500 rounded-full transition-all duration-200"
          style={{ width: `${Math.min(100, Math.max(0, exposurePct))}%` }}
        />
      </div>
    </div>
  );
}

/* 17. Unified release status pill (single status model everywhere) */
export function UnifiedStatusPill({ presentation }: { presentation: UnifiedStatusPresentation }) {
  return (
    <span
      data-testid="unified-status"
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${presentation.badgeClass}`}
    >
      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />
      {presentation.status}
    </span>
  );
}
