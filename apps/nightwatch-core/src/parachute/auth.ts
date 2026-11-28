import type * as http from "node:http";
import { MODE_RISK_RANK, authenticateApiKey } from "./store.js";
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
 * Enforces SPEC Mechanism 7 / G5:
 * - Agent keys can ONLY lower risk (lower_mode, quarantine, stop_segment, sweep).
 * - Any risk-raising settings update or action is rejected with 403 for agent keys,
 *   and requires admin scope + human approver identity.
 */
export function enforceAsymmetricRiskControl(params: {
  keyRecord: ParachuteApiKeyRecord;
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
}): void {
  const { keyRecord, actionType, currentSettings, nextSettingsPatch, approverHuman } = params;

  if (keyRecord.scope === "ingest") {
    throw new ParachuteAuthError(403, "G5 violation: ingest keys cannot modify release controls.");
  }

  if (keyRecord.scope === "agent") {
    if (actionType === "raise_risk" || actionType === "unquarantine" || actionType === "promote") {
      throw new ParachuteAuthError(
        403,
        `G5 violation: agent keys can only lower risk ('${actionType}' rejected; human approver required).`
      );
    }
    if (actionType === "settings_undo") {
      throw new ParachuteAuthError(
        403,
        "G5 violation: agent keys cannot undo settings blindly; only lower-risk actions are permitted."
      );
    }
    if (actionType === "settings_patch" && currentSettings && nextSettingsPatch) {
      const check = isRiskRaisingPatch(currentSettings, nextSettingsPatch);
      if (check.raising) {
        throw new ParachuteAuthError(
          403,
          `G5 violation: agent keys can only lower risk. ${check.reason}`
        );
      }
    }
    return;
  }

  // Admin scope: raising risk also requires an explicit human actor name
  if (actionType === "raise_risk" || actionType === "promote") {
    if (!approverHuman || !approverHuman.trim()) {
      throw new ParachuteAuthError(
        403,
        "G5 violation: raising risk requires a logged-in human approver (approver)."
      );
    }
  }
  if (actionType === "settings_patch" && currentSettings && nextSettingsPatch) {
    const check = isRiskRaisingPatch(currentSettings, nextSettingsPatch);
    if (check.raising && (!approverHuman || !approverHuman.trim())) {
      throw new ParachuteAuthError(
        403,
        `G5 violation: ${check.reason} Human 'approver' identity is required.`
      );
    }
  }
}
