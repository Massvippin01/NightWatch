"use client";

import React from "react";
import { AlertCircle, Users, FileCode2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/primitives";
import { formatCauseOneLiner, PlainEvidenceData } from "@/lib/plain";

export function EvidenceCard({ evidence }: { evidence?: PlainEvidenceData }) {
  if (!evidence) {
    return null;
  }

  const headline =
    evidence.detectorHeadline ||
    formatCauseOneLiner(evidence) ||
    `New version hit ${evidence.newErrorRatePct}% errors vs ${evidence.oldErrorRatePct}% on current version`;

  return (
    <Card className="border-red-200 dark:border-red-500/30">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-red-700 dark:text-red-300">
          <AlertCircle className="h-4 w-4" />
          {evidence.detectorName ? `What went wrong · ${evidence.detectorName}` : "What went wrong"}
        </CardTitle>
        <span className="text-xs text-zinc-600 dark:text-slate-400">
          From Flagsmith data · no AI calls
        </span>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-base sm:text-lg font-semibold text-zinc-950 dark:text-white leading-snug">
          {headline}
        </p>

        {evidence.latencySummaryLine && (
          <div className="rounded-xl border border-amber-200 dark:border-amber-500/30 bg-amber-50/60 dark:bg-amber-500/10 px-4 py-2.5 text-xs sm:text-sm text-amber-900 dark:text-amber-200">
            <strong>Latency:</strong> {evidence.latencySummaryLine}
          </div>
        )}

        {evidence.topCodeLocation && (
          <div className="rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-950/70 p-4 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs text-zinc-600 dark:text-slate-400">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <FileCode2 className="h-3.5 w-3.5" />
                Location
              </span>
              <code>{evidence.topCodeLocation.location}</code>
            </div>
            {evidence.topCodeLocation.sourceLine && (
              <pre className="text-xs sm:text-sm text-red-700 dark:text-red-300 bg-white dark:bg-slate-900 border border-zinc-200 dark:border-slate-800 rounded-lg px-3 py-2 overflow-x-auto">
                <code>{evidence.topCodeLocation.sourceLine}</code>
              </pre>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-zinc-600 dark:text-slate-300 pt-1">
          <span className="inline-flex items-center gap-1.5">
            <Users className="h-4 w-4 text-zinc-600 dark:text-slate-400" />
            {evidence.cohortSummary}
          </span>
          <span className="tabular-nums">
            New version: <strong className="text-red-600 dark:text-red-400">{evidence.newErrorRatePct}%</strong>{" "}
            errors · Current version: <strong className="text-emerald-600 dark:text-emerald-400">{evidence.oldErrorRatePct}%</strong>
          </span>
        </div>
      </CardContent>
    </Card>
  );
}
