import { getActiveBudgetForFlag } from "./budget.js";
import { toCompanionFlagName } from "./flagsmith_sync.js";
import { getActiveQuarantines } from "./store.js";
import type { ParachuteDbState, ParachuteMode, ReleaseRecord } from "./types.js";

function computeIdentityBucketPct(flag: string, identity: string): number {
  let h = 2166136261;
  const key = `${flag}:${identity}`;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10_000) / 100;
}

export interface ExplainUserFlagView {
  flag: string;
  companionFlag: string;
  mode: ParachuteMode;
  healthStatus: "healthy" | "unhealthy";
  variantReceived: "next" | "current" | "shadow_current";
  why: string;
  quarantine: { reason: string; expiresAt: string; source?: string } | null;
  segmentStop: { trait: string; value: string; reason: string } | null;
  budgetBucket: {
    bucketPct: number;
    exposurePct: number;
    activeBudgetMaxPct: number | null;
    budgetExpiresAt: string | null;
    budgetStatus: string | null;
    inBucket: boolean;
  };
  events: Array<{
    id: string;
    timestamp: string;
    kind: string;
    mode: string;
    reason?: string;
    errorMessage?: string;
    latencyMs?: number;
  }>;
}

export interface ExplainUserReport {
  identity: string;
  traits: Record<string, string | number | boolean>;
  generatedAt: string;
  flags: ExplainUserFlagView[];
  totalEventsForIdentity: number;
}

function evaluateFlagForIdentity(
  rel: ReleaseRecord,
  db: ParachuteDbState,
  identity: string,
  traits: Record<string, string | number | boolean>
): ExplainUserFlagView {
  const companionFlag = toCompanionFlagName(rel.flag);
  const mode = rel.settings.mode;
  const activeBudget = getActiveBudgetForFlag(db, rel.flag) ?? db.budgets?.[rel.flag] ?? null;
  const bucketPct = computeIdentityBucketPct(rel.flag, identity);
  const exposurePct = mode === "released" ? 100 : mode === "live" ? (rel.settings.exposurePct ?? 100) : 0;

  const q = getActiveQuarantines(rel).find((item) => item.identity === identity) ?? null;
  const effectiveTraits = { ...(q?.traits ?? {}), ...traits };

  const segStop =
    rel.segmentStops.find(
      (s) => s.active && String(effectiveTraits?.[s.trait] ?? "") === String(s.value)
    ) ?? null;

  const excludedHit = (rel.settings.excludedSegments ?? []).find(
    (rule) => String(effectiveTraits?.[rule.trait] ?? "") === String(rule.value)
  );
  const allowedList = rel.settings.allowedSegments ?? [];
  const allowedOk =
    allowedList.length === 0 ||
    allowedList.some((rule) => String(effectiveTraits?.[rule.trait] ?? "") === String(rule.value));

  const inBucket = bucketPct < exposurePct;

  let variantReceived: ExplainUserFlagView["variantReceived"] = "current";
  let why = "";

  if (q) {
    variantReceived = "current";
    why = `Quarantined until ${q.expiresAt} (${q.reason})`;
  } else if (segStop) {
    variantReceived = "current";
    why = `Blocked by segment stop '${segStop.trait}=${segStop.value}' (${segStop.reason})`;
  } else if (mode === "off") {
    variantReceived = "current";
    why = `Flag mode is 'off' -> 100% routed to current().`;
  } else if (mode === "shadow") {
    variantReceived = "shadow_current";
    why = `Flag mode is 'shadow' -> shadow compares next() silently; user receives current().`;
  } else if (excludedHit) {
    variantReceived = "current";
    why = `Excluded segment '${excludedHit.trait}=${excludedHit.value}' -> kept on current().`;
  } else if (!allowedOk) {
    variantReceived = "current";
    why = `Traits do not match allowedSegments (${allowedList.map((r) => `${r.trait}=${r.value}`).join(", ")}) -> kept on current().`;
  } else if (mode === "released") {
    variantReceived = "next";
    why = `Flag mode is 'released' (100%) -> routed to next().`;
  } else if (!inBucket) {
    variantReceived = "current";
    why = `Deterministic bucket ${bucketPct.toFixed(2)}% >= exposurePct ${exposurePct}% (budget max ${activeBudget?.spec.maxExposurePct ?? exposurePct}%) -> stays on current().`;
  } else {
    variantReceived = "next";
    why = `Mode 'live', eligible segment, bucket ${bucketPct.toFixed(2)}% < ${exposurePct}%${activeBudget ? ` (inside budget max ${activeBudget.spec.maxExposurePct}%)` : ""} -> receives next().`;
  }

  const events = (rel.recentStreamEvents ?? [])
    .filter((e) => e.identity === identity)
    .slice(-50)
    .map((e) => ({
      id: e.id,
      timestamp: e.timestamp,
      kind: e.kind,
      mode: e.mode,
      reason: e.reason,
      errorMessage: (e as any).errorMessage,
      latencyMs: e.latencyMs,
    }));

  return {
    flag: rel.flag,
    companionFlag,
    mode,
    healthStatus: rel.healthStatus,
    variantReceived,
    why,
    quarantine: q
      ? { reason: q.reason, expiresAt: q.expiresAt, source: q.source }
      : null,
    segmentStop: segStop
      ? { trait: segStop.trait, value: segStop.value, reason: segStop.reason }
      : null,
    budgetBucket: {
      bucketPct: Number(bucketPct.toFixed(2)),
      exposurePct,
      activeBudgetMaxPct: activeBudget ? activeBudget.spec.maxExposurePct : null,
      budgetExpiresAt: activeBudget ? activeBudget.spec.expiresAt : null,
      budgetStatus: activeBudget ? activeBudget.status : null,
      inBucket,
    },
    events,
  };
}

/**
 * Given an identity (and optional traits), inspect every pc_<flag>, its mode,
 * exact code variant served & why (segment, quarantine w/ reason & expiry, budget bucket),
 * plus that user's Parachute events.
 */
export function explainUserAcrossFlags(params: {
  db: ParachuteDbState;
  identity: string;
  traits?: Record<string, string | number | boolean>;
}): ExplainUserReport {
  const id = params.identity.trim();
  const traits = params.traits ?? {};
  const flags = Object.values(params.db.releases)
    .sort((a, b) => a.flag.localeCompare(b.flag))
    .map((rel) => evaluateFlagForIdentity(rel, params.db, id, traits));
  const totalEventsForIdentity = flags.reduce((sum, f) => sum + f.events.length, 0);

  return {
    identity: id,
    traits,
    generatedAt: new Date().toISOString(),
    flags,
    totalEventsForIdentity,
  };
}
