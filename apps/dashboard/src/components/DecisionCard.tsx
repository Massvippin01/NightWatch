"use client";

import React from "react";
import Link from "next/link";
import { CheckCircle2, Fingerprint, XCircle } from "lucide-react";
import { SkyBudgetBar, SkyButton, SkyCard } from "@/components/ui/sky";
import { formatFeatureTitle } from "@/lib/plain";

export interface DecisionProposal {
  id: string;
  flag: string;
  kind: string;
  title: string;
  reason: string;
  evidenceSummary: string;
  requiresConfirmationToken: boolean;
  draftPrUrl?: string;
  aiSummary?: string;
  aiLabel?: string;
  confidence?: { level: "certain" | "statistical" | "abstain"; basis: string; sampleSize: number };
}

export interface DecisionRelease {
  flag: string;
  exposurePct?: number;
  metrics?: { mismatchRate?: number };
  latestProof?: { passed: boolean; summaryText: string } | null;
  activeBudget?: {
    status: string;
    spec: { maxExposurePct: number; allowedSegments?: unknown[]; excludedSegments?: unknown[] };
  } | null;
}

const KIND_LABEL: Record<string, string> = {
  setup_shadow: "Start rehearsing",
  mark_noise: "Ignore a noisy field",
  draft_fix: "A fix is ready to review",
  go_live: "Go live",
  release: "Release to everyone",
  cleanup_pr: "Clean up an old flag",
  budget_request: "Sign a release budget",
  raise_exposure: "Raise exposure",
};

const CONF_LABEL = { certain: "Certain", statistical: "Statistical", abstain: "Not enough data" } as const;

function whoMoves(p: DecisionProposal, rel?: DecisionRelease): string {
  if (p.kind === "setup_shadow") return "Nobody. The new code only runs silently.";
  if (p.kind === "budget_request" || p.kind === "raise_exposure" || p.kind === "go_live" || p.kind === "release") {
    const max = rel?.activeBudget?.spec.maxExposurePct;
    if (p.kind === "release") return "Everyone moves to the new version.";
    return max != null
      ? `Up to ${max}% of users, inside your signed budget.`
      : "Only the users you choose when you sign the budget.";
  }
  return "Nobody. This does not change who sees the new code.";
}

export function DecisionCard({
  proposal: p,
  release,
  busy,
  onApprove,
  onReject,
}: {
  proposal: DecisionProposal;
  release?: DecisionRelease;
  busy: boolean;
  onApprove: () => void;
  onReject: () => void;
}) {
  const proof = release?.latestProof;
  const mismatch = release?.metrics?.mismatchRate;
  const isBudget = p.kind === "budget_request";
  const raises = p.requiresConfirmationToken || isBudget;
  return (
    <SkyCard data-testid={`agent-proposal-${p.kind}`} className="relative overflow-hidden p-5 sm:p-6 before:absolute before:inset-y-0 before:left-0 before:w-1 before:bg-amber-400">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="sky-attention rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-900">
              {KIND_LABEL[p.kind] ?? p.title}
            </span>
            <Link
              href={`/releases/${encodeURIComponent(p.flag)}`}
              className="text-sm font-semibold hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
            >
              {formatFeatureTitle(p.flag)}
            </Link>
            {p.confidence && (
              <span
                data-testid={`proposal-confidence-${p.confidence.level}`}
                title={p.confidence.basis}
                className="rounded-full bg-[var(--sky-surface-muted)] px-2 py-0.5 text-[11px] font-semibold text-[var(--sky-muted)]"
              >
                {CONF_LABEL[p.confidence.level]} · {p.confidence.sampleSize} sample{p.confidence.sampleSize === 1 ? "" : "s"}
              </span>
            )}
          </div>
          <p className="text-[15px] font-medium text-[var(--sky-ink)]">{p.title}</p>
          <p className="text-xs text-[var(--sky-muted)]">{p.reason}</p>

          <dl className="grid gap-x-6 gap-y-2 text-xs sm:grid-cols-2">
            <div>
              <dt className="font-semibold">Proof</dt>
              <dd className="text-[var(--sky-muted)]" data-testid="decision-proof">
                {proof ? proof.summaryText : "No replay or synthetic proof run yet."}
                {typeof mismatch === "number" && mismatch > 0 && ` Shadow mismatch ${(mismatch * 100).toFixed(1)}%.`}
              </dd>
            </div>
            <div>
              <dt className="font-semibold">Who moves</dt>
              <dd className="text-[var(--sky-muted)]">{whoMoves(p, release)}</dd>
            </div>
          </dl>
          {release?.activeBudget && (
            <SkyBudgetBar
              exposurePct={release.exposurePct ?? 0}
              maxPct={release.activeBudget.spec.maxExposurePct}
              status={release.activeBudget.status}
            />
          )}
          {p.aiSummary && (
            <div className="rounded-lg border border-[var(--sky-border)] bg-[var(--sky-surface-muted)] p-2.5 text-xs">
              <span className="mr-1.5 font-semibold text-amber-800">[{p.aiLabel || "AI draft, may be wrong"}]</span>
              {p.aiSummary}
            </div>
          )}
          <details className="text-[11px] text-[var(--sky-muted)]">
            <summary className="cursor-pointer select-none">Details</summary>
            <div className="mt-1 space-y-1 font-mono break-all">
              <div>kind: {p.kind}</div>
              <div>evidence: {p.evidenceSummary}</div>
              {p.draftPrUrl && (
                <div>
                  fix PR (never auto-merged):{" "}
                  <a href={p.draftPrUrl} target="_blank" rel="noreferrer" className="underline">
                    {p.draftPrUrl}
                  </a>
                </div>
              )}
            </div>
          </details>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {isBudget ? (
            <Link
              href={`/releases/${encodeURIComponent(p.flag)}?approve_budget=1`}
              className="sky-press inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_4px_12px_-4px_rgba(59,108,246,0.45)] hover:bg-sky-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-offset-2"
            >
              <Fingerprint className="h-4 w-4" />
              {p.flag.startsWith("judge_") ? "Review & approve limits" : "Review & sign budget"}
            </Link>
          ) : (
            <SkyButton variant="primary" disabled={busy} onClick={onApprove}>
              {raises ? <Fingerprint className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />}
              {raises && !p.flag.startsWith("judge_") ? "Sign with passkey" : raises ? "Approve as a human" : "Approve"}
            </SkyButton>
          )}
          <SkyButton variant="secondary" disabled={busy} onClick={onReject}>
            <XCircle className="h-4 w-4" />
            Reject
          </SkyButton>
        </div>
      </div>
    </SkyCard>
  );
}
