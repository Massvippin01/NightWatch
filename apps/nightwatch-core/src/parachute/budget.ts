import crypto from "node:crypto";
import { enforceAsymmetricRiskControl, ParachuteAuthError } from "./auth.js";
import { getLatestProofForFlag } from "./case_store.js";
import type { FlagsmithSyncAdapter } from "./flagsmith_sync.js";
import {
  appendAuditLog,
  computeShadowAnalytics,
  ensureAgentState,
  ensureReleaseRecord,
  pushSettingsVersion,
  serializeSettingsForFlagsmith,
} from "./store.js";
import type {
  AutonomyBudgetSpec,
  ParachuteApiKeyRecord,
  ParachuteDbState,
  ParachuteMode,
  RequestExposureResult,
  SegmentRuleSpec,
  SignedAutonomyBudget,
  UserAccountRecord,
} from "./types.js";
import { verifyPasskeyStepUpAssertion } from "./webauthn.js";
import { computeWhoMovesPreview, verifyExposureConvergence } from "./who_moves.js";

// Per-flag in-process mutex ensuring concurrent increase requests execute atomically without overshooting budget
const exposureMutexByFlag = new Map<string, Promise<void>>();

export async function withFlagExposureLock<T>(flag: string, fn: () => Promise<T>): Promise<T> {
  const prev = exposureMutexByFlag.get(flag) ?? Promise.resolve();
  let releaseNext!: () => void;
  const currentLock = new Promise<void>((resolve) => {
    releaseNext = resolve;
  });
  exposureMutexByFlag.set(flag, currentLock);
  await prev;
  try {
    return await fn();
  } finally {
    releaseNext();
    if (exposureMutexByFlag.get(flag) === currentLock) {
      exposureMutexByFlag.delete(flag);
    }
  }
}

function canonicalSortValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonicalSortValue);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      const val = (v as Record<string, unknown>)[k];
      if (val !== undefined) out[k] = canonicalSortValue(val);
    }
    return out;
  }
  return v;
}

export function computeBudgetHash(spec: AutonomyBudgetSpec): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(canonicalSortValue(spec)))
    .digest("hex");
}

function sameSegmentList(a: SegmentRuleSpec[], b: SegmentRuleSpec[]): boolean {
  const norm = (xs: SegmentRuleSpec[]) =>
    xs.map((x) => `${x.trait}=${x.value}`).sort().join("|");
  return norm(a) === norm(b);
}

function buildApprovalUrl(flag: string, baseUrl?: string): string {
  const root = (baseUrl || process.env.PARACHUTE_DASHBOARD_URL || process.env.PARACHUTE_PUBLIC_URL || "http://localhost:3001").replace(/\/$/, "");
  return `${root}/releases/${encodeURIComponent(flag)}?approve_budget=1`;
}

function recordBudgetActivity(
  db: ParachuteDbState,
  entry: {
    flag: string;
    stepType: "propose" | "lower_risk" | "blocked_raise_risk" | "setup";
    what: string;
    why: string;
    evidence?: string;
    flagsmithCliCommand?: string;
    actor: string;
    budgetStatus: "inside_budget" | "needs_human" | "lower_risk";
  }
): void {
  const st = ensureAgentState(db);
  st.activity.push({
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    ...entry,
    ...(entry.flagsmithCliCommand ? { flagsmithCliCommand: resolveCliEnv(entry.flagsmithCliCommand) } : {}),
  });
  if (st.activity.length > 500) st.activity.shift();
}

/** Substitute the real environment key into recorded CLI commands (shell var when unset). */
export function resolveCliEnv(cmd: string): string {
  return cmd.replace(/\{env\}/g, process.env.FLAGSMITH_CLIENT_KEY?.trim() || "$FLAGSMITH_CLIENT_KEY");
}

export function getActiveBudgetForFlag(
  db: ParachuteDbState,
  flag: string,
  nowMs = Date.now()
): SignedAutonomyBudget | null {
  const b = db.budgets?.[flag];
  if (!b) return null;
  if (b.status === "active" && nowMs >= Date.parse(b.spec.expiresAt)) {
    b.status = "expired";
  }
  return b;
}

