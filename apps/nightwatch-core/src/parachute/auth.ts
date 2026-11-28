import type * as http from "node:http";
import { MODE_RISK_RANK, authenticateApiKey, consumeConfirmationToken } from "./store.js";
import type {
  ParachuteApiKeyRecord,
  ParachuteDbState,
  ParachuteKeyScope,
  ParachuteMode,
  ParachuteSettings,
} from "./types.js";

export class ParachuteAuthError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.name = "ParachuteAuthError";
    this.statusCode = statusCode;
  }
}

export function extractParachuteKey(
  req: Pick<http.IncomingMessage, "headers">
): string | undefined {
  const xKey = req.headers["x-parachute-key"];
  if (typeof xKey === "string" && xKey.trim()) return xKey.trim();
  if (Array.isArray(xKey) && xKey[0]?.trim()) return xKey[0].trim();

  const auth = req.headers.authorization;
  if (typeof auth === "string" && auth.trim()) {
    return auth.trim().replace(/^Bearer\s+/i, "");
  }
  return undefined;
}

export function requireScopedKey(
  db: ParachuteDbState,
  rawKey: string | undefined,
  allowedScopes: ParachuteKeyScope[]
): ParachuteApiKeyRecord {
  const rec = authenticateApiKey(db, rawKey);
  if (!rec) {
    throw new ParachuteAuthError(401, "Missing or invalid Parachute API key.");
  }
  if (!allowedScopes.includes(rec.scope)) {
    throw new ParachuteAuthError(
      403,
      `Forbidden: key scope '${rec.scope}' lacks required scope (${allowedScopes.join(" | ")}).`
    );
  }
  return rec;
}

export function assertKeyOwnsFlag(
  keyRecord: ParachuteApiKeyRecord,
  flag: string,
  releaseProjectId?: number
): void {
  if (keyRecord.allowedFlags && keyRecord.allowedFlags.length > 0 && !keyRecord.allowedFlags.includes(flag)) {
    throw new ParachuteAuthError(
      403,
      `Forbidden: API key '${keyRecord.name}' is not authorized for flag '${flag}'.`
    );
  }
  if (releaseProjectId !== undefined && keyRecord.projectId !== releaseProjectId) {
    throw new ParachuteAuthError(
      403,
      `Forbidden: API key belongs to project #${keyRecord.projectId}, cannot ingest/modify flag '${flag}' owned by project #${releaseProjectId}.`
    );
  }
}

interface RateBucket {
  windowStartMs: number;
  count: number;
}

export class IngestRateLimiter {
  private readonly keyBuckets = new Map<string, RateBucket>();
  private readonly identityBuckets = new Map<string, RateBucket>();
  private readonly windowMs = 60_000;

  checkAndConsume(params: {
    keyId: string;
    flag: string;
    identityCounts: Map<string, number>;
    maxPerKeyPerMin?: number;
    maxPerIdentityPerMin?: number;
    nowMs?: number;
  }): { allowed: boolean; reason?: string } {
    const now = params.nowMs ?? Date.now();
    const maxKey =
      params.maxPerKeyPerMin ?? parseInt(process.env.PARACHUTE_MAX_EVENTS_PER_KEY_PER_MIN || "2000", 10);
    const maxId =
      params.maxPerIdentityPerMin ?? parseInt(process.env.PARACHUTE_MAX_EVENTS_PER_IDENTITY_PER_MIN || "30", 10);

    // Bounded cleanup if maps grow
    if (this.identityBuckets.size > 20_000) {
      for (const [k, b] of this.identityBuckets.entries()) {
        if (now - b.windowStartMs >= this.windowMs) this.identityBuckets.delete(k);
      }
      if (this.identityBuckets.size > 20_000) this.identityBuckets.clear();
    }

    let totalIncoming = 0;
    for (const c of params.identityCounts.values()) totalIncoming += c;

    const kb = this.keyBuckets.get(params.keyId);
    const activeKeyCount = kb && now - kb.windowStartMs < this.windowMs ? kb.count : 0;
    if (activeKeyCount + totalIncoming > maxKey) {
      return {
        allowed: false,
        reason: `Ingest rate limit exceeded for key (${activeKeyCount + totalIncoming}/${maxKey} events/min).`,
      };
    }

    for (const [identity, inc] of params.identityCounts.entries()) {
      const ik = `${params.keyId}:${params.flag}:${identity}`;
      const ib = this.identityBuckets.get(ik);
      const activeIdCount = ib && now - ib.windowStartMs < this.windowMs ? ib.count : 0;
      if (activeIdCount + inc > maxId) {
        return {
          allowed: false,
          reason: `Ingest rate limit exceeded for identity '${identity}' (${activeIdCount + inc}/${maxId} events/min).`,
        };
      }
    }

    // Commit consumed counts
    if (!kb || now - kb.windowStartMs >= this.windowMs) {
      this.keyBuckets.set(params.keyId, { windowStartMs: now, count: totalIncoming });
    } else {
      kb.count += totalIncoming;
    }

    for (const [identity, inc] of params.identityCounts.entries()) {
      const ik = `${params.keyId}:${params.flag}:${identity}`;
      const ib = this.identityBuckets.get(ik);
      if (!ib || now - ib.windowStartMs >= this.windowMs) {
        this.identityBuckets.set(ik, { windowStartMs: now, count: inc });
      } else {
        ib.count += inc;
      }
    }

    return { allowed: true };
  }
}

export function lowerModeOneLevel(mode: ParachuteMode): ParachuteMode {
  if (mode === "released") return "live";
  if (mode === "live") return "shadow";
  return "off";
}

