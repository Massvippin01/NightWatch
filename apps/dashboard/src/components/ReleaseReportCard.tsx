"use client";

import React, { useState } from "react";
import { FileText, Copy, Check } from "lucide-react";

export function ReleaseReportCard({
  rolloutId,
  report,
  reportPath,
}: {
  rolloutId?: string;
  report?: string;
  reportPath?: string;
}) {
  const [copied, setCopied] = useState(false);

  if (!report) {
    return null;
  }

  const displayPath = reportPath ? reportPath.replace(/^.*reports[\\/]/, "reports/") : undefined;
  const reportHref = rolloutId ? `/api/rollouts/${encodeURIComponent(rolloutId)}/report` : undefined;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(report);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {}
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-white">
          <FileText className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          <span>Full release report</span>
        </div>
        <div className="flex items-center gap-2">
          {displayPath && reportHref && (
            <a
              href={reportHref}
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 dark:bg-emerald-500/10 dark:hover:bg-emerald-500/20 dark:text-emerald-300 dark:border-emerald-500/30 transition-colors"
            >
              <code>{displayPath}</code>
            </a>
          )}
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-lg border border-zinc-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-zinc-50 dark:hover:bg-slate-800 text-zinc-700 dark:text-slate-200 transition-colors"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
            {copied ? "Copied" : "Copy markdown"}
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-950/80 p-4 overflow-x-auto">
        <pre className="whitespace-pre-wrap text-xs text-zinc-800 dark:text-slate-200 leading-relaxed">
          {report}
        </pre>
      </div>
    </div>
  );
}
