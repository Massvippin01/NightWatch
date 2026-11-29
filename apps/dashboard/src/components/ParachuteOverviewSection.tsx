"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, CheckCircle2, Play, ShieldAlert, ShieldCheck, Sparkles } from "lucide-react";
import { Card, CardContent, SkeletonCard, StatusPill } from "@/components/ui/primitives";
import { parachuteFetch } from "@/lib/parachuteAuth";
import { formatFeatureTitle } from "@/lib/plain";

interface ParachuteOverviewRelease {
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
    nextExecutions: number;
  };
  flagsmithSyncStatus?: {
    pushedAt?: string;
    sdkPickedUpAt?: string | null;
    liveInFlagsmith: boolean;
  };
  exposurePct?: number;
  activeBudget?: {
    spec: { maxExposurePct: number };
    status: string;
  } | null;
}

export function ParachuteOverviewSection() {
  const [releases, setReleases] = useState<ParachuteOverviewRelease[] | null>(null);
  const [seedingSample, setSeedingSample] = useState(false);

  const load = async () => {
    try {
      const res = await fetch("/api/parachute/releases", { cache: "no-store" });
      if (!res.ok) {
        setReleases([]);
        return;
      }
      const data = await res.json();
      setReleases(Array.isArray(data.releases) ? data.releases : []);
    } catch {
      setReleases((prev) => prev ?? []);
    }
  };

  useEffect(() => {
    load();
    const t = setInterval(load, 2500);
    return () => clearInterval(t);
  }, []);

  const handleSampleEvent = async () => {
    setSeedingSample(true);
    try {
      await parachuteFetch("/api/parachute/connect/test-event", {
        method: "POST",
        body: JSON.stringify({ flag: "checkout_v2", kind: "regression_recovered" }),
      });
      await load();
    } finally {
      setSeedingSample(false);
    }
  };

  if (releases === null) {
    return (
      <div className="space-y-4">
        <SkeletonCard lines={2} />
        <SkeletonCard lines={2} />
      </div>
    );
  }

  const totalSaved = releases.reduce((s, r) => s + r.metrics.usersSaved, 0);
  const totalHarmed = releases.reduce((s, r) => s + r.metrics.usersHarmed, 0);
  const totalQuarantined = releases.reduce((s, r) => s + r.metrics.quarantined, 0);

  return (
    <div className="space-y-5">
      {/* 4 Overview Health Counters */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardContent className="p-5">
            <div className="text-xs font-medium text-zinc-600 dark:text-slate-400">Protected Flags</div>
            <div className="mt-1 text-2xl font-bold tabular-nums text-zinc-950 dark:text-white">
              {releases.length}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <div className="text-xs font-medium text-zinc-600 dark:text-slate-400">Total Users Saved</div>
            <div className="mt-1 text-2xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
              {totalSaved}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <div className="text-xs font-medium text-zinc-600 dark:text-slate-400">Users Harmed</div>
            <div
              className={`mt-1 text-2xl font-bold tabular-nums ${
                totalHarmed > 0 ? "text-red-700 dark:text-red-400" : "text-zinc-950 dark:text-white"
              }`}
            >
              {totalHarmed}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <div className="text-xs font-medium text-zinc-600 dark:text-slate-400">Active Quarantines</div>
            <div className="mt-1 text-2xl font-bold tabular-nums text-zinc-950 dark:text-white">
              {totalQuarantined}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Parachute Release Rooms List OR Teaching Empty State */}
      {releases.length === 0 ? (
        <Card>
          <CardContent className="p-6 sm:p-8 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1.5 max-w-xl">
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                  <Sparkles className="h-3.5 w-3.5" />
                  Ready in 2 minutes
                </div>
                <h2 className="text-xl font-semibold text-zinc-950 dark:text-white">
                  Wrap your first risky function with <code className="font-mono">release()</code>
                </h2>
                <p className="text-sm text-zinc-700 dark:text-slate-300">
                  Keep your old code as <code className="font-mono">current</code> and your change as{" "}
                  <code className="font-mono">next</code>. If <code className="font-mono">next</code> crashes,
                  times out, or violates your contract, Parachute opens cleanly so users stay safe.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <Link
                  href="/setup"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs sm:text-sm font-semibold transition-colors"
                >
                  Open Connect Wizard
                  <ArrowRight className="h-4 w-4" />
                </Link>
                <button
                  type="button"
                  disabled={seedingSample}
                  onClick={handleSampleEvent}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-zinc-50 dark:hover:bg-slate-800 text-xs sm:text-sm font-medium text-zinc-800 dark:text-slate-200 transition-colors"
                >
                  <Play className="h-3.5 w-3.5" />
                  {seedingSample ? "Sending..." : "Send Sample Parachute Catch"}
                </button>
              </div>
            </div>
            <pre className="rounded-xl bg-zinc-950 text-zinc-100 p-4 text-xs overflow-x-auto border border-zinc-800">
{`import { ParachuteClient } from "@parachute-dev/sdk";
const result = await parachute.release("checkout_v2", {
  sideEffects: "yes",
  current: () => legacyCheckout(cart),
  next: async (ctx) => {
    const quote = await newCheckout(cart);
    await ctx.commit(() => chargeCard(quote));
    return quote;
  },
}, { identity: user.id, traits: { user_type: user.plan } });`}
            </pre>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3" data-testid="parachute-releases-list">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-zinc-600 dark:text-slate-400">
              Release Rooms ({releases.length})
            </h2>
            <Link
              href="/setup"
              className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
            >
              + Connect another flag
            </Link>
          </div>

          {releases.map((rel) => (
            <Card key={rel.flag} className="hover:border-zinc-300 dark:hover:border-slate-700 transition-colors">
              <CardContent className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <Link
                      href={`/releases/${encodeURIComponent(rel.flag)}`}
                      className="font-mono text-base font-bold text-zinc-950 dark:text-white hover:text-emerald-700 dark:hover:text-emerald-300 hover:underline"
                    >
                      {rel.flag}
                    </Link>
                    <span className="text-xs text-zinc-500 dark:text-slate-400">
                      ({formatFeatureTitle(rel.flag)})
                    </span>
                    <StatusPill
                      label={rel.healthStatus === "healthy" ? "Healthy" : "Stopped"}
                      tone={rel.healthStatus === "healthy" ? "green" : "red"}
                    />
                    <span className="text-xs px-2.5 py-0.5 rounded-full bg-zinc-100 dark:bg-slate-800 text-zinc-800 dark:text-slate-200 font-semibold">
                      mode: {rel.settings.mode} (v{rel.settings.version})
                    </span>
                    {rel.activeBudget && (
                      <span
                        data-testid={`overview-budget-${rel.flag}`}
                        className={`text-[11px] px-2.5 py-0.5 rounded-full font-mono font-semibold ${
                          rel.activeBudget.status === "active"
                            ? "bg-sky-50 text-sky-800 border border-sky-200 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/35"
                            : "bg-red-50 text-red-800 border border-red-200 dark:bg-red-500/15 dark:text-red-300 dark:border-red-500/35"
                        }`}
                      >
                        {rel.exposurePct ?? 0}% / {rel.activeBudget.spec.maxExposurePct}% budget ({rel.activeBudget.status})
                      </span>
                    )}
                    {rel.flagsmithSyncStatus?.liveInFlagsmith && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Live in Flagsmith ✓
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-zinc-600 dark:text-slate-400 flex items-center gap-1.5">
                    {rel.healthStatus === "unhealthy" ? (
                      <ShieldAlert className="h-3.5 w-3.5 text-red-600 dark:text-red-400 shrink-0" />
                    ) : (
                      <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    )}
                    <span>
                      {rel.healthReason ||
                        `Saved ${rel.metrics.usersSaved} · Harmed ${rel.metrics.usersHarmed} · Quarantined ${rel.metrics.quarantined} · Mismatch ${(rel.metrics.mismatchRate * 100).toFixed(1)}%`}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-5 shrink-0">
                  <div className="text-right">
                    <div className="text-lg font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                      {rel.metrics.usersSaved}
                    </div>
                    <div className="text-[11px] text-zinc-500 dark:text-slate-400">saved</div>
                  </div>
                  <div className="text-right">
                    <div className="text-lg font-bold tabular-nums text-zinc-950 dark:text-white">
                      {rel.metrics.usersHarmed}
                    </div>
                    <div className="text-[11px] text-zinc-500 dark:text-slate-400">harmed</div>
                  </div>
                  <Link
                    href={`/releases/${encodeURIComponent(rel.flag)}`}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-200 text-white dark:text-zinc-900 text-xs font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                  >
                    Open Release Room
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