/**
 * Human signs an autonomy budget with a fresh WebAuthn passkey bound to BOTH
 * `budgetHash` and the `whoMovesPreviewHash` evaluated at `maxExposurePct`.
 */
export async function signAutonomyBudget(params: {
  db: ParachuteDbState;
  sync: FlagsmithSyncAdapter;
  flag: string;
  spec: AutonomyBudgetSpec;
  sessionUser: UserAccountRecord | null | undefined;
  passkeyAssertion: { challengeId?: string; response?: any } | undefined;
  /** Hosted demo only: a signed-in human approves a judge_* sandbox budget with a click instead of a passkey. */
  sandboxHumanClick?: boolean;
}): Promise<SignedAutonomyBudget> {
  if (!params.sessionUser) {
    throw new ParachuteAuthError(
      403,
      "G7 violation: signing an autonomy budget requires an authenticated owner/approver session."
    );
  }
  if (params.sessionUser.role !== "owner" && params.sessionUser.role !== "approver") {
    throw new ParachuteAuthError(
      403,
      `G7 violation: role '${params.sessionUser.role}' cannot sign autonomy budgets (owner/approver required).`
    );
  }

  const rel = ensureReleaseRecord(params.db, params.flag);
  const spec: AutonomyBudgetSpec = {
    ...params.spec,
    flag: params.flag,
    maxExposurePct: Math.max(0, Math.min(100, Number(params.spec.maxExposurePct))),
  };
  const budgetHash = computeBudgetHash(spec);
  const whoMoves = await computeWhoMovesPreview({
    flag: params.flag,
    db: params.db,
    proposed: {
      mode: spec.maxExposurePct > 0 ? "live" : rel.settings.mode,
      exposurePct: spec.maxExposurePct,
      allowedSegments: spec.allowedSegments,
      excludedSegments: spec.excludedSegments,
    },
  });

  const sandboxClick =
    params.sandboxHumanClick === true &&
    params.flag.startsWith("judge_") &&
    (process.env.JUDGE_MODE === "true" || process.env.DEMO_MODE === "true");
  const ver = sandboxClick
    ? { verifiedBy: params.sessionUser, credentialId: "human-approval-click (sandbox)" }
    : await verifyPasskeyStepUpAssertion(
    params.db,
    params.sessionUser,
    params.passkeyAssertion,
    {
      flag: params.flag,
      actionType: "sign_budget",
      fromMode: rel.settings.mode,
      toMode: spec.maxExposurePct > 0 ? "live" : rel.settings.mode,
      budgetHash,
      whoMovesPreviewHash: whoMoves.previewHash,
    }
  );

  // Supersede previous active budget if any
  if (!params.db.budgets) params.db.budgets = {};
  if (!params.db.budgetHistory) params.db.budgetHistory = [];
  const prev = params.db.budgets[params.flag];
  if (prev) {
    if (prev.status === "active") prev.status = "superseded";
    params.db.budgetHistory.push(prev);
  }

  const signedBudget: SignedAutonomyBudget = {
    spec,
    budgetHash,
    whoMovesPreviewHash: whoMoves.previewHash,
    whoMovesSummary: {
      sampledTotal: whoMoves.sampledTotal,
      movingToNextCount: whoMoves.movingToNextCount,
      stayingCount: whoMoves.stayingCount,
      bySegment: whoMoves.bySegment.map((g) => ({
        segmentKey: g.segmentKey,
        movingToNext: g.movingToNext,
        sampleIdentities: g.sampleMovingIdentities,
      })),
    },
    signedBy: ver.verifiedBy.username,
    signedByRole: ver.verifiedBy.role as "owner" | "approver",
    credentialId: ver.credentialId,
    signedAt: new Date().toISOString(),
    status: "active",
    stepsUsed: [],
  };

  params.db.budgets[params.flag] = signedBudget;
  params.db.budgetHistory.push(signedBudget);

  // Persist segment bounds onto companion flag config immediately without bumping exposure % prematurely
  const updated = pushSettingsVersion(
    rel,
    {
      allowedSegments: spec.allowedSegments,
      excludedSegments: spec.excludedSegments,
      autoActions: {
        ...rel.settings.autoActions,
        confirmedUsers: spec.autoStop.confirmedUsers,
        regressionRatePct: spec.autoStop.regressionRatePct,
      },
    },
    ver.verifiedBy.username
  );
  if (!rel.featureId) {
    const prov = await params.sync.ensureReleaseProvisioned(params.flag);
    rel.featureId = prov.featureId;
    rel.mvOptionId = prov.mvOptionId;
    rel.experimentId = prov.experimentId;
  }
  await params.sync.pushFlagConfig(params.flag, rel.featureId, serializeSettingsForFlagsmith(updated));

  appendAuditLog(params.db, {
    flag: params.flag,
    category: "settings",
    action: "budget_signed",
    actor: ver.verifiedBy.username,
    actorRole: sandboxClick ? `${ver.verifiedBy.role}+approval-click` : `${ver.verifiedBy.role}+passkey`,
    detail: `Signed G7 budget ${spec.id}: max=${spec.maxExposurePct}% (${spec.allowedSegments.map((s) => `${s.trait}=${s.value}`).join(",") || "all"}; excl=${spec.excludedSegments.map((s) => `${s.trait}=${s.value}`).join(",") || "none"}; hash=${budgetHash.slice(0, 12)})`,
  });
  recordBudgetActivity(params.db, {
    flag: params.flag,
    stepType: "setup",
    what: `Signed autonomy budget up to ${spec.maxExposurePct}% (${whoMoves.movingToNextCount} users in preview)`,
    why: `Passkey credential ${ver.credentialId.slice(0, 12)} bound to budget hash`,
    evidence: `${whoMoves.movingToNextCount} moving, ${whoMoves.stayingCount} staying`,
    actor: ver.verifiedBy.username,
    budgetStatus: "inside_budget",
  });

  return signedBudget;
}

