import crypto from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";
import { getEventsDbPool, nonSyntheticSqlPredicate } from "../events.js";
import { toCompanionFlagName } from "./flagsmith_sync.js";
import { getActiveQuarantines } from "./store.js";
import type {
  ParachuteDbState,
  ParachuteMode,
  ReleaseRecord,
  SampledRealIdentity,
  SegmentRuleSpec,
  WhoMovesConvergence,
  WhoMovesGroup,
  WhoMovesPreview,
} from "./types.js";

const require = createRequire(import.meta.url);
const flagsmithCjsEntry = require.resolve("@flagsmith/nodejs");
const flagsmithEngine = require(path.join(path.dirname(flagsmithCjsEntry), "flagsmith-engine/index.js")) as {
  getEvaluationResult: (context: any) => {
    flags: Record<string, { enabled: boolean; value: unknown; reason?: string }>;
    segments: Array<{ name: string }>;
  };
};

export interface ExposureEvalConfig {
  mode: ParachuteMode;
  exposurePct: number;
  allowedSegments: SegmentRuleSpec[];
  excludedSegments: SegmentRuleSpec[];
  quarantinedIds?: Set<string>;
}

function parseTraitsJson(raw: unknown): Record<string, string | number | boolean> {
  if (!raw) return {};
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, string | number | boolean>;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, string | number | boolean>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

export function recordObservedRealIdentity(
  db: ParachuteDbState,
  flag: string,
  identifier: string,
  traits: Record<string, string | number | boolean> | undefined,
  seenAt = new Date().toISOString()
): void {
  if (!identifier || identifier.startsWith("nw-synth-")) return;
  if (String(traits?.nightwatch_synthetic ?? "") === "true") return;
  if (!db.recentIdentities) db.recentIdentities = {};
  const list = (db.recentIdentities[flag] ??= []);
  const cleanTraits = { ...(traits ?? {}) };
  const existing = list.find((item) => item.identifier === identifier);
  if (existing) {
    existing.traits = { ...existing.traits, ...cleanTraits };
    existing.seenAt = seenAt;
    return;
  }
  list.push({ identifier, traits: cleanTraits, seenAt });
  if (list.length > 5000) {
    list.splice(0, list.length - 5000);
  }
}

/**
 * Sample recent non-synthetic real identities with traits (last 7 days, capped at 5,000)
 * from Postgres experimentation events merged with Core's recent telemetry identities.
 */
export async function sampleRecentRealIdentities(params: {
  flag: string;
  db: ParachuteDbState;
  days?: number;
  limit?: number;
  queryPg?: boolean;
}): Promise<SampledRealIdentity[]> {
  const days = Math.max(1, params.days ?? 7);
  const limit = Math.min(5000, Math.max(1, params.limit ?? 5000));
  const cutoffMs = Date.now() - days * 86_400_000;
  const byId = new Map<string, SampledRealIdentity>();

  for (const item of params.db.recentIdentities?.[params.flag] ?? []) {
    if (Date.parse(item.seenAt) >= cutoffMs) {
      byId.set(item.identifier, {
        identifier: item.identifier,
        traits: { ...item.traits },
        seenAt: item.seenAt,
      });
    }
  }

  // Include active release quarantines / confirmed / saved users if traits already observed
  const rel = params.db.releases?.[params.flag];
  if (rel) {
    for (const q of getActiveQuarantines(rel)) {
      if (!byId.has(q.identity) && q.identity && !q.identity.startsWith("nw-synth-")) {
        byId.set(q.identity, {
          identifier: q.identity,
          traits: { ...(q.traits ?? {}) },
          seenAt: q.createdAt,
        });
      }
    }
  }

  // Optionally query Flagsmith's Postgres experimentation event log (skip in isolated unit tests unless Postgres requested)
  const shouldQueryPg =
    params.queryPg ?? Boolean(process.env.POSTGRES_HOST || process.env.POSTGRES_DB);
  if (shouldQueryPg && byId.size < limit && !process.env.VITEST) {
    try {
      const pool = getEventsDbPool();
      const res = await pool.query<{ identifier: string; traits: unknown; ts: Date }>(
        `SELECT DISTINCT ON (identifier) identifier, traits, timestamp AS ts
         FROM experimentation_sdkexperimentationevent
         WHERE timestamp >= NOW() - ($1 || ' days')::interval
           AND ${nonSyntheticSqlPredicate()}
         ORDER BY identifier, timestamp DESC
         LIMIT $2`,
        [String(days), limit]
      );
      for (const row of res.rows) {
        if (!row.identifier || byId.has(row.identifier)) continue;
        byId.set(row.identifier, {
          identifier: row.identifier,
          traits: parseTraitsJson(row.traits),
          seenAt: new Date(row.ts).toISOString(),
        });
      }
    } catch {
      // Postgres unreachable in local dev or offline env: fall back cleanly to Core telemetry cache
    }
  }

  return Array.from(byId.values()).slice(0, limit);
}

/**
 * Evaluate a single identity + traits under Flagsmith's own local-evaluation engine (`@flagsmith/nodejs`).
 */
export function evaluateConfigWithFlagsmithEngine(params: {
  flag: string;
  identity: SampledRealIdentity;
  config: ExposureEvalConfig;
}): boolean {
  const companion = toCompanionFlagName(params.flag);
  const cfg = params.config;

  if (cfg.mode === "off" || cfg.mode === "shadow" || cfg.exposurePct <= 0) {
    return false;
  }
  if (cfg.quarantinedIds?.has(params.identity.identifier)) {
    return false;
  }

  const pct = cfg.mode === "released" ? 100 : Math.max(0, Math.min(100, cfg.exposurePct));
  const hasAllowedFilter = cfg.allowedSegments.length > 0;
  const variantsIfExposed = [
    {
      key: "next",
      value: "next",
      weight: pct,
      priority: 1,
    },
  ];

  const segments: Record<string, any> = {};

  // Priority 0 exclusions (lowest numeric priority = highest precedence in Flagsmith)
  cfg.excludedSegments.forEach((rule, idx) => {
    const segKey = `excl_${idx}`;
    segments[segKey] = {
      key: segKey,
      name: `excl:${rule.trait}=${rule.value}`,
      metadata: { id: 100 + idx, source: "api" },
      rules: [
        {
          type: "ALL",
          rules: [],
          conditions: [{ property: rule.trait, operator: "EQUAL", value: String(rule.value) }],
        },
      ],
      overrides: [
        {
          key: companion,
          name: companion,
          enabled: true,
          value: "control",
          priority: idx,
          variants: [],
          metadata: { id: 1 },
        },
      ],
    };
  });

  // Priority 100+ allowlist segments
  cfg.allowedSegments.forEach((rule, idx) => {
    const segKey = `allow_${idx}`;
    segments[segKey] = {
      key: segKey,
      name: `allow:${rule.trait}=${rule.value}`,
      metadata: { id: 200 + idx, source: "api" },
      rules: [
        {
          type: "ALL",
          rules: [],
          conditions: [{ property: rule.trait, operator: "EQUAL", value: String(rule.value) }],
        },
      ],
      overrides: [
        {
          key: companion,
          name: companion,
          enabled: true,
          value: "control",
          priority: 100 + idx,
          variants: variantsIfExposed,
          metadata: { id: 1 },
        },
      ],
    };
  });

  const envKey = `parachute_${params.flag}`;
  const context = {
    environment: { key: envKey, name: "production" },
    identity: {
      identifier: params.identity.identifier,
      key: `${envKey}_${params.identity.identifier}`,
      traits: params.identity.traits ?? {},
    },
    segments,
    features: {
      [companion]: {
        key: companion,
        name: companion,
        enabled: true,
        value: "control",
        variants: hasAllowedFilter ? [] : variantsIfExposed,
        metadata: { id: 1 },
      },
    },
  };

  const result = flagsmithEngine.getEvaluationResult(context);
  return result.flags?.[companion]?.value === "next";
}

function getEffectiveConfigFromRelease(rel?: ReleaseRecord): ExposureEvalConfig {
  const settings = rel?.settings;
  const quarantinedIds = new Set<string>(
    rel ? getActiveQuarantines(rel).map((q) => q.identity) : []
  );
  const stopExclusions: SegmentRuleSpec[] = (rel?.segmentStops ?? [])
    .filter((s) => s.active)
    .map((s) => ({ trait: s.trait, value: s.value }));
  const mode: ParachuteMode = settings?.mode ?? "off";
  const exposurePct =
    mode === "released"
      ? 100
      : mode === "live"
        ? (settings?.exposurePct ?? 100)
        : 0;
  return {
    mode,
    exposurePct,
    allowedSegments: settings?.allowedSegments ?? [],
    excludedSegments: [...(settings?.excludedSegments ?? []), ...stopExclusions],
    quarantinedIds,
  };
}

function formatSegmentBucketLabel(traits: Record<string, string | number | boolean>): string {
  if (traits.user_type !== undefined) return `user_type=${String(traits.user_type)}`;
  if (traits.platform !== undefined) return `platform=${String(traits.platform)}`;
  const first = Object.entries(traits).find(
    ([k, v]) => !k.startsWith("nightwatch") && v !== undefined && v !== null
  );
  return first ? `${first[0]}=${String(first[1])}` : "(unsegmented)";
}

/**
 * Evaluate sampled real identities under CURRENT and PROPOSED configs via Flagsmith's local-eval engine,
 * returning total moving, counts per segment/trait, and up to 5 sample identities per group.
 */
export async function computeWhoMovesPreview(params: {
  flag: string;
  db: ParachuteDbState;
  proposed: {
    mode?: ParachuteMode;
    exposurePct: number;
    allowedSegments?: SegmentRuleSpec[];
    excludedSegments?: SegmentRuleSpec[];
  };
  identities?: SampledRealIdentity[];
  queryPg?: boolean;
}): Promise<WhoMovesPreview> {
  const rel = params.db.releases?.[params.flag];
  const currentCfg = getEffectiveConfigFromRelease(rel);
  const proposedCfg: ExposureEvalConfig = {
    mode: params.proposed.mode ?? (params.proposed.exposurePct > 0 ? "live" : "off"),
    exposurePct: Math.max(0, Math.min(100, params.proposed.exposurePct)),
    allowedSegments: params.proposed.allowedSegments ?? [],
    excludedSegments: [
      ...(params.proposed.excludedSegments ?? []),
      ...(rel?.segmentStops.filter((s) => s.active).map((s) => ({ trait: s.trait, value: s.value })) ?? []),
    ],
    quarantinedIds: currentCfg.quarantinedIds,
  };

  const sampled =
    params.identities ??
    (await sampleRecentRealIdentities({
      flag: params.flag,
      db: params.db,
      queryPg: params.queryPg,
    }));

  let currentlyOnNext = 0;
  let proposedOnNext = 0;
  let movingToNextCount = 0;
  let movingOffNextCount = 0;
  let stayingCount = 0;
  const sampleMovingIdentities: string[] = [];
  const sampleStayingIdentities: string[] = [];
  const groupMap = new Map<string, WhoMovesGroup>();

  for (const idRec of sampled) {
    const curNext = evaluateConfigWithFlagsmithEngine({
      flag: params.flag,
      identity: idRec,
      config: currentCfg,
    });
    const propNext = evaluateConfigWithFlagsmithEngine({
      flag: params.flag,
      identity: idRec,
      config: proposedCfg,
    });

    if (curNext) currentlyOnNext += 1;
    if (propNext) proposedOnNext += 1;
    const movesToNext = !curNext && propNext;
    const movesOffNext = curNext && !propNext;
    if (movesToNext) {
      movingToNextCount += 1;
      if (sampleMovingIdentities.length < 5) sampleMovingIdentities.push(idRec.identifier);
    } else if (movesOffNext) {
      movingOffNextCount += 1;
    } else {
      stayingCount += 1;
      if (sampleStayingIdentities.length < 5) sampleStayingIdentities.push(idRec.identifier);
    }

    const segKey = formatSegmentBucketLabel(idRec.traits);
    let grp = groupMap.get(segKey);
    if (!grp) {
      grp = {
        segmentKey: segKey,
        total: 0,
        currentlyOnNext: 0,
        proposedOnNext: 0,
        movingToNext: 0,
        movingOffNext: 0,
        staying: 0,
        sampleMovingIdentities: [],
        sampleStayingIdentities: [],
      };
      groupMap.set(segKey, grp);
    }
    grp.total += 1;
    if (curNext) grp.currentlyOnNext += 1;
    if (propNext) grp.proposedOnNext += 1;
    if (movesToNext) {
      grp.movingToNext += 1;
      if (grp.sampleMovingIdentities.length < 5) grp.sampleMovingIdentities.push(idRec.identifier);
    } else if (movesOffNext) {
      grp.movingOffNext += 1;
    } else {
      grp.staying += 1;
      if (grp.sampleStayingIdentities.length < 5) grp.sampleStayingIdentities.push(idRec.identifier);
    }
  }

  const bySegment = Array.from(groupMap.values()).sort((a, b) => b.total - a.total);
  const hashPayload = {
    flag: params.flag,
    sampledTotal: sampled.length,
    currentlyOnNext,
    proposedOnNext,
    movingToNextCount,
    movingOffNextCount,
    stayingCount,
    proposed: {
      mode: proposedCfg.mode,
      exposurePct: proposedCfg.exposurePct,
      allowedSegments: proposedCfg.allowedSegments,
      excludedSegments: proposedCfg.excludedSegments,
    },
    bySegment: bySegment.map((g) => ({
      segmentKey: g.segmentKey,
      total: g.total,
      movingToNext: g.movingToNext,
      staying: g.staying,
    })),
  };
  const previewHash = crypto
    .createHash("sha256")
    .update(JSON.stringify(hashPayload))
    .digest("hex");

  return {
    flag: params.flag,
    sampledTotal: sampled.length,
    currentlyOnNext,
    proposedOnNext,
    movingToNextCount,
    movingOffNextCount,
    stayingCount,
    bySegment,
    sampleMovingIdentities,
    sampleStayingIdentities,
    evaluatedByEngine: "flagsmith-engine",
    previewHash,
    generatedAt: new Date().toISOString(),
  };
}

/**
 * Verify observed real exposure convergence after applying a change.
 */
export async function verifyExposureConvergence(params: {
  flag: string;
  db: ParachuteDbState;
  baselineOnNext: number;
  expectedMoved: number;
  observedNextCount?: number;
}): Promise<WhoMovesConvergence> {
  const rel = params.db.releases?.[params.flag];
  const currentCfg = getEffectiveConfigFromRelease(rel);
  const reEvaluated = await computeWhoMovesPreview({
    flag: params.flag,
    db: params.db,
    proposed: {
      mode: currentCfg.mode,
      exposurePct: currentCfg.exposurePct,
      allowedSegments: currentCfg.allowedSegments,
      excludedSegments: currentCfg.excludedSegments,
    },
    queryPg: false,
  });

  const engineMoved = Math.max(0, reEvaluated.proposedOnNext - params.baselineOnNext);
  const observedMoved = params.observedNextCount ?? engineMoved;
  const expectedMoved = Math.max(0, params.expectedMoved);

  let status: WhoMovesConvergence["status"] = "converging";
  if (expectedMoved === 0 && observedMoved === 0) {
    status = "matched";
  } else if (expectedMoved > 0 && Math.abs(observedMoved - expectedMoved) <= Math.max(1, Math.ceil(expectedMoved * 0.15))) {
    status = "matched";
  } else if (observedMoved > expectedMoved * 2 + 5) {
    status = "mismatch";
  }

  const message = `expected ${expectedMoved}, moved ${observedMoved}, ${status}`;
  const result: WhoMovesConvergence = {
    flag: params.flag,
    expectedMoved,
    observedMoved,
    status,
    message,
    checkedAt: new Date().toISOString(),
  };
  if (rel) {
    rel.lastConvergence = result;
  }
  return result;
}
