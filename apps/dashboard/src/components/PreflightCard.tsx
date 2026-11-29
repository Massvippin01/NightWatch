"use client";

import React from "react";
import { CheckCircle2, ShieldAlert, Trash2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/primitives";
import { PlainPreflightResult, shortenLocation } from "@/lib/plain";

function formatDiscoverySource(source: PlainPreflightResult["source"]): string {
  if (source === "sql_7d") return "7-day real traffic (SQL)";
  if (source === "config_fallback") return "nightwatch.yml fallback";
  return "Default cohorts";
}

export function PreflightCard({ preflight }: { preflight?: PlainPreflightResult }) {
  if (!preflight) return null;

  const isBlocked = preflight.status === "blocked";

  return (
    <Card
      className={
        isBlocked
          ? "border-red-300 dark:border-red-500/40 bg-red-50/40 dark:bg-red-950/15"
          : "border-emerald-200 dark:border-emerald-500/30"
      }
    >
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2.5">
          {isBlocked ? (
            <ShieldAlert className="h-5 w-5 text-red-600 dark:text-red-400 shrink-0" />
          ) : (
            <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
          )}
          <CardTitle className="text-lg">
            Preflight synthetic check (0 real users exposed)
          </CardTitle>
        </div>
        <span
          className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${
            isBlocked
              ? "bg-red-100 text-red-800 dark:bg-red-500/20 dark:text-red-300"
              : "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300"
          }`}
        >
          {isBlocked ? "Blocked before Step 1" : "All cohorts passed"}
        </span>
      </CardHeader>

      <CardContent className="space-y-4">
        <p className="text-sm font-medium text-zinc-900 dark:text-slate-100">
          {preflight.summaryLine}
        </p>

        <div className="flex flex-wrap gap-x-6 gap-y-2 text-xs text-zinc-600 dark:text-slate-400">
          <span>
            Cohort source: <strong className="text-zinc-900 dark:text-slate-200">{formatDiscoverySource(preflight.source)}</strong>
          </span>
          <span>
            Duration: <strong className="text-zinc-900 dark:text-slate-200 tabular-nums">{preflight.durationMs} ms</strong>
          </span>
          <span className="inline-flex items-center gap-1">
            <Trash2 className="h-3.5 w-3.5" />
            Synthetic identities cleaned:{" "}
            <strong className="text-zinc-900 dark:text-slate-200 tabular-nums">
              {preflight.cleanedUpCount}/{preflight.syntheticIdentitiesCreated}
            </strong>
          </span>
        </div>

        <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-slate-800 bg-white dark:bg-[#0b101b]">
          <table className="w-full text-left text-xs sm:text-sm">
            <thead className="border-b border-zinc-200 dark:border-slate-800 text-xs text-zinc-600 dark:text-slate-400">
              <tr>
                <th className="px-3.5 py-2.5 font-medium">Cohort</th>
                <th className="px-3.5 py-2.5 font-medium">Identities</th>
                <th className="px-3.5 py-2.5 font-medium">Variant</th>
                <th className="px-3.5 py-2.5 font-medium">Verdict</th>
                <th className="px-3.5 py-2.5 font-medium">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-slate-800/80">
              {preflight.verdicts.map((v) => {
                const loc = v.topCodeLocation ? shortenLocation(v.topCodeLocation) : null;
                return (
                  <tr key={`${v.trait}:${v.value}`}>
                    <td className="px-3.5 py-2.5 font-medium text-zinc-900 dark:text-slate-100">
                      {v.label}{" "}
                      <span className="text-xs font-normal text-zinc-600 dark:text-slate-400">
                        ({v.trait}={v.value})
                      </span>
                    </td>
                    <td className="px-3.5 py-2.5 tabular-nums text-zinc-700 dark:text-slate-300">
                      {v.identitiesTested}
                    </td>
                    <td className="px-3.5 py-2.5 font-mono text-xs text-zinc-700 dark:text-slate-300">
                      {v.variantObserved || "treatment"}
                    </td>
                    <td className="px-3.5 py-2.5">
                      {v.passed ? (
                        <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400">
                          ✅ Passed
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-semibold text-red-700 dark:text-red-400">
                          ❌ Failed
                        </span>
                      )}
                    </td>
                    <td className="px-3.5 py-2.5 text-zinc-600 dark:text-slate-300">
                      {v.passed ? (
                        `${v.stepsRun} steps completed`
                      ) : (
                        <span>
                          {v.failedStep ? `${v.failedStep} · ` : ""}
                          {v.httpStatus ? `HTTP ${v.httpStatus}: ` : ""}
                          {v.errorMessage || "Flow failed"}
                          {loc ? ` (${loc})` : ""}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
