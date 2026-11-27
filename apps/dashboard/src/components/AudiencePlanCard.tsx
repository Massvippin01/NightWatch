import React from "react";
import { CheckCircle2, CircleDot, Clock, Pin, ShieldAlert, ShieldOff } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/primitives";
import { PlainRolloutDetail, PlainStageConfig } from "@/lib/plain";

function describeStage(stage: PlainStageConfig): string {
  if (stage.kind === "segment") {
    const rule = stage.segment ? stage.segment : `${stage.trait} = ${stage.value}`;
    return `${stage.name} (${rule})`;
  }
  const pct = stage.percentage ?? 0;
  return `${pct}% rollout (${Math.round(pct / 2)}% new version)`;
}

export function AudiencePlanCard({ rollout }: { rollout: PlainRolloutDetail }) {
  const stages = rollout.stages || [];
  const pinned = rollout.pinnedIdentities || [];
  const excludedIds = rollout.excludedIdentities || [];
  const excludedSegs = rollout.excludedSegments || [];
  const partialRollbacks = rollout.partialRollbacks || [];

  const hasTargeting =
    stages.length > 0 ||
    pinned.length > 0 ||
    excludedIds.length > 0 ||
    excludedSegs.length > 0 ||
    partialRollbacks.length > 0;

  if (!hasTargeting) {
    return null;
  }

  const activeIdx = rollout.currentStageIndex ?? 0;
  const activeStage = stages[activeIdx];
  const whereNow =
    rollout.status === "waiting"
      ? "Not started yet (0% of users)"
      : rollout.status === "completed"
        ? "Finished — live for everyone (100%)"
        : rollout.status === "killed"
          ? "Stopped — everyone back on current version"
          : activeStage
            ? `Currently in stage ${activeIdx + 1} of ${stages.length}: ${describeStage(activeStage)}`
            : `Currently at ${Math.round((rollout.rolloutPercentage || 0) / 2)}% of everyone`;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Audience plan</CardTitle>
        <span className="text-xs sm:text-sm text-zinc-500 dark:text-slate-400">
          {whereNow}
        </span>
      </CardHeader>
      <CardContent className="space-y-5">
        {stages.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            {stages.map((st, idx) => {
              const isCompleted = rollout.status === "completed" || idx < activeIdx;
              const isCurrent = rollout.status === "running" && idx === activeIdx;
              return (
                <div
                  key={`${st.name}-${idx}`}
                  className={`rounded-xl border p-3.5 text-sm transition-colors ${
                    isCurrent
                      ? "border-emerald-400 dark:border-emerald-600 bg-emerald-50/60 dark:bg-emerald-950/30"
                      : isCompleted
                        ? "border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-900/60"
                        : "border-zinc-200 dark:border-slate-800 bg-white dark:bg-[#101622]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-zinc-900 dark:text-slate-100 truncate">
                      {idx + 1}. {st.name}
                    </span>
                    {isCompleted ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    ) : isCurrent ? (
                      <CircleDot className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    ) : (
                      <Clock className="h-4 w-4 text-zinc-400 dark:text-slate-500 shrink-0" />
                    )}
                  </div>
                  <div className="mt-1 text-xs text-zinc-600 dark:text-slate-300">
                    {st.kind === "segment"
                      ? st.segment || `${st.trait} = ${st.value}`
                      : `${st.percentage}% (${Math.round((st.percentage ?? 0) / 2)}% new)`}
                  </div>
                  <div className="mt-2 flex items-center gap-2 text-[11px] text-zinc-500 dark:text-slate-400">
                    <span>{st.holdMinutes}m hold</span>
                    <span>·</span>
                    <span>{st.approval === "auto" ? "auto" : "asks human"}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {(pinned.length > 0 || excludedIds.length > 0 || excludedSegs.length > 0) && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
            {pinned.length > 0 && (
              <div className="rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50/70 dark:bg-slate-900/50 p-3.5">
                <div className="flex items-center gap-1.5 font-semibold text-zinc-900 dark:text-slate-100">
                  <Pin className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  Always on new version (never in stats)
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {pinned.map((id) => (
                    <span
                      key={id}
                      className="px-2 py-0.5 rounded-md bg-white dark:bg-slate-800 border border-zinc-200 dark:border-slate-700 text-xs font-mono text-zinc-700 dark:text-slate-200"
                    >
                      {id}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {(excludedIds.length > 0 || excludedSegs.length > 0) && (
              <div className="rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50/70 dark:bg-slate-900/50 p-3.5">
                <div className="flex items-center gap-1.5 font-semibold text-zinc-900 dark:text-slate-100">
                  <ShieldOff className="h-4 w-4 text-zinc-500 dark:text-slate-400" />
                  Always on current version (never in stats)
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {excludedIds.map((id) => (
                    <span
                      key={id}
                      className="px-2 py-0.5 rounded-md bg-white dark:bg-slate-800 border border-zinc-200 dark:border-slate-700 text-xs font-mono text-zinc-700 dark:text-slate-200"
                    >
                      {id}
                    </span>
                  ))}
                  {excludedSegs.map((seg, i) => (
                    <span
                      key={`${seg.name || seg.trait}-${i}`}
                      className="px-2 py-0.5 rounded-md bg-white dark:bg-slate-800 border border-zinc-200 dark:border-slate-700 text-xs font-mono text-zinc-700 dark:text-slate-200"
                    >
                      {seg.segment || `${seg.trait}=${seg.value}`}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {partialRollbacks.length > 0 && (
          <div className="space-y-2">
            {partialRollbacks.map((pr, idx) => (
              <div
                key={`${pr.trait}-${pr.value}-${idx}`}
                className="flex items-start gap-2.5 rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 p-3.5 text-sm text-amber-950 dark:text-amber-100"
              >
                <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">
                    Stopped for {pr.humanLabel} only ({pr.trait} = {pr.value})
                  </div>
                  <div className="text-xs text-amber-800 dark:text-amber-200 mt-0.5">
                    {pr.auto ? "Stopped automatically by Nightwatch" : `Stopped by @${pr.actor}`} · Healthy users kept rolling out.
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