/**
 * Single server-side G7 exposure enforcement entrypoint used by HTTP routes, CLI, MCP, and Jumpmaster.
 */
export async function requestExposure(params: {
  db: ParachuteDbState;
  sync: FlagsmithSyncAdapter;
  flag: string;
  targetPct: number;
  targetMode?: ParachuteMode;
  allowedSegments?: SegmentRuleSpec[];
  excludedSegments?: SegmentRuleSpec[];
  actor?: string;
  keyRecord?: ParachuteApiKeyRecord | null;
  sessionUser?: UserAccountRecord | null;
  passkeyAssertion?: { challengeId?: string; response?: any };
  overrideReason?: string;
  dashboardBaseUrl?: string;
  nowMs?: number;
  source?: "cli" | "mcp" | "http" | "agent" | "chat";
}): Promise<RequestExposureResult> {
  return await withFlagExposureLock(params.flag, async () => {
    const rel = ensureReleaseRecord(params.db, params.flag, params.keyRecord?.projectId ?? 1);
    const nowMs = params.nowMs ?? Date.now();
    const approvalUrl = buildApprovalUrl(params.flag, params.dashboardBaseUrl);
    const fromPct =
      rel.settings.mode === "released"
        ? 100
        : rel.settings.mode === "live"
          ? (rel.settings.exposurePct ?? 100)
          : 0;
    const targetPct = Math.max(0, Math.min(100, Number(params.targetPct)));

    if (params.keyRecord && (params.keyRecord.scope === "browser" || params.keyRecord.scope === "ingest")) {
      throw new ParachuteAuthError(
        403,
        `G5/G7 violation: '${params.keyRecord.scope}' API keys cannot modify release exposure.`
      );
    }

    const budget = getActiveBudgetForFlag(params.db, params.flag, nowMs);

    // Always allow lowering exposure immediately without budget or passkey
    if (targetPct <= fromPct && !params.targetMode?.startsWith("released")) {
      const nextMode: ParachuteMode =
        params.targetMode ?? (targetPct === 0 ? "off" : rel.settings.mode === "released" ? "live" : rel.settings.mode);
      const actor = params.sessionUser?.username || params.keyRecord?.name || params.actor || "jumpmaster";
      const updated = pushSettingsVersion(
        rel,
        { mode: nextMode, exposurePct: targetPct },
        actor
      );
      if (!rel.featureId) {
        const prov = await params.sync.ensureReleaseProvisioned(params.flag);
        rel.featureId = prov.featureId;
      }
      await params.sync.pushFlagConfig(params.flag, rel.featureId, serializeSettingsForFlagsmith(updated));
      const whoMoves = await computeWhoMovesPreview({
        flag: params.flag,
        db: params.db,
        proposed: { mode: nextMode, exposurePct: targetPct, allowedSegments: updated.allowedSegments, excludedSegments: updated.excludedSegments },
      });
      if (budget) {
        budget.stepsUsed.push({
          id: crypto.randomUUID(),
          timestamp: new Date(nowMs).toISOString(),
          fromPct,
          toPct: targetPct,
          actor,
          mode: "lower_risk",
          verified: true,
        });
      }
      recordBudgetActivity(params.db, {
        flag: params.flag,
        stepType: "lower_risk",
        what: `Lowered exposure ${fromPct}% -> ${targetPct}% on '${params.flag}'`,
        why: `Safe de-escalation via ${params.source ?? "core"}`,
        actor,
        budgetStatus: "lower_risk",
      });
      return {
        applied: true,
        status: "lowered",
        flag: params.flag,
        fromPct,
        toPct: targetPct,
        reason: `Exposure lowered from ${fromPct}% to ${targetPct}%.`,
        budget,
        whoMoves,
      };
    }

    // Direct human passkey step-up path (allowed beyond budget or in strict mode)
    if (params.passkeyAssertion?.challengeId && params.sessionUser) {
      const ver = await verifyPasskeyStepUpAssertion(
        params.db,
        params.sessionUser,
        params.passkeyAssertion,
        {
          flag: params.flag,
          actionType: "request_exposure",
          fromMode: rel.settings.mode,
          toMode: params.targetMode ?? (targetPct >= 100 ? "released" : "live"),
          settingsPatch: { exposurePct: targetPct },
          overrideReason: params.overrideReason,
        }
      );
      enforceAsymmetricRiskControl({
        db: params.db,
        flag: params.flag,
        keyRecord: params.keyRecord ?? null,
        sessionUser: params.sessionUser,
        verifiedPasskeyUser: ver.verifiedBy,
        actionType: "promote",
        currentSettings: rel.settings,
        nextSettingsPatch: { mode: params.targetMode ?? "live", exposurePct: targetPct },
      });
      const baselinePreview = await computeWhoMovesPreview({
        flag: params.flag,
        db: params.db,
        proposed: {
          mode: params.targetMode ?? (targetPct >= 100 ? "released" : "live"),
          exposurePct: targetPct,
          allowedSegments: params.allowedSegments ?? rel.settings.allowedSegments,
          excludedSegments: params.excludedSegments ?? rel.settings.excludedSegments,
        },
      });
      const baselineOnNext = baselinePreview.currentlyOnNext;
      const expectedMoved = baselinePreview.movingToNextCount;

      const nextMode: ParachuteMode = params.targetMode ?? (targetPct >= 100 ? "released" : "live");
      const updated = pushSettingsVersion(
        rel,
        {
          mode: nextMode,
          exposurePct: targetPct,
          ...(params.allowedSegments ? { allowedSegments: params.allowedSegments } : {}),
          ...(params.excludedSegments ? { excludedSegments: params.excludedSegments } : {}),
        },
        ver.verifiedBy.username
      );
      if (!rel.featureId) {
        const prov = await params.sync.ensureReleaseProvisioned(params.flag);
        rel.featureId = prov.featureId;
      }
      await params.sync.pushFlagConfig(params.flag, rel.featureId, serializeSettingsForFlagsmith(updated));
      const verification = await verifyExposureConvergence({
        flag: params.flag,
        db: params.db,
        baselineOnNext,
        expectedMoved,
      });
      if (budget) {
        budget.lastStepAt = new Date(nowMs).toISOString();
        budget.stepsUsed.push({
          id: crypto.randomUUID(),
          timestamp: budget.lastStepAt,
          fromPct,
          toPct: targetPct,
          actor: ver.verifiedBy.username,
          mode: "passkey_step",
          verified: verification.status !== "mismatch",
          verificationMessage: verification.message,
        });
      }
      recordBudgetActivity(params.db, {
        flag: params.flag,
        stepType: "setup",
        what: `Human passkey approved exposure ${fromPct}% -> ${targetPct}% for '${params.flag}'`,
        why: verification.message,
        evidence: `Verified by ${ver.verifiedBy.username} (${ver.verifiedBy.role}+passkey)`,
        actor: ver.verifiedBy.username,
        budgetStatus: "needs_human",
      });
      return {
        applied: true,
        status: "applied_human_passkey",
        flag: params.flag,
        fromPct,
        toPct: targetPct,
        reason: `Human passkey approved exposure ${fromPct}% -> ${targetPct}%.`,
        budget,
        whoMoves: baselinePreview,
        verification,
      };
    }

    // Autonomous / API-key / CLI / MCP path: STRICT G7 budget enforcement
    const actor = params.keyRecord?.name || params.actor || "jumpmaster";
    const failNeedsHuman = (codeReason: string, status: RequestExposureResult["status"] = "needs_human"): RequestExposureResult => {
      const st = ensureAgentState(params.db);
      if (!st.proposals.some((p) => p.flag === params.flag && p.kind === "budget_request" && p.status === "pending")) {
        st.proposals.push({
          id: crypto.randomUUID(),
          flag: params.flag,
          kind: "budget_request",
          title: `Sign autonomy budget or approve ${targetPct}% exposure for '${params.flag}'`,
          reason: codeReason,
          evidenceSummary: `Requested ${fromPct}% -> ${targetPct}% via ${params.source ?? "agent"}`,
          targetMode: targetPct >= 100 ? "released" : "live",
          requiresConfirmationToken: true,
          status: "pending",
          approvalUrl,
          createdAt: new Date(nowMs).toISOString(),
        });
      }
      recordBudgetActivity(params.db, {
        flag: params.flag,
        stepType: "blocked_raise_risk",
        what: `Blocked ${fromPct}% -> ${targetPct}% for '${params.flag}': needs human`,
        why: codeReason,
        evidence: approvalUrl,
        actor,
        budgetStatus: "needs_human",
      });
      return {
        applied: false,
        status,
        flag: params.flag,
        fromPct,
        toPct: fromPct,
        reason: codeReason,
        approvalUrl,
        budget,
      };
    };

    if (!budget) {
      return failNeedsHuman(`G7 requires a passkey-signed autonomy budget before raising '${params.flag}' to ${targetPct}%.`);
    }

    // Integrity verification: detect any tampering of budget spec JSON on disk/memory
    const recomputedHash = computeBudgetHash(budget.spec);
    if (recomputedHash !== budget.budgetHash) {
      throw new ParachuteAuthError(
        403,
        `G7 violation: budget hash mismatch for '${params.flag}' (tampered budget rejected).`
      );
    }

    if (budget.status === "revoked") {
      return failNeedsHuman(
        `Budget was revoked (${budget.revokedReason || "regression"}); a fresh passkey signature is required.`,
        "revoked"
      );
    }
    if (budget.status === "expired" || nowMs >= Date.parse(budget.spec.expiresAt)) {
      budget.status = "expired";
      return failNeedsHuman(
        `Signed budget expired at ${budget.spec.expiresAt}; exposure holds at ${fromPct}% until human re-signs.`
      );
    }
    if (budget.spec.strictMode) {
      return failNeedsHuman(
        `Strict mode is active on '${params.flag}': every exposure step (${fromPct}% -> ${targetPct}%) requires a fresh passkey.`
      );
    }
    if (nowMs < Date.parse(budget.spec.startsAt)) {
      return failNeedsHuman(`Budget does not start until ${budget.spec.startsAt}.`);
    }
    if (targetPct > budget.spec.maxExposurePct) {
      return failNeedsHuman(
        `Requested ${targetPct}% exceeds signed budget ceiling (${budget.spec.maxExposurePct}%). Sign a fresh passkey to expand.`
      );
    }
    if (params.allowedSegments && !sameSegmentList(params.allowedSegments, budget.spec.allowedSegments)) {
      return failNeedsHuman(`Requested allowedSegments fall outside signed budget rules.`);
    }
    if (
      params.excludedSegments &&
      !budget.spec.excludedSegments.every((reqEx) =>
        params.excludedSegments!.some((e) => e.trait === reqEx.trait && e.value === reqEx.value)
      )
    ) {
      return failNeedsHuman(`Requested excludedSegments drop signed budget exclusions.`);
    }

    // Check required proofs
    if (budget.spec.requiredProof.proofGatePass) {
      const latestProof = getLatestProofForFlag(params.db, params.flag);
      if (!latestProof || !latestProof.passed) {
        return failNeedsHuman(
          `Proof gate must pass before raising exposure inside budget (${latestProof?.summaryText || "no proof run yet"}).`
        );
      }
    }
    if (budget.spec.requiredProof.shadowMinRuns > 0) {
      const shadowStats = computeShadowAnalytics(rel);
      if (shadowStats.totalShadowSamples < budget.spec.requiredProof.shadowMinRuns) {
        return failNeedsHuman(
          `Shadow run minimum not met (${shadowStats.totalShadowSamples}/${budget.spec.requiredProof.shadowMinRuns}).`
        );
      }
    }
    if (budget.spec.requiredProof.zeroConfirmedRegressions && rel.confirmedUserIds.length > 0) {
      return failNeedsHuman(
        `Zero confirmed regressions required (${rel.confirmedUserIds.length} observed).`
      );
    }

    // Check hold time
    if (budget.lastStepAt && budget.spec.stepPolicy.minHoldMinutes > 0) {
      const elapsedMs = nowMs - Date.parse(budget.lastStepAt);
      const minHoldMs = budget.spec.stepPolicy.minHoldMinutes * 60_000;
      if (elapsedMs < minHoldMs) {
        return {
          applied: false,
          status: "hold_wait",
          flag: params.flag,
          fromPct,
          toPct: fromPct,
          reason: `Hold window active (${Math.ceil((minHoldMs - elapsedMs) / 1000)}s remaining of ${budget.spec.stepPolicy.minHoldMinutes}m).`,
          approvalUrl,
          budget,
        };
      }
    }

    // Passed all G7 checks: compute who-moves baseline, push atomically via Flagsmith CLI, verify convergence
    const nextAllowed = budget.spec.allowedSegments;
    const nextExcluded = budget.spec.excludedSegments;
    const preview = await computeWhoMovesPreview({
      flag: params.flag,
      db: params.db,
      proposed: {
        mode: "live",
        exposurePct: targetPct,
        allowedSegments: nextAllowed,
        excludedSegments: nextExcluded,
      },
    });
    const updated = pushSettingsVersion(
      rel,
      {
        mode: "live",
        exposurePct: targetPct,
        allowedSegments: nextAllowed,
        excludedSegments: nextExcluded,
      },
      actor
    );
    if (!rel.featureId) {
      const prov = await params.sync.ensureReleaseProvisioned(params.flag);
      rel.featureId = prov.featureId;
      rel.mvOptionId = prov.mvOptionId;
      rel.experimentId = prov.experimentId;
    }
    await params.sync.pushFlagConfig(params.flag, rel.featureId, serializeSettingsForFlagsmith(updated));
    rel.lastFlagsmithPushAt = updated.updatedAt;

    const verification = await verifyExposureConvergence({
      flag: params.flag,
      db: params.db,
      baselineOnNext: preview.currentlyOnNext,
      expectedMoved: preview.movingToNextCount,
    });

    const stepTimeIso = new Date(nowMs).toISOString();
    budget.lastStepAt = stepTimeIso;
    budget.stepsUsed.push({
      id: crypto.randomUUID(),
      timestamp: stepTimeIso,
      fromPct,
      toPct: targetPct,
      actor,
      mode: "inside_budget",
      verified: verification.status !== "mismatch",
      verificationMessage: verification.message,
    });

    appendAuditLog(params.db, {
      flag: params.flag,
      category: "settings",
      action: "budget_step",
      actor,
      actorRole: params.keyRecord?.scope || "jumpmaster",
      detail: `Inside signed budget '${budget.spec.id}' (max ${budget.spec.maxExposurePct}%): ${fromPct}% -> ${targetPct}% (${verification.message})`,
    });
    recordBudgetActivity(params.db, {
      flag: params.flag,
      stepType: "setup",
      what: `Increased exposure ${fromPct}% -> ${targetPct}% for '${params.flag}' (inside budget, did it alone)`,
      why: verification.message,
      evidence: `Budget ${budget.spec.id}: ${targetPct}% / ${budget.spec.maxExposurePct}%`,
      flagsmithCliCommand: `flagsmith api /api/v1/environments/{env}/featurestates/${rel.featureId ?? 1}/ -X PATCH (exposurePct=${targetPct})`,
      actor,
      budgetStatus: "inside_budget",
    });

    return {
      applied: true,
      status: "applied_inside_budget",
      flag: params.flag,
      fromPct,
      toPct: targetPct,
      reason: `Applied ${fromPct}% -> ${targetPct}% within signed budget (${budget.spec.maxExposurePct}% max).`,
      budget,
      whoMoves: preview,
      verification,
    };
  });
}

