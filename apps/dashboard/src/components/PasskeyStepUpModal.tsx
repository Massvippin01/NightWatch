"use client";

import React, { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { AlertTriangle, Check, Fingerprint, Lock, ShieldCheck, X } from "lucide-react";
import { SKY_SPRING } from "@/components/ui/sky";
import { startAuthentication } from "@simplewebauthn/browser";
import { parachuteFetch, type ParachuteSessionUser } from "@/lib/parachuteAuth";

export interface StepUpProofStatus {
  passed: boolean;
  summaryText: string;
  totalReal?: number;
  realPassed?: number;
  totalSynthetic?: number;
  syntheticMismatches?: number;
  createdAt?: string;
}

export interface StepUpRequest {
  flag: string;
  action: "promote" | "raise_risk" | "unquarantine" | "settings_patch" | "settings_undo" | "setup_shadow";
  targetMode?: "off" | "shadow" | "live" | "released";
  settings?: Record<string, unknown>;
  identity?: string;
  title?: string;
  previewSummary?: string;
  latestProof?: StepUpProofStatus | null;
}

export interface StepUpAssertionPayload {
  challengeId: string;
  response: unknown;
  overrideReason?: string;
}

export function PasskeyStepUpModal({
  request,
  user,
  onClose,
  onVerified,
}: {
  request: StepUpRequest | null;
  user: ParachuteSessionUser | null;
  onClose: () => void;
  onVerified: (assertion: StepUpAssertionPayload) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [overrideReason, setOverrideReason] = useState("");
  const [proofStatus, setProofStatus] = useState<StepUpProofStatus | null>(null);
  const [boundPreview, setBoundPreview] = useState<{
    summary: string;
    audienceImpact: string;
    expiresAt?: string;
  } | null>(null);

  useEffect(() => {
    setError(null);
    setDone(false);
    setBoundPreview(null);
    setOverrideReason("");
    setProofStatus(request?.latestProof ?? null);
    if (request && request.latestProof === undefined) {
      fetch(`/api/parachute/releases/${encodeURIComponent(request.flag)}/proofs`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (j?.latestProof) setProofStatus(j.latestProof);
        })
        .catch(() => {});
    }
  }, [request]);

  if (!request) return null;

  const isRoleAllowed = user?.role === "owner" || user?.role === "approver";
  const hasPasskey = (user?.passkeys?.length ?? 0) > 0;
  const proofFailed = Boolean(proofStatus && !proofStatus.passed);
  const canOwnerOverride = proofFailed && user?.role === "owner" && overrideReason.trim().length > 0;
  const proofBlocked = proofFailed && !canOwnerOverride;

  const handleVerifyAndApply = async () => {
    if (!user) {
      setError("Sign in with an owner or approver account first.");
      return;
    }
    if (!isRoleAllowed) {
      setError(`Forbidden: role '${user.role}' cannot perform risk-raising changes.`);
      return;
    }
    if (!hasPasskey) {
      setError("Register a passkey on your account before approving risk-raising changes.");
      return;
    }
    if (proofBlocked) {
      setError(
        user.role === "owner"
          ? "Proof gate failed: enter a written override reason to proceed as Owner."
          : "Blocked by failed Proof Gate: only an Owner with a written override reason and passkey can override."
      );
      return;
    }

    const cleanOverride = overrideReason.trim() || undefined;
    setBusy(true);
    setError(null);
    try {
      // Step 1: Ask backend to mint a single-use <=2m challenge bound to this exact diff
      const optRes = await parachuteFetch("/api/parachute/auth/passkey/step-up/options", {
        method: "POST",
        body: JSON.stringify({
          flag: request.flag,
          action: request.action,
          targetMode: request.targetMode,
          settings: request.settings,
          identity: request.identity,
          ...(cleanOverride ? { overrideReason: cleanOverride } : {}),
        }),
      });
      const optJson = await optRes.json();
      if (!optRes.ok) {
        setError(optJson.error || "Could not initiate passkey step-up.");
        return;
      }
      if (optJson.latestProof) setProofStatus(optJson.latestProof);
      setBoundPreview({
        summary: optJson.summary,
        audienceImpact: optJson.audienceImpact,
        expiresAt: optJson.expiresAt,
      });

      // Step 2: Prompt platform / virtual authenticator for cryptographic assertion with UV=required
      const assertionResp = await startAuthentication({ optionsJSON: optJson.options });

      // Step 3: Execute the risk-raising endpoint carrying { challengeId, response, overrideReason }
      await onVerified({
        challengeId: optJson.challengeId,
        response: assertionResp,
        ...(cleanOverride ? { overrideReason: cleanOverride } : {}),
      });
      // brief success beat before the dialog closes (skipped under reduced motion)
      setDone(true);
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      await new Promise((r) => setTimeout(r, reduce ? 0 : 650));
      onClose();
    } catch (err: any) {
      setError(err?.message || "Passkey verification cancelled or failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="passkey-stepup-title"
      data-testid="passkey-stepup-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/30 p-4 backdrop-blur-sm"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={SKY_SPRING}
        className="max-h-[calc(100vh-2rem)] w-full max-w-lg overflow-y-auto rounded-2xl border border-zinc-200 bg-white shadow-float"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-200">
          <div className="flex items-center gap-3">
            <FingerprintBadge state={done ? "done" : busy ? "scanning" : "idle"} />
            <div>
              <h2 id="passkey-stepup-title" className="text-sm font-bold text-zinc-950">
                {request.title || "Passkey Step-Up Verification Required"}
              </h2>
              <p className="text-[11px] text-zinc-600 font-mono">
                flag={request.flag} · bound challenge (single-use, 2 min expiry)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close verification modal"
            className="p-1.5 rounded-lg text-zinc-600 hover:bg-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="rounded-xl border border-amber-300/80 bg-amber-50/70 p-3.5 space-y-1.5 text-xs">
            <div className="font-semibold text-amber-950">
              What changes, for whom
            </div>
            <p className="text-amber-900">
              {boundPreview?.summary || request.previewSummary || `Applying '${request.action}' to ${request.flag}`}
            </p>
            {boundPreview?.audienceImpact && (
              <p className="text-amber-800">
                Audience: {boundPreview.audienceImpact}
              </p>
            )}
          </div>

          <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-3.5 flex items-center justify-between text-xs">
            <div>
              <div className="text-zinc-600">Logged-in Approver</div>
              <div className="font-semibold text-zinc-900 mt-0.5">
                {user ? `${user.displayName} (@${user.username}) · ${user.role}` : "Not signed in"}
              </div>
            </div>
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-zinc-200/70 font-mono text-[11px] text-zinc-800">
              <Lock className="h-3 w-3" />
              {user ? `${user.passkeys.length} passkey${user.passkeys.length === 1 ? "" : "s"}` : "locked"}
            </span>
          </div>

          <div
            data-testid="passkey-stepup-proof-status"
            className={`rounded-xl border p-3.5 text-xs space-y-2 ${
              proofFailed
                ? "border-red-300 bg-red-50 text-red-900 "
                : proofStatus?.passed
                  ? "border-emerald-300 bg-emerald-50 text-emerald-900 "
                  : "border-zinc-200 bg-zinc-50 text-zinc-700 "
            }`}
          >
            <div className="flex items-center justify-between gap-2 font-semibold">
              <span>Proof Gate Status</span>
              <span className="font-mono text-[11px]">
                {proofStatus
                  ? proofStatus.passed
                    ? "PASSED"
                    : "BLOCKED"
                  : "NO RUNS YET"}
              </span>
            </div>
            <div className="font-mono text-[11px]">
              {proofStatus
                ? proofStatus.summaryText
                : "No replay or synth proof recorded yet for this flag."}
            </div>
            {proofFailed && user?.role === "owner" && (
              <div className="pt-1 space-y-1">
                <label
                  htmlFor="proof-override-reason"
                  className="block font-semibold text-red-900"
                >
                  Owner Override Reason (required to bypass failed Proof Gate)
                </label>
                <input
                  id="proof-override-reason"
                  data-testid="proof-override-reason-input"
                  type="text"
                  value={overrideReason}
                  onChange={(e) => setOverrideReason(e.target.value)}
                  placeholder="Explain why exposure should proceed despite failed proof..."
                  className="w-full px-3 py-1.5 rounded-lg border border-red-300 bg-white text-zinc-900 text-xs"
                />
              </div>
            )}
            {proofFailed && user?.role !== "owner" && (
              <div className="text-[11px] font-medium">
                Only an Owner can override a failed Proof Gate with a written reason + passkey.
              </div>
            )}
          </div>

          {!user && (
            <div className="rounded-xl border border-red-300 bg-red-50 p-3 text-xs text-red-900 flex items-center justify-between gap-3">
              <span>You must sign in first to approve risk-raising actions.</span>
              <a href="/login" className="font-semibold underline whitespace-nowrap">
                Go to Login →
              </a>
            </div>
          )}

          {user && !isRoleAllowed && (
            <div className="rounded-xl border border-red-300 bg-red-50 p-3 text-xs text-red-900">
              Account <strong>@{user.username}</strong> has role <code>viewer</code> and cannot raise risk. Ask an owner to assign approver access.
            </div>
          )}

          {user && isRoleAllowed && !hasPasskey && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 flex items-center justify-between gap-3">
              <span>Register a passkey on your account before approving risk changes.</span>
              <a href="/settings" className="font-semibold underline whitespace-nowrap">
                Register Passkey →
              </a>
            </div>
          )}

          {error && (
            <div
              role="alert"
              data-testid="passkey-stepup-error"
              className="rounded-xl border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs text-red-900 flex items-center gap-2"
            >
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-xl border border-zinc-300 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy || !user || !isRoleAllowed || !hasPasskey || proofBlocked}
              onClick={handleVerifyAndApply}
              data-testid="passkey-stepup-confirm-btn"
              className="sky-press inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_4px_12px_-4px_rgba(59,108,246,0.45)] hover:bg-sky-700 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-offset-2"
            >
              <ShieldCheck className="h-4 w-4" />
              {done ? "Verified" : busy ? "Verifying passkey..." : "Verify with Passkey & Push Change"}
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  );
}

/* Fingerprint that scans while WebAuthn is waiting and morphs into a check on success */
function FingerprintBadge({ state }: { state: "idle" | "scanning" | "done" }) {
  return (
    <div
      aria-hidden="true"
      className={`relative grid h-10 w-10 place-items-center overflow-hidden rounded-xl transition-colors duration-300 ${
        state === "done" ? "bg-emerald-500 text-white" : "bg-sky-100 text-sky-700"
      }`}
    >
      {state === "done" ? (
        <motion.span initial={{ scale: 0.4, rotate: -20, opacity: 0 }} animate={{ scale: 1, rotate: 0, opacity: 1 }} transition={SKY_SPRING}>
          <Check className="h-5 w-5" strokeWidth={3} />
        </motion.span>
      ) : (
        <Fingerprint className={`h-5 w-5 ${state === "scanning" ? "animate-pulse" : ""}`} />
      )}
      {state === "scanning" && (
        <motion.span
          className="absolute inset-x-1 h-0.5 rounded-full bg-sky-500 shadow-[0_0_8px_2px_rgba(59,108,246,0.45)]"
          initial={{ top: "15%" }}
          animate={{ top: ["15%", "82%", "15%"] }}
          transition={{ duration: 1.4, ease: "easeInOut", repeat: Infinity }}
        />
      )}
    </div>
  );
}
