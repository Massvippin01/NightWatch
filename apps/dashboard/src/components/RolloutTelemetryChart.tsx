"use client";

import React, { useState } from "react";
import {
  ComposedChart,
  Area,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  ResponsiveContainer,
} from "recharts";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/primitives";

export interface TimeseriesPoint {
  timestamp: string;
  controlRate: number;
  treatmentRate: number;
  step: number;
  event?: string;
}

interface ChartDatum {
  time: string;
  currentPct: number;
  newPct: number;
  step: number;
  event?: string;
}

function CustomTooltip({ active, payload, label }: any) {
  if (!active || !payload || !payload.length) return null;
  const row: ChartDatum = payload[0]?.payload;

  return (
    <div className="rounded-xl border border-zinc-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2.5 shadow-lg text-xs space-y-1.5">
      <div className="flex items-center justify-between gap-4 border-b border-zinc-100 dark:border-slate-800 pb-1">
        <span className="font-semibold text-zinc-900 dark:text-slate-100 tabular-nums">{label}</span>
        <span className="text-zinc-500 dark:text-slate-400">Step {row?.step ?? 0}</span>
      </div>
      <div className="flex items-center justify-between gap-6">
        <span className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
          <span className="h-2 w-2 rounded-full bg-emerald-500" />
          Current version
        </span>
        <span className="font-semibold text-zinc-900 dark:text-slate-100 tabular-nums">{row?.currentPct}%</span>
      </div>
      <div className="flex items-center justify-between gap-6">
        <span className="flex items-center gap-1.5 text-red-700 dark:text-red-300">
          <span className="h-2 w-2 rounded-full bg-red-500" />
          New version
        </span>
        <span className="font-semibold text-zinc-900 dark:text-slate-100 tabular-nums">{row?.newPct}%</span>
      </div>
    </div>
  );
}

export function RolloutTelemetryChart({ timeseries }: { timeseries: TimeseriesPoint[] }) {
  const [windowMode, setWindowMode] = useState<"all" | "recent">("all");

  const mapped: ChartDatum[] = timeseries.map((pt) => ({
    time: new Date(pt.timestamp).toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
    }),
    currentPct: Math.round(pt.controlRate * 1000) / 10,
    newPct: Math.round(pt.treatmentRate * 1000) / 10,
    step: pt.step,
    event: pt.event,
  }));

  const chartData = windowMode === "recent" && mapped.length > 20 ? mapped.slice(-20) : mapped;

  const stepMarkers: Array<{ time: string; label: string; color: string }> = [];
  let prevStep = -1;
  for (const pt of chartData) {
    if (pt.step !== prevStep && pt.step > 0) {
      stepMarkers.push({ time: pt.time, label: `Step ${pt.step}`, color: "#10b981" });
      prevStep = pt.step;
    }
    if (pt.event === "KILL_PROPOSED" || pt.event === "KILL_TRIGGERED") {
      stepMarkers.push({ time: pt.time, label: "Stopped", color: "#ef4444" });
    } else if (
      pt.event === "PAUSE_NOT_YOUR_FAULT" ||
      pt.event === "PAUSE_SRM_ALARM" ||
      pt.event === "PAUSE_CHECKOUT_DROP"
    ) {
      stepMarkers.push({ time: pt.time, label: "Paused", color: "#f59e0b" });
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-4">
          <CardTitle>Error rate: Current version vs New version</CardTitle>
          <div className="flex items-center gap-4 text-xs text-zinc-600 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" />
              Current version
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-red-500" />
              New version
            </span>
          </div>
        </div>
        <div className="inline-flex rounded-lg border border-zinc-200 dark:border-slate-800 bg-zinc-100 dark:bg-slate-900 p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setWindowMode("all")}
            className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
              windowMode === "all"
                ? "bg-white dark:bg-slate-800 text-zinc-950 dark:text-white shadow-sm"
                : "text-zinc-600 dark:text-slate-400 hover:text-zinc-950 dark:hover:text-white"
            }`}
          >
            All ({mapped.length})
          </button>
          <button
            type="button"
            onClick={() => setWindowMode("recent")}
            className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
              windowMode === "recent"
                ? "bg-white dark:bg-slate-800 text-zinc-950 dark:text-white shadow-sm"
                : "text-zinc-600 dark:text-slate-400 hover:text-zinc-950 dark:hover:text-white"
            }`}
          >
            Last 20
          </button>
        </div>
      </CardHeader>
      <CardContent>
        {chartData.length === 0 ? (
          <div className="h-60 flex items-center justify-center rounded-xl border border-dashed border-zinc-200 dark:border-slate-800 text-sm text-zinc-500 dark:text-slate-400">
            Waiting for live error data from your app...
          </div>
        ) : (
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chartData} margin={{ top: 18, right: 36, left: -12, bottom: 4 }}>
                <defs>
                  <linearGradient id="nwNewErrGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#ef4444" stopOpacity={0.22} />
                    <stop offset="95%" stopColor="#ef4444" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.2)" />
                <XAxis
                  dataKey="time"
                  tick={{ fill: "#71717a", fontSize: 11 }}
                  axisLine={{ stroke: "rgba(148,163,184,0.3)" }}
                  tickLine={false}
                />
                <YAxis
                  tickFormatter={(v) => `${v}%`}
                  tick={{ fill: "#71717a", fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                  domain={[0, "auto"]}
                />
                <Tooltip content={<CustomTooltip />} />
                {stepMarkers.map((m, idx) => (
                  <ReferenceLine
                    key={`${m.time}-${m.label}-${idx}`}
                    x={m.time}
                    stroke={m.color}
                    strokeDasharray="4 4"
                    label={{
                      value: m.label,
                      position: "top",
                      fill: m.color,
                      fontSize: 11,
                      fontWeight: 600,
                    }}
                  />
                ))}
                <Line
                  type="monotone"
                  dataKey="currentPct"
                  name="Current version"
                  stroke="#10b981"
                  strokeWidth={2}
                  dot={false}
                />
                <Area
                  type="monotone"
                  dataKey="newPct"
                  name="New version"
                  stroke="#ef4444"
                  strokeWidth={2.5}
                  fill="url(#nwNewErrGrad)"
                  dot={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
