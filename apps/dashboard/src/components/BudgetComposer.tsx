"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Clock,
  Fingerprint,
  Gauge,
  Lock,
  ShieldCheck,
  Users,
  X,
} from "lucide-react";
import { startAuthentication } from "@simplewebauthn/browser";
import { Card, CardContent } from "@/components/ui/primitives";
import { parachuteFetch, type ParachuteSessionUser } from "@/lib/parachuteAuth";

export interface SegmentRuleSpecView {
  trait: string;
  value: string;
}

export interface SignedAutonomyBudgetView {
  spec: {
    id: string;
    flag: string;
    maxExposurePct: number;
    allowedSegments: SegmentRuleSpecView[];
    excludedSegments: SegmentRuleSpecView[];
    startsAt: string;
    expiresAt: string;
    stepPolicy: { stepSizes: number[]; minHoldMinutes: number };
    requiredProof: {
      proofGatePass: boolean;
      shadowMinRuns: number;
      zeroConfirmedRegressions: boolean;
    };
    autoStop: {
      confirmedUsers: number;
      regressionRatePct: number;
      revokeOnConfirmedRegression: boolean;
    };
    strictMode?: boolean;
  };
  budgetHash: string;
  signedBy: string;
  signedByRole: string;
  credentialId: string;
  signedAt: string;
  status: "active" | "revoked" | "expired" | "superseded";
  revokedReason?: string;
  stepsUsed: Array<{
    id: string;
    timestamp: string;
    fromPct: number;
    toPct: number;
    actor: string;
    mode: string;
    verificationMessage?: string;
  }>;
}

export interface WhoMovesPreviewView {
  sampledTotal: number;
  currentlyOnNext: number;
  proposedOnNext: number;
  movingToNextCount: number;
  stayingCount: number;
  evaluatedByEngine: string;
  previewHash: string;
  bySegment: Array<{
    segmentKey: string;
    total: number;
    movingToNext: number;
    staying: number;
    sampleMovingIdentities: string[];
    sampleStayingIdentities: string[];
  }>;
}

function formatTimeLeft(expiresAt: string): string {
  const diffMs = Date.parse(expiresAt) - Date.now();
  if (diffMs <= 0) return "Expired";
  const hrs = Math.floor(diffMs / 3_600_000);
  const mins = Math.floor((diffMs % 3_600_000) / 60_000);
  return hrs > 0 ? `${hrs}h ${mins}m left` : `${mins}m left`;
}

