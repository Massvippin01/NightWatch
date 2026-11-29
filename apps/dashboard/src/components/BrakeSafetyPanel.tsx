import React from "react";
import { CheckCircle2, Circle } from "lucide-react";

export interface GateChecklist {
  minExposed: boolean;
  minErrors: boolean;
  minRatio: boolean;
  minConfidence: boolean;
  consecutiveChecks: number;
}

export function BrakeSafetyPanel({
  gates,
  confidencePct,
}: {
  gates?: GateChecklist;
  confidencePct?: number | null;
}) {
  const confText =
    confidencePct !== undefined && confidencePct !== null
      ? `${confidencePct}% sure (needs ≥ 95% sure)`
      : "Needs ≥ 95% sure";

  const rows = [
    {
      label: "Enough users tested",
      rule: "At least 50 users on each version",
      ok: gates?.minExposed ?? false,
    },
    {
      label: "Enough errors seen",
      rule: "At least 5 users hit an error in the new version",
      ok: gates?.minErrors ?? false,
    },
    {
      label: "Clear error increase",
      rule: "New version error rate ≥ 1.5× current version",
      ok: gates?.minRatio ?? false,
    },
    {
      label: "Statistical confidence",
      rule: confText,
      ok: gates?.minConfidence ?? false,
    },
    {
      label: "Confirmed twice in a row",
      rule: `${gates?.consecutiveChecks ?? 0} of 2 consecutive checks`,
      ok: (gates?.consecutiveChecks ?? 0) >= 2,
    },
  ];

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-zinc-900 dark:text-white">Safety checks</h3>
        <span className="text-xs text-zinc-600 dark:text-slate-400">
          All 5 must trip before stopping automatically
        </span>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {rows.map((item) => (
          <div
            key={item.label}
            className={`flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border ${
              item.ok
                ? "bg-red-50/70 border-red-200 dark:bg-red-500/10 dark:border-red-500/30"
                : "bg-zinc-50 border-zinc-200 dark:bg-slate-900/60 dark:border-slate-800"
            }`}
          >
            <div>
              <div className="text-sm font-medium text-zinc-900 dark:text-slate-100">{item.label}</div>
              <div className="text-xs text-zinc-600 dark:text-slate-400">{item.rule}</div>
            </div>
            {item.ok ? (
              <CheckCircle2 className="h-4 w-4 text-red-600 dark:text-red-400 shrink-0" />
            ) : (
              <Circle className="h-4 w-4 text-zinc-300 dark:text-slate-600 shrink-0" />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
