import React from "react";
import { CheckCircle2, Circle, ShieldAlert } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/primitives";

export interface GateChecklist {
  minExposed: boolean;
  minErrors: boolean;
  minRatio: boolean;
  minConfidence: boolean;
  consecutiveChecks: number;
}

export function BrakeSafetyPanel({
  gates,
  cohortBreakdown,
}: {
  gates?: GateChecklist;
  cohortBreakdown: { guestErrors: number; authenticatedErrors: number };
}) {
  const rows = [
    {
      label: "Sample Floor",
      rule: "≥ 50 / variant",
      ok: gates?.minExposed ?? false,
    },
    {
      label: "Error Floor",
      rule: "≥ 5 trt errors",
      ok: gates?.minErrors ?? false,
    },
    {
      label: "Error Ratio",
      rule: "≥ 1.5× control",
      ok: gates?.minRatio ?? false,
    },
    {
      label: "Bayesian Conf.",
      rule: "≥ 95% beta prob",
      ok: gates?.minConfidence ?? false,
    },
    {
      label: "Persistence",
      rule: `${gates?.consecutiveChecks ?? 0}/2 checks`,
      ok: (gates?.consecutiveChecks ?? 0) >= 2,
    },
  ];

  const trippedCount = rows.filter((r) => r.ok).length;
  const totalCohortErr = cohortBreakdown.guestErrors + cohortBreakdown.authenticatedErrors;
  const guestSharePct =
    totalCohortErr > 0 ? Math.round((cohortBreakdown.guestErrors / totalCohortErr) * 100) : 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 text-rose-400" />
          5-Gate Brake Logic
        </CardTitle>
        <span
          className={`font-mono text-xs px-2 py-0.5 rounded border ${
            trippedCount === 5
              ? "bg-rose-500/15 border-rose-500/40 text-rose-300"
              : "bg-slate-900 border-slate-700 text-slate-300"
          }`}
        >
          {trippedCount}/5 armed
        </span>
      </CardHeader>
      <CardContent className="space-y-3">
        {rows.map((item) => (
          <div
            key={item.label}
            className={`flex items-center justify-between px-3 py-2.5 rounded-lg border transition-all duration-300 ${
              item.ok
                ? "nw-gate-armed bg-rose-950/25 border-rose-500/35 shadow-[0_0_16px_rgba(244,63,94,0.08)]"
                : "bg-slate-950/70 border-slate-800/90"
            }`}
          >
            <div>
              <div className="text-sm font-medium text-slate-100">{item.label}</div>
              <div className="text-xs font-mono text-slate-400">{item.rule}</div>
            </div>
            {item.ok ? (
              <CheckCircle2 className="h-5 w-5 text-rose-400 shrink-0" />
            ) : (
              <Circle className="h-5 w-5 text-slate-700 shrink-0" />
            )}
          </div>
        ))}

        {totalCohortErr > 0 && (
          <div className="pt-3 border-t border-slate-800/80 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-400 font-medium">Error Cohort Split</span>
              <span className="font-mono text-amber-300 font-semibold">
                {guestSharePct}% guest ({cohortBreakdown.guestErrors}/{totalCohortErr})
              </span>
            </div>
            <div className="h-2 w-full rounded-full bg-slate-800 overflow-hidden flex">
              <div
                className="h-full bg-rose-500 transition-all duration-700 ease-out"
                style={{ width: `${guestSharePct}%` }}
                title={`Guest errors: ${cohortBreakdown.guestErrors}`}
              />
              <div
                className="h-full bg-sky-500/70 transition-all duration-700 ease-out"
                style={{ width: `${100 - guestSharePct}%` }}
                title={`Authenticated errors: ${cohortBreakdown.authenticatedErrors}`}
              />
            </div>
            <div className="flex justify-between text-[11px] text-slate-500 font-mono">
              <span>Guest: {cohortBreakdown.guestErrors}</span>
              <span>Auth: {cohortBreakdown.authenticatedErrors}</span>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
