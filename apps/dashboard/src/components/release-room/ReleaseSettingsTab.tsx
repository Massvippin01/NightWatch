"use client";

import React, { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Info, RotateCcw, Save, SlidersHorizontal } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/primitives";
import { PasskeyStepUpModal, type StepUpRequest } from "@/components/PasskeyStepUpModal";
import { fetchParachuteSession, parachuteFetch, type ParachuteSessionUser } from "@/lib/parachuteAuth";

const MODE_RISK_RANK: Record<string, number> = {
  off: 0,
  shadow: 1,
  live: 2,
  released: 3,
};

export interface FullParachuteSettings {
  mode: "off" | "shadow" | "live" | "released";
  shadowSample: number;
  calibrationSample: number;
  shadowKind: "refactor" | "behaviour_change";
  compare: {
    ignorePaths?: string[];
    numericTolerance?: number;
    unorderedArrays?: boolean | string[];
  };
  timeoutMs: number;
  validators: {
    requiredFields?: string[];
    nonNegativeFields?: string[];
    maxFields?: Record<string, number>;
  };
  learnedContract?: {
    sampleCount: number;
    fields: Record<string, { types: string[]; nullRate: number }>;
  };
  enforceContractInBehaviourChange?: boolean;
  learnedContractMinSamples?: number;
  learnedContractNullMinSamples?: number;
  capture?: {
    enabled: boolean;
    fieldAllowlist?: string[] | "all-with-redaction";
    maxBytes?: number;
    ttlSeconds?: number;
    allowWithSideEffects?: boolean;
  };
  autoActions: {
    confirmedUsers: number;
    regressionRatePct: number;
    minRateSamples: number;
    mismatchRatePct: number;
    quarantineTtlSeconds: number;
    quarantineCap: number;
    segmentTraits: string[];
  };
  notifications?: {
    slack?: boolean;
    email?: boolean;
    github?: boolean;
  };
  version: number;
  updatedAt: string;
  updatedBy: string;
}

