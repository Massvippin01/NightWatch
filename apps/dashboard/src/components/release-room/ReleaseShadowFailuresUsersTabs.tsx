"use client";

import React, { useState } from "react";
import { AlertOctagon, CheckCircle2, EyeOff, ShieldOff, Users } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/primitives";

export function ReleaseShadowTab({
  flag,
  shadowAnalytics,
  learnedContract,
  onIgnorePath,
}: {
  flag: string;
  shadowAnalytics?: {
    totalShadowSamples: number;
    matches: number;
    mismatches: number;
    errors: number;
    mismatchRate: number;
    mismatchGroups?: Array<{
      traitKey: string;
      traits: Record<string, string | number | boolean>;
      count: number;
      examples?: Array<{
        identity: string;
        diffs?: Array<{ path?: string; kind?: string; current?: unknown; next?: unknown }>;
        errorMessage?: string;
        timestamp: string;
      }>;
    }>;
    noiseReport?: {
      noisyPaths: string[];
      ignorePaths: string[];
      numericTolerance: number;
      unorderedArrays: boolean | string[];
    };
  };
  learnedContract?: {
    sampleCount: number;
    fields: Record<string, { types: string[]; nullRate: number }>;
  } | null;
  onIgnorePath: (path: string) => Promise<void>;
}) {
  const [expandedGroup, setExpandedGroup] = useState<string | null>(null);
  const groups = shadowAnalytics?.mismatchGroups ?? [];
  const noisyPaths = shadowAnalytics?.noiseReport?.noisyPaths ?? [];
  const ignorePaths = shadowAnalytics?.noiseReport?.ignorePaths ?? [];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardContent className="p-5">
            <div className="text-xs text-zinc-600 dark:text-slate-400">Mismatch Rate</div>
            <div className="mt-1 text-2xl font-bold tabular-nums text-zinc-950 dark:text-white">
              {((shadowAnalytics?.mismatchRate ?? 0) * 100).toFixed(1)}%
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <div className="text-xs text-zinc-600 dark:text-slate-400">Shadow Samples</div>
            <div className="mt-1 text-2xl font-bold tabular-nums text-zinc-950 dark:text-white">
              {shadowAnalytics?.totalShadowSamples ?? 0}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <div className="text-xs text-zinc-600 dark:text-slate-400">Matches</div>
            <div className="mt-1 text-2xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
              {shadowAnalytics?.matches ?? 0}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <div className="text-xs text-zinc-600 dark:text-slate-400">Mismatches / Errors</div>
            <div className="mt-1 text-2xl font-bold tabular-nums text-amber-600 dark:text-amber-400">
              {shadowAnalytics?.mismatches ?? 0} / {shadowAnalytics?.errors ?? 0}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Mismatch Groups by Trait Combination + 5 Redacted Examples */}
      <Card>
        <CardHeader>
          <CardTitle>Mismatch Groups by Trait Combination ({groups.length})</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {groups.length === 0 ? (
            <div className="py-6 text-center space-y-1.5">
              <p className="text-sm font-medium text-zinc-900 dark:text-white">
                No shadow mismatches recorded for <code className="font-mono">{flag}</code>
              </p>
              <p className="text-xs text-zinc-600 dark:text-slate-400">
                Enable <code className="font-mono">mode=shadow</code> for pure functions (<code className="font-mono">sideEffects: &quot;none&quot;</code>) to run background parity comparisons and group diffs here.
              </p>
            </div>
          ) : (
            groups.map((grp) => {
              const isOpen = expandedGroup === grp.traitKey || groups.length === 1;
              return (
                <div
                  key={grp.traitKey}
                  data-testid={`shadow-group-${grp.traitKey}`}
                  className="rounded-xl border border-zinc-200 dark:border-slate-800 p-4 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-mono text-sm font-bold text-zinc-950 dark:text-white">
                        {grp.traitKey}
                      </span>
                      <span className="ml-2 text-xs text-zinc-600 dark:text-slate-400">
                        {grp.count} mismatch{grp.count === 1 ? "" : "es"} · {(grp.examples ?? []).length} redacted example(s)
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setExpandedGroup(isOpen ? null : grp.traitKey)}
                      className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                    >
                      {isOpen ? "Hide diffs" : "Show redacted diffs"}
                    </button>
                  </div>

                  {isOpen && (
                    <div className="space-y-2 pt-1">
                      {(grp.examples ?? []).slice(0, 5).map((ex, idx) => (
                        <div
                          key={`${ex.identity}-${idx}`}
                          className="rounded-lg bg-zinc-50 dark:bg-slate-900/70 border border-zinc-200/70 dark:border-slate-800 p-3 text-xs space-y-1.5"
                        >
                          <div className="flex items-center justify-between text-zinc-500 dark:text-slate-400">
                            <span className="font-mono">identity: {ex.identity}</span>
                            <span>{new Date(ex.timestamp).toLocaleTimeString()}</span>
                          </div>
                          {ex.errorMessage && (
                            <div className="text-red-700 dark:text-red-300 font-mono">{ex.errorMessage}</div>
                          )}
                          {(ex.diffs ?? []).map((d, di) => (
                            <div
                              key={di}
                              className="grid grid-cols-1 sm:grid-cols-3 gap-2 font-mono text-[11px] bg-white dark:bg-slate-950 rounded p-2 border border-zinc-200/70 dark:border-slate-800"
                            >
                              <span className="font-semibold text-zinc-900 dark:text-white">
                                {d.path || "$"} ({d.kind || "diff"})
                              </span>
                              <span className="text-emerald-700 dark:text-emerald-400">
                                current: {JSON.stringify(d.current)}
                              </span>
                              <span className="text-amber-700 dark:text-amber-300">
                                next: {JSON.stringify(d.next)}
                              </span>
                            </div>
                          ))}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </CardContent>
      </Card>

      {/* Noise Report & Learned Contract */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Noise Report (Auto-Calibration)</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <div>
              <div className="font-semibold text-zinc-700 dark:text-slate-300 mb-1.5">
                Volatile paths detected across current() calibrations:
              </div>
              {noisyPaths.length === 0 ? (
                <span className="text-zinc-500 dark:text-slate-400">None detected yet.</span>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {noisyPaths.map((p) => {
                    const alreadyIgnored = ignorePaths.includes(p);
                    return (
                      <div
                        key={p}
                        className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-zinc-100 dark:bg-slate-800 font-mono"
                      >
                        <span>{p}</span>
                        {alreadyIgnored ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                        ) : (
                          <button
                            type="button"
                            onClick={() => onIgnorePath(p)}
                            className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 font-sans font-semibold hover:underline"
                          >
                            <EyeOff className="h-3 w-3" />
                            Ignore
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            <div>
              <span className="font-semibold text-zinc-700 dark:text-slate-300">Ignored paths: </span>
              <span className="font-mono text-zinc-600 dark:text-slate-400">
                {ignorePaths.length > 0 ? ignorePaths.join(", ") : "None"}
              </span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Learned Output Contract</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {!learnedContract || Object.keys(learnedContract.fields || {}).length === 0 ? (
              <p className="text-zinc-500 dark:text-slate-400">
                Observed field types and null rates populate once shadow calibrations execute.
              </p>
            ) : (
              <div className="space-y-2">
                <div className="text-zinc-600 dark:text-slate-400">
                  Learned from {learnedContract.sampleCount} calibration sample(s):
                </div>
                <div className="divide-y divide-zinc-100 dark:divide-slate-800">
                  {Object.entries(learnedContract.fields).map(([fname, meta]) => (
                    <div key={fname} className="py-1.5 flex items-center justify-between font-mono">
                      <span className="font-semibold text-zinc-900 dark:text-white">{fname}</span>
                      <span className="text-zinc-600 dark:text-slate-400">
                        {meta.types.join("|")} · nullRate={(meta.nullRate * 100).toFixed(0)}%
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export function ReleaseFailuresTab({
  fingerprints,
  capturedCases = [],
  investigationBoard = null,
  metrics,
}: {
  fingerprints: Array<{
    fingerprint: string;
    message: string;
    topFrame: string;
    distinctUsers: string[];
    count: number;
  }>;
  capturedCases?: Array<{
    id: string;
    kind: string;
    fingerprint: string;
    timestamp: string;
    expiresAt: string;
    input: unknown;
    nextError?: string;
    currentResult?: unknown;
    nextResult?: unknown;
  }>;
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
  metrics: {
    postCommitCount: number;
    asyncPostReturnCount: number;
    bothFailedCount: number;
    usersSaved: number;
  };
}) {
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardContent className="p-5">
            <div className="text-xs text-zinc-600 dark:text-slate-400">Protected Fallbacks</div>
            <div className="mt-1 text-2xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
              {metrics.usersSaved}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <div className="text-xs text-zinc-600 dark:text-slate-400">Post-Commit Failures</div>
            <div className="mt-1 text-2xl font-bold tabular-nums text-red-700 dark:text-red-400">
              {metrics.postCommitCount}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <div className="text-xs text-zinc-600 dark:text-slate-400">Async Post-Return Errors</div>
            <div className="mt-1 text-2xl font-bold tabular-nums text-amber-600 dark:text-amber-400">
              {metrics.asyncPostReturnCount}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <div className="text-xs text-zinc-600 dark:text-slate-400">Both Failed (Uncounted G6)</div>
            <div className="mt-1 text-2xl font-bold tabular-nums text-zinc-950 dark:text-white">
              {metrics.bothFailedCount}
            </div>
          </CardContent>
        </Card>
      </div>

      {investigationBoard && (
        <Card data-testid="cause-investigation-board">
          <CardHeader>
            <CardTitle>Cause Investigation Board ({investigationBoard.summary})</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {investigationBoard.hypotheses.map((h) => (
              <div
                key={h.id}
                className="rounded-xl border border-zinc-200/80 dark:border-slate-800 p-3 flex flex-col gap-1"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-zinc-950 dark:text-white">{h.title}</span>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-zinc-100 dark:bg-slate-800 font-mono">
                      {h.confidence}
                    </span>
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded-full font-bold uppercase ${
                        h.verdict === "ruled_in"
                          ? "bg-red-100 text-red-800 dark:bg-red-500/20 dark:text-red-300"
                          : h.verdict === "ruled_out"
                            ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300"
                            : "bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300"
                      }`}
                    >
                      {h.verdict.replace("_", " ")}
                    </span>
                  </div>
                </div>
                <p className="text-zinc-600 dark:text-slate-400">{h.evidence}</p>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Grouped Failure Fingerprints ({fingerprints.length})</CardTitle>
        </CardHeader>
        <CardContent>
          {fingerprints.length === 0 ? (
            <div className="py-8 text-center space-y-1.5">
              <p className="text-sm font-medium text-zinc-900 dark:text-white">Zero confirmed failures</p>
              <p className="text-xs text-zinc-600 dark:text-slate-400">
                When <code className="font-mono">next()</code> throws, times out, or violates a validator while{" "}
                <code className="font-mono">current()</code> succeeds, grouped stack fingerprints appear here.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-zinc-100 dark:divide-slate-800/80">
              {fingerprints.map((fp) => (
                <div key={fp.fingerprint} className="py-3.5 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-mono text-xs font-bold text-red-700 dark:text-red-300">
                      <AlertOctagon className="h-4 w-4 shrink-0" />
                      {fp.message}
                    </div>
                    <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-red-100 text-red-800 dark:bg-red-500/20 dark:text-red-300 tabular-nums">
                      {fp.count}x · {fp.distinctUsers.length} user(s)
                    </span>
                  </div>
                  <div className="text-xs font-mono text-zinc-500 dark:text-slate-400">
                    Frame: {fp.topFrame}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Encrypted Rehearsal Case Store ({capturedCases.length})</CardTitle>
        </CardHeader>
        <CardContent>
          {capturedCases.length === 0 ? (
            <div className="py-6 text-center space-y-1.5">
              <p className="text-sm font-medium text-zinc-900 dark:text-white">No captured cases stored yet</p>
              <p className="text-xs text-zinc-600 dark:text-slate-400">
                Enable <code className="font-mono">capture.enabled</code> in Settings or run <code className="font-mono">parachute synth</code> to store redacted failure &amp; mismatch cases encrypted with AES-256-GCM.
              </p>
            </div>
          ) : (
            <div data-testid="captured-cases-list" className="divide-y divide-zinc-100 dark:divide-slate-800/80">
              {capturedCases.slice(0, 20).map((c) => (
                <div key={c.id} className="py-3 space-y-1.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono font-semibold px-2 py-0.5 rounded bg-zinc-100 dark:bg-slate-800 text-zinc-800 dark:text-slate-200">
                      {c.kind}
                    </span>
                    <span className="text-zinc-500 dark:text-slate-400 font-mono">
                      {new Date(c.timestamp).toLocaleString()}
                    </span>
                  </div>
                  {c.nextError && (
                    <div className="font-mono text-red-700 dark:text-red-300">{c.nextError}</div>
                  )}
                  <pre className="rounded-lg bg-zinc-50 dark:bg-slate-900/70 p-2 font-mono text-[11px] overflow-x-auto text-zinc-800 dark:text-slate-200">
                    {JSON.stringify({ input: c.input, currentResult: c.currentResult, nextResult: c.nextResult })}
                  </pre>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export function ReleaseUsersTab({
  flag,
  quarantines,
  segmentStops,
  onUnquarantine,
}: {
  flag: string;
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
  onUnquarantine: (identity: string) => Promise<void>;
}) {
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <ShieldOff className="h-5 w-5 text-red-600 dark:text-red-400" />
            <CardTitle>Active Segment Stops ({segmentStops.filter((s) => s.active).length})</CardTitle>
          </div>
        </CardHeader>
        <CardContent>
          {segmentStops.length === 0 ? (
            <p className="text-xs text-zinc-500 dark:text-slate-400">
              No segment-level stops active on <code className="font-mono">{flag}</code>. If regressions isolate to a watched trait, Parachute stops only that segment in Flagsmith.
            </p>
          ) : (
            <div className="space-y-2.5">
              {segmentStops.map((s, idx) => (
                <div
                  key={`${s.trait}-${s.value}-${idx}`}
                  className="rounded-xl border border-red-200 dark:border-red-500/30 bg-red-50/70 dark:bg-red-500/10 p-3.5 text-xs flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="space-y-0.5">
                    <div className="font-mono font-bold text-red-950 dark:text-red-200">
                      {s.trait} = {s.value}
                    </div>
                    <div className="text-red-800 dark:text-red-300">{s.reason}</div>
                  </div>
                  <span className="px-2.5 py-0.5 rounded-full bg-red-100 dark:bg-red-500/20 text-red-800 dark:text-red-300 font-semibold">
                    {s.active ? "Stopped in Flagsmith" : "Cleared"}
                  </span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Users className="h-5 w-5 text-amber-500" />
            <CardTitle>Quarantined Identities ({quarantines.length})</CardTitle>
          </div>
        </CardHeader>
        <CardContent>
          {quarantines.length === 0 ? (
            <p className="text-xs text-zinc-500 dark:text-slate-400">
              No identities are currently quarantined to <code className="font-mono">current()</code>.
            </p>
          ) : (
            <div className="divide-y divide-zinc-100 dark:divide-slate-800/80 text-xs">
              {quarantines.map((q) => (
                <div key={q.identity} className="py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-zinc-950 dark:text-white">
                        {q.identity}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-zinc-100 dark:bg-slate-800 text-zinc-700 dark:text-slate-300 font-mono">
                        {q.source || "server"}
                      </span>
                    </div>
                    <div className="text-zinc-600 dark:text-slate-400">{q.reason}</div>
                    <div className="text-[11px] text-zinc-500 dark:text-slate-500">
                      Expires: {new Date(q.expiresAt).toLocaleString()}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onUnquarantine(q.identity)}
                    className="px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-slate-700 hover:bg-zinc-100 dark:hover:bg-slate-800 text-zinc-800 dark:text-slate-200 font-semibold"
                  >
                    Unquarantine
                  </button>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
