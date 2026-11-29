"use client";

import React, { useEffect, useState } from "react";
import { ExternalLink, Flame, History, ShieldCheck } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/primitives";
import { formatFeatureTitle, formatShortDuration } from "@/lib/plain";

interface HistoryReleaseEntry {
  id: string;
  featureName: string;
  experimentId: number;
  issueNumber?: number;
  issueUrl?: string;
  prNumber?: number;
  prFiles: string[];
  outcome: "shipped" | "killed" | "abandoned" | "blocked";
  detector: string;
  cohort: string;
  topCodeLocation?: string;
  timeToDetectMs: number | null;
  usersHarmed: number;
  usersProtected: number;
  startedAt: string;
  finishedAt: string;
}

interface RiskyArea {
  area: string;
  stopCount: number;
  totalReleases: number;
  totalUsersHarmed: number;
  lastStopAt: string;
}

interface HistoryData {
  releases: HistoryReleaseEntry[];
  totals: {
    totalReleases: number;
    shipped: number;
    stoppedOrBlocked: number;
    totalUsersHarmed: number;
    totalUsersProtected: number;
  };
  harmedTrend: Array<{
    id: string;
    featureName: string;
    outcome: string;
    usersHarmed: number;
    usersProtected: number;
    finishedAt: string;
  }>;
  riskiestAreas: RiskyArea[];
}

function outcomeBadgeClass(outcome: string): string {
  if (outcome === "killed" || outcome === "blocked") {
    return "bg-red-100 text-red-800 dark:bg-red-500/20 dark:text-red-300";
  }
  if (outcome === "shipped") {
    return "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300";
  }
  return "bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300";
}