/**
 * Revoke active budget immediately upon a confirmed server-side regression (or corroborated browser regression)
 * and lower exposure one level cleanly. Never triggered by forged browser events alone.
 */
export async function revokeBudgetOnConfirmedRegression(
  db: ParachuteDbState,
  sync: FlagsmithSyncAdapter,
  flag: string,
  reason: string
): Promise<SignedAutonomyBudget | null> {
  const budget = db.budgets?.[flag];
  const rel = db.releases?.[flag];
  if (!budget || budget.status !== "active") return null;

  const nowIso = new Date().toISOString();
  budget.status = "revoked";
  budget.revokedAt = nowIso;
  budget.revokedReason = reason;

  if (rel) {
    const curPct = rel.settings.mode === "released" ? 100 : rel.settings.exposurePct ?? 100;
    const loweredPct = curPct > 25 ? 25 : curPct > 10 ? 5 : 0;
    const loweredMode: ParachuteMode =
      loweredPct === 0 ? (rel.settings.mode === "live" ? "shadow" : "off") : "live";
    const updated = pushSettingsVersion(
      rel,
      { mode: loweredMode, exposurePct: loweredPct },
      "parachute-budget-revoker"
    );
    await sync.pushFlagConfig(flag, rel.featureId, serializeSettingsForFlagsmith(updated));
    rel.lastFlagsmithPushAt = updated.updatedAt;
  }

  appendAuditLog(db, {
    flag,
    category: "escalation",
    action: "budget_revoked",
    actor: "parachute-brain",
    actorRole: "system",
    detail: `Revoked signed budget '${budget.spec.id}' after confirmed regression: ${reason}`,
  });
  recordBudgetActivity(db, {
    flag,
    stepType: "lower_risk",
    what: `Revoked autonomy budget for '${flag}' & lowered exposure`,
    why: reason,
    evidence: "Guarantee G7: confirmed regression revokes budget immediately",
    actor: "parachute-brain",
    budgetStatus: "needs_human",
  });

  return budget;
}
