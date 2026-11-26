"use client";

import React, { useState } from "react";
import { Sparkles, ShieldCheck, Copy, Check } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/primitives";

export function SuspectForensicsCard({ summary }: { summary?: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    if (!summary) return;
    try {
      await navigator.clipboard.writeText(summary);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API unavailable in non-HTTPS context
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-amber-400" />
          <span>Suspect Forensics (AI, may be wrong)</span>
        </CardTitle>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1 text-[11px] font-mono px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/25">
            <ShieldCheck className="h-3 w-3" />
            PII Redacted
          </span>
          {summary && (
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
        {summary ? (
          <div className="rounded-lg border border-slate-800 bg-slate-950/90 p-4 overflow-x-auto">
            <pre className="whitespace-pre-wrap text-xs sm:text-sm text-slate-200 font-mono leading-relaxed">
              {summary}
            </pre>
          </div>
        ) : (
          <div className="text-sm text-slate-400 bg-slate-950/70 border border-dashed border-slate-800 rounded-lg p-5 space-y-2">
            <p className="text-slate-200 font-medium">Post-kill root-cause synthesis stands ready.</p>
            <p className="text-xs leading-relaxed text-slate-400">
              Triggered once automatically after a kill when <code className="text-slate-200">AI_COMMAND</code> or{" "}
              <code className="text-slate-200">AI_BASE_URL</code> + <code className="text-slate-200">AI_API_KEY</code>{" "}
              is configured. Inspects error stacks and flag call sites locally with credentials stripped.
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
