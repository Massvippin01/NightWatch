"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, CheckCircle2, ExternalLink } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, SkeletonCard, StatusPill } from "./ui/primitives";
import { AgentInboxPanel } from "./AgentInboxPanel";
import { AffectedUsersCard } from "./AffectedUsersCard";
import { ReleaseLiveTab } from "./release-room/ReleaseLiveTab";
import {
  ReleaseFailuresTab,
  ReleaseShadowTab,
  ReleaseUsersTab,
} from "./release-room/ReleaseShadowFailuresUsersTabs";
import { FullParachuteSettings, ReleaseSettingsTab } from "./release-room/ReleaseSettingsTab";
import { PasskeyStepUpModal, type StepUpRequest } from "./PasskeyStepUpModal";
import { BudgetBar, BudgetComposerModal, type SignedAutonomyBudgetView } from "./BudgetComposer";
import { fetchParachuteSession, parachuteFetch, type ParachuteSessionUser } from "@/lib/parachuteAuth";
import { formatFeatureTitle, PlainRolloutDetail } from "@/lib/plain";

type ReleaseRoomTab = "live" | "shadow" | "failures" | "users" | "settings" | "history" | "agent";

const ROOM_TABS: Array<{ id: ReleaseRoomTab; label: string; keyHint: string }> = [
  { id: "live", label: "Live", keyHint: "1" },
  { id: "shadow", label: "Shadow", keyHint: "2" },
  { id: "failures", label: "Failures", keyHint: "3" },
  { id: "users", label: "Users", keyHint: "4" },
  { id: "settings", label: "Settings", keyHint: "5" },
  { id: "history", label: "History", keyHint: "6" },
  { id: "agent", label: "Agent", keyHint: "7" },
];

interface ParachuteReleaseDetail {
  flag: string;
  projectId: number;
  featureId?: number;
  healthStatus: "healthy" | "unhealthy";
  healthReason?: string;
  settings: FullParachuteSettings;
  settingsHistory: FullParachuteSettings[];
  metrics: {
    usersSaved: number;
    usersHarmed: number;
    quarantined: number;
    mismatchRate: number;
    droppedEvents: number;
    rateLimitedEvents: number;
    bothFailedCount: number;
    postCommitCount: number;
    asyncPostReturnCount: number;
    browserOnlyEvents: number;
    nextExecutions: number;
  };
  shadowAnalytics?: any;
  learnedContract?: any;
  casesCount?: number;
  latestProof?: {
    id: string;
    flag: string;
    totalReal: number;
    realPassed: number;
    totalSynthetic: number;
    syntheticMismatches: number;
    passed: boolean;
    summaryText: string;
    createdAt: string;
  } | null;
  quarantines: Array<{
    identity: string;
    reason: string;
    source?: string;
    traits?: Record<string, string | number | boolean>;
    createdAt: string;
    expiresAt: string;
  }>;
  segmentStops: Array<{
    trait: string;
    value: string;
    reason: string;
    actor: string;
    createdAt: string;
    active: boolean;
  }>;
  failureFingerprints: Array<{
    fingerprint: string;
    message: string;
    topFrame: string;
    distinctUsers: string[];
    count: number;
  }>;
  escalations: Array<{
    id: string;
    timestamp: string;
    action: string;
    actor: string;
    actorScope: string;
    reason: string;
  }>;
  flagsmithSyncStatus?: {
    pushedAt?: string;
    sdkPickedUpAt?: string | null;
    liveInFlagsmith: boolean;
  };
  exposurePct?: number;
  activeBudget?: SignedAutonomyBudgetView | null;
  lastConvergence?: { expectedMoved: number; observedMoved: number; message: string } | null;
  investigationBoard?: {
    primaryCauseId: string;
    summary: string;
    hypotheses: Array<{
      id: string;
      title: string;
      verdict: "ruled_in" | "ruled_out" | "inconclusive";
      confidence: string;
      evidence: string;
    }>;
  } | null;
}

