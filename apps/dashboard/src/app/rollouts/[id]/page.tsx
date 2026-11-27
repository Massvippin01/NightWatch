"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ExternalLink,
  ShieldCheck,
  Clock,
  AlertTriangle,
  OctagonAlert,
  PauseCircle,
  GitPullRequestArrow,
  Gauge,
} from "lucide-react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  HealthBadge,
  HealthKey,
  StepProgressRail,
} from "@/components/ui/primitives";
import { RolloutTelemetryChart, TimeseriesPoint } from "@/components/RolloutTelemetryChart";
import { BrakeSafetyPanel, GateChecklist } from "@/components/BrakeSafetyPanel";
import { EvidenceCard, EvidenceReportData } from "@/components/EvidenceCard";
import { ReleaseReportCard } from "@/components/ReleaseReportCard";
import { AnimatedNumber } from "@/components/AnimatedNumber";

interface RolloutDetail {
  id: string;
  featureName: string;
  experimentId: number;
  status: string;
  currentStep: number;
  rolloutPercentage: number;
  health: HealthKey;
  usersProtected: number;
  protectedPercentage: number;
  estimatedErrorsPrevented: number;
  controlExposed: number;
  controlErrors: number;
  controlCheckouts: number;
  treatmentExposed: number;
  treatmentErrors: number;
  treatmentCheckouts: number;
  checkoutViews: number;
  cohortBreakdown: { guestErrors: number; authenticatedErrors: number };
  gateChecklist?: GateChecklist;
  timeToDetectMs?: number;
  timeToKillMs?: number;
  killPropagationMs?: number;
  timeToDecisionMinutes?: number | null;
  evidence?: EvidenceReportData;
  releaseReport?: string;
  releaseReportPath?: string;
  issueUrl?: string;
  timeseries: TimeseriesPoint[];
  timeline: Array<{
    timestamp: string;
    actor: string;
    source: string;
    action: string;
    details?: string;
  }>;
}

