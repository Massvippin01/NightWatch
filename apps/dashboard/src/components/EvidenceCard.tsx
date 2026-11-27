"use client";

import React, { useState } from "react";
import { Search, Copy, Check, FileCode2, Users, Activity, Clock } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/primitives";

export interface EvidenceReportData {
  generatedAt: string;
  totalErrors: number;
  topErrors: Array<{ message: string; count: number; sharePct: number }>;
  topCodeLocation: {
    location: string;
    count: number;
    sharePct: number;
    sourceLine?: string;
  } | null;
  cohorts: Array<{ cohort: string; count: number; sharePct: number }>;
  cohortSummary: string;
  oldErrorRatePct: number;
  oldErrors: number;
  oldExposed: number;
  newErrorRatePct: number;
  newErrors: number;
  newExposed: number;
  lastStepNumber: number;
  lastStepPercentage: number;
  firstErrorAt: string | null;
  errorOnsetSummary: string;
  markdown: string;
}

export function EvidenceCard({ evidence }: { evidence?: EvidenceReportData }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    if (!evidence?.markdown) return;
    try {
      await navigator.clipboard.writeText(evidence.markdown);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API unavailable
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Search className="h-4 w-4 text-sky-400" />
          <span>🔎 Evidence</span>
        </CardTitle>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1 text-[11px] font-mono px-2 py-0.5 rounded bg-sky-500/10 text-sky-300 border border-sky-500/25">
            SQL + Stack Grouping · Zero LLM
          </span>
          {evidence?.markdown && (
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors"
            >
              {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
              {copied ? "Copied" : "Copy"}
            </button>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {evidence ? (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="rounded-lg border border-slate-800 bg-slate-950/80 p-3">
                <div className="flex items-center gap-1.5 text-xs text-slate-400 mb-1">
                  <Activity className="h-3.5 w-3.5 text-rose-400" />
                  Error Rate (Old vs New)
                </div>
                <div className="text-xs sm:text-sm font-mono text-slate-100 tabular-nums">
                  Old: <span className="text-emerald-300">{evidence.oldErrorRatePct}%</span> ({evidence.oldErrors}/{evidence.oldExposed}) · New:{" "}
                  <span className="text-rose-300 font-semibold">{evidence.newErrorRatePct}%</span> ({evidence.newErrors}/{evidence.newExposed})
                </div>
              </div>

              <div className="rounded-lg border border-slate-800 bg-slate-950/80 p-3">
                <div className="flex items-center gap-1.5 text-xs text-slate-400 mb-1">
                  <Clock className="h-3.5 w-3.5 text-amber-400" />
                  Onset Relative to Ramp Step
                </div>
                <div className="text-xs sm:text-sm font-mono text-slate-100">
                  {evidence.errorOnsetSummary}
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-slate-950/80 p-3 space-y-1.5">
              <div className="flex items-center gap-1.5 text-xs text-slate-400">
                <FileCode2 className="h-3.5 w-3.5 text-sky-400" />
                Most Common Code Location
              </div>
              {evidence.topCodeLocation ? (
                <div>
                  <div className="font-mono text-xs sm:text-sm text-sky-300">
                    {evidence.topCodeLocation.location}{" "}
                    <span className="text-slate-400">
                      ({evidence.topCodeLocation.count}/{evidence.totalErrors}, {evidence.topCodeLocation.sharePct}%)
                    </span>
                  </div>
                  {evidence.topCodeLocation.sourceLine && (
                    <pre className="mt-1.5 text-xs font-mono text-rose-200 bg-rose-950/30 border border-rose-500/20 rounded px-2.5 py-1.5 overflow-x-auto">
                      {evidence.topCodeLocation.sourceLine}
                    </pre>
                  )}
                </div>
              ) : (
                <div className="text-xs text-slate-500">No stack trace location captured.</div>
              )}
            </div>

            <div className="rounded-lg border border-slate-800 bg-slate-950/80 p-3">
              <div className="flex items-center gap-1.5 text-xs text-slate-400 mb-1">
                <Users className="h-3.5 w-3.5 text-amber-300" />
                Cohort Breakdown (Event Traits)
              </div>
              <div className="text-xs sm:text-sm font-mono text-amber-200">{evidence.cohortSummary}</div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-slate-950/80 p-3 space-y-2">
              <div className="text-xs text-slate-400">Top Error Messages in New Version</div>
              {evidence.topErrors.length > 0 ? (
                <div className="space-y-1.5">
                  {evidence.topErrors.map((err, idx) => (
                    <div key={`${idx}-${err.message}`} className="flex items-center justify-between gap-3 text-xs">
                      <span className="font-mono text-slate-200 truncate">
                        {idx + 1}. {err.message}
                      </span>
                      <span className="font-mono text-rose-300 shrink-0 tabular-nums">
                        {err.count} ({err.sharePct}%)
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-xs text-slate-500">No treatment error messages recorded.</div>
              )}
            </div>
          </div>
        ) : (
          <div className="text-sm text-slate-400 bg-slate-950/70 border border-dashed border-slate-800 rounded-lg p-5 space-y-2">
            <p className="text-slate-200 font-medium">Deterministic post-kill evidence stands ready.</p>
            <p className="text-xs leading-relaxed text-slate-400">
              Automatically computed via read-only Postgres SQL and stack-trace grouping once if a rollout is killed:
              top 3 error messages, code location (<code className="text-slate-200">file:line</code>), trait cohorts,
              old-vs-new error rate, and onset timing.
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
