"use client";

import React from "react";
import { useState } from "react";
import { Download, FlaskConical } from "lucide-react";
import { SkyButton, SkyCard, SkyCodeBlock, SkyEmptyState, SkyStat, SkyStatusPill, SkyTable } from "@/components/ui/sky";

interface ProofCaseResult {
  caseId: string;
  kind: string;
  passed: boolean;
  reason?: string;
  durationMs: number;
}
export interface ProofView {
  id: string;
  totalReal: number;
  realPassed: number;
  totalSynthetic: number;
  syntheticMismatches: number;
  passed: boolean;
  summaryText: string;
  runnerDurationMs: number;
  createdAt: string;
  commitSha?: string;
  caseResults?: ProofCaseResult[];
}

const KIND_LABEL: Record<string, string> = {
  regression_recovered: "Real failure",
  shadow_mismatch: "Shadow mismatch",
  both_failed: "Both failed",
};

export function ReleaseProofTab({
  flag,
  latestProof,
  proofHistory,
  cases,
}: {
  flag: string;
  latestProof: ProofView | null | undefined;
  proofHistory: ProofView[];
  cases: any[];
}) {
  const [exportErr, setExportErr] = useState<string | null>(null);
  const downloadTest = async (format: "vitest" | "pytest") => {
    setExportErr(null);
    try {
      const r = await fetch(`/api/parachute/releases/${encodeURIComponent(flag)}/export-test?format=${format}`, { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "Export failed");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([j.content], { type: "text/plain" }));
      a.download = j.filename;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e: any) {
      setExportErr(e?.message || "Export failed");
    }
  };
  const download = () => {
    const blob = new Blob([JSON.stringify({ flag, exportedAt: new Date().toISOString(), cases }, null, 2)], {
      type: "application/json",
    });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${flag}.proof-cases.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="space-y-6" data-testid="proof-tab">
      <SkyCard className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Rehearsal proof</h2>
            <p className="text-xs text-[var(--sky-muted)]">
              Real failures and shadow mismatches become regression tests; the new code must pass all of them before anyone is exposed.
            </p>
          </div>
          {latestProof ? (
            <SkyStatusPill label={latestProof.passed ? "Proof passed" : "Proof failed"} tone={latestProof.passed ? "green" : "red"} />
          ) : (
            <SkyStatusPill label="Not run yet" tone="neutral" />
          )}
        </div>
        {latestProof ? (
          <>
            <p className="font-mono text-xs break-words" data-testid="proof-summary">{latestProof.summaryText}</p>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <SkyStat label="Real cases passed" value={`${latestProof.realPassed}/${latestProof.totalReal}`} tone={latestProof.realPassed === latestProof.totalReal ? "green" : "red"} />
              <SkyStat label="Synthetic cases" value={latestProof.totalSynthetic} />
              <SkyStat label="Mismatches" value={latestProof.syntheticMismatches} tone={latestProof.syntheticMismatches ? "amber" : "green"} />
              <SkyStat label="Run time" value={`${(latestProof.runnerDurationMs / 1000).toFixed(1)}s`} hint={new Date(latestProof.createdAt).toLocaleString()} />
            </div>
          </>
        ) : (
          <SkyEmptyState
            icon={<FlaskConical className="h-5 w-5" />}
            title="No proof yet"
            description="Replay the captured cases and synthesize inputs from your types. Run these once, or let the GitHub Action run them on every pull request."
          />
        )}
        <div className="grid gap-3 lg:grid-cols-2">
          <SkyCodeBlock label="replay real cases" code={`parachute replay ${flag}`} />
          <SkyCodeBlock label="synthesize inputs" code={`parachute synth ${flag}`} />
        </div>
      </SkyCard>

      {latestProof?.caseResults && latestProof.caseResults.length > 0 && (
        <SkyCard className="p-5 space-y-3">
          <h3 className="text-sm font-semibold">Replay and synthetic results</h3>
          <SkyTable
            headers={["Case", "Kind", "Result", "Time"]}
            rows={latestProof.caseResults.map((r) => [
              <span key="c" className="font-mono">{r.caseId.slice(0, 12)}</span>,
              KIND_LABEL[r.kind] ?? r.kind.replace(/_/g, " "),
              <span key="r">
                <SkyStatusPill label={r.passed ? "Passed" : "Mismatch"} tone={r.passed ? "green" : "amber"} />
                {r.reason && <span className="ml-2 text-[var(--sky-muted)]">{r.reason}</span>}
              </span>,
              `${r.durationMs} ms`,
            ])}
          />
        </SkyCard>
      )}

      <SkyCard className="p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold">Captured cases ({cases.length})</h3>
            <p className="text-xs text-[var(--sky-muted)]">Opt-in, redacted and encrypted at rest; they expire automatically.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <SkyButton variant="primary" onClick={() => downloadTest("vitest")} disabled={cases.length === 0} data-testid="proof-download-test">
              <Download className="h-3.5 w-3.5" />
              Download test (vitest)
            </SkyButton>
            <SkyButton variant="secondary" onClick={() => downloadTest("pytest")} disabled={cases.length === 0} data-testid="proof-download-pytest">
              pytest
            </SkyButton>
            <SkyButton variant="secondary" onClick={download} disabled={cases.length === 0} data-testid="proof-download-cases">
              Cases as JSON
            </SkyButton>
          </div>
        </div>
        {exportErr && <p role="alert" className="text-xs text-red-700 dark:text-red-300">{exportErr}</p>}
        {cases.length === 0 ? (
          <SkyEmptyState title="No captured cases yet" description="The first real failure or shadow mismatch will appear here and become a regression test." />
        ) : (
          <SkyTable
            headers={["When", "Kind", "Traits", "Expires"]}
            rows={cases.slice(0, 25).map((c) => [
              new Date(c.timestamp).toLocaleTimeString(),
              KIND_LABEL[c.kind] ?? String(c.kind).replace(/_/g, " "),
              <span key="t" className="text-[var(--sky-muted)]">
                {Object.entries(c.traits ?? {}).map(([k, v]) => `${k}=${v}`).join(", ") || "none"}
              </span>,
              new Date(c.expiresAt).toLocaleDateString(),
            ])}
          />
        )}
        <SkyCodeBlock label="export as a regression test" code={`parachute replay export ${flag} --format vitest`} />
      </SkyCard>

      {proofHistory.length > 1 && (
        <SkyCard className="p-5 space-y-3">
          <h3 className="text-sm font-semibold">Earlier proof runs</h3>
          <SkyTable
            headers={["When", "Summary", "Result"]}
            rows={proofHistory.slice(1).map((p) => [
              new Date(p.createdAt).toLocaleString(),
              <span key="s" className="font-mono">{p.summaryText}</span>,
              <SkyStatusPill key="r" label={p.passed ? "Passed" : "Failed"} tone={p.passed ? "green" : "red"} />,
            ])}
          />
        </SkyCard>
      )}
    </div>
  );
}
