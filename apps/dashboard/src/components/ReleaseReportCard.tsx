"use client";

import React, { useState } from "react";
import { FileText, Copy, Check } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/primitives";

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
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FileText className="h-4 w-4 text-emerald-400" />
          <span>Release Report</span>
        </CardTitle>
        <div className="flex items-center gap-2">
          {displayPath && reportHref ? (
            <a
              href={reportHref}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[11px] font-mono px-2 py-0.5 rounded bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 border border-emerald-500/25 underline-offset-2 hover:underline transition-colors"
            >
              {displayPath}
            </a>
          ) : (
            displayPath && (
              <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/25">
                {displayPath}
              </span>
            )
          )}
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      </CardHeader>
      <CardContent>
        <div className="rounded-lg border border-slate-800 bg-slate-950/90 p-4 overflow-x-auto">
          <pre className="whitespace-pre-wrap text-xs sm:text-sm text-slate-200 font-mono leading-relaxed">
            {report}
          </pre>
        </div>
      </CardContent>
    </Card>
  );
}
