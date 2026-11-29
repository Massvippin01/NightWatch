"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { Bot, CheckCircle2, ChevronRight, Clock, Terminal } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, SkeletonCard } from "@/components/ui/primitives";
import { SkyEmptyState } from "@/components/ui/sky";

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
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-2">
          <h1 className="sky-title text-[28px] sm:text-[34px] text-zinc-950">
            Jumpmaster runs
          </h1>
          <p className="text-sm text-zinc-600">
            Plan-before-act transcripts, exact Flagsmith CLI commands, durations, and step-through audit replay.
          </p>
        </div>

        {aiUsageSummary && (
          <div
            data-testid="runs-ai-usage-pill"
            className="rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-xs font-mono"
          >
            AI usage: {aiUsageSummary.totalCalls} call(s) · {aiUsageSummary.totalTokensEstimate} est. tokens · $
            {aiUsageSummary.estimatedCostUsd.toFixed(2)} (free tier)
          </div>
        )}
      </div>

      {runs.length === 0 ? (
        <SkyEmptyState
          icon={<Bot className="h-5 w-5" />}
          title="No Jumpmaster runs yet"
          description="No Jumpmaster runs recorded yet. Trigger an intake plan or watch inspection first."
          action={
            <Link
              href="/setup"
              className="sky-press inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-sky-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-offset-2"
            >
              Connect a flag to start <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          }
        />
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
                      <span className="px-2 py-0.5 rounded-md bg-sky-100 text-sky-800 text-[11px] font-bold uppercase">
                        {run.kind}
                      </span>
                      <Link
                        href={`/releases/${encodeURIComponent(run.flag)}`}
                        className="font-mono text-sm font-bold text-zinc-950 hover:underline"
                      >
                        {run.flag}
                      </Link>
                      <span className="text-xs px-2 py-0.5 rounded-full bg-zinc-100">
                        {run.status}
                      </span>
                    </div>
                    <div className="flex items-center gap-3 text-[11px] font-mono text-zinc-600">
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
                  <div className="rounded-xl border border-sky-200 bg-sky-50/60 p-3.5 space-y-2">
                    <div className="font-semibold text-sky-950">
                      Plan Before Act: {run.plan.summary}
                    </div>
                    <ul className="space-y-1 text-zinc-700">
                      {run.plan.steps.map((s, idx) => (
                        <li key={idx}>{s}</li>
                      ))}
                    </ul>
                    {run.plan.budgetNeeded && (
                      <div className="text-[11px] text-amber-800">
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
                        <div className="font-semibold text-zinc-800">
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
                                  ? "bg-zinc-900 text-white "
                                  : "bg-zinc-100 text-zinc-700 "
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
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-zinc-300 text-[11px] font-semibold"
                          >
                            Next <ChevronRight className="h-3 w-3" />
                          </button>
                        </div>
                      </div>

                      {activeStep && (
                        <div className="rounded-xl border border-zinc-200 p-3 space-y-1 bg-white">
                          <div className="flex items-center justify-between font-semibold">
                            <span className="inline-flex items-center gap-1.5">
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                              {activeStep.step}
                            </span>
                            <span className="font-mono text-zinc-600">{activeStep.durationMs} ms</span>
                          </div>
                          <div>
                            <span className="font-semibold">Decision:</span> {activeStep.decision}
                          </div>
                          <div className="text-zinc-600">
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
