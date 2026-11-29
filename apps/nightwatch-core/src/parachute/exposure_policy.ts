import { lowerModeOneLevel, ParachuteAuthError } from "./auth.js";
import { performRiskAction, updateReleaseSettings } from "./brain.js";
import { getActiveBudgetForFlag, requestExposure } from "./budget.js";
import type { FlagsmithSyncAdapter } from "./flagsmith_sync.js";
import { appendAuditLog, ensureReleaseRecord } from "./store.js";
import type {
  ParachuteApiKeyRecord,
  ParachuteDbState,
  ParachuteMode,
  RequestExposureResult,
  SegmentRuleSpec,
  UserAccountRecord,
} from "./types.js";

export type ExposureInterfaceName = "dashboard" | "cli" | "mcp" | "chat" | "github_action";

export interface UnifiedExposureDecisionInput {
  interfaceName: ExposureInterfaceName;
  db: ParachuteDbState;
  sync: FlagsmithSyncAdapter;
  flag: string;
  direction?: "lower" | "raise";
  targetPct?: number;
  targetMode?: ParachuteMode;
  lowerAction?: "lower_mode" | "quarantine" | "stop_segment";
  allowedSegments?: SegmentRuleSpec[];
  excludedSegments?: SegmentRuleSpec[];
  identity?: string;
  trait?: string;
  value?: string;
  reason?: string;
  actor?: string;
  keyRecord?: ParachuteApiKeyRecord | null;
  sessionUser?: UserAccountRecord | null;
  passkeyAssertion?: { challengeId?: string; response?: any };
  overrideReason?: string;
  dashboardBaseUrl?: string;
  nowMs?: number;
}

export interface UnifiedExposureDecisionResult {
  allowed: boolean;
  direction: "lower" | "raise";
  interfaceName: ExposureInterfaceName;
  applied: boolean;
  mode: ParachuteMode;
  exposurePct: number;
  status: string;
  reason: string;
  approvalUrl?: string;
  exposureResult?: RequestExposureResult;
}

/**
 * Single canonical Exposure Policy module used by EVERY interface
 * (Dashboard HTTP, CLI, MCP, Chat, and GitHub Action).
 *
 * Rule (G5 + G7):
 * - Lowering exposure or risk (off/shadow/quarantine/segment-stop/lower %) is ALWAYS allowed.
 * - Raising exposure or risk ONLY succeeds inside an active passkey-signed autonomy budget (W2)
 *   OR with a fresh bound WebAuthn passkey assertion verified server-side.
 */
