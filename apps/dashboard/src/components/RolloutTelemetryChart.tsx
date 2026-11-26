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
  oldPct: number;
  newPct: number;
  step: number;
  event?: string;
}

function CustomTooltip({ active, payload, label }: any) {
  if (!active || !payload || !payload.length) return null;
  const row: ChartDatum = payload[0]?.payload;
  const delta = row ? Math.round((row.newPct - row.oldPct) * 10) / 10 : 0;

  return (
    <div className="rounded-lg border border-slate-700 bg-[#0b101b]/95 px-3.5 py-2.5 shadow-xl text-xs space-y-1.5 backdrop-blur">
      <div className="flex items-center justify-between gap-4 border-b border-slate-800 pb-1">
        <span className="font-mono font-semibold text-slate-200">{label}</span>
        <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[10px]">
          Step {row?.step ?? 0}
        </span>
      </div>
      <div className="flex items-center justify-between gap-6">
        <span className="flex items-center gap-1.5 text-sky-300">
          <span className="h-2 w-2 rounded-full bg-sky-400" />
          Old (Control)
        </span>
        <span className="font-mono font-bold text-slate-100">{row?.oldPct}%</span>
      </div>
      <div className="flex items-center justify-between gap-6">
        <span className="flex items-center gap-1.5 text-rose-300">
          <span className="h-2 w-2 rounded-full bg-rose-500" />
          New (Treatment)
        </span>
        <span className="font-mono font-bold text-slate-100">{row?.newPct}%</span>
      </div>
      <div className="flex items-center justify-between gap-6 pt-1 border-t border-slate-800/80 text-slate-400">
        <span>Spread</span>
        <span className={`font-mono font-semibold ${delta > 0 ? "text-rose-300" : "text-emerald-300"}`}>
          {delta > 0 ? `+${delta}%` : `${delta}%`}
        </span>
      </div>
      {row?.event && (
        <div className="pt-1 text-[11px] font-mono text-amber-300">{row.event}</div>
      )}
    </div>
  );
}

export function RolloutTelemetryChart({ timeseries }: { timeseries: TimeseriesPoint[] }) {
  const [windowMode, setWindowMode] = useState<"all" | "recent">("all");

  const mapped: ChartDatum[] = timeseries.map((pt) => ({
    time: new Date(pt.timestamp).toLocaleTimeString("en-US", { hour12: false }),
    oldPct: Math.round(pt.controlRate * 1000) / 10,
    newPct: Math.round(pt.treatmentRate * 1000) / 10,
    step: pt.step,
    event: pt.event,
  }));

  const chartData = windowMode === "recent" && mapped.length > 20 ? mapped.slice(-20) : mapped;

  const stepMarkers: Array<{ time: string; label: string; color: string }> = [];
  let prevStep = -1;
  for (const pt of chartData) {
    if (pt.step !== prevStep && pt.step > 0) {
      stepMarkers.push({ time: pt.time, label: `Step ${pt.step}`, color: "#38bdf8" });
      prevStep = pt.step;
    }
    if (pt.event === "KILL_PROPOSED" || pt.event === "KILL_TRIGGERED") {
      stepMarkers.push({ time: pt.time, label: "KILL", color: "#f43f5e" });
    } else if (pt.event === "PAUSE_NOT_YOUR_FAULT") {
      stepMarkers.push({ time: pt.time, label: "OUTAGE PAUSE", color: "#38bdf8" });
    } else if (pt.event === "PAUSE_SRM_ALARM" || pt.event === "PAUSE_CHECKOUT_DROP") {
      stepMarkers.push({ time: pt.time, label: "PAUSED", color: "#f59e0b" });
    }
  }

  return (
    <Card className="lg:col-span-2">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-3">
          <CardTitle>Error Rate Signal: Old (Control) vs New (Treatment)</CardTitle>
          <div className="flex items-center gap-3 text-xs text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-sky-400" />
              Control
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-rose-500" />
              Treatment
            </span>
          </div>
        </div>
        <div className="inline-flex rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setWindowMode("all")}
            className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
              windowMode === "all" ? "bg-slate-800 text-white" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            All ({mapped.length})
          </button>
          <button
            type="button"
            onClick={() => setWindowMode("recent")}
            className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
              windowMode === "recent" ? "bg-slate-800 text-white" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Last 20
          </button>
        </div>
      </CardHeader>
      <CardContent>
        {chartData.length === 0 ? (
          <div className="h-80 flex flex-col items-center justify-center text-center border border-dashed border-slate-800 rounded-lg bg-slate-950/50">
            <p className="text-sm font-medium text-slate-300">Waiting for telemetry samples</p>
            <p className="text-xs text-slate-500 mt-1">
              The 30s SQL brake plots error rates automatically once checkout exposures arrive.
            </p>
          </div>
        ) : (
          <div className="h-80 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chartData} margin={{ top: 18, right: 20, left: 0, bottom: 8 }}>
                <defs>
                  <linearGradient id="treatmentSpikeGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#f43f5e" stopOpacity={0.32} />
                    <stop offset="95%" stopColor="#f43f5e" stopOpacity={0.0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" vertical={false} />
                <XAxis dataKey="time" stroke="#64748b" tick={{ fontSize: 11, fill: "#94a3b8" }} />
                <YAxis
                  stroke="#64748b"
                  tick={{ fontSize: 11, fill: "#94a3b8" }}
                  tickFormatter={(v) => `${v}%`}
                  width={44}
                />
                <Tooltip content={<CustomTooltip />} />
                {stepMarkers.map((m, idx) => (
                  <ReferenceLine
                    key={`${m.time}-${m.label}-${idx}`}
                    x={m.time}
                    stroke={m.color}
                    strokeDasharray="4 4"
                    strokeWidth={1.75}
                    label={{
                      value: m.label,
                      fill: m.color,
                      position: "top",
                      fontSize: 11,
                      fontWeight: 700,
                    }}
                  />
                ))}
                <Area
                  type="monotone"
                  dataKey="newPct"
                  stroke="#f43f5e"
                  strokeWidth={2.75}
                  fill="url(#treatmentSpikeGrad)"
                  dot={{ r: 2.5, fill: "#f43f5e", strokeWidth: 0 }}
                  activeDot={{ r: 5 }}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey="oldPct"
                  stroke="#38bdf8"
                  strokeWidth={2.5}
                  dot={false}
                  activeDot={{ r: 4, fill: "#38bdf8" }}
                  isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