export function ReleaseSettingsTab({
  flag,
  settings,
  settingsHistory,
  flagsmithSyncStatus,
  onReload,
}: {
  flag: string;
  settings: FullParachuteSettings;
  settingsHistory: FullParachuteSettings[];
  flagsmithSyncStatus?: {
    pushedAt?: string;
    sdkPickedUpAt?: string | null;
    liveInFlagsmith: boolean;
  };
  onReload: () => Promise<void> | void;
}) {
  const [mode, setMode] = useState(settings.mode);
  const [timeoutMs, setTimeoutMs] = useState(String(settings.timeoutMs));
  const [shadowKind, setShadowKind] = useState(settings.shadowKind);
  const [shadowSample, setShadowSample] = useState(String(settings.shadowSample));
  const [calibrationSample, setCalibrationSample] = useState(String(settings.calibrationSample));
  const [ignorePathsCsv, setIgnorePathsCsv] = useState((settings.compare?.ignorePaths || []).join(", "));
  const [numericTolerance, setNumericTolerance] = useState(String(settings.compare?.numericTolerance ?? 0));
  const [unorderedArrays, setUnorderedArrays] = useState(Boolean(settings.compare?.unorderedArrays));

  const [requiredFieldsCsv, setRequiredFieldsCsv] = useState(
    (settings.validators?.requiredFields || []).join(", ")
  );
  const [nonNegFieldsCsv, setNonNegFieldsCsv] = useState(
    (settings.validators?.nonNegativeFields || []).join(", ")
  );
  const [maxFieldsJson, setMaxFieldsJson] = useState(
    JSON.stringify(settings.validators?.maxFields || {})
  );

  const [enforceContract, setEnforceContract] = useState(
    Boolean(settings.enforceContractInBehaviourChange)
  );
  const [contractMinSamples, setContractMinSamples] = useState(
    String(settings.learnedContractMinSamples ?? 25)
  );
  const [contractNullMinSamples, setContractNullMinSamples] = useState(
    String(settings.learnedContractNullMinSamples ?? 25)
  );

  const [confirmedUsers, setConfirmedUsers] = useState(String(settings.autoActions.confirmedUsers));
  const [regressionRatePct, setRegressionRatePct] = useState(
    String(settings.autoActions.regressionRatePct)
  );
  const [minRateSamples, setMinRateSamples] = useState(String(settings.autoActions.minRateSamples));
  const [mismatchRatePct, setMismatchRatePct] = useState(String(settings.autoActions.mismatchRatePct));
  const [quarantineTtlSeconds, setQuarantineTtlSeconds] = useState(
    String(settings.autoActions.quarantineTtlSeconds)
  );
  const [quarantineCap, setQuarantineCap] = useState(String(settings.autoActions.quarantineCap));
  const [watchedSegmentsCsv, setWatchedSegmentsCsv] = useState(
    (settings.autoActions.segmentTraits || []).join(", ")
  );

  const [notifSlack, setNotifSlack] = useState(Boolean(settings.notifications?.slack));
  const [notifEmail, setNotifEmail] = useState(Boolean(settings.notifications?.email));
  const [notifGithub, setNotifGithub] = useState(settings.notifications?.github !== false);
  const [captureEnabled, setCaptureEnabled] = useState(Boolean(settings.capture?.enabled));
  const [captureAllowlist, setCaptureAllowlist] = useState(
    Array.isArray(settings.capture?.fieldAllowlist)
      ? settings.capture!.fieldAllowlist.join(", ")
      : "all-with-redaction"
  );
  const [captureMaxBytes, setCaptureMaxBytes] = useState(String(settings.capture?.maxBytes ?? 8192));
  const [captureAllowSideEffects, setCaptureAllowSideEffects] = useState(
    Boolean(settings.capture?.allowWithSideEffects)
  );

  const [sessionUser, setSessionUser] = useState<ParachuteSessionUser | null>(null);
  const [stepUpRequest, setStepUpRequest] = useState<StepUpRequest | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveBanner, setSaveBanner] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    setMode(settings.mode);
    setTimeoutMs(String(settings.timeoutMs));
    setShadowKind(settings.shadowKind);
    setShadowSample(String(settings.shadowSample));
    setCalibrationSample(String(settings.calibrationSample));
    setIgnorePathsCsv((settings.compare?.ignorePaths || []).join(", "));
    setNumericTolerance(String(settings.compare?.numericTolerance ?? 0));
    setUnorderedArrays(Boolean(settings.compare?.unorderedArrays));
    setRequiredFieldsCsv((settings.validators?.requiredFields || []).join(", "));
    setNonNegFieldsCsv((settings.validators?.nonNegativeFields || []).join(", "));
    setMaxFieldsJson(JSON.stringify(settings.validators?.maxFields || {}));
    setEnforceContract(Boolean(settings.enforceContractInBehaviourChange));
    setContractMinSamples(String(settings.learnedContractMinSamples ?? 25));
    setContractNullMinSamples(String(settings.learnedContractNullMinSamples ?? 25));
    setCaptureEnabled(Boolean(settings.capture?.enabled));
    setCaptureAllowlist(
      Array.isArray(settings.capture?.fieldAllowlist)
        ? settings.capture!.fieldAllowlist.join(", ")
        : "all-with-redaction"
    );
    setCaptureMaxBytes(String(settings.capture?.maxBytes ?? 8192));
    setCaptureAllowSideEffects(Boolean(settings.capture?.allowWithSideEffects));
    setConfirmedUsers(String(settings.autoActions.confirmedUsers));
    setRegressionRatePct(String(settings.autoActions.regressionRatePct));
    setMinRateSamples(String(settings.autoActions.minRateSamples));
    setMismatchRatePct(String(settings.autoActions.mismatchRatePct));
    setQuarantineTtlSeconds(String(settings.autoActions.quarantineTtlSeconds));
    setQuarantineCap(String(settings.autoActions.quarantineCap));
    setWatchedSegmentsCsv((settings.autoActions.segmentTraits || []).join(", "));
    setNotifSlack(Boolean(settings.notifications?.slack));
    setNotifEmail(Boolean(settings.notifications?.email));
    setNotifGithub(settings.notifications?.github !== false);
  }, [settings]);

  useEffect(() => {
    const loadSession = async () => {
      try {
        const s = await fetchParachuteSession();
        setSessionUser(s.user);
      } catch {}
    };
    loadSession();
    window.addEventListener("parachute-session-changed", loadSession);
    return () => window.removeEventListener("parachute-session-changed", loadSession);
  }, []);

  // Validation
  const numTimeout = Number(timeoutMs);
  const numShadowSample = Number(shadowSample);
  const numCalibSample = Number(calibrationSample);
  const numTolerance = Number(numericTolerance);
  const numConfirmed = Number(confirmedUsers);
  const numRatePct = Number(regressionRatePct);
  const numQttl = Number(quarantineTtlSeconds);
  const numQcap = Number(quarantineCap);

  let validationError: string | null = null;
  let parsedMaxFields: Record<string, number> = {};
  try {
    parsedMaxFields = maxFieldsJson.trim() ? JSON.parse(maxFieldsJson) : {};
  } catch {
    validationError = "validators.maxFields must be valid JSON (e.g. {\"discount\": 50}).";
  }
  if (!validationError && (!Number.isFinite(numTimeout) || numTimeout < 10 || numTimeout > 60000)) {
    validationError = "Timeout must be between 10 ms and 60,000 ms.";
  } else if (!validationError && (!Number.isFinite(numShadowSample) || numShadowSample < 0 || numShadowSample > 1)) {
    validationError = "Shadow sample rate must be between 0.0 and 1.0.";
  } else if (!validationError && (!Number.isFinite(numCalibSample) || numCalibSample < 0 || numCalibSample > 1)) {
    validationError = "Calibration sample rate must be between 0.0 and 1.0.";
  } else if (!validationError && (!Number.isFinite(numQttl) || numQttl < 60)) {
    validationError = "Quarantine expiry must be at least 60 seconds.";
  } else if (!validationError && (!Number.isFinite(numQcap) || numQcap < 1)) {
    validationError = "Quarantine cap must be at least 1.";
  }

  // Live "What changes for whom" preview
  const isRaisingRisk =
    MODE_RISK_RANK[mode] > MODE_RISK_RANK[settings.mode] ||
    (mode === "shadow" && numShadowSample > settings.shadowSample) ||
    numTimeout > settings.timeoutMs;
  const previewAudience =
    mode === "off"
      ? "All traffic receives current() directly; next() is disabled."
      : mode === "shadow"
      ? `All users receive current() cleanly; ${Math.round(numShadowSample * 100)}% sampled asynchronously in next() shadow.`
      : mode === "live"
      ? `All non-quarantined/non-stopped users execute next() with ${numTimeout}ms timeout & auto-fallback.`
      : "Users execute next() directly at 100% until wrapper cleanup.";
  const previewText =
    mode !== settings.mode
      ? `Mode ${settings.mode} → ${mode} (v${settings.version} → v${settings.version + 1}). ${previewAudience}`
      : `Config v${settings.version} → v${settings.version + 1} · Timeout ${numTimeout}ms · Quarantine TTL ${Math.round(numQttl / 3600)}h · Segments [${watchedSegmentsCsv}]. ${previewAudience}`;

  const buildPatch = () => ({
    mode,
    timeoutMs: numTimeout,
    shadowKind,
    shadowSample: numShadowSample,
    calibrationSample: numCalibSample,
    compare: {
      ignorePaths: ignorePathsCsv
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      numericTolerance: Number.isFinite(numTolerance) ? numTolerance : 0,
      unorderedArrays,
    },
    validators: {
      requiredFields: requiredFieldsCsv
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      nonNegativeFields: nonNegFieldsCsv
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      maxFields: parsedMaxFields,
    },
    enforceContractInBehaviourChange: enforceContract,
    learnedContractMinSamples: Number(contractMinSamples) || 25,
    learnedContractNullMinSamples: Number(contractNullMinSamples) || 25,
    capture: {
      enabled: captureEnabled,
      fieldAllowlist:
        captureAllowlist.trim() === "" || captureAllowlist.trim() === "all-with-redaction"
          ? "all-with-redaction"
          : captureAllowlist
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean),
      maxBytes: Math.max(512, Number(captureMaxBytes) || 8192),
      ttlSeconds: settings.capture?.ttlSeconds ?? 604800,
      allowWithSideEffects: captureAllowSideEffects,
    },
    autoActions: {
      confirmedUsers: Math.max(1, numConfirmed || 3),
      regressionRatePct: Math.max(0.1, numRatePct || 5),
      minRateSamples: Math.max(1, Number(minRateSamples) || 20),
      mismatchRatePct: Math.max(1, Number(mismatchRatePct) || 20),
      quarantineTtlSeconds: Math.max(60, numQttl || 86400),
      quarantineCap: Math.max(1, numQcap || 1000),
      segmentTraits: watchedSegmentsCsv
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    },
    notifications: {
      slack: notifSlack,
      email: notifEmail,
      github: notifGithub,
    },
  });

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (validationError || saving) return;
    setSaveBanner(null);
    setSaveError(null);
    const patch = buildPatch();

    if (isRaisingRisk) {
      if (!sessionUser) {
        setSaveError("Sign in at /login with an owner or approver account to push risk-raising settings.");
        return;
      }
      if (sessionUser.role === "viewer") {
        setSaveError(
          `Blocked: logged-in session '@${sessionUser.username}' has role 'viewer' and cannot raise risk.`
        );
        return;
      }
      setStepUpRequest({
        flag,
        action: "settings_patch",
        targetMode: mode,
        settings: patch,
        title: "Passkey Verification Required for Risk-Raising Config",
        previewSummary: previewText,
      });
      return;
    }

    setSaving(true);
    try {
      const res = await parachuteFetch(`/api/parachute/releases/${encodeURIComponent(flag)}/settings`, {
        method: "POST",
        body: JSON.stringify({ settings: patch }),
      });
      const json = await res.json();
      if (!res.ok) {
        setSaveError(json.error || "Failed saving settings to Flagsmith.");
      } else {
        setSaveBanner(`Saved v${json.settings.version} — Live in Flagsmith ✓`);
        await onReload();
      }
    } finally {
      setSaving(false);
    }
  };

  const handleUndo = async () => {
    if (settingsHistory.length === 0 || saving) return;
    const prevVersion = settingsHistory[settingsHistory.length - 1];
    const undoRaisesRisk =
      MODE_RISK_RANK[prevVersion.mode] > MODE_RISK_RANK[settings.mode] ||
      prevVersion.timeoutMs > settings.timeoutMs;
    setSaveError(null);
    setSaveBanner(null);

    if (undoRaisesRisk) {
      setStepUpRequest({
        flag,
        action: "settings_undo",
        targetMode: prevVersion.mode,
        title: `Verify Passkey to Undo to v${prevVersion.version}`,
        previewSummary: `Revert '${flag}' back to v${prevVersion.version} (mode=${prevVersion.mode}, timeout=${prevVersion.timeoutMs}ms)`,
      });
      return;
    }

    setSaving(true);
    try {
      const res = await parachuteFetch(`/api/parachute/releases/${encodeURIComponent(flag)}/settings/undo`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      const json = await res.json();
      if (!res.ok) {
        setSaveError(json.error || "Could not undo settings.");
      } else {
        setSaveBanner(`Reverted to v${json.settings.version} (mode=${json.settings.mode}) — Live in Flagsmith ✓`);
        await onReload();
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSave} className="space-y-6">
      {/* Top Status, Sync & Versioning Banner */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3 w-full">
            <div className="flex items-center gap-2.5">
              <SlidersHorizontal className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
              <div>
                <CardTitle>Release Configuration (v{settings.version})</CardTitle>
                <p className="text-xs text-zinc-600 dark:text-slate-400">
                  Last updated by {settings.updatedBy} · pushes JSON remote config directly to Flagsmith CLI.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span
                data-testid="live-in-flagsmith-badge"
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/35"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {flagsmithSyncStatus?.liveInFlagsmith ? "Live in Flagsmith ✓" : "Ready to sync"}
              </span>
              <button
                type="button"
                disabled={settingsHistory.length === 0 || saving}
                onClick={handleUndo}
                data-testid="settings-undo-btn"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-zinc-300 dark:border-slate-700 disabled:opacity-40 text-xs font-semibold text-zinc-800 dark:text-slate-200 hover:bg-zinc-100 dark:hover:bg-slate-800"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Undo ({settingsHistory.length})
              </button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-6 text-xs">
          {/* Preview: What changes for whom */}
          <div
            data-testid="settings-what-changes-preview"
            className="rounded-xl border border-indigo-200 dark:border-indigo-500/30 bg-indigo-50/70 dark:bg-indigo-500/10 p-3.5 space-y-1"
          >
            <div className="font-semibold text-indigo-950 dark:text-indigo-200 flex items-center gap-1.5">
              <Info className="h-3.5 w-3.5" />
              Preview — What changes, for whom {isRaisingRisk ? "(Requires Approver Confirmation)" : "(Lower/Same Risk)"}
            </div>
            <div className="text-indigo-900 dark:text-indigo-300">{previewText}</div>
          </div>

          {validationError && (
            <div className="rounded-xl border border-red-300 bg-red-50 dark:border-red-500/40 dark:bg-red-500/10 p-3 text-red-900 dark:text-red-200 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {validationError}
            </div>
          )}
          {saveError && (
            <div className="rounded-xl border border-red-300 bg-red-50 dark:border-red-500/40 dark:bg-red-500/10 p-3 text-red-900 dark:text-red-200">
              {saveError}
            </div>
          )}
          {saveBanner && (
            <div
              data-testid="settings-saved-banner"
              className="rounded-xl border border-emerald-300 bg-emerald-50 dark:border-emerald-500/40 dark:bg-emerald-500/10 p-3 text-emerald-900 dark:text-emerald-200 font-semibold"
            >
              {saveBanner}
            </div>
          )}

          <PasskeyStepUpModal
            request={stepUpRequest}
            user={sessionUser}
            onClose={() => setStepUpRequest(null)}
            onVerified={async ({ challengeId, response, overrideReason }) => {
              if (!stepUpRequest) return;
              const passkeyAssertion = { challengeId, response };
              if (stepUpRequest.action === "settings_undo") {
                const res = await parachuteFetch(
                  `/api/parachute/releases/${encodeURIComponent(flag)}/settings/undo`,
                  {
                    method: "POST",
                    body: JSON.stringify({
                      passkeyAssertion,
                      ...(overrideReason ? { overrideReason } : {}),
                    }),
                  }
                );
                const json = await res.json();
                if (!res.ok) throw new Error(json.error || "Could not undo settings.");
                setSaveBanner(
                  `Reverted to v${json.settings.version} (mode=${json.settings.mode}) — Live in Flagsmith ✓`
                );
              } else {
                const res = await parachuteFetch(
                  `/api/parachute/releases/${encodeURIComponent(flag)}/settings`,
                  {
                    method: "POST",
                    body: JSON.stringify({
                      settings: stepUpRequest.settings,
                      passkeyAssertion,
                      ...(overrideReason ? { overrideReason } : {}),
                    }),
                  }
                );
                const json = await res.json();
                if (!res.ok) throw new Error(json.error || "Failed pushing settings.");
                setSaveBanner(`Saved v${json.settings.version} — Live in Flagsmith ✓`);
              }
              await onReload();
            }}
          />

          {/* Section 1: Mode, Timeout & Shadow Sampling */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="space-y-1">
              <label htmlFor="set-mode" className="block font-semibold text-zinc-800 dark:text-slate-200">
                Mode
              </label>
              <select
                id="set-mode"
                value={mode}
                onChange={(e) => setMode(e.target.value as any)}
                className="w-full px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-zinc-900 dark:text-white"
              >
                <option value="off">off (current only)</option>
                <option value="shadow">shadow (compare next in bg)</option>
                <option value="live">live (next + fallback)</option>
                <option value="released">released (100% next)</option>
              </select>
              <p className="text-[11px] text-zinc-500 dark:text-slate-400">Controls execution &amp; fallback scope.</p>
            </div>

            <div className="space-y-1">
              <label htmlFor="set-timeout" className="block font-semibold text-zinc-800 dark:text-slate-200">
                Timeout (ms)
              </label>
              <input
                id="set-timeout"
                type="number"
                value={timeoutMs}
                onChange={(e) => setTimeoutMs(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-zinc-900 dark:text-white"
              />
              <p className="text-[11px] text-zinc-500 dark:text-slate-400">Aborts slow next() &amp; falls back.</p>
            </div>

            <div className="space-y-1">
              <label htmlFor="set-shadow-kind" className="block font-semibold text-zinc-800 dark:text-slate-200">
                Shadow Kind
              </label>
              <select
                id="set-shadow-kind"
                value={shadowKind}
                onChange={(e) => setShadowKind(e.target.value as any)}
                className="w-full px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-zinc-900 dark:text-white"
              >
                <option value="refactor">refactor (strict output diff)</option>
                <option value="behaviour_change">behaviour_change (contract parity)</option>
              </select>
              <p className="text-[11px] text-zinc-500 dark:text-slate-400">Strict values vs schema parity.</p>
            </div>

            <div className="space-y-1">
              <label htmlFor="set-shadow-sample" className="block font-semibold text-zinc-800 dark:text-slate-200">
                Shadow Sample (0.0 – 1.0)
              </label>
              <input
                id="set-shadow-sample"
                type="number"
                step="0.05"
                value={shadowSample}
                onChange={(e) => setShadowSample(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-zinc-900 dark:text-white"
              />
              <p className="text-[11px] text-zinc-500 dark:text-slate-400">Fraction sampled in shadow mode.</p>
            </div>
          </div>

          {/* Section 2: Compare Rules & Calibration */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-3 border-t border-zinc-100 dark:border-slate-800">
            <div className="space-y-1">
              <label htmlFor="set-ignore-paths" className="block font-semibold text-zinc-800 dark:text-slate-200">
                Compare Ignore Paths (CSV)
              </label>
              <input
                id="set-ignore-paths"
                type="text"
                placeholder="requestId, generatedAt"
                value={ignorePathsCsv}
                onChange={(e) => setIgnorePathsCsv(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-zinc-900 dark:text-white"
              />
              <p className="text-[11px] text-zinc-500 dark:text-slate-400">Fields excluded from shadow diffs.</p>
            </div>

            <div className="space-y-1">
              <label htmlFor="set-tolerance" className="block font-semibold text-zinc-800 dark:text-slate-200">
                Numeric Tolerance / Calibration Sample
              </label>
              <div className="flex gap-2">
                <input
                  id="set-tolerance"
                  type="number"
                  step="0.01"
                  value={numericTolerance}
                  onChange={(e) => setNumericTolerance(e.target.value)}
                  className="w-1/2 px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-zinc-900 dark:text-white"
                />
                <input
                  aria-label="Calibration sample rate"
                  type="number"
                  step="0.05"
                  value={calibrationSample}
                  onChange={(e) => setCalibrationSample(e.target.value)}
                  className="w-1/2 px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-zinc-900 dark:text-white"
                />
              </div>
              <p className="text-[11px] text-zinc-500 dark:text-slate-400">Float epsilon &amp; calibration ratio.</p>
            </div>

            <div className="flex items-center pt-5">
              <label className="inline-flex items-center gap-2 font-semibold text-zinc-800 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={unorderedArrays}
                  onChange={(e) => setUnorderedArrays(e.target.checked)}
                />
                Ignore array element order in shadow diffs
              </label>
            </div>
          </div>

          {/* Section 3: Validators & Learned Contract */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-3 border-t border-zinc-100 dark:border-slate-800">
            <div className="space-y-1">
              <label htmlFor="set-req-fields" className="block font-semibold text-zinc-800 dark:text-slate-200">
                Validators: Required Fields (CSV)
              </label>
              <input
                id="set-req-fields"
                type="text"
                placeholder="total, currency"
                value={requiredFieldsCsv}
                onChange={(e) => setRequiredFieldsCsv(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-zinc-900 dark:text-white"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="set-nonneg-fields" className="block font-semibold text-zinc-800 dark:text-slate-200">
                Validators: Non-Negative Fields (CSV)
              </label>
              <input
                id="set-nonneg-fields"
                type="text"
                placeholder="total, discount"
                value={nonNegFieldsCsv}
                onChange={(e) => setNonNegFieldsCsv(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-zinc-900 dark:text-white"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="set-max-fields" className="block font-semibold text-zinc-800 dark:text-slate-200">
                Validators: Max Bounds (JSON)
              </label>
              <input
                id="set-max-fields"
                type="text"
                value={maxFieldsJson}
                onChange={(e) => setMaxFieldsJson(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-zinc-900 dark:text-white"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
            <div className="flex items-center">
              <label className="inline-flex items-center gap-2 font-semibold text-zinc-800 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={enforceContract}
                  onChange={(e) => setEnforceContract(e.target.checked)}
                />
                Enforce Learned Contract in behaviour_change
              </label>
            </div>
            <div className="space-y-1">
              <label htmlFor="set-contract-min" className="block font-semibold text-zinc-800 dark:text-slate-200">
                Learned Contract Min Samples
              </label>
              <input
                id="set-contract-min"
                type="number"
                value={contractMinSamples}
                onChange={(e) => setContractMinSamples(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-zinc-900 dark:text-white"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="set-contract-null" className="block font-semibold text-zinc-800 dark:text-slate-200">
                Learned Contract Null Min Samples
              </label>
              <input
                id="set-contract-null"
                type="number"
                value={contractNullMinSamples}
                onChange={(e) => setContractNullMinSamples(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-zinc-900 dark:text-white"
              />
            </div>
          </div>

          {/* Section 4: Auto-Actions, Quarantine Expiry & Watched Segments */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-3 border-t border-zinc-100 dark:border-slate-800">
            <div className="space-y-1">
              <label htmlFor="set-confirmed-n" className="block font-semibold text-zinc-800 dark:text-slate-200">
                Auto-Stop Distinct Users (N)
              </label>
              <input
                id="set-confirmed-n"
                type="number"
                value={confirmedUsers}
                onChange={(e) => setConfirmedUsers(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-zinc-900 dark:text-white"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="set-rate-pct" className="block font-semibold text-zinc-800 dark:text-slate-200">
                Regression Rate Threshold (%)
              </label>
              <input
                id="set-rate-pct"
                type="number"
                step="0.5"
                value={regressionRatePct}
                onChange={(e) => setRegressionRatePct(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-zinc-900 dark:text-white"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="set-min-samples" className="block font-semibold text-zinc-800 dark:text-slate-200">
                Min Rate Samples / Mismatch (%)
              </label>
              <div className="flex gap-2">
                <input
                  id="set-min-samples"
                  type="number"
                  value={minRateSamples}
                  onChange={(e) => setMinRateSamples(e.target.value)}
                  className="w-1/2 px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-zinc-900 dark:text-white"
                />
                <input
                  aria-label="Mismatch alert threshold percent"
                  type="number"
                  value={mismatchRatePct}
                  onChange={(e) => setMismatchRatePct(e.target.value)}
                  className="w-1/2 px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-zinc-900 dark:text-white"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label htmlFor="set-q-ttl" className="block font-semibold text-zinc-800 dark:text-slate-200">
                Quarantine Expiry (s) &amp; Cap
              </label>
              <div className="flex gap-2">
                <input
                  id="set-q-ttl"
                  type="number"
                  value={quarantineTtlSeconds}
                  onChange={(e) => setQuarantineTtlSeconds(e.target.value)}
                  className="w-1/2 px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-zinc-900 dark:text-white"
                />
                <input
                  aria-label="Quarantine override cap"
                  type="number"
                  value={quarantineCap}
                  onChange={(e) => setQuarantineCap(e.target.value)}
                  className="w-1/2 px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-zinc-900 dark:text-white"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
            <div className="space-y-1">
              <label htmlFor="set-segments" className="block font-semibold text-zinc-800 dark:text-slate-200">
                Watched Segments (CSV trait names)
              </label>
              <input
                id="set-segments"
                type="text"
                value={watchedSegmentsCsv}
                onChange={(e) => setWatchedSegmentsCsv(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-zinc-900 dark:text-white"
              />
            </div>

            <div className="space-y-1.5">
              <div className="font-semibold text-zinc-800 dark:text-slate-200">
                Failure Input Capture (Proof Engine Rehearsal)
              </div>
              <div className="flex flex-wrap items-center gap-4 pt-1">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    data-testid="capture-enabled-toggle"
                    checked={captureEnabled}
                    onChange={(e) => setCaptureEnabled(e.target.checked)}
                  />
                  Capture failing inputs (default off, redacted, encrypted)
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={captureAllowSideEffects}
                    onChange={(e) => setCaptureAllowSideEffects(e.target.checked)}
                  />
                  Allow capture with sideEffects=&quot;yes&quot;
                </label>
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                <input
                  type="text"
                  aria-label="Capture field allowlist or all-with-redaction"
                  value={captureAllowlist}
                  onChange={(e) => setCaptureAllowlist(e.target.value)}
                  placeholder="all-with-redaction or cart.subtotal, coupon"
                  className="flex-1 min-w-[200px] px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-zinc-900 dark:text-white"
                />
                <input
                  type="number"
                  aria-label="Capture max bytes"
                  value={captureMaxBytes}
                  onChange={(e) => setCaptureMaxBytes(e.target.value)}
                  className="w-28 px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-zinc-900 dark:text-white"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="font-semibold text-zinc-800 dark:text-slate-200">
                Per-Flag Notifications
              </div>
              <div className="flex flex-wrap gap-4 pt-1">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={notifSlack} onChange={(e) => setNotifSlack(e.target.checked)} />
                  Slack
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={notifEmail} onChange={(e) => setNotifEmail(e.target.checked)} />
                  Email
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={notifGithub} onChange={(e) => setNotifGithub(e.target.checked)} />
                  GitHub comments
                </label>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 pt-3 border-t border-zinc-100 dark:border-slate-800">
            <button
              type="submit"
              disabled={Boolean(validationError) || saving}
              data-testid="settings-save-btn"
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs sm:text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
            >
              <Save className="h-4 w-4" />
              {saving ? "Pushing to Flagsmith..." : "Save & Push to Flagsmith"}
            </button>
          </div>
        </CardContent>
      </Card>
    </form>
  );
}
