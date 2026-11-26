import React from "react";

export function Card({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      className={`rounded-xl border border-slate-800/90 bg-[#0d111a]/95 shadow-[0_1px_0_0_rgba(148,163,184,0.06)_inset] ${className}`}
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
    <div className={`px-5 pt-4 pb-3 border-b border-slate-800/60 flex items-center justify-between gap-3 ${className}`}>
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
    <h2 className={`text-sm font-semibold text-slate-100 tracking-tight ${className}`}>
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
  return <div className={`p-5 ${className}`}>{children}</div>;
}

export type HealthKey = "healthy" | "kill_proposed" | "killed" | "paused" | "waiting" | "completed";

export function HealthBadge({ health }: { health: HealthKey }) {
  const config: Record<HealthKey, { style: string; dot: string; label: string }> = {
    healthy: {
      style: "bg-emerald-500/12 text-emerald-300 border-emerald-500/30",
      dot: "bg-emerald-400",
      label: "Healthy",
    },
    kill_proposed: {
      style: "bg-rose-500/20 text-rose-200 border-rose-500/50 animate-pulse",
      dot: "bg-rose-400",
      label: "Kill Proposed",
    },
    killed: {
      style: "bg-rose-500/15 text-rose-300 border-rose-500/35",
      dot: "bg-rose-500",
      label: "Killed (0% Trt)",
    },
    paused: {
      style: "bg-amber-500/15 text-amber-200 border-amber-500/35",
      dot: "bg-amber-400",
      label: "Paused",
    },
    waiting: {
      style: "bg-slate-800 text-slate-200 border-slate-700",
      dot: "bg-sky-400",
      label: "Awaiting 👍",
    },
    completed: {
      style: "bg-sky-500/15 text-sky-200 border-sky-500/30",
      dot: "bg-sky-400",
      label: "Completed",
    },
  };

  const c = config[health];
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border whitespace-nowrap ${c.style}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${c.dot}`} />
      {c.label}
    </span>
  );
}

const CANARY_STEPS = [
  { step: 0, pct: "0%", name: "Hold" },
  { step: 1, pct: "5%", name: "Step 1" },
  { step: 2, pct: "25%", name: "Step 2" },
  { step: 3, pct: "50%", name: "Step 3" },
];

export function StepProgressRail({
  currentStep,
  health,
  compact = false,
}: {
  currentStep: number;
  health: HealthKey;
  compact?: boolean;
}) {
  const isKilled = health === "killed" || health === "kill_proposed";
  return (
    <div className={`flex items-center ${compact ? "gap-1.5" : "gap-2"}`}>
      {CANARY_STEPS.map((s, idx) => {
        const reached = currentStep >= s.step && s.step > 0;
        const active = currentStep === s.step;
        let barColor = "bg-slate-800 border-slate-700 text-slate-400";
        if (active && isKilled) {
          barColor = "bg-rose-500/20 border-rose-500/50 text-rose-200";
        } else if (active && health === "paused") {
          barColor = "bg-amber-500/20 border-amber-500/50 text-amber-200";
        } else if (active) {
          barColor = "bg-sky-500/20 border-sky-400/60 text-sky-200";
        } else if (reached) {
          barColor = "bg-emerald-500/15 border-emerald-500/40 text-emerald-300";
        }

        return (
          <React.Fragment key={s.step}>
            <div
              className={`relative rounded-md border font-mono text-xs font-semibold tabular-nums transition-all duration-300 flex items-center gap-1.5 ${barColor} ${
                compact ? "px-2 py-0.5" : "px-2.5 py-1"
              } ${active ? "shadow-[0_0_12px_rgba(56,189,248,0.18)]" : ""}`}
              title={`${s.name} (${s.pct} treatment)`}
            >
              {active && health === "healthy" && (
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
              )}
              {active && isKilled && (
                <span className="h-1.5 w-1.5 rounded-full bg-rose-400 animate-ping" />
              )}
              {s.pct}
            </div>
            {idx < CANARY_STEPS.length - 1 && (
              <div
                className={`h-[2px] transition-colors duration-500 ${compact ? "w-2" : "w-4"} ${
                  currentStep > s.step
                    ? isKilled
                      ? "bg-rose-500/50"
                      : "bg-emerald-500/60"
                    : "bg-slate-800"
                }`}
              />
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
}
