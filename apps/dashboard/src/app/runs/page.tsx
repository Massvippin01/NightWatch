"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { Bot, CheckCircle2, ChevronRight, Clock, Terminal } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, SkeletonCard } from "@/components/ui/primitives";

interface JumpmasterRunView {
  id: string;
  flag: string;
  kind: string;
  plan: {
    summary: string;
    steps: string[];
    budgetNeeded?: string;
    flagsmithCliCommands: string[];
    createdAt: string;
  };
  executionSteps: Array<{
    step: string;
    command?: string;
    decision: string;
    result: string;
    durationMs: number;
  }>;
  aiUsage: {
    calls: number;
    tokensEstimate: number;
    provider: string | null;
    model: string | null;
    estimatedCostUsd: 0;
  };
  totalDurationMs: number;
  status: string;
  createdAt: string;
}

export default function JumpmasterRunsPage() {
  const [runs, setRuns] = useState<JumpmasterRunView[] | null>(null);
  const [aiUsageSummary, setAiUsageSummary] = useState<{
    totalCalls: number;
    totalTokensEstimate: number;
    estimatedCostUsd: number;
  } | null>(null);
  const [selectedStepByRun, setSelectedStepByRun] = useState<Record<string, number>>({});

  useEffect(() => {
    fetch("/api/parachute/agent/runs", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { runs: [] }))
      .then((d) => {
        setRuns(Array.isArray(d.runs) ? d.runs : []);
        setAiUsageSummary(d.aiUsageSummary ?? null);
      })
      .catch(() => setRuns([]));
  }, []);

  if (runs === null) {
    return (
      <div className="space-y-4">
        <SkeletonCard lines={3} />
        <SkeletonCard lines={3} />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-zinc-950 dark:text-white flex items-center gap-2.5">
            <Bot className="h-6 w-6 text-sky-700 dark:text-sky-400" />
            Jumpmaster Runs
          </h1>
          <p className="text-sm text-zinc-600 dark:text-slate-400">
            Plan-before-act transcripts, exact Flagsmith CLI commands, durations, and step-through audit replay.
          </p>
        </div>

        {aiUsageSummary && (
          <div
            data-testid="runs-ai-usage-pill"
            className="rounded-xl border border-zinc-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-mono"
          >
            AI usage: {aiUsageSummary.totalCalls} call(s) · {aiUsageSummary.totalTokensEstimate} est. tokens · $
            {aiUsageSummary.estimatedCostUsd.toFixed(2)} (free tier)
          </div>
        )}
      </div>

      {runs.length === 0 ? (
        <Card>
          <CardContent className="p-8 text-center text-xs text-zinc-600 dark:text-slate-400">
            No Jumpmaster runs recorded yet. Trigger an intake plan or watch inspection first.
          </CardContent>
        </Card>
      ) : (
        <div data-testid="jumpmaster-runs-list" className="space-y-4">
          {runs.map((run) => {
            const activeStepIdx = Math.min(
              selectedStepByRun[run.id] ?? 0,
              Math.max(0, run.executionSteps.length - 1)
            );
            const activeStep = run.executionSteps[activeStepIdx];
            return (
              <Card key={run.id}>
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-3 w-full">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="px-2 py-0.5 rounded-md bg-sky-100 text-sky-800 dark:bg-sky-500/20 dark:text-sky-300 text-[11px] font-bold uppercase">
                        {run.kind}
                      </span>
                      <Link
                        href={`/releases/${encodeURIComponent(run.flag)}`}
                        className="font-mono text-sm font-bold text-zinc-950 dark:text-white hover:underline"
                      >
                        {run.flag}
                      </Link>
                      <span className="text-xs px-2 py-0.5 rounded-full bg-zinc-100 dark:bg-slate-800">
                        {run.status}
                      </span>
                    </div>
                    <div className="flex items-center gap-3 text-[11px] font-mono text-zinc-600 dark:text-slate-400">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3.5 w-3.5" />
                        {run.totalDurationMs} ms
                      </span>
                      <span>
                        AI: {run.aiUsage.calls} calls · {run.aiUsage.tokensEstimate} tok · $0.00
                      </span>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="p-5 space-y-4 text-xs">
                  {/* Plan Before Act */}
                  <div className="rounded-xl border border-sky-200 dark:border-sky-500/30 bg-sky-50/60 dark:bg-sky-500/10 p-3.5 space-y-2">
                    <div className="font-semibold text-sky-950 dark:text-sky-200">
                      Plan Before Act: {run.plan.summary}
                    </div>
                    <ul className="space-y-1 text-zinc-700 dark:text-slate-300">
                      {run.plan.steps.map((s, idx) => (
                        <li key={idx}>{s}</li>
                      ))}
                    </ul>
                    {run.plan.budgetNeeded && (
                      <div className="text-[11px] text-amber-800 dark:text-amber-300">
                        Authority / Budget: {run.plan.budgetNeeded}
                      </div>
                    )}
                    {run.plan.flagsmithCliCommands.length > 0 && (
                      <div className="rounded-lg bg-zinc-900 text-zinc-100 p-2 font-mono text-[11px] space-y-0.5 overflow-x-auto">
                        {run.plan.flagsmithCliCommands.map((cmd, idx) => (
                          <div key={idx} className="flex items-center gap-1.5">
                            <Terminal className="h-3 w-3 text-emerald-400 shrink-0" />
                            <span>{cmd}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Step-Through Execution Controls */}
                  {run.executionSteps.length > 0 && (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-semibold text-zinc-800 dark:text-slate-200">
                          Step-Through Replay ({activeStepIdx + 1}/{run.executionSteps.length})
                        </div>
                        <div className="flex items-center gap-1.5">
                          {run.executionSteps.map((_, i) => (
                            <button
                              key={i}
                              type="button"
                              onClick={() => setSelectedStepByRun((p) => ({ ...p, [run.id]: i }))}
                              className={`px-2 py-1 rounded-md font-mono text-[11px] ${
                                i === activeStepIdx
                                  ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900"
                                  : "bg-zinc-100 text-zinc-700 dark:bg-slate-800 dark:text-slate-300"
                              }`}
                            >
                              Step {i + 1}
                            </button>
                          ))}
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedStepByRun((p) => ({
                                ...p,
                                [run.id]: (activeStepIdx + 1) % run.executionSteps.length,
                              }))
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-zinc-300 dark:border-slate-700 text-[11px] font-semibold"
                          >
                            Next <ChevronRight className="h-3 w-3" />
                          </button>
                        </div>
                      </div>

                      {activeStep && (
                        <div className="rounded-xl border border-zinc-200 dark:border-slate-800 p-3 space-y-1 bg-white dark:bg-slate-950/60">
                          <div className="flex items-center justify-between font-semibold">
                            <span className="inline-flex items-center gap-1.5">
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                              {activeStep.step}
                            </span>
                            <span className="font-mono text-zinc-600 dark:text-slate-400">{activeStep.durationMs} ms</span>
                          </div>
                          <div>
                            <span className="font-semibold">Decision:</span> {activeStep.decision}
                          </div>
                          <div className="text-zinc-600 dark:text-slate-400">
                            <span className="font-semibold">Result:</span> {activeStep.result}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
