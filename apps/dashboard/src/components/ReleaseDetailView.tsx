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
import { statusFromRelease } from "@/lib/statusModel";
import { SkyCard, SkyStageBar, SkyTabs, UnifiedStatusPill } from "@/components/ui/sky";
import { HealthLine, SegmentHeat, UserRiver } from "@/components/viz/FlightViz";
import { ReleaseProofTab, type ProofView } from "./release-room/ReleaseProofTab";

type ReleaseRoomTab = "live" | "proof" | "shadow" | "failures" | "users" | "settings" | "history" | "agent";

const ROOM_TABS: Array<{ id: ReleaseRoomTab; label: string; keyHint: string }> = [
  { id: "live", label: "Live", keyHint: "1" },
  { id: "proof", label: "Proof", keyHint: "2" },
  { id: "shadow", label: "Shadow diff", keyHint: "3" },
  { id: "failures", label: "Failures", keyHint: "4" },
  { id: "users", label: "Users", keyHint: "5" },
  { id: "settings", label: "Settings", keyHint: "6" },
  { id: "history", label: "History", keyHint: "7" },
  { id: "agent", label: "Jumpmaster", keyHint: "8" },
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
  recentStreamEvents?: Array<{
    id: string;
    timestamp: string;
    kind: string;
    parachuteOpened?: boolean;
    traits?: Record<string, string | number | boolean>;
  }>;
  proofHistory?: ProofView[];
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
  const [hasPendingDecision, setHasPendingDecision] = useState(false);

  const load = useCallback(async () => {
    try {
      fetch(`/api/parachute/agent/inbox?flag=${encodeURIComponent(id)}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) =>
          setHasPendingDecision(
            Boolean(j?.proposals?.some((p: any) => p.status === "pending" && (!p.flag || p.flag === id)))
          )
        )
        .catch(() => {});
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
          href="/releases"
          className="inline-flex items-center gap-2 text-sm font-medium text-zinc-600 hover:text-zinc-950 dark:text-slate-400 dark:hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Releases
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
  const presentation = statusFromRelease(
    rel ?? { settings: { mode: "off" }, healthStatus: rollout?.health === "healthy" ? "healthy" : "unhealthy" },
    hasPendingDecision
  );
  const vizEvents = rel?.recentStreamEvents ?? [];
  const exposureSteps = rel
    ? [...(rel.settingsHistory ?? []), rel.settings]
        .filter((v: any) => typeof v.exposurePct === "number")
        .map((v: any) => ({ t: new Date(v.updatedAt).getTime(), pct: v.exposurePct as number }))
    : [];

  return (
    <div className="space-y-6">
      <Link
        href="/releases"
        className="inline-flex items-center gap-1.5 text-sm font-medium text-zinc-600 hover:text-zinc-950 dark:text-slate-400 dark:hover:text-white transition-colors"
      >
        <ArrowLeft className="h-4 w-4" />
        All releases
      </Link>

      {/* Release Room Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-3xl font-bold tracking-tight">
              {formatFeatureTitle(flagName)}
            </h1>
            <UnifiedStatusPill presentation={presentation} />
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
          <p data-testid="release-status-sentence" className="text-sm text-[var(--sky-muted)]">
            {rel?.healthReason || presentation.headline}
          </p>
          <details className="text-xs text-[var(--sky-muted)]" data-testid="release-details">
            <summary className="cursor-pointer select-none font-medium hover:text-[var(--sky-ink)]">Details</summary>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="font-mono">flag: {flagName}</span>
              {rel && <span className="font-mono">mode: {rel.settings.mode} (v{rel.settings.version})</span>}
              {rel?.flagsmithSyncStatus?.liveInFlagsmith && <span>Live in Flagsmith ✓</span>}
            </div>
          </details>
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

      {rel && (
        <SkyStageBar
          mode={rel.settings.mode}
          hasPassingProof={Boolean(rel.latestProof?.passed)}
          contained={presentation.status === "Contained"}
          exposurePct={rel.exposurePct}
        />
      )}

      {/* Release Room Tab Bar */}
      <SkyTabs
        label="Release room sections"
        testIdPrefix="release-tab-"
        activeId={activeTab}
        onSelect={(id) => setActiveTab(id as ReleaseRoomTab)}
        tabs={ROOM_TABS.map((t) => ({
          id: t.id,
          label: t.label,
          badge: <span className="text-[10px] font-mono opacity-60">{t.keyHint}</span>,
        }))}
      />

      {/* Tab Content */}
      {activeTab === "live" && rel && (
        <div className="grid gap-4 lg:grid-cols-2">
          <SkyCard className="p-5 space-y-3 lg:col-span-2">
            <h2 className="text-sm font-semibold">User river</h2>
            <p className="text-xs text-[var(--sky-muted)]">Each dot is a recent user. Red means the new code failed; the canopy opens and they land safely on the current version.</p>
            <UserRiver events={vizEvents} />
          </SkyCard>
          <SkyCard className="p-5 space-y-3">
            <h2 className="text-sm font-semibold">Health</h2>
            <HealthLine events={vizEvents} exposureSteps={exposureSteps} />
          </SkyCard>
          <SkyCard className="p-5 space-y-3">
            <h2 className="text-sm font-semibold">Who is affected</h2>
            <SegmentHeat events={vizEvents} stops={rel.segmentStops ?? []} />
          </SkyCard>
        </div>
      )}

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

      {activeTab === "proof" && (
        <ReleaseProofTab
          flag={flagName}
          latestProof={rel?.latestProof as ProofView | null | undefined}
          proofHistory={rel?.proofHistory ?? []}
          cases={capturedCases}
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
                      <div className="text-zinc-600 dark:text-slate-400">Updated by {v.updatedBy}</div>
                    </div>
                    <span className="text-zinc-600 dark:text-slate-400 tabular-nums">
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
                <p className="text-zinc-600 dark:text-slate-400">No escalations recorded yet.</p>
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
                      <span className="text-zinc-600 dark:text-slate-400">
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