export function BudgetBar({
  flag,
  exposurePct,
  budget,
  latestProof,
  convergence,
  onOpenComposer,
  bare = false,
}: {
  flag: string;
  exposurePct: number;
  budget?: SignedAutonomyBudgetView | null;
  latestProof?: { passed: boolean; summaryText: string } | null;
  convergence?: { expectedMoved: number; observedMoved: number; message: string } | null;
  onOpenComposer: () => void;
  /** render without its own card, for embedding inside the release hero */
  bare?: boolean;
}) {
  const maxPct = budget?.spec.maxExposurePct ?? 0;
  const fillWidth = Math.max(0, Math.min(100, exposurePct));
  const capWidth = Math.max(0, Math.min(100, maxPct));

  const body = (
      <div className={bare ? "space-y-3" : "space-y-3 p-4 sm:p-5"}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="grid h-7 w-7 place-items-center rounded-lg bg-sky-100 text-sky-700">
              <Gauge className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="text-sm font-semibold text-zinc-950">
              Autonomy budget <span className="font-normal text-zinc-600">· {flag}</span>
            </span>
            {budget ? (
              <span
                data-testid="budget-status-pill"
                className={`text-[11px] px-2.5 py-0.5 rounded-full border font-semibold uppercase tracking-wide ${
                  budget.status === "active"
                    ? budget.spec.strictMode
                      ? "border-amber-200 bg-amber-50 text-amber-900"
                      : "border-emerald-200 bg-emerald-50 text-emerald-800"
                    : "border-red-200 bg-red-50 text-red-800"
                }`}
              >
                {budget.status === "active" && budget.spec.strictMode ? "STRICT MODE" : budget.status}
              </span>
            ) : (
              <span
                data-testid="budget-status-pill"
                className="text-[11px] px-2.5 py-0.5 rounded-full border border-zinc-200 font-semibold tracking-wide bg-zinc-50 text-zinc-700"
              >
                NO SIGNED BUDGET
              </span>
            )}
            {latestProof && (
              <span className="font-mono text-[11px] text-zinc-600">
                {latestProof.summaryText}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            {budget && (
              <span className="inline-flex items-center gap-1 text-zinc-600 font-mono">
                <Clock className="h-3.5 w-3.5" />
                {formatTimeLeft(budget.spec.expiresAt)}
              </span>
            )}
            <span className="font-mono font-semibold text-zinc-950">
              {budget ? `${exposurePct}% / ${maxPct}% cap` : `No budget signed · ${exposurePct}% live`}
            </span>
            <button
              type="button"
              data-testid="open-budget-composer-btn"
              onClick={onOpenComposer}
              className="sky-press inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_4px_12px_-4px_rgba(59,108,246,0.45)] hover:bg-sky-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-offset-2"
            >
              <Fingerprint className="h-3.5 w-3.5" />
              {budget?.status === "active" ? "Update the signed budget" : budget ? "Sign a new budget" : "Sign a budget"}
            </button>
          </div>
        </div>

        {/* Visual fill vs allowed cap bar */}
        <div className="relative h-2 w-full overflow-hidden rounded-full bg-zinc-100">
          {capWidth > 0 && (
            <div
              className="absolute inset-y-0 left-0 rounded-full bg-sky-200/80 transition-all duration-500"
              style={{ width: `${capWidth}%` }}
              title={`Signed ceiling: ${capWidth}%`}
            />
          )}
          <div
            className="relative h-full rounded-full bg-gradient-to-r from-sky-500 to-sky-600 transition-all duration-500"
            style={{ width: `${fillWidth}%` }}
            title={`Current live exposure: ${fillWidth}%`}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-600">
          <div className="flex flex-wrap items-center gap-2">
            <span>
              Allowed:{" "}
              <code className="font-mono">
                {budget?.spec.allowedSegments.length
                  ? budget.spec.allowedSegments.map((s) => `${s.trait}=${s.value}`).join(", ")
                  : "all non-excluded"}
              </code>
            </span>
            <span>·</span>
            <span>
              Excluded:{" "}
              <code className="font-mono">
                {budget?.spec.excludedSegments.length
                  ? budget.spec.excludedSegments.map((s) => `${s.trait}=${s.value}`).join(", ")
                  : "none"}
              </code>
            </span>
          </div>
          {convergence && (
            <span data-testid="budget-convergence-status" className="font-mono text-emerald-700">
              {convergence.message}
            </span>
          )}
          {budget?.status === "revoked" && budget.revokedReason && (
            <span className="text-red-700 font-semibold">
              Revoked: {budget.revokedReason}
            </span>
          )}
        </div>
      </div>
  );
  return bare ? (
    <div data-testid="release-budget-bar">{body}</div>
  ) : (
    <Card data-testid="release-budget-bar">{body}</Card>
  );
}

export function BudgetComposerModal({
  open,
  flag,
  user,
  initialPct = 25,
  onClose,
  onSigned,
}: {
  open: boolean;
  flag: string;
  user: ParachuteSessionUser | null;
  initialPct?: number;
  onClose: () => void;
  onSigned: () => Promise<void> | void;
}) {
  const [maxPct, setMaxPct] = useState(initialPct);
  const [allowedLoggedIn, setAllowedLoggedIn] = useState(true);
  const [excludeGuests, setExcludeGuests] = useState(true);
  const [customAllow, setCustomAllow] = useState("");
  const [durationHours, setDurationHours] = useState(24);
  const [stepSizesCsv, setStepSizesCsv] = useState("5, 10, 25");
  const [minHoldMinutes, setMinHoldMinutes] = useState(0);
  const [proofGatePass, setProofGatePass] = useState(true);
  const [zeroRegressions, setZeroRegressions] = useState(true);
  const [shadowMinRuns, setShadowMinRuns] = useState(0);
  const [strictMode, setStrictMode] = useState(false);

  const [preview, setPreview] = useState<WhoMovesPreviewView | null>(null);
  const [busyPreview, setBusyPreview] = useState(false);
  const [busySign, setBusySign] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const buildSegments = useCallback(() => {
    const allowed: SegmentRuleSpecView[] = [];
    if (allowedLoggedIn) allowed.push({ trait: "user_type", value: "logged_in" });
    for (const part of customAllow.split(",").map((s) => s.trim()).filter(Boolean)) {
      const [trait, value] = part.split("=");
      if (trait && value !== undefined) allowed.push({ trait: trait.trim(), value: value.trim() });
    }
    const excluded: SegmentRuleSpecView[] = [];
    if (excludeGuests) excluded.push({ trait: "user_type", value: "guest" });
    return { allowed, excluded };
  }, [allowedLoggedIn, customAllow, excludeGuests]);

  const refreshWhoMoves = useCallback(async () => {
    if (!open) return;
    setBusyPreview(true);
    try {
      const { allowed, excluded } = buildSegments();
      const res = await parachuteFetch(
        `/api/parachute/releases/${encodeURIComponent(flag)}/who-moves`,
        {
          method: "POST",
          body: JSON.stringify({
            mode: maxPct > 0 ? "live" : "off",
            exposurePct: maxPct,
            allowedSegments: allowed,
            excludedSegments: excluded,
          }),
        }
      );
      if (res.ok) {
        const j = await res.json();
        setPreview(j.whoMoves ?? null);
      }
    } finally {
      setBusyPreview(false);
    }
  }, [open, flag, maxPct, buildSegments]);

  useEffect(() => {
    refreshWhoMoves();
  }, [refreshWhoMoves]);

  if (!open) return null;

  const isRoleAllowed = user?.role === "owner" || user?.role === "approver";
  const hasPasskey = (user?.passkeys?.length ?? 0) > 0;

  const handleSignBudget = async () => {
    if (!user || !isRoleAllowed || (!hasPasskey && !flag.startsWith("judge_"))) {
      setError("Sign in with an owner/approver account and registered passkey to sign a budget.");
      return;
    }
    setBusySign(true);
    setError(null);
    try {
      const { allowed, excluded } = buildSegments();
      const now = Date.now();
      const budgetSpec = {
        id: `budget-${flag}-${now}`,
        flag,
        maxExposurePct: maxPct,
        allowedSegments: allowed,
        excludedSegments: excluded,
        startsAt: new Date(now).toISOString(),
        expiresAt: new Date(now + durationHours * 3_600_000).toISOString(),
        stepPolicy: {
          stepSizes: stepSizesCsv
            .split(",")
            .map((s) => Number(s.trim()))
            .filter((n) => Number.isFinite(n) && n > 0),
          minHoldMinutes: Math.max(0, minHoldMinutes),
        },
        requiredProof: {
          proofGatePass,
          shadowMinRuns: Math.max(0, shadowMinRuns),
          zeroConfirmedRegressions: zeroRegressions,
        },
        autoStop: {
          confirmedUsers: 3,
          regressionRatePct: 5,
          revokeOnConfirmedRegression: true,
        },
        strictMode,
      };

      if (flag.startsWith("judge_")) {
        // Hosted sandbox: a signed-in human approves the limits with a click.
        const r = await parachuteFetch("/api/parachute/judge/approve", { method: "POST", body: JSON.stringify({ flag, budgetSpec }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) {
          setError(j.error || "Approval failed.");
          return;
        }
        await onSigned();
        onClose();
        return;
      }
      const optRes = await parachuteFetch("/api/parachute/auth/passkey/step-up/options", {
        method: "POST",
        body: JSON.stringify({
          flag,
          action: "sign_budget",
          budgetSpec,
        }),
      });
      const optJson = await optRes.json();
      if (!optRes.ok) {
        setError(optJson.error || "Failed creating budget step-up challenge.");
        return;
      }

      const assertionResp = await startAuthentication({ optionsJSON: optJson.options });

      const signRes = await parachuteFetch(
        `/api/parachute/releases/${encodeURIComponent(flag)}/budget/sign`,
        {
          method: "POST",
          body: JSON.stringify({
            budgetSpec,
            passkeyAssertion: {
              challengeId: optJson.challengeId,
              response: assertionResp,
            },
          }),
        }
      );
      const signJson = await signRes.json();
      if (!signRes.ok) {
        setError(signJson.error || "Failed verifying signed budget.");
        return;
      }
      await onSigned();
      onClose();
    } catch (err: any) {
      setError(err?.message || "Budget passkey signing cancelled or failed.");
    } finally {
      setBusySign(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-testid="budget-composer-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4 overflow-y-auto"
    >
      <div className="w-full max-w-2xl rounded-2xl border border-zinc-200 bg-white shadow-2xl overflow-hidden my-6">
        <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-200">
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-lg bg-sky-100 flex items-center justify-center text-sky-700">
              <Gauge className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-zinc-950">
                Sign a budget for <span className="font-mono">{flag}</span>
              </h2>
              <p className="text-[11px] text-zinc-600">
                Your passkey signs this exact budget. Jumpmaster can raise exposure up to it, never past it.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close budget composer"
            className="p-1.5 rounded-lg text-zinc-600 hover:bg-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs">
          {/* Exposure slider */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between font-semibold text-zinc-900">
              <label htmlFor="budget-max-pct">Highest exposure the agent may set</label>
              <span data-testid="budget-slider-value" className="font-mono text-sm text-sky-700">
                {maxPct}%
              </span>
            </div>
            <input
              id="budget-max-pct"
              data-testid="budget-pct-slider"
              type="range"
              min={0}
              max={100}
              step={5}
              value={maxPct}
              onChange={(e) => setMaxPct(Number(e.target.value))}
              className="w-full accent-sky-600"
            />
          </div>

          {/* Segments + Duration */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2 rounded-xl border border-zinc-200 p-3">
              <div className="font-semibold text-zinc-900">Who it covers</div>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowedLoggedIn}
                  onChange={(e) => setAllowedLoggedIn(e.target.checked)}
                />
                Allow <code className="font-mono">user_type=logged_in</code>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={excludeGuests}
                  onChange={(e) => setExcludeGuests(e.target.checked)}
                />
                Never expose <code className="font-mono">user_type=guest</code>
              </label>
              <input
                type="text"
                value={customAllow}
                onChange={(e) => setCustomAllow(e.target.value)}
                placeholder="Extra allow traits e.g. plan=pro"
                className="w-full px-2.5 py-1.5 rounded-lg border border-zinc-300 bg-white font-mono"
              />
            </div>

            <div className="space-y-2 rounded-xl border border-zinc-200 p-3">
              <div className="font-semibold text-zinc-900">How long, and in what steps</div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-zinc-600">Duration</label>
                  <select
                    value={durationHours}
                    onChange={(e) => setDurationHours(Number(e.target.value))}
                    className="w-full px-2 py-1.5 rounded-lg border border-zinc-300 bg-white"
                  >
                    <option value={1}>1 hour</option>
                    <option value={6}>6 hours</option>
                    <option value={24}>24 hours</option>
                    <option value={72}>72 hours</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-600">Min hold (min)</label>
                  <input
                    type="number"
                    min={0}
                    value={minHoldMinutes}
                    onChange={(e) => setMinHoldMinutes(Number(e.target.value))}
                    className="w-full px-2 py-1.5 rounded-lg border border-zinc-300 bg-white font-mono"
                  />
                </div>
              </div>
              <input
                type="text"
                value={stepSizesCsv}
                onChange={(e) => setStepSizesCsv(e.target.value)}
                placeholder="Steps: 5, 10, 25"
                className="w-full px-2.5 py-1 rounded-lg border border-zinc-300 bg-white font-mono"
              />
            </div>
          </div>

          {/* Proof requirements + strict mode */}
          <div className="rounded-xl border border-zinc-200 p-3 flex flex-wrap items-center gap-4">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={proofGatePass}
                onChange={(e) => setProofGatePass(e.target.checked)}
              />
              Require the proof gate to pass
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={zeroRegressions}
                onChange={(e) => setZeroRegressions(e.target.checked)}
              />
              Zero confirmed regressions
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer font-semibold text-amber-800">
              <input
                type="checkbox"
                data-testid="budget-strict-mode-toggle"
                checked={strictMode}
                onChange={(e) => setStrictMode(e.target.checked)}
              />
              <Lock className="h-3 w-3" />
              Strict mode (a passkey touch for every step)
            </label>
            <div className="inline-flex items-center gap-1.5">
              <span>Shadow min:</span>
              <input
                type="number"
                min={0}
                value={shadowMinRuns}
                onChange={(e) => setShadowMinRuns(Number(e.target.value))}
                className="w-14 px-2 py-0.5 rounded border border-zinc-300 bg-white font-mono"
              />
            </div>
          </div>

          {/* Live Who-Moves Preview (evaluated by Flagsmith Engine) */}
          <div
            data-testid="who-moves-preview-box"
            className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3.5 space-y-2"
          >
            <div className="flex items-center justify-between font-semibold text-emerald-950">
              <span className="inline-flex items-center gap-1.5">
                <Users className="h-4 w-4" />
                Who moves (evaluated by {preview?.evaluatedByEngine || "flagsmith-engine"})
              </span>
              <span className="font-mono text-[11px]">
                {busyPreview
                  ? "Evaluating..."
                  : `${preview?.movingToNextCount ?? 0} move · ${preview?.stayingCount ?? 0} stay (${preview?.sampledTotal ?? 0} sampled)`}
              </span>
            </div>
            {preview && preview.bySegment.length > 0 ? (
              <div className="space-y-1.5 max-h-32 overflow-y-auto">
                {preview.bySegment.map((g) => (
                  <div
                    key={g.segmentKey}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white/80 px-2.5 py-1.5 font-mono text-[11px]"
                  >
                    <span className="font-semibold text-zinc-900">{g.segmentKey}</span>
                    <span>
                      move={g.movingToNext} · stay={g.staying}
                      {g.sampleMovingIdentities.length > 0
                        ? ` · [${g.sampleMovingIdentities.slice(0, 5).join(", ")}]`
                        : ""}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-[11px] text-emerald-900/80">
                No recent non-synthetic traffic sampled yet; budget hash still cryptographically bounds segments &amp; percentage ceiling.
              </p>
            )}
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-red-300 bg-red-50 px-3.5 py-2 text-red-900 flex items-center gap-2"
            >
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-xl border border-zinc-300 font-medium text-zinc-700"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busySign || !user || !isRoleAllowed || (!hasPasskey && !flag.startsWith("judge_"))}
              onClick={handleSignBudget}
              data-testid="budget-sign-passkey-btn"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white font-semibold"
            >
              <ShieldCheck className="h-4 w-4" />
              {busySign ? (flag.startsWith("judge_") ? "Approving..." : "Signing with passkey...") : flag.startsWith("judge_") ? "Approve as a human" : "Sign with passkey"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