export function ReleaseDetailView({ id }: { id: string }) {
  const [rollout, setRollout] = useState<PlainRolloutDetail | null>(null);
  const [parachuteRel, setParachuteRel] = useState<ParachuteReleaseDetail | null>(null);
  const [capturedCases, setCapturedCases] = useState<any[]>([]);
  const [activeTab, setActiveTab] = useState<ReleaseRoomTab>("live");
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sessionUser, setSessionUser] = useState<ParachuteSessionUser | null>(null);
  const [stepUpRequest, setStepUpRequest] = useState<StepUpRequest | null>(null);
  const [budgetComposerOpen, setBudgetComposerOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const [rRes, pRes, cRes] = await Promise.all([
        fetch(`/api/rollouts/${encodeURIComponent(id)}`, { cache: "no-store" }),
        fetch(`/api/parachute/releases/${encodeURIComponent(id)}`, { cache: "no-store" }),
        fetch(`/api/parachute/releases/${encodeURIComponent(id)}/cases`, { cache: "no-store" }),
      ]);
      const data = rRes.ok ? await rRes.json() : {};
      const pData = pRes.ok ? await pRes.json() : {};
      const cData = cRes.ok ? await cRes.json() : {};
      if (data.rollout) setRollout(data.rollout);
      if (Array.isArray(cData.cases)) setCapturedCases(cData.cases);
      if (pData.release) {
        setParachuteRel(pData.release);
        setError(null);
      } else if (!data.rollout) {
        setError(data.error || pData.error || "Release not found");
      }
    } catch (err: any) {
      setError(err?.message || "Failed to load release");
    } finally {
      setLoaded(true);
    }
  }, [id]);

  useEffect(() => {
    load();
    const timer = setInterval(load, 2500);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    const refreshSess = () => {
      fetchParachuteSession().then((s) => setSessionUser(s.user)).catch(() => { });
    };
    refreshSess();
    window.addEventListener("parachute-session-changed", refreshSess);
    if (typeof window !== "undefined") {
      const qs = new URLSearchParams(window.location.search);
      if (qs.get("approve_budget") === "1") {
        setBudgetComposerOpen(true);
      }
    }
    return () => window.removeEventListener("parachute-session-changed", refreshSess);
  }, []);

  // Keyboard shortcuts 1..7 inside Release Room
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const idx = Number(e.key) - 1;
      if (idx >= 0 && idx < ROOM_TABS.length) {
        setActiveTab(ROOM_TABS[idx].id);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const handleIgnoreNoisyPath = async (noisePath: string) => {
    if (!parachuteRel) return;
    const prev = parachuteRel.settings.compare?.ignorePaths || [];
    const next = Array.from(new Set([...prev, noisePath]));
    await parachuteFetch(`/api/parachute/releases/${encodeURIComponent(parachuteRel.flag)}/settings`, {
      method: "POST",
      body: JSON.stringify({
        settings: { compare: { ...parachuteRel.settings.compare, ignorePaths: next } },
      }),
    });
    await load();
  };

  const handleUnquarantine = async (identity: string) => {
    if (!parachuteRel) return;
    setStepUpRequest({
      flag: parachuteRel.flag,
      action: "unquarantine",
      identity,
      title: `Unquarantine User '${identity}'`,
      previewSummary: `Remove per-user quarantine override for '${identity}' on '${parachuteRel.flag}' (risk-raising action).`,
    });
  };

  if (!loaded) {
    return (
      <div className="space-y-6">
        <SkeletonCard lines={2} />
        <SkeletonCard lines={4} />
      </div>
    );
  }

  if (!parachuteRel && !rollout) {
    return (
      <div className="space-y-6">
        <Link
          href="/"
          className="inline-flex items-center gap-2 text-sm font-medium text-zinc-600 hover:text-zinc-950 dark:text-slate-400 dark:hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Overview
        </Link>
        <Card>
          <CardContent className="py-16 text-center space-y-3">
            <h1 className="text-lg font-semibold text-zinc-950 dark:text-white">
              Release Room &quot;{id}&quot; not found
            </h1>
            <p className="text-xs text-zinc-600 dark:text-slate-400">{error}</p>
            <Link
              href="/setup"
              className="inline-flex items-center px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-semibold"
            >
              Connect this flag in 2 minutes →
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  const flagName = parachuteRel?.flag || rollout?.featureName || id;
  const rel = parachuteRel;
  const isHealthy = rel ? rel.healthStatus === "healthy" : rollout?.health === "healthy";

  return (
    <div className="space-y-6">
      <Link
        href="/"
        className="inline-flex items-center gap-1.5 text-sm font-medium text-zinc-600 hover:text-zinc-950 dark:text-slate-400 dark:hover:text-white transition-colors"
      >
        <ArrowLeft className="h-4 w-4" />
        All releases
      </Link>

      {/* Release Room Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-3xl font-bold tracking-tight text-zinc-950 dark:text-white font-mono">
              {flagName}
            </h1>
            <StatusPill
              label={isHealthy ? "Healthy" : "Stopped"}
              tone={isHealthy ? "green" : "red"}
            />
            {rel && (
              <span className="text-xs px-2.5 py-1 rounded-full bg-zinc-100 dark:bg-slate-800 font-semibold text-zinc-800 dark:text-slate-200">
                mode: {rel.settings.mode} (v{rel.settings.version})
              </span>
            )}
            {rel?.flagsmithSyncStatus?.liveInFlagsmith && (
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Live in Flagsmith ✓
              </span>
            )}
            {rel?.latestProof && (
              <span
                data-testid="release-proof-badge"
                className={`text-xs px-2.5 py-1 rounded-full font-mono font-semibold ${rel.latestProof.passed
                  ? "bg-emerald-50 text-emerald-800 border border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/35"
                  : "bg-red-50 text-red-800 border border-red-200 dark:bg-red-500/15 dark:text-red-300 dark:border-red-500/35"
                  }`}
              >
                {rel.latestProof.summaryText}
              </span>
            )}
          </div>
          <p className="text-sm text-zinc-600 dark:text-slate-400">
            {rel?.healthReason || `${formatFeatureTitle(flagName)} protected by Parachute`}
          </p>
        </div>

        {rollout?.issueUrl && (
          <a
            href={rollout.issueUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-zinc-200 dark:border-slate-700 text-xs font-semibold text-zinc-800 dark:text-slate-200 hover:bg-zinc-50 dark:hover:bg-slate-800"
          >
            Open in GitHub
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        )}
      </div>

      {/* Release Autonomy Budget Bar (G7) */}
      {rel && (
        <BudgetBar
          flag={flagName}
          exposurePct={rel.exposurePct ?? 0}
          budget={rel.activeBudget ?? null}
          latestProof={rel.latestProof ?? null}
          convergence={rel.lastConvergence ?? null}
          onOpenComposer={() => setBudgetComposerOpen(true)}
        />
      )}

      {/* 6+1 Release Room Tab Bar */}
      <div
        role="tablist"
        aria-label="Release room sections"
        className="flex flex-wrap items-center gap-1.5 border-b border-zinc-200 dark:border-slate-800 pb-3"
      >
        {ROOM_TABS.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              data-testid={`release-tab-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${isActive
                ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900"
                : "text-zinc-700 dark:text-slate-300 hover:bg-zinc-100 dark:hover:bg-slate-800"
                }`}
            >
              <span>{tab.label}</span>
              <span className="text-[10px] opacity-60 font-mono">{tab.keyHint}</span>
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      {activeTab === "live" && (
        <ReleaseLiveTab
          flag={flagName}
          currentMode={rel?.settings.mode || "off"}
          metrics={{
            usersSaved: rel?.metrics.usersSaved ?? rollout?.usersProtected ?? 0,
            usersHarmed: rel?.metrics.usersHarmed ?? rollout?.usersHarmed ?? 0,
            quarantined: rel?.metrics.quarantined ?? 0,
            nextExecutions: rel?.metrics.nextExecutions ?? 0,
          }}
          onReload={load}
        />
      )}

      {activeTab === "shadow" && (
        <ReleaseShadowTab
          flag={flagName}
          shadowAnalytics={rel?.shadowAnalytics}
          learnedContract={rel?.learnedContract}
          onIgnorePath={handleIgnoreNoisyPath}
        />
      )}

      {activeTab === "failures" && (
        <ReleaseFailuresTab
          fingerprints={rel?.failureFingerprints ?? []}
          capturedCases={capturedCases}
          investigationBoard={rel?.investigationBoard ?? null}
          metrics={{
            postCommitCount: rel?.metrics.postCommitCount ?? 0,
            asyncPostReturnCount: rel?.metrics.asyncPostReturnCount ?? 0,
            bothFailedCount: rel?.metrics.bothFailedCount ?? 0,
            usersSaved: rel?.metrics.usersSaved ?? 0,
          }}
        />
      )}

      {activeTab === "users" && (
        <div className="space-y-6">
          <ReleaseUsersTab
            flag={flagName}
            quarantines={rel?.quarantines ?? []}
            segmentStops={rel?.segmentStops ?? []}
            onUnquarantine={handleUnquarantine}
          />
          {rollout && <AffectedUsersCard rolloutId={rollout.id} />}
        </div>
      )}

      {activeTab === "settings" && rel && (
        <ReleaseSettingsTab
          flag={flagName}
          settings={rel.settings}
          settingsHistory={rel.settingsHistory}
          flagsmithSyncStatus={rel.flagsmithSyncStatus}
          onReload={load}
        />
      )}

      {activeTab === "history" && (
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Settings Versions ({(rel?.settingsHistory?.length ?? 0) + 1})</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-xs">
              {rel &&
                [rel.settings, ...(rel.settingsHistory || []).slice().reverse()].map((v) => (
                  <div
                    key={v.version}
                    className="rounded-xl border border-zinc-200 dark:border-slate-800 p-3 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="space-y-0.5">
                      <div className="font-semibold text-zinc-900 dark:text-white">
                        v{v.version} — mode=<span className="font-mono">{v.mode}</span> · timeout=
                        {v.timeoutMs}ms · shadowSample={v.shadowSample}
                      </div>
                      <div className="text-zinc-500 dark:text-slate-400">Updated by {v.updatedBy}</div>
                    </div>
                    <span className="text-zinc-500 dark:text-slate-400 tabular-nums">
                      {new Date(v.updatedAt).toLocaleString()}
                    </span>
                  </div>
                ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Escalations &amp; Control Events ({rel?.escalations?.length ?? 0})</CardTitle>
            </CardHeader>
            <CardContent className="divide-y divide-zinc-100 dark:divide-slate-800/80 text-xs">
              {(rel?.escalations ?? []).length === 0 ? (
                <p className="text-zinc-500 dark:text-slate-400">No escalations recorded yet.</p>
              ) : (
                (rel?.escalations ?? [])
                  .slice()
                  .reverse()
                  .map((e) => (
                    <div key={e.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-mono font-semibold text-zinc-900 dark:text-white mr-2">
                          {e.action}
                        </span>
                        <span className="text-zinc-700 dark:text-slate-300">{e.reason}</span>
                      </div>
                      <span className="text-zinc-500 dark:text-slate-400">
                        {e.actor} · {new Date(e.timestamp).toLocaleTimeString()}
                      </span>
                    </div>
                  ))
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {activeTab === "agent" && <AgentInboxPanel flag={flagName} />}

      <BudgetComposerModal
        open={budgetComposerOpen}
        flag={flagName}
        user={sessionUser}
        initialPct={rel?.activeBudget?.spec.maxExposurePct ?? 25}
        onClose={() => setBudgetComposerOpen(false)}
        onSigned={load}
      />

      <PasskeyStepUpModal
        request={stepUpRequest}
        user={sessionUser}
        onClose={() => setStepUpRequest(null)}
        onVerified={async ({ challengeId, response, overrideReason }) => {
          if (!stepUpRequest) return;
          const res = await parachuteFetch(
            `/api/parachute/releases/${encodeURIComponent(stepUpRequest.flag)}/actions`,
            {
              method: "POST",
              body: JSON.stringify({
                action: "unquarantine",
                identity: stepUpRequest.identity,
                passkeyAssertion: { challengeId, response },
                ...(overrideReason ? { overrideReason } : {}),
              }),
            }
          );
          const json = await res.json();
          if (!res.ok) throw new Error(json.error || "Failed unquarantine");
          await load();
        }}
      />
    </div>
  );
}