function fmtDuration(ms?: number): string {
  if (ms === undefined || ms === null) return "—";
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

const SOURCE_BADGES: Record<string, string> = {
  github: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  human: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  brake: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  accel: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  cli: "bg-slate-800 text-slate-300 border-slate-700",
};

export default function RolloutDetailPage({ params }: { params: { id: string } }) {
  const [rollout, setRollout] = useState<RolloutDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [syncPulse, setSyncPulse] = useState(false);

  useEffect(() => {
    let active = true;
    let pulseTimer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const res = await fetch(`/api/rollouts/${encodeURIComponent(params.id)}`, {
          cache: "no-store",
        });
        const data = await res.json();
        if (!active) return;
        if (data.rollout) {
          setRollout(data.rollout);
          setError(null);
          setLastSyncedAt(new Date().toLocaleTimeString("en-US", { hour12: false }));
          setSyncPulse(true);
          clearTimeout(pulseTimer);
          pulseTimer = setTimeout(() => setSyncPulse(false), 550);
        } else {
          setError(data.error || "Rollout not found");
        }
      } catch (err: any) {
        if (active) setError(err?.message || "Failed to fetch rollout");
      }
    };
    load();
    const timer = setInterval(load, 2000);
    return () => {
      active = false;
      clearInterval(timer);
      clearTimeout(pulseTimer);
    };
  }, [params.id]);

  if (!rollout) {
    return (
      <div className="space-y-4">
        <Link href="/" className="inline-flex items-center gap-2 text-sm text-slate-400 hover:text-white">
          <ArrowLeft className="h-4 w-4" /> All Rollouts
        </Link>
        <Card>
          <CardContent className="py-16 text-center text-slate-300 text-base">
            {error || "Synchronizing telemetry stream..."}
          </CardContent>
        </Card>
      </div>
    );
  }

  const ctrlErrNum = rollout.controlExposed > 0 ? (rollout.controlErrors / rollout.controlExposed) * 100 : 0;
  const trtErrNum = rollout.treatmentExposed > 0 ? (rollout.treatmentErrors / rollout.treatmentExposed) * 100 : 0;
  const ctrlChkNum = rollout.controlExposed > 0 ? (rollout.controlCheckouts / rollout.controlExposed) * 100 : 0;
  const trtChkNum = rollout.treatmentExposed > 0 ? (rollout.treatmentCheckouts / rollout.treatmentExposed) * 100 : 0;

  const ctrlErrPct = ctrlErrNum.toFixed(1);
  const trtErrPct = trtErrNum.toFixed(1);
  const ctrlChkPct = ctrlChkNum.toFixed(1);
  const trtChkPct = trtChkNum.toFixed(1);

  const riskRatio =
    rollout.controlErrors > 0 && rollout.controlExposed > 0 && rollout.treatmentExposed > 0
      ? (
          (rollout.treatmentErrors / rollout.treatmentExposed) /
          (rollout.controlErrors / rollout.controlExposed)
        ).toFixed(2)
      : rollout.treatmentErrors > 0
      ? "∞"
      : "1.00";

  const floorProgressPct = Math.min(
    100,
    Math.round((Math.min(rollout.controlExposed, rollout.treatmentExposed) / 50) * 100)
  );

  return (
    <div className="space-y-6">
      {/* Top Command Strip */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-2 border-b border-slate-800/80">
        <div className="space-y-2">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-white transition-colors"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Mission Control
          </Link>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl sm:text-3xl font-bold font-mono tracking-tight text-white">
              {rollout.featureName}
            </h1>
            <HealthBadge health={rollout.health} />
            <span className="text-xs font-mono px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-400">
              Experiment #{rollout.experimentId}
            </span>
            {lastSyncedAt && (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-mono text-slate-400">
                <span
                  className={`h-1.5 w-1.5 rounded-full transition-all duration-300 ${
                    syncPulse
                      ? "bg-emerald-300 scale-150 shadow-[0_0_8px_#34d399]"
                      : "bg-emerald-500/60 scale-100"
                  }`}
                />
                {lastSyncedAt}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <div className="space-y-1">
            <div className="text-[11px] text-slate-400 font-medium">Canary Progression Rail</div>
            <StepProgressRail currentStep={rollout.currentStep} health={rollout.health} />
          </div>

          {rollout.issueUrl && (
            <a
              href={rollout.issueUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-100 text-sm font-semibold transition-colors"
            >
              <GitPullRequestArrow className="h-4 w-4 text-sky-400" />
              GitHub Issue
              <ExternalLink className="h-3.5 w-3.5 text-slate-400" />
            </a>
          )}
        </div>
      </div>

      {/* Conditional High-Contrast Directive Banner */}
      {rollout.health === "kill_proposed" && (
        <div className="rounded-xl border border-rose-500/60 bg-rose-950/45 px-5 py-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="h-5 w-5 text-rose-400 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-bold text-rose-200">
                Kill Proposed — All 5 Brake Gates Tripped
              </p>
              <p className="text-sm text-rose-100/90 mt-0.5">
                Treatment error rate ({trtErrPct}%) exceeds Control ({ctrlErrPct}%). Reply{" "}
                <code className="px-1.5 py-0.5 rounded bg-rose-900/70 font-mono text-xs">/kill</code> or react 👎 in the GitHub issue to cut treatment traffic to 0%.
              </p>
            </div>
          </div>
          {rollout.issueUrl && (
            <a
              href={rollout.issueUrl}
              target="_blank"
              rel="noreferrer"
              className="px-3.5 py-2 rounded-lg bg-rose-500 hover:bg-rose-400 text-slate-950 text-xs font-bold transition-colors"
            >
              Confirm Kill in GitHub
            </a>
          )}
        </div>
      )}

      {rollout.health === "killed" && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-950/25 px-5 py-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <OctagonAlert className="h-5 w-5 text-rose-400 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-bold text-rose-200">
                Emergency Brake Applied — Treatment Stopped (0%)
              </p>
              <p className="text-sm text-slate-200 mt-0.5">
                {rollout.usersProtected.toLocaleString("en-US")} users stayed protected on Control ({rollout.protectedPercentage.toFixed(1)}% of traffic).
                {rollout.killPropagationMs !== undefined &&
                  ` Live checkout cutoff verified in ${fmtDuration(rollout.killPropagationMs)}.`}
              </p>
            </div>
          </div>
        </div>
      )}

      {rollout.health === "paused" && (
        <div className="rounded-xl border border-amber-500/45 bg-amber-950/25 px-5 py-4 flex items-center gap-3">
          <PauseCircle className="h-5 w-5 text-amber-400 shrink-0" />
          <div>
            <p className="text-sm font-bold text-amber-200">Rollout Paused — Hold Gate Active</p>
            <p className="text-sm text-amber-100/80 mt-0.5">
              Traffic progression is frozen while external errors or SRM alerts settle. Reply{" "}
              <code className="font-mono text-xs">/resume</code> or{" "}
              <code className="font-mono text-xs">/kill</code> in the GitHub issue.
            </p>
          </div>
        </div>
      )}

      {/* Asymmetric Hero Telemetry Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Blast Radius Shield Panel */}
        <Card className="lg:col-span-7 border-emerald-500/30 bg-gradient-to-br from-emerald-950/25 via-[#0d111a] to-[#0d111a]">
          <CardContent className="p-6 flex flex-col justify-between h-full space-y-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="flex items-center gap-2 text-emerald-300 text-xs font-semibold">
                  <ShieldCheck className="h-4 w-4" />
                  <span>Blast Radius Protection</span>
                </div>
                <div className="mt-2 flex items-baseline gap-3">
                  <span className="text-4xl sm:text-5xl font-extrabold text-white font-mono tabular-nums tracking-tight">
                    <AnimatedNumber value={rollout.usersProtected} />
                  </span>
                  <span className="text-sm text-emerald-300 font-medium">
                    users kept off faulty variant ({rollout.protectedPercentage.toFixed(1)}%)
                  </span>
                </div>
              </div>
              <div className="text-right shrink-0">
                <div className="text-xs text-slate-400">Errors Prevented</div>
                <div className="text-2xl font-bold text-sky-300 font-mono tabular-nums">
                  <AnimatedNumber value={rollout.estimatedErrorsPrevented} prefix="~" />
                </div>
              </div>
            </div>

            {/* Visual Protected vs Exposed Split Bar */}
            <div className="space-y-1.5">
              <div className="h-2.5 w-full rounded-full bg-slate-800 overflow-hidden flex">
                <div
                  className="h-full bg-emerald-500 nw-shimmer-bar transition-all duration-700 ease-out"
                  style={{ width: `${Math.min(100, Math.max(0, rollout.protectedPercentage))}%` }}
                />
                <div
                  className="h-full bg-rose-500/80 transition-all duration-700 ease-out"
                  style={{ width: `${Math.max(0, 100 - rollout.protectedPercentage)}%` }}
                />
              </div>
              <div className="flex justify-between text-xs text-slate-400 font-mono">
                <span>Protected on Control ({rollout.protectedPercentage.toFixed(1)}%)</span>
                <span>{rollout.checkoutViews} total checkout sessions</span>
              </div>
            </div>

            {/* Latency Timing Strip */}
            <div className="grid grid-cols-3 gap-3 pt-3 border-t border-slate-800/80">
              <div>
                <div className="text-[11px] text-slate-400 flex items-center gap-1">
                  <Clock className="h-3 w-3" /> Time to Detect
                </div>
                <div className="text-base font-bold text-white font-mono mt-0.5">
                  {fmtDuration(rollout.timeToDetectMs)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400">Kill Approval</div>
                <div className="text-base font-bold text-white font-mono mt-0.5">
                  {fmtDuration(rollout.timeToKillMs)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400">Live Store Cutoff</div>
                <div className="text-base font-bold text-emerald-300 font-mono mt-0.5">
                  {fmtDuration(rollout.killPropagationMs)}
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Error Differential & Decision Horizon Panel */}
        <Card className="lg:col-span-5">
          <CardContent className="p-6 flex flex-col justify-between h-full space-y-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-300">
                <Gauge className="h-4 w-4 text-sky-400" />
                <span>Error Differential</span>
              </div>
              <span
                className={`font-mono text-xs px-2 py-0.5 rounded border ${
                  rollout.treatmentErrors > rollout.controlErrors
                    ? "bg-rose-500/15 border-rose-500/35 text-rose-300"
                    : "bg-slate-900 border-slate-700 text-slate-300"
                }`}
              >
                {riskRatio}× relative risk
              </span>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3.5 transition-colors hover:border-sky-500/35">
                <div className="text-xs text-sky-300 font-medium">Old (Control)</div>
                <div className="mt-1 text-3xl font-bold text-white font-mono tabular-nums">
                  <AnimatedNumber value={ctrlErrNum} decimals={1} suffix="%" />
                </div>
                <div className="text-xs text-slate-400 font-mono mt-1">
                  {rollout.controlErrors} / {rollout.controlExposed} err
                </div>
              </div>

              <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3.5 transition-colors hover:border-rose-500/35">
                <div className="text-xs text-rose-300 font-medium">New (Treatment)</div>
                <div className="mt-1 text-3xl font-bold text-white font-mono tabular-nums">
                  <AnimatedNumber value={trtErrNum} decimals={1} suffix="%" />
                </div>
                <div className="text-xs text-slate-400 font-mono mt-1">
                  {rollout.treatmentErrors} / {rollout.treatmentExposed} err
                </div>
              </div>
            </div>

            {/* Sample Floor Progress toward Decision */}
            <div className="space-y-1.5 pt-2 border-t border-slate-800/80">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400">Statistical Sample Floor (50/variant)</span>
                <span className="font-mono font-semibold text-slate-200">
                  {rollout.timeToDecisionMinutes === 0
                    ? "Floor Met"
                    : rollout.timeToDecisionMinutes
                    ? `~${rollout.timeToDecisionMinutes} min left`
                    : `${floorProgressPct}%`}
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-sky-400 transition-all duration-700 ease-out"
                  style={{ width: `${floorProgressPct}%` }}
                />
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Primary Signal Chart + 5-Gate Brake Logic */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <RolloutTelemetryChart timeseries={rollout.timeseries} />
        <BrakeSafetyPanel
          gates={rollout.gateChecklist}
          cohortBreakdown={rollout.cohortBreakdown}
        />
      </div>

      {/* Side-by-Side Telemetry Ledger */}
      <Card>
        <CardHeader>
          <CardTitle>Variant Performance & Conversion Ledger</CardTitle>
          <span className="text-xs font-mono text-slate-400">
            Control vs Treatment direct attribution
          </span>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-800/80 text-xs text-slate-400 bg-slate-950/40">
                  <th className="py-3 px-5 font-medium">Metric</th>
                  <th className="py-3 px-4 font-medium text-sky-300">Old (Control)</th>
                  <th className="py-3 px-5 font-medium text-rose-300">New (Treatment)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
                <tr>
                  <td className="py-3.5 px-5 font-sans text-slate-200 font-medium">Exposed Users</td>
                  <td className="py-3.5 px-4 text-white font-bold">
                    {rollout.controlExposed.toLocaleString("en-US")}
                  </td>
                  <td className="py-3.5 px-5 text-white font-bold">
                    {rollout.treatmentExposed.toLocaleString("en-US")}
                  </td>
                </tr>
                <tr>
                  <td className="py-3.5 px-5 font-sans text-slate-200 font-medium">Error Rate</td>
                  <td className="py-3.5 px-4">
                    <span className="text-sky-300 font-bold">{ctrlErrPct}%</span>{" "}
                    <span className="text-xs text-slate-500">({rollout.controlErrors})</span>
                  </td>
                  <td className="py-3.5 px-5">
                    <span className="text-rose-300 font-bold">{trtErrPct}%</span>{" "}
                    <span className="text-xs text-slate-500">({rollout.treatmentErrors})</span>
                  </td>
                </tr>
                <tr>
                  <td className="py-3.5 px-5 font-sans text-slate-200 font-medium">
                    Checkout Conversion
                  </td>
                  <td className="py-3.5 px-4">
                    <span className="text-emerald-300 font-bold">{ctrlChkPct}%</span>{" "}
                    <span className="text-xs text-slate-500">({rollout.controlCheckouts})</span>
                  </td>
                  <td className="py-3.5 px-5">
                    <span className="text-emerald-300 font-bold">{trtChkPct}%</span>{" "}
                    <span className="text-xs text-slate-500">({rollout.treatmentCheckouts})</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Audit Trail & Deterministic Evidence */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <Card>
          <CardHeader>
            <CardTitle>Decision Audit Trail</CardTitle>
            <span className="text-xs text-slate-400">Who · Action · Source</span>
          </CardHeader>
          <CardContent>
            {rollout.timeline.length === 0 ? (
              <p className="text-sm text-slate-400">No decisions recorded yet.</p>
            ) : (
              <div className="space-y-3 max-h-96 overflow-y-auto pr-1">
                {[...rollout.timeline].reverse().map((ev, i) => {
                  const badgeStyle =
                    SOURCE_BADGES[ev.source] || "bg-slate-800 text-slate-300 border-slate-700";
                  return (
                    <div
                      key={`${ev.timestamp}-${i}`}
                      className="nw-timeline-item flex items-start justify-between gap-4 border-l-2 border-slate-700 pl-3.5 py-1"
                      style={{ animationDelay: `${Math.min(i, 6) * 35}ms` }}
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-100">
                          {ev.action}{" "}
                          <span className="text-slate-400 font-normal">by</span>{" "}
                          <span className="text-sky-300 font-mono">@{ev.actor}</span>
                        </div>
                        {ev.details && (
                          <p className="text-xs text-slate-400 mt-0.5 break-words">{ev.details}</p>
                        )}
                      </div>
                      <div className="text-right shrink-0">
                        <span
                          className={`text-[10px] font-mono px-2 py-0.5 rounded border uppercase ${badgeStyle}`}
                        >
                          {ev.source}
                        </span>
                        <div className="text-[11px] font-mono text-slate-500 mt-1 tabular-nums">
                          {new Date(ev.timestamp).toLocaleTimeString("en-US", { hour12: false })}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        <EvidenceCard evidence={rollout.evidence} />
      </div>

      <ReleaseReportCard
        rolloutId={rollout.id}
        report={rollout.releaseReport}
        reportPath={rollout.releaseReportPath}
      />
    </div>
  );
}
