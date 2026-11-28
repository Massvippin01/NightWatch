"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  OctagonAlert,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, RolloutRail, StatusPill } from "./ui/primitives";
import { RolloutTelemetryChart } from "./RolloutTelemetryChart";
import { EvidenceCard } from "./EvidenceCard";
import { BrakeSafetyPanel } from "./BrakeSafetyPanel";
import { ReleaseReportCard } from "./ReleaseReportCard";
import { AudiencePlanCard } from "./AudiencePlanCard";
import { AffectedUsersCard } from "./AffectedUsersCard";
import { PreflightCard } from "./PreflightCard";
import { AgentInboxPanel } from "./AgentInboxPanel";
import {
  buildStatusSentence,
  buildStoryTimeline,
  deriveStatusDisplay,
  formatFeatureTitle,
  formatShortDuration,
  needsHumanApproval,
  PlainRolloutDetail,
} from "@/lib/plain";

interface ParachuteReleaseDetail {
  flag: string;
  healthStatus: "healthy" | "unhealthy";
  healthReason?: string;
  settings: { mode: "off" | "shadow" | "live" | "released"; version: number; timeoutMs: number };
  metrics: {
    usersSaved: number;
    usersHarmed: number;
    quarantined: number;
    mismatchRate: number;
    droppedEvents: number;
  };
  shadowAnalytics?: {
    totalShadowSamples: number;
    matches: number;
    mismatches: number;
    mismatchRate: number;
    mismatchGroups?: Array<{
      traitKey: string;
      count: number;
      examples?: Array<{
        identity: string;
        diffs?: Array<{ path: string; kind?: string; current?: unknown; next?: unknown }>;
      }>;
    }>;
  };
  quarantines?: Array<{ identity: string; reason: string; expiresAt: string }>;
  stoppedSegments?: Array<{ trait: string; value: string; reason: string }>;
}