export async function enforceUnifiedExposurePolicy(
  input: UnifiedExposureDecisionInput
): Promise<UnifiedExposureDecisionResult> {
  const rel = ensureReleaseRecord(input.db, input.flag, input.keyRecord?.projectId ?? 1);
  const fromPct =
    rel.settings.mode === "released"
      ? 100
      : rel.settings.mode === "live"
        ? (rel.settings.exposurePct ?? 100)
        : 0;

  if (input.keyRecord && (input.keyRecord.scope === "browser" || input.keyRecord.scope === "ingest")) {
    throw new ParachuteAuthError(
      403,
      `[${input.interfaceName}] Forbidden: '${input.keyRecord.scope}' API keys cannot change exposure.`
    );
  }

  // Explicit lower-risk actions (lower_mode / quarantine / stop_segment)
  if (input.lowerAction) {
    const updatedRel = await performRiskAction({
      db: input.db,
      sync: input.sync,
      flag: input.flag,
      action: input.lowerAction,
      keyRecord: input.keyRecord ?? null,
      sessionUser: input.sessionUser,
      passkeyAssertion: input.passkeyAssertion,
      reason: input.reason || `[${input.interfaceName}] lower risk`,
      identity: input.identity,
      trait: input.trait,
      value: input.value,
    });
    appendAuditLog(input.db, {
      flag: input.flag,
      category: "security",
      action: `policy_${input.lowerAction}`,
      actor: input.sessionUser?.username || input.keyRecord?.name || input.actor || input.interfaceName,
      actorRole: input.interfaceName,
      detail: `Interface '${input.interfaceName}' lowered risk (${input.lowerAction}): ${input.reason || "autonomous containment"}`,
    });
    return {
      allowed: true,
      direction: "lower",
      interfaceName: input.interfaceName,
      applied: true,
      mode: updatedRel.settings.mode,
      exposurePct: updatedRel.settings.exposurePct ?? (updatedRel.settings.mode === "released" ? 100 : 0),
      status: "lowered",
      reason: updatedRel.healthReason || `Lowered risk via ${input.lowerAction}.`,
    };
  }

  // Compute target pct / mode
  let resolvedPct = input.targetPct;
  if (resolvedPct === undefined && input.targetMode) {
    resolvedPct =
      input.targetMode === "released"
        ? 100
        : input.targetMode === "live"
          ? (rel.settings.exposurePct && rel.settings.exposurePct > 0 ? rel.settings.exposurePct : 100)
          : 0;
  }
  const targetPct = Math.max(0, Math.min(100, resolvedPct ?? fromPct));
  const isRaisingMode =
    input.targetMode === "released" ||
    (input.targetMode === "live" && (rel.settings.mode === "off" || rel.settings.mode === "shadow")) ||
    (input.targetMode === "shadow" && rel.settings.mode === "off");
  const isLower =
    input.direction === "lower" ||
    (!isRaisingMode && targetPct <= fromPct && input.targetMode !== "released");

  if (isLower && input.targetMode && input.targetMode !== "live" && targetPct === 0) {
    const nextMode: ParachuteMode = input.targetMode ?? lowerModeOneLevel(rel.settings.mode);
    const updated = await updateReleaseSettings({
      db: input.db,
      sync: input.sync,
      flag: input.flag,
      patch: { mode: nextMode, exposurePct: 0 },
      keyRecord: input.keyRecord ?? null,
      sessionUser: input.sessionUser,
      passkeyAssertion: input.passkeyAssertion,
      overrideReason: input.overrideReason,
    });
    return {
      allowed: true,
      direction: "lower",
      interfaceName: input.interfaceName,
      applied: true,
      mode: updated.mode,
      exposurePct: updated.exposurePct ?? 0,
      status: "lowered",
      reason: `Lowered mode to '${nextMode}' (0% exposure) via ${input.interfaceName}.`,
    };
  }

  // Delegate exposure percentage changes (and all raises) to the atomic G7 requestExposure gate
  const sourceMap: Record<ExposureInterfaceName, "http" | "cli" | "mcp" | "chat" | "agent"> = {
    dashboard: "http",
    cli: "cli",
    mcp: "mcp",
    chat: "chat",
    github_action: "agent",
  };
  const expRes = await requestExposure({
    db: input.db,
    sync: input.sync,
    flag: input.flag,
    targetPct,
    targetMode: input.targetMode,
    allowedSegments: input.allowedSegments,
    excludedSegments: input.excludedSegments,
    actor: input.actor || input.interfaceName,
    keyRecord: input.keyRecord,
    sessionUser: input.sessionUser,
    passkeyAssertion: input.passkeyAssertion,
    overrideReason: input.overrideReason,
    dashboardBaseUrl: input.dashboardBaseUrl,
    nowMs: input.nowMs,
    source: sourceMap[input.interfaceName],
  });

  const updatedRel = ensureReleaseRecord(input.db, input.flag, 1);
  return {
    allowed: expRes.applied,
    direction: isLower ? "lower" : "raise",
    interfaceName: input.interfaceName,
    applied: expRes.applied,
    mode: updatedRel.settings.mode,
    exposurePct: updatedRel.settings.exposurePct ?? (updatedRel.settings.mode === "released" ? 100 : 0),
    status: expRes.status,
    reason: expRes.reason,
    approvalUrl: expRes.approvalUrl,
    exposureResult: expRes,
  };
}

export function describeCurrentExposurePolicy(db: ParachuteDbState, flag: string, nowMs = Date.now()) {
  const rel = db.releases[flag];
  const budget = getActiveBudgetForFlag(db, flag, nowMs);
  return {
    flag,
    mode: rel?.settings.mode ?? "off",
    exposurePct: rel?.settings.exposurePct ?? 0,
    activeBudget: budget
      ? {
          id: budget.spec.id,
          maxExposurePct: budget.spec.maxExposurePct,
          expiresAt: budget.spec.expiresAt,
          strictMode: Boolean(budget.spec.strictMode),
        }
      : null,
  };
}
