"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  ExternalLink,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  History,
  Activity,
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
import { AnimatedNumber } from "@/components/AnimatedNumber";

interface RolloutSummary {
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
  issueUrl?: string;
  updatedAt: string;
}

const STEP_LABELS: Record<number, string> = {
  0: "0% (Hold)",
  1: "5% (Step 1/3)",
  2: "25% (Step 2/3)",
  3: "50% (Step 3/3)",
};

export default function RolloutsListPage() {
  const [rollouts, setRollouts] = useState<RolloutSummary[]>([]);
  const [offline, setOffline] = useState(false);
  const [filter, setFilter] = useState<"all" | "active" | "archived">("all");

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const res = await fetch("/api/rollouts", { cache: "no-store" });
        const data = await res.json();
        if (!active) return;
        setRollouts(Array.isArray(data.rollouts) ? data.rollouts : []);
        setOffline(Boolean(data.offline));
      } catch {
        if (active) setOffline(true);
      }
    };
    load();
    const timer = setInterval(load, 2000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  const activeRollout = rollouts[0];
  const archivedRollouts = rollouts.slice(1);
  const totalProtected = rollouts.reduce((acc, r) => acc + (r.usersProtected || 0), 0);
  const totalPrevented = rollouts.reduce((acc, r) => acc + (r.estimatedErrorsPrevented || 0), 0);

  const visibleRollouts =
    filter === "active"
      ? activeRollout
        ? [activeRollout]
        : []
      : filter === "archived"
      ? archivedRollouts
      : rollouts;

  return (
    <div className="space-y-7">
      {/* Top Fleet Status Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Guardrail Mission Control
          </h1>
          <p className="text-sm sm:text-base text-slate-400 mt-1">
            Automated 30s SQL brake with human-gated GitHub progression across Flagsmith flags.
          </p>
        </div>

        {offline && (
          <div className="flex items-center gap-2 px-3.5 py-2 rounded-lg bg-amber-500/15 border border-amber-500/35 text-amber-200 text-xs sm:text-sm font-medium">
            <ShieldAlert className="h-4 w-4 text-amber-400 shrink-0" />
            <span>Waiting for nightwatch-core API stream...</span>
          </div>
        )}
      </div>

      {/* Fleet Telemetry Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="rounded-xl border border-slate-800/90 bg-[#0d111a] px-4 py-3.5">
          <div className="text-xs text-slate-400">Tracked Runs</div>
          <div className="mt-1 text-2xl font-bold text-white font-mono tabular-nums">
            {rollouts.length}
          </div>
          <div className="text-xs text-slate-500 mt-0.5">
            {activeRollout ? "1 active · " : ""}
            {archivedRollouts.length} archived
          </div>
        </div>

        <div className="rounded-xl border border-emerald-500/25 bg-emerald-950/15 px-4 py-3.5 transition-colors hover:border-emerald-500/40">
          <div className="text-xs text-emerald-300/90">Users Protected</div>
          <div className="mt-1 text-2xl font-bold text-white font-mono tabular-nums">
            <AnimatedNumber value={totalProtected} />
          </div>
          <div className="text-xs text-emerald-400/80 mt-0.5">Never saw faulty code</div>
        </div>

        <div className="rounded-xl border border-slate-800/90 bg-[#0d111a] px-4 py-3.5 transition-colors hover:border-slate-700">
          <div className="text-xs text-slate-400">Errors Prevented</div>
          <div className="mt-1 text-2xl font-bold text-sky-300 font-mono tabular-nums">
            <AnimatedNumber value={totalPrevented} prefix="~" />
          </div>
          <div className="text-xs text-slate-500 mt-0.5">Estimated counterfactual</div>
        </div>

        <div className="rounded-xl border border-slate-800/90 bg-[#0d111a] px-4 py-3.5">
          <div className="text-xs text-slate-400">Latest Status</div>
          <div className="mt-2">
            {activeRollout ? (
              <HealthBadge health={activeRollout.health} />
            ) : (
              <span className="text-sm font-mono text-slate-400">Idle</span>
            )}
          </div>
        </div>
      </div>

      {/* Empty State vs Active Spotlight + Ledger */}
      {rollouts.length === 0 ? (
        <Card>
          <CardContent className="py-12 px-6">
            <div className="max-w-xl mx-auto text-center space-y-4">
              <div className="h-12 w-12 rounded-xl bg-sky-500/10 border border-sky-500/25 flex items-center justify-center mx-auto">
                <Activity className="h-6 w-6 text-sky-400" />
              </div>
              <div className="space-y-1.5">
                <h2 className="text-xl font-semibold text-white">No guarded rollout active</h2>
                <p className="text-sm text-slate-400">
                  Initialize your environment and launch a guarded experiment from the CLI. Nightwatch starts at 0% and awaits your 👍 in GitHub.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-left pt-2">
                <div className="rounded-lg border border-slate-800 bg-slate-950/90 p-3.5 space-y-1">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-300">
                    <Terminal className="h-3.5 w-3.5 text-sky-400" />
                    1. Initialize & verify
                  </div>
                  <code className="block text-xs font-mono text-sky-300">nightwatch init</code>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-950/90 p-3.5 space-y-1">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-300">
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                    2. Open guarded rollout
                  </div>
                  <code className="block text-xs font-mono text-emerald-300">
                    nightwatch start new_checkout
                  </code>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Current Spotlight Card */}
          {activeRollout && (
            <Card className="border-slate-700/80 bg-gradient-to-br from-[#0f1624] to-[#0b0f18]">
              <CardContent className="p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="text-xs font-mono px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
                      Current Rollout
                    </span>
                    <h2 className="text-xl sm:text-2xl font-bold font-mono text-white">
                      {activeRollout.featureName}
                    </h2>
                    <HealthBadge health={activeRollout.health} />
                  </div>

                  <div className="flex flex-wrap items-center gap-4 text-xs sm:text-sm text-slate-300">
                    <StepProgressRail
                      currentStep={activeRollout.currentStep}
                      health={activeRollout.health}
                      compact
                    />
                    <span className="text-slate-400 font-mono">
                      Exp #{activeRollout.experimentId}
                    </span>
                    <span className="text-emerald-300 font-mono font-semibold">
                      {activeRollout.usersProtected.toLocaleString("en-US")} protected (
                      {activeRollout.protectedPercentage.toFixed(1)}%)
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 shrink-0">
                  {activeRollout.issueUrl && (
                    <a
                      href={activeRollout.issueUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-sm font-medium transition-colors"
                    >
                      GitHub Issue <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                  <Link
                    href={`/rollouts/${encodeURIComponent(activeRollout.id)}`}
                    className="group inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 active:scale-[0.99] text-slate-950 text-sm font-bold transition-all"
                  >
                    Open Telemetry Deck{" "}
                    <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                  </Link>
                </div>
              </CardContent>
            </Card>
          )}

          {/* Rollout & Archive Ledger */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <History className="h-4 w-4 text-slate-400" />
                Rollout Ledger & History
              </CardTitle>
              <div className="inline-flex rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-xs">
                {(["all", "active", "archived"] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setFilter(tab)}
                    className={`px-2.5 py-1 rounded-md capitalize font-medium transition-colors ${
                      filter === tab
                        ? "bg-slate-800 text-white"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800/80 text-xs text-slate-400 bg-slate-950/40">
                      <th className="py-3 px-5 font-medium">Feature Flag</th>
                      <th className="py-3 px-4 font-medium">Canary Step</th>
                      <th className="py-3 px-4 font-medium">Health</th>
                      <th className="py-3 px-4 font-medium">Users Protected</th>
                      <th className="py-3 px-4 font-medium">GitHub Issue</th>
                      <th className="py-3 px-5 font-medium text-right">Telemetry</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 text-sm">
                    {visibleRollouts.map((r, idx) => {
                      const isArchived = r.id !== r.featureName || idx > 0 && filter === "all";
                      return (
                        <tr key={r.id} className="hover:bg-slate-800/35 transition-colors">
                          <td className="py-4 px-5">
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-semibold text-white">
                                {r.featureName}
                              </span>
                              {isArchived && (
                                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 border border-slate-700">
                                  #{r.experimentId} · Archived
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-4 px-4 text-slate-300 font-mono text-xs">
                            {STEP_LABELS[r.currentStep] || `Step ${r.currentStep}`}
                          </td>
                          <td className="py-4 px-4">
                            <HealthBadge health={r.health} />
                          </td>
                          <td className="py-4 px-4 tabular-nums">
                            <span className="text-base font-bold text-emerald-400 font-mono">
                              {r.usersProtected.toLocaleString("en-US")}
                            </span>
                            <span className="text-xs text-slate-400 ml-1.5">
                              ({r.protectedPercentage.toFixed(1)}%)
                            </span>
                          </td>
                          <td className="py-4 px-4">
                            {r.issueUrl ? (
                              <a
                                href={r.issueUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-xs text-sky-400 hover:text-sky-300 font-medium"
                              >
                                View <ExternalLink className="h-3 w-3" />
                              </a>
                            ) : (
                              <span className="text-xs text-slate-600">—</span>
                            )}
                          </td>
                          <td className="py-4 px-5 text-right">
                            <Link
                              href={`/rollouts/${encodeURIComponent(r.id)}`}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-xs font-semibold transition-colors"
                            >
                              Inspect <ArrowRight className="h-3.5 w-3.5" />
                            </Link>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