export function ReleaseDetailView({ id }: { id: string }) {
  const [rollout, setRollout] = useState<PlainRolloutDetail | null>(null);
  const [parachuteRel, setParachuteRel] = useState<ParachuteReleaseDetail | null>(null);
  const [activeTab, setActiveTab] = useState<"overview" | "agent">("agent");
  const [error, setError] = useState<string | null>(null);
  const [showDetails, setShowDetails] = useState(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const [rRes, pRes] = await Promise.all([
          fetch(`/api/rollouts/${encodeURIComponent(id)}`, { cache: "no-store" }),
          fetch(`/api/parachute/releases/${encodeURIComponent(id)}`, { cache: "no-store" }),
        ]);
        const data = rRes.ok ? await rRes.json() : {};
        const pData = pRes.ok ? await pRes.json() : {};
        if (!active) return;
        if (data.rollout) {
          setRollout(data.rollout);
          setError(null);
        }
        if (pData.release) {
          setParachuteRel(pData.release);
          setError(null);
        } else if (!data.rollout) {
          setError(data.error || pData.error || "Release not found");
        }
      } catch (err: any) {
        if (active) setError(err?.message || "Failed to load release");
      }
    };
    load();
    const timer = setInterval(load, 2000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [id]);

  if (!rollout && parachuteRel) {
    return (
      <div className="space-y-6">
        <Link
          href="/"
          className="inline-flex items-center gap-2 text-sm font-medium text-zinc-500 hover:text-zinc-900 dark:text-slate-400 dark:hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          All releases
        </Link>

        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-3">
              <h1 className="text-3xl font-bold tracking-tight text-zinc-950 dark:text-white font-mono">
                {parachuteRel.flag}
              </h1>
              <StatusPill
                label={parachuteRel.healthStatus === "healthy" ? "Healthy" : "Stopped"}
                tone={parachuteRel.healthStatus === "healthy" ? "green" : "red"}
              />
              <span className="text-xs px-2.5 py-1 rounded-full bg-zinc-100 dark:bg-slate-800 font-semibold text-zinc-700 dark:text-slate-200">
                mode: {parachuteRel.settings.mode} (v{parachuteRel.settings.version})
              </span>
            </div>
            {parachuteRel.healthReason && (
              <p className="text-sm text-red-700 dark:text-red-300">{parachuteRel.healthReason}</p>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <Card>
            <CardContent className="p-5">
              <div className="text-xs text-zinc-500 dark:text-slate-400">Users saved</div>
              <div className="mt-1 text-2xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                {parachuteRel.metrics.usersSaved}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-5">
              <div className="text-xs text-zinc-500 dark:text-slate-400">Users harmed</div>
              <div className="mt-1 text-2xl font-bold tabular-nums text-zinc-950 dark:text-white">
                {parachuteRel.metrics.usersHarmed}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-5">
              <div className="text-xs text-zinc-500 dark:text-slate-400">Quarantined</div>
              <div className="mt-1 text-2xl font-bold tabular-nums text-zinc-950 dark:text-white">
                {parachuteRel.metrics.quarantined}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-5">
              <div className="text-xs text-zinc-500 dark:text-slate-400">Shadow mismatch rate</div>
              <div className="mt-1 text-2xl font-bold tabular-nums text-zinc-950 dark:text-white">
                {(parachuteRel.metrics.mismatchRate * 100).toFixed(1)}%
              </div>
            </CardContent>
          </Card>
        </div>

        {(parachuteRel.shadowAnalytics?.mismatchGroups?.length ?? 0) > 0 && (
          <Card>
            <CardHeader>
              <CardTitle>Shadow Mismatch Groups</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-xs">
              {(parachuteRel.shadowAnalytics?.mismatchGroups ?? []).map((g) => {
                const firstDiff = g.examples?.[0]?.diffs?.[0];
                return (
                  <div
                    key={g.traitKey}
                    className="rounded-lg border border-zinc-200 dark:border-slate-800 p-3 space-y-1"
                  >
                    <div className="font-semibold text-zinc-900 dark:text-white">
                      Segment: <span className="font-mono">{g.traitKey}</span> ({g.count} mismatch
                      {g.count === 1 ? "" : "es"})
                    </div>
                    {firstDiff && (
                      <div className="font-mono text-zinc-600 dark:text-slate-400">
                        {firstDiff.path}: {JSON.stringify(firstDiff.current)} →{" "}
                        {JSON.stringify(firstDiff.next)}
                      </div>
                    )}
                  </div>
                );
              })}
            </CardContent>
          </Card>
        )}

        <AgentInboxPanel flag={parachuteRel.flag} />
      </div>
    );
  }

  if (!rollout) {
    return (
      <div className="space-y-6">
        <Link
          href="/"
          className="inline-flex items-center gap-2 text-sm font-medium text-zinc-500 hover:text-zinc-900 dark:text-slate-400 dark:hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          All releases
        </Link>
        <Card>
          <CardContent className="py-16 text-center text-zinc-600 dark:text-slate-300 text-base">
            {error || "Loading release..."}
          </CardContent>
        </Card>
      </div>
    );
  }

  const badge = deriveStatusDisplay(rollout);
  const statusSentence = buildStatusSentence(rollout);
  const waitingApproval = needsHumanApproval(rollout);
  const storySteps = buildStoryTimeline(rollout);

  const humanActions =
    rollout.humanActionsCount ??
    (rollout.timeline || []).filter((e) => e.source === "github" && !e.actor.startsWith("nightwatch")).length;

  const ctrlErrPct =
    rollout.controlExposed > 0
      ? `${((rollout.controlErrors / rollout.controlExposed) * 100).toFixed(1)}%`
      : "0.0%";
  const newErrPct =
    rollout.treatmentExposed > 0
      ? `${((rollout.treatmentErrors / rollout.treatmentExposed) * 100).toFixed(1)}%`
      : "0.0%";
  const ctrlChkPct =
    rollout.controlExposed > 0
      ? `${((rollout.controlCheckouts / rollout.controlExposed) * 100).toFixed(1)}%`
      : "0.0%";
  const newChkPct =
    rollout.treatmentExposed > 0
      ? `${((rollout.treatmentCheckouts / rollout.treatmentExposed) * 100).toFixed(1)}%`
      : "0.0%";

  return (
    <div className="space-y-8">
      {/* Header & Primary Action */}
      <div className="space-y-4">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-zinc-500 hover:text-zinc-900 dark:text-slate-400 dark:hover:text-white transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          All releases
        </Link>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-zinc-950 dark:text-white">
                {formatFeatureTitle(rollout.featureName)}
              </h1>
              <StatusPill label={badge.label} tone={badge.tone} />
            </div>
            <p className="text-base sm:text-lg text-zinc-700 dark:text-slate-300">
              {statusSentence}
            </p>
            <RolloutRail currentStep={rollout.currentStep} status={rollout.status} />
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setActiveTab("overview")}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                activeTab === "overview"
                  ? "bg-zinc-900 text-white border-zinc-900 dark:bg-white dark:text-zinc-900"
                  : "border-zinc-200 dark:border-slate-700 text-zinc-700 dark:text-slate-300"
              }`}
            >
              Overview
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("agent")}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                activeTab === "agent"
                  ? "bg-indigo-600 text-white border-indigo-600"
                  : "border-zinc-200 dark:border-slate-700 text-zinc-700 dark:text-slate-300"
              }`}
            >
              Agent
            </button>
          </div>

          <div className="shrink-0">
            {waitingApproval ? (
              <a
                href={rollout.decisionCommentUrl || rollout.issueUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 text-sm sm:text-base font-semibold transition-colors shadow-sm"
              >
                Waiting for your approval → Approve in GitHub
                <ExternalLink className="h-4 w-4" />
              </a>
            ) : (
              rollout.issueUrl && (
                <a
                  href={rollout.issueUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-zinc-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-zinc-50 dark:hover:bg-slate-800 text-zinc-800 dark:text-slate-100 text-sm font-medium transition-colors"
                >
                  Open in GitHub
                  <ExternalLink className="h-4 w-4" />
                </a>
              )
            )}
          </div>
        </div>
      </div>

      {/* Parachute Agent Tab (always accessible) */}
      {activeTab === "agent" && <AgentInboxPanel flag={rollout.featureName} />}

      {/* Headline KPIs Above Timeline */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardContent className="p-6">
            <div className="text-sm font-medium text-zinc-500 dark:text-slate-400">
              Time to detect
            </div>
            <div className="mt-2 text-3xl sm:text-4xl font-bold tracking-tight text-zinc-950 dark:text-white tabular-nums">
              {formatShortDuration(rollout.timeToDetectMs)}
            </div>
            <div className="mt-1 text-xs sm:text-sm text-zinc-500 dark:text-slate-400">
              From problem start to stop signal
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-6">
            <div className="text-sm font-medium text-zinc-500 dark:text-slate-400">
              Users harmed
            </div>
            <div
              className={`mt-2 text-3xl sm:text-4xl font-bold tracking-tight tabular-nums ${
                (rollout.usersHarmed ?? 0) > 0
                  ? "text-red-700 dark:text-red-400"
                  : "text-zinc-950 dark:text-white"
              }`}
            >
              {(rollout.usersHarmed ?? 0).toLocaleString("en-US")}
            </div>
            <div className="mt-1 text-xs sm:text-sm text-zinc-500 dark:text-slate-400">
              Distinct real users hit an error on new version
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-6">
            <div className="text-sm font-medium text-zinc-500 dark:text-slate-400">
              Users protected
            </div>
            <div className="mt-2 text-3xl sm:text-4xl font-bold tracking-tight text-emerald-700 dark:text-emerald-400 tabular-nums">
              {(rollout.usersProtected ?? 0).toLocaleString("en-US")}
            </div>
            <div className="mt-1 text-xs sm:text-sm text-zinc-500 dark:text-slate-400">
              {rollout.status === "completed"
                ? "Protected during gradual steps"
                : `${rollout.protectedPercentage.toFixed(1)}% kept on current version`}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-6">
            <div className="text-sm font-medium text-zinc-500 dark:text-slate-400">
              Human actions
            </div>
            <div className="mt-2 text-3xl sm:text-4xl font-bold tracking-tight text-zinc-950 dark:text-white tabular-nums">
              {humanActions}
            </div>
            <div className="mt-1 text-xs sm:text-sm text-zinc-500 dark:text-slate-400">
              {rollout.rolloutMode === "autopilot"
                ? "One 👍 started full guarded rollout"
                : "GitHub approvals & decisions"}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Audience Plan (stages, pinned, excluded, partial rollbacks) + Policy Risk & Window */}
      {(rollout.riskAssessment || rollout.cleanupPr || (rollout.releaseWindowStatus && !rollout.releaseWindowStatus.allowed)) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {rollout.riskAssessment && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">PR risk check</CardTitle>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                    rollout.riskAssessment.level === "High"
                      ? "bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300"
                      : rollout.riskAssessment.level === "Medium"
                        ? "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                        : "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                  }`}
                >
                  {rollout.riskAssessment.level} risk (score {rollout.riskAssessment.score})
                </span>
              </CardHeader>
              <CardContent className="space-y-2 text-sm text-zinc-700 dark:text-slate-300">
                <ul className="list-disc pl-5 space-y-1">
                  {rollout.riskAssessment.reasons.map((r, i) => (
                    <li key={i}>{r}</li>
                  ))}
                </ul>
                {rollout.riskAssessment.appliedActions.length > 0 && (
                  <div className="pt-2 border-t border-zinc-100 dark:border-slate-800 text-xs text-zinc-600 dark:text-slate-400">
                    Policy applied: {rollout.riskAssessment.appliedActions.join(" · ")}
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          {rollout.cleanupPr && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Flag cleanup PR</CardTitle>
                <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-zinc-100 text-zinc-800 dark:bg-slate-800 dark:text-slate-200">
                  {rollout.cleanupPr.archived
                    ? "Merged · Flag archived"
                    : rollout.cleanupPr.merged
                      ? "Merged"
                      : "Draft PR open"}
                </span>
              </CardHeader>
              <CardContent className="space-y-2 text-sm text-zinc-700 dark:text-slate-300">
                <p>
                  <a
                    href={rollout.cleanupPr.url}
                    target="_blank"
                    rel="noreferrer"
                    className="font-semibold underline hover:text-zinc-950 dark:hover:text-white"
                  >
                    PR #{rollout.cleanupPr.number} ({rollout.cleanupPr.branch})
                  </a>
                </p>
                {rollout.cleanupPr.cleanedFiles.length > 0 && (
                  <div className="text-xs text-zinc-500 dark:text-slate-400">
                    Cleaned: {rollout.cleanupPr.cleanedFiles.join(", ")}
                  </div>
                )}
                {rollout.cleanupPr.skippedFiles.length > 0 && (
                  <div className="text-xs text-amber-700 dark:text-amber-300">
                    Manual review needed: {rollout.cleanupPr.skippedFiles.map((s) => s.path).join(", ")}
                  </div>
                )}
              </CardContent>
            </Card>
          )}
        </div>
      )}

      <AudiencePlanCard rollout={rollout} />

      <PreflightCard preflight={rollout.preflight} />

      {rollout.aiRiskHints && rollout.aiRiskHints.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">What could break, for whom</CardTitle>
            <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
              AI draft, may be wrong
            </span>
          </CardHeader>
          <CardContent className="space-y-1.5 text-sm text-zinc-700 dark:text-slate-300">
            <ul className="list-disc pl-5 space-y-1">
              {rollout.aiRiskHints.slice(0, 3).map((h, i) => (
                <li key={i}>
                  <strong>{h.forWhom}</strong>
                  {h.trait && h.value ? ` (${h.trait}=${h.value})` : ""}: {h.whatCouldBreak}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {/* Main Element: Story Timeline */}
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">What happened</CardTitle>
          <span className="text-xs sm:text-sm text-zinc-500 dark:text-slate-400">
            Plain story from start to finish
          </span>
        </CardHeader>
        <CardContent>
          {storySteps.length === 0 ? (
            <p className="text-sm text-zinc-500 dark:text-slate-400">
              Waiting for the first rollout event...
            </p>
          ) : (
            <ol className="relative space-y-5 before:absolute before:left-[11px] before:top-2 before:bottom-2 before:w-px before:bg-zinc-200 dark:before:bg-slate-800">
              {storySteps.map((step) => {
                const iconEl =
                  step.tone === "red" ? (
                    <OctagonAlert className="h-6 w-6 text-red-600 dark:text-red-400 bg-white dark:bg-[#101622] rounded-full" />
                  ) : step.tone === "amber" ? (
                    <Clock className="h-6 w-6 text-amber-500 dark:text-amber-400 bg-white dark:bg-[#101622] rounded-full" />
                  ) : (
                    <CheckCircle2 className="h-6 w-6 text-emerald-600 dark:text-emerald-400 bg-white dark:bg-[#101622] rounded-full" />
                  );

                return (
                  <li key={step.id} className="relative flex items-start justify-between gap-4 pl-9">
                    <span className="absolute left-0 top-0.5">{iconEl}</span>
                    <span className="text-base text-zinc-900 dark:text-slate-100 leading-snug">
                      {step.sentence}
                    </span>
                    <span className="text-xs sm:text-sm text-zinc-500 dark:text-slate-400 tabular-nums shrink-0 pt-0.5">
                      {step.time}
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
        </CardContent>
      </Card>

      {/* Error-Rate Chart, AI Incident Summary, Evidence & Affected Users */}
      <div className="space-y-6">
        <RolloutTelemetryChart timeseries={rollout.timeseries} />
        {rollout.aiIncidentSummary && (
          <Card className="border-amber-200 dark:border-amber-500/30">
            <CardHeader>
              <CardTitle className="text-base">Plain-English incident summary</CardTitle>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                {rollout.aiIncidentSummary.label || "AI draft, may be wrong"}
              </span>
            </CardHeader>
            <CardContent className="text-sm text-zinc-800 dark:text-slate-200 leading-relaxed">
              {rollout.aiIncidentSummary.text}
            </CardContent>
          </Card>
        )}
        <EvidenceCard evidence={rollout.evidence} />
        {rollout.aiFixPr && (
          <Card className="border-zinc-200 dark:border-slate-700">
            <CardHeader>
              <CardTitle className="text-base">Suggested minimal fix</CardTitle>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                {rollout.aiFixPr.label || "AI draft, may be wrong"}
              </span>
            </CardHeader>
            <CardContent className="space-y-2 text-sm text-zinc-700 dark:text-slate-300">
              {rollout.aiFixPr.status === "draft_pr_opened" && rollout.aiFixPr.prUrl ? (
                <p>
                  <a
                    href={rollout.aiFixPr.prUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="font-semibold underline hover:text-zinc-950 dark:hover:text-white"
                  >
                    Draft PR #{rollout.aiFixPr.prNumber} ({rollout.aiFixPr.branch})
                  </a>{" "}
                  · {rollout.aiFixPr.explanation}
                </p>
              ) : (
                <p>{rollout.aiFixPr.explanation}</p>
              )}
              <div className="text-xs text-zinc-500 dark:text-slate-400">
                Target: <code>{rollout.aiFixPr.filePath}</code> ({rollout.aiFixPr.errorLocation}) ·{" "}
                {rollout.aiFixPr.checksPassed ? "✅" : "⚠️"}{" "}
                {rollout.aiFixPr.checkCommand || "verification"}:{" "}
                {rollout.aiFixPr.checkOutput || "completed"} · Never auto-merged
              </div>
            </CardContent>
          </Card>
        )}
        <AffectedUsersCard rolloutId={rollout.id} />
      </div>

      {/* Collapsed Statistical & Safety-Check Details */}
      <div className="border-t border-zinc-200 dark:border-slate-800 pt-4">
        <button
          type="button"
          onClick={() => setShowDetails((v) => !v)}
          aria-expanded={showDetails}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-zinc-200 dark:border-slate-800 bg-white dark:bg-[#101622] hover:bg-zinc-50 dark:hover:bg-slate-800 text-sm font-semibold text-zinc-800 dark:text-slate-200 transition-colors"
        >
          {showDetails ? (
            <>
              <ChevronUp className="h-4 w-4" />
              Hide details
            </>
          ) : (
            <>
              <ChevronDown className="h-4 w-4" />
              Show details
            </>
          )}
        </button>

        {showDetails && (
          <div className="mt-5 space-y-6">
            <Card>
              <CardHeader>
                <CardTitle>Version comparison</CardTitle>
                {rollout.confidencePct !== undefined && rollout.confidencePct !== null && (
                  <span className="text-xs sm:text-sm font-semibold text-zinc-700 dark:text-slate-200 px-2.5 py-1 rounded-full bg-zinc-100 dark:bg-slate-800">
                    {rollout.confidencePct}% sure
                  </span>
                )}
              </CardHeader>
              <CardContent className="space-y-6">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm text-left border-collapse">
                    <thead>
                      <tr className="border-b border-zinc-200 dark:border-slate-800 text-zinc-500 dark:text-slate-400">
                        <th className="pb-3 font-medium">Version</th>
                        <th className="pb-3 font-medium text-right">Users seen</th>
                        <th className="pb-3 font-medium text-right">Error rate</th>
                        <th className="pb-3 font-medium text-right">Checkouts completed</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-100 dark:divide-slate-800/80">
                      <tr>
                        <td className="py-3.5 font-medium text-emerald-700 dark:text-emerald-300">
                          Current version
                        </td>
                        <td className="py-3.5 text-right tabular-nums text-zinc-900 dark:text-slate-100">
                          {rollout.controlExposed.toLocaleString("en-US")}
                        </td>
                        <td className="py-3.5 text-right tabular-nums text-zinc-900 dark:text-slate-100">
                          {ctrlErrPct} ({rollout.controlErrors})
                        </td>
                        <td className="py-3.5 text-right tabular-nums text-zinc-900 dark:text-slate-100">
                          {ctrlChkPct} ({rollout.controlCheckouts})
                        </td>
                      </tr>
                      <tr>
                        <td className="py-3.5 font-medium text-red-700 dark:text-red-300">
                          New version
                        </td>
                        <td className="py-3.5 text-right tabular-nums text-zinc-900 dark:text-slate-100">
                          {rollout.treatmentExposed.toLocaleString("en-US")}
                        </td>
                        <td className="py-3.5 text-right tabular-nums font-semibold text-red-700 dark:text-red-300">
                          {newErrPct} ({rollout.treatmentErrors})
                        </td>
                        <td className="py-3.5 text-right tabular-nums text-zinc-900 dark:text-slate-100">
                          {newChkPct} ({rollout.treatmentCheckouts})
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <BrakeSafetyPanel
                  gates={rollout.gateChecklist}
                  confidencePct={rollout.confidencePct}
                />

                {rollout.releaseReport && (
                  <div className="pt-4 border-t border-zinc-100 dark:border-slate-800">
                    <ReleaseReportCard
                      rolloutId={rollout.id}
                      report={rollout.releaseReport}
                      reportPath={rollout.releaseReportPath}
                    />
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        )}
      </div>
    </div>
  );
}