export default function HistoryPage() {
  const [data, setData] = useState<HistoryData | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const res = await fetch("/api/history", { cache: "no-store" });
        const json = await res.json();
        if (active && json?.history) {
          setData(json.history);
        }
      } catch {
        // Keep current state
      }
    };
    load();
    const timer = setInterval(load, 4000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  const totals = data?.totals ?? {
    totalReleases: 0,
    shipped: 0,
    stoppedOrBlocked: 0,
    totalUsersHarmed: 0,
    totalUsersProtected: 0,
  };
  const trend = data?.harmedTrend ?? [];
  const maxHarmed = Math.max(1, ...trend.map((t) => t.usersHarmed));

  return (
    <div className="space-y-8">
      <div className="space-y-1">
        <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
          <History className="h-3.5 w-3.5" />
          Release Memory
        </div>
        <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-zinc-950 dark:text-white">
          Release History
        </h1>
        <p className="text-base text-zinc-600 dark:text-slate-400">
          Outcomes over time, real users harmed per release, and the riskiest code areas hardened automatically on future plans.
        </p>
      </div>

      {/* Totals KPI Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardContent className="p-6">
            <div className="text-sm font-medium text-zinc-600 dark:text-slate-400">Releases tracked</div>
            <div className="mt-2 text-3xl font-bold tabular-nums text-zinc-950 dark:text-white">
              {totals.totalReleases}
            </div>
            <div className="mt-1 text-xs text-zinc-600 dark:text-slate-400">
              {totals.shipped} shipped · {totals.stoppedOrBlocked} stopped/blocked
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-6">
            <div className="text-sm font-medium text-zinc-600 dark:text-slate-400">Total users harmed</div>
            <div
              className={`mt-2 text-3xl font-bold tabular-nums ${
                totals.totalUsersHarmed > 0 ? "text-red-700 dark:text-red-400" : "text-zinc-950 dark:text-white"
              }`}
            >
              {totals.totalUsersHarmed.toLocaleString("en-US")}
            </div>
            <div className="mt-1 text-xs text-zinc-600 dark:text-slate-400">
              Distinct real users hitting errors on new code
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-6">
            <div className="text-sm font-medium text-zinc-600 dark:text-slate-400">Total users protected</div>
            <div className="mt-2 text-3xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
              {totals.totalUsersProtected.toLocaleString("en-US")}
            </div>
            <div className="mt-1 text-xs text-zinc-600 dark:text-slate-400">
              Kept safely on current version
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-6">
            <div className="text-sm font-medium text-zinc-600 dark:text-slate-400">Risky code areas</div>
            <div className="mt-2 text-3xl font-bold tabular-nums text-zinc-950 dark:text-white">
              {(data?.riskiestAreas ?? []).length}
            </div>
            <div className="mt-1 text-xs text-zinc-600 dark:text-slate-400">
              Auto-enforcing preflight &amp; internal stage
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Trend & Riskiest Code Areas */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Users harmed per release (trend)</CardTitle>
            <span className="text-xs text-zinc-600 dark:text-slate-400">Chronological</span>
          </CardHeader>
          <CardContent>
            {trend.length === 0 ? (
              <p className="text-sm text-zinc-600 dark:text-slate-400">
                No finished releases recorded yet.
              </p>
            ) : (
              <div className="space-y-3">
                {trend.slice(-10).map((item) => {
                  const widthPct = item.usersHarmed > 0 ? Math.max(8, Math.round((item.usersHarmed / maxHarmed) * 100)) : 2;
                  return (
                    <div key={item.id} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-zinc-800 dark:text-slate-200 truncate">
                          {formatFeatureTitle(item.featureName)} · {item.outcome}
                        </span>
                        <span className="tabular-nums font-semibold text-zinc-700 dark:text-slate-300">
                          {item.usersHarmed} harmed · {item.usersProtected} protected
                        </span>
                      </div>
                      <div className="h-2.5 w-full rounded-full bg-zinc-100 dark:bg-slate-800 overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            item.usersHarmed > 0 ? "bg-red-500 dark:bg-red-400" : "bg-emerald-500 dark:bg-emerald-400"
                          }`}
                          style={{ width: `${widthPct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <Flame className="h-4 w-4 text-amber-500" />
              <CardTitle className="text-base">Riskiest code areas</CardTitle>
            </div>
            <span className="text-xs text-zinc-600 dark:text-slate-400">Stops &amp; blocks</span>
          </CardHeader>
          <CardContent>
            {(data?.riskiestAreas ?? []).length === 0 ? (
              <div className="flex items-center gap-2 text-sm text-zinc-600 dark:text-slate-400">
                <ShieldCheck className="h-4 w-4 text-emerald-500" />
                No repeat stop hotspots recorded yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs sm:text-sm">
                  <thead className="border-b border-zinc-200 dark:border-slate-800 text-xs text-zinc-600 dark:text-slate-400">
                    <tr>
                      <th className="pb-2 font-medium">Area</th>
                      <th className="pb-2 font-medium">Stops</th>
                      <th className="pb-2 font-medium">Users harmed</th>
                      <th className="pb-2 font-medium">Next plan rule</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-slate-800/80">
                    {data!.riskiestAreas.map((a) => (
                      <tr key={a.area}>
                        <td className="py-2.5 font-mono text-xs text-zinc-900 dark:text-slate-100">
                          {a.area}
                        </td>
                        <td className="py-2.5 tabular-nums font-semibold text-red-700 dark:text-red-400">
                          {a.stopCount}
                        </td>
                        <td className="py-2.5 tabular-nums text-zinc-700 dark:text-slate-300">
                          {a.totalUsersHarmed}
                        </td>
                        <td className="py-2.5 text-xs text-zinc-600 dark:text-slate-400">
                          Preflight mandatory · internal 1st
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Releases Over Time Table */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Releases over time</CardTitle>
          <span className="text-xs text-zinc-600 dark:text-slate-400">Newest first</span>
        </CardHeader>
        <CardContent>
          {(data?.releases ?? []).length === 0 ? (
            <p className="text-sm text-zinc-600 dark:text-slate-400">
              Completed, stopped, and blocked releases appear here automatically.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs sm:text-sm">
                <thead className="border-b border-zinc-200 dark:border-slate-800 text-xs text-zinc-600 dark:text-slate-400">
                  <tr>
                    <th className="pb-2.5 pr-4 font-medium">Flag</th>
                    <th className="pb-2.5 pr-4 font-medium">Outcome</th>
                    <th className="pb-2.5 pr-4 font-medium">Detector</th>
                    <th className="pb-2.5 pr-4 font-medium">Cohort</th>
                    <th className="pb-2.5 pr-4 font-medium">Detect</th>
                    <th className="pb-2.5 pr-4 font-medium">Harmed</th>
                    <th className="pb-2.5 pr-4 font-medium">Protected</th>
                    <th className="pb-2.5 pr-4 font-medium">Files / Area</th>
                    <th className="pb-2.5 font-medium">Issue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 dark:divide-slate-800/80">
                  {data!.releases.map((r) => (
                    <tr key={r.id}>
                      <td className="py-3 pr-4 font-medium text-zinc-900 dark:text-slate-100">
                        {formatFeatureTitle(r.featureName)}
                      </td>
                      <td className="py-3 pr-4">
                        <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${outcomeBadgeClass(r.outcome)}`}>
                          {r.outcome}
                        </span>
                      </td>
                      <td className="py-3 pr-4 text-zinc-700 dark:text-slate-300">{r.detector}</td>
                      <td className="py-3 pr-4 text-zinc-600 dark:text-slate-400">{r.cohort}</td>
                      <td className="py-3 pr-4 tabular-nums text-zinc-700 dark:text-slate-300">
                        {formatShortDuration(r.timeToDetectMs)}
                      </td>
                      <td className="py-3 pr-4 tabular-nums font-semibold text-red-700 dark:text-red-400">
                        {r.usersHarmed}
                      </td>
                      <td className="py-3 pr-4 tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                        {r.usersProtected}
                      </td>
                      <td className="py-3 pr-4 font-mono text-xs text-zinc-600 dark:text-slate-400">
                        {r.topCodeLocation || r.prFiles.slice(0, 2).join(", ") || "—"}
                      </td>
                      <td className="py-3">
                        {r.issueUrl ? (
                          <a
                            href={r.issueUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-xs underline text-zinc-700 dark:text-slate-300 hover:text-zinc-950 dark:hover:text-white"
                          >
                            #{r.issueNumber ?? "issue"}
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