export function isRiskRaisingPatch(
  current: ParachuteSettings,
  patch: Partial<ParachuteSettings>
): { raising: boolean; reason?: string } {
  if (patch.mode && MODE_RISK_RANK[patch.mode] > MODE_RISK_RANK[current.mode]) {
    return {
      raising: true,
      reason: `Raising mode from '${current.mode}' to '${patch.mode}' increases exposure risk.`,
    };
  }
  if (
    patch.shadowSample !== undefined &&
    patch.shadowSample > current.shadowSample &&
    current.mode === "shadow"
  ) {
    return {
      raising: true,
      reason: `Increasing shadowSample (${current.shadowSample} -> ${patch.shadowSample}) increases candidate execution.`,
    };
  }
  if (patch.autoActions) {
    if (
      patch.autoActions.confirmedUsers !== undefined &&
      patch.autoActions.confirmedUsers > current.autoActions.confirmedUsers
    ) {
      return {
        raising: true,
        reason: `Increasing confirmedUsers threshold (${current.autoActions.confirmedUsers} -> ${patch.autoActions.confirmedUsers}) delays safety stops.`,
      };
    }
    if (
      patch.autoActions.regressionRatePct !== undefined &&
      patch.autoActions.regressionRatePct > current.autoActions.regressionRatePct
    ) {
      return {
        raising: true,
        reason: `Increasing regressionRatePct (${current.autoActions.regressionRatePct}% -> ${patch.autoActions.regressionRatePct}%) delays safety stops.`,
      };
    }
  }
  return { raising: false };
}

/**
 * Enforces SPEC Mechanism 7 / G5 + P2.1 Human Session / Confirmation Boundary:
 * - Browser & ingest keys cannot modify release controls.
 * - Agent keys can ONLY lower risk (lower_mode, quarantine, stop_segment, sweep).
 * - Raising risk requires a human confirmation flow (one-time confirmationToken from Dashboard
 *   Approve modal showing 'what changes, for whom'); NEVER an API key of any scope alone (including admin).
 */
export function enforceAsymmetricRiskControl(params: {
  db: ParachuteDbState;
  flag: string;
  keyRecord: ParachuteApiKeyRecord | null;
  isLocalhostHuman?: boolean;
  actionType:
    | "settings_patch"
    | "settings_undo"
    | "lower_mode"
    | "quarantine"
    | "stop_segment"
    | "raise_risk"
    | "unquarantine"
    | "promote";
  currentSettings?: ParachuteSettings;
  nextSettingsPatch?: Partial<ParachuteSettings>;
  approverHuman?: string;
  confirmationToken?: string;
}): { isRiskRaising: boolean; confirmedByHuman?: string } {
  const { db, flag, keyRecord, actionType, currentSettings, nextSettingsPatch, approverHuman, confirmationToken } =
    params;

  if (keyRecord && (keyRecord.scope === "ingest" || keyRecord.scope === "browser")) {
    throw new ParachuteAuthError(
      403,
      `G5 violation: '${keyRecord.scope}' keys cannot modify release controls.`
    );
  }

  let isRiskRaising =
    actionType === "raise_risk" || actionType === "unquarantine" || actionType === "promote";
  let raisingReason = `Action '${actionType}' increases release risk.`;
  let targetMode: ParachuteMode | undefined = nextSettingsPatch?.mode;

  if ((actionType === "settings_patch" || actionType === "settings_undo") && currentSettings && nextSettingsPatch) {
    const check = isRiskRaisingPatch(currentSettings, nextSettingsPatch);
    if (check.raising) {
      isRiskRaising = true;
      raisingReason = check.reason || raisingReason;
    }
  }

  if (keyRecord?.scope === "agent" && isRiskRaising) {
    throw new ParachuteAuthError(
      403,
      `G5 violation: agent keys can only lower risk. ${raisingReason}`
    );
  }
  if (keyRecord?.scope === "agent" && actionType === "settings_undo" && !nextSettingsPatch) {
    throw new ParachuteAuthError(
      403,
      "G5 violation: agent keys cannot undo settings blindly."
    );
  }

  if (!isRiskRaising) {
    if (!keyRecord && !params.isLocalhostHuman) {
      throw new ParachuteAuthError(401, "Missing API key.");
    }
    return { isRiskRaising: false };
  }

  // Risk-raising path: NEVER allowed with any API key alone (even admin)!
  // Must present an unconsumed one-time confirmationToken minted by Dashboard 'Approve' flow.
  if (!approverHuman || !approverHuman.trim()) {
    throw new ParachuteAuthError(
      403,
      `G5 violation: ${raisingReason} Raising risk requires Dashboard Approve flow with human 'approver' and one-time 'confirmationToken' (no API key alone).`
    );
  }
  if (!confirmationToken || !confirmationToken.trim()) {
    throw new ParachuteAuthError(
      403,
      `G5 violation: API keys (including admin) cannot raise risk alone. Present the one-time 'confirmationToken' from the Dashboard 'Approve' flow.`
    );
  }
  const consumed = consumeConfirmationToken(db, {
    token: confirmationToken.trim(),
    flag,
    approver: approverHuman.trim(),
    targetMode,
  });
  if (!consumed) {
    throw new ParachuteAuthError(
      403,
      "G5 violation: Invalid, expired, mismatched, or already-used confirmationToken from Dashboard 'Approve' flow."
    );
  }

  return { isRiskRaising: true, confirmedByHuman: consumed.approver };
}
