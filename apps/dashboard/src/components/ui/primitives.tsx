import React from "react";
import { PlainStatusLabel, SemanticTone } from "@/lib/plain";

export function Card({
  children,
  className = "",
  ...rest
}: React.HTMLAttributes<HTMLElement> & {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      {...rest}
      className={`rounded-2xl border border-zinc-200 bg-white shadow-sm dark:border-slate-800 dark:bg-[#101622] dark:shadow-none ${className}`}
    >
      {children}
    </section>
  );
}

export function CardHeader({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`px-6 pt-5 pb-4 border-b border-zinc-100 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-3 ${className}`}
    >
      {children}
    </div>
  );
}

export function CardTitle({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <h2 className={`text-base font-semibold text-zinc-950 dark:text-white tracking-tight ${className}`}>
      {children}
    </h2>
  );
}

export function CardContent({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return <div className={`p-6 ${className}`}>{children}</div>;
}

export function Skeleton({ className = "h-4 w-full" }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`animate-pulse rounded-lg bg-zinc-200/80 dark:bg-slate-800/80 ${className}`}
    />
  );
}

export function SkeletonCard({ lines = 3 }: { lines?: number }) {
  return (
    <Card>
      <CardContent className="p-6 space-y-3">
        <Skeleton className="h-5 w-1/3" />
        {Array.from({ length: lines }).map((_, idx) => (
          <Skeleton key={idx} className={`h-4 ${idx === lines - 1 ? "w-2/3" : "w-full"}`} />
        ))}
      </CardContent>
    </Card>
  );
}

export function StatusPill({
  label,
  tone,
}: {
  label: PlainStatusLabel;
  tone: SemanticTone;
}) {
  const styles: Record<SemanticTone, { badge: string; dot: string }> = {
    green: {
      badge:
        "bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/35",
      dot: "bg-emerald-600 dark:bg-emerald-400",
    },
    amber: {
      badge:
        "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/35",
      dot: "bg-amber-500 dark:bg-amber-400",
    },
    red: {
      badge:
        "bg-red-50 text-red-800 border-red-200 dark:bg-red-500/15 dark:text-red-300 dark:border-red-500/35",
      dot: "bg-red-600 dark:bg-red-400",
    },
  };

  const s = styles[tone];
  return (
    <span
      className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs sm:text-sm font-semibold border whitespace-nowrap ${s.badge}`}
    >
      <span className={`h-2 w-2 rounded-full ${s.dot}`} />
      {label}
    </span>
  );
}

const ROLLOUT_STAGES = [
  { step: 0, label: "0%" },
  { step: 1, label: "5%" },
  { step: 2, label: "25%" },
  { step: 3, label: "50%" },
  { step: 4, label: "100%" },
];

export function RolloutRail({
  currentStep,
  status,
}: {
  currentStep: number;
  status: string;
}) {
  const isStopped = status === "killed" || status === "blocked";
  const isShipped = status === "completed";
  const effectiveStep = isShipped ? 4 : currentStep;

  return (
    <div className="flex items-center gap-1.5 flex-wrap" aria-label="Rollout stage">
      <span className="text-xs font-medium text-zinc-500 dark:text-slate-400 mr-1">Rollout</span>
      {ROLLOUT_STAGES.map((stage, idx) => {
        const active = effectiveStep === stage.step;
        const passed = effectiveStep > stage.step;

        let pill =
          "bg-zinc-100 text-zinc-500 border-zinc-200 dark:bg-slate-800/70 dark:text-slate-400 dark:border-slate-700";
        if (active && isStopped) {
          pill =
            "bg-red-50 text-red-700 border-red-300 dark:bg-red-500/20 dark:text-red-300 dark:border-red-500/50";
        } else if (active && status === "waiting") {
          pill =
            "bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-500/20 dark:text-amber-300 dark:border-amber-500/50";
        } else if (active || passed) {
          pill =
            "bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/40";
        }

        return (
          <React.Fragment key={stage.step}>
            <span className={`px-2 py-0.5 rounded-md border text-xs font-semibold tabular-nums ${pill}`}>
              {stage.label}
            </span>
            {idx < ROLLOUT_STAGES.length - 1 && (
              <span className="text-zinc-300 dark:text-slate-700 text-xs">→</span>
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
}
