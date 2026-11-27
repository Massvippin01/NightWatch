import type { NightwatchConfig, RolloutStageConfig } from "./config.js";
import {
  FlagsmithTargetingCleanup,
  createSegmentOverride,
  getEnvironmentIdByKey,
  getOrCreateIdentity,
  getOrCreateSegment,
  setIdentityOverride,
} from "./flagsmith.js";

export function sanitizeSegmentSlug(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
}

export function mergeTargetingCleanup(
  base: FlagsmithTargetingCleanup | undefined,
  addition: Partial<FlagsmithTargetingCleanup>
): FlagsmithTargetingCleanup {
  const cur: FlagsmithTargetingCleanup = {
    segmentIds: [...(base?.segmentIds ?? [])],
    featureSegmentIds: [...(base?.featureSegmentIds ?? [])],
    featureStateIds: [...(base?.featureStateIds ?? [])],
    identityOverrides: [...(base?.identityOverrides ?? [])],
  };

  for (const id of addition.segmentIds ?? []) {
    if (!cur.segmentIds.includes(id)) cur.segmentIds.push(id);
  }
  for (const id of addition.featureSegmentIds ?? []) {
    if (!cur.featureSegmentIds.includes(id)) cur.featureSegmentIds.push(id);
  }
  for (const id of addition.featureStateIds ?? []) {
    if (!cur.featureStateIds.includes(id)) cur.featureStateIds.push(id);
  }
  for (const ov of addition.identityOverrides ?? []) {
    if (
      !cur.identityOverrides.some(
        (e) => e.identityId === ov.identityId && e.featureStateId === ov.featureStateId
      )
    ) {
      cur.identityOverrides.push(ov);
    }
  }
  return cur;
}

/**
 * Provision pinned identities (always new version) and excluded identities/segments (always current version).
 * Track every created Flagsmith object so it can be deleted at end of release.
 */
export async function provisionInitialTargeting(params: {
  envApiKey: string;
  projectId: number;
  featureId: number;
  mvOptionId: number;
  featureName: string;
  cfg: Pick<NightwatchConfig, "pinnedIdentities" | "excludedIdentities" | "excludedSegments">;
}): Promise<FlagsmithTargetingCleanup> {
  const cleanup: FlagsmithTargetingCleanup = {
    segmentIds: [],
    featureSegmentIds: [],
    featureStateIds: [],
    identityOverrides: [],
  };

  const pinned = params.cfg.pinnedIdentities ?? [];
  const excludedIds = params.cfg.excludedIdentities ?? [];
  const excludedSegs = params.cfg.excludedSegments ?? [];

  if (pinned.length === 0 && excludedIds.length === 0 && excludedSegs.length === 0) {
    return cleanup;
  }

  const envId = await getEnvironmentIdByKey(params.envApiKey);

  for (const identifier of pinned) {
    const identityId = await getOrCreateIdentity(params.envApiKey, envId, identifier);
    const ov = await setIdentityOverride(params.envApiKey, identityId, {
      featureId: params.featureId,
      mvOptionId: params.mvOptionId,
      variant: "treatment",
    });
    cleanup.identityOverrides.push(ov);
  }

  for (const identifier of excludedIds) {
    const identityId = await getOrCreateIdentity(params.envApiKey, envId, identifier);
    const ov = await setIdentityOverride(params.envApiKey, identityId, {
      featureId: params.featureId,
      mvOptionId: params.mvOptionId,
      variant: "control",
    });
    cleanup.identityOverrides.push(ov);
  }

  for (const segSpec of excludedSegs) {
    const segName =
      segSpec.segment ||
      segSpec.name ||
      sanitizeSegmentSlug(
        `nw_excl_${params.featureName}_${segSpec.trait || "seg"}_${segSpec.value || "v"}`
      );
    const seg = await getOrCreateSegment(params.projectId, {
      name: segName,
      trait: segSpec.trait,
      operator: segSpec.operator || "EQUAL",
      value: segSpec.value,
    });
    if (seg.created) {
      cleanup.segmentIds.push(seg.segmentId);
    }
    const ov = await createSegmentOverride(params.envApiKey, params.featureId, {
      segmentId: seg.segmentId,
      mvOptionId: params.mvOptionId,
      variant: "control",
      priority: 0,
      envId,
    });
    cleanup.featureStateIds.push(ov.featureStateId);
    cleanup.featureSegmentIds.push(ov.featureSegmentId);
  }

  return cleanup;
}

/**
 * Activate a pre-experiment segment stage (e.g. internal, beta) by serving 100% new version to that segment.
 */
export async function activateStageSegmentOverride(params: {
  envApiKey: string;
  projectId: number;
  featureId: number;
  mvOptionId: number;
  featureName: string;
  stage: RolloutStageConfig;
  existingCleanup?: FlagsmithTargetingCleanup;
}): Promise<{
  cleanup: FlagsmithTargetingCleanup;
  segmentId: number;
  featureStateId: number;
  featureSegmentId: number;
}> {
  const envId = await getEnvironmentIdByKey(params.envApiKey);
  const segName =
    params.stage.segment ||
    sanitizeSegmentSlug(`nw_stage_${params.featureName}_${params.stage.name}`);
  const seg = await getOrCreateSegment(params.projectId, {
    name: segName,
    trait: params.stage.trait,
    operator: params.stage.operator || "EQUAL",
    value: params.stage.value,
  });

  const ov = await createSegmentOverride(params.envApiKey, params.featureId, {
    segmentId: seg.segmentId,
    mvOptionId: params.mvOptionId,
    variant: "treatment",
    allocation: 100,
    priority: 0,
    envId,
  });

  const cleanup = mergeTargetingCleanup(params.existingCleanup, {
    ...(seg.created ? { segmentIds: [seg.segmentId] } : {}),
    featureStateIds: [ov.featureStateId],
    featureSegmentIds: [ov.featureSegmentId],
  });

  return {
    cleanup,
    segmentId: seg.segmentId,
    featureStateId: ov.featureStateId,
    featureSegmentId: ov.featureSegmentId,
  };
}

/**
 * Apply a priority-0 segment override forcing the current version ("control") for a failing segment.
 */
export async function applyPartialRollbackOverride(params: {
  envApiKey: string;
  projectId: number;
  featureId: number;
  mvOptionId: number;
  featureName: string;
  trait: string;
  value: string;
  existingCleanup?: FlagsmithTargetingCleanup;
}): Promise<{
  cleanup: FlagsmithTargetingCleanup;
  segmentId: number;
  featureStateId: number;
  featureSegmentId: number;
}> {
  const envId = await getEnvironmentIdByKey(params.envApiKey);
  const segName = sanitizeSegmentSlug(
    `nw_rollback_${params.featureName}_${params.trait}_${params.value}`
  );
  const seg = await getOrCreateSegment(params.projectId, {
    name: segName,
    trait: params.trait,
    operator: "EQUAL",
    value: params.value,
  });

  const ov = await createSegmentOverride(params.envApiKey, params.featureId, {
    segmentId: seg.segmentId,
    mvOptionId: params.mvOptionId,
    variant: "control",
    priority: 0,
    envId,
  });

  const cleanup = mergeTargetingCleanup(params.existingCleanup, {
    ...(seg.created ? { segmentIds: [seg.segmentId] } : {}),
    featureStateIds: [ov.featureStateId],
    featureSegmentIds: [ov.featureSegmentId],
  });

  return {
    cleanup,
    segmentId: seg.segmentId,
    featureStateId: ov.featureStateId,
    featureSegmentId: ov.featureSegmentId,
  };
}

export function formatStageSummary(stage: RolloutStageConfig): string {
  if (stage.kind === "segment") {
    const ruleText = stage.segment
      ? `segment '${stage.segment}'`
      : `${stage.trait}=${stage.value}`;
    return `${stage.name} (${ruleText}, hold ${stage.holdMinutes}m, approval: ${stage.approval})`;
  }
  const pct = stage.percentage ?? 0;
  return `${pct}% rollout (${Math.round(pct / 2)}% new version, hold ${stage.holdMinutes}m, approval: ${stage.approval})`;
}

export function buildAudiencePlanDecisionFields(
  cfg: Pick<NightwatchConfig, "stages" | "pinnedIdentities" | "excludedIdentities" | "excludedSegments">
): { stagePlanSummary?: string; targetingSummary?: string; firstStageLabel?: string } {
  const stagePlanSummary =
    cfg.stages && cfg.stages.length > 0
      ? cfg.stages
          .map((s) =>
            s.kind === "segment"
              ? `**${s.name}** (${s.segment || `${s.trait}=${s.value}`}, ${s.approval})`
              : `**${s.percentage}%** (${s.approval})`
          )
          .join(" → ")
      : undefined;

  const targetParts: string[] = [];
  if (cfg.pinnedIdentities?.length) {
    targetParts.push(`Pinned (new): ${cfg.pinnedIdentities.join(", ")}`);
  }
  const excl: string[] = [];
  if (cfg.excludedIdentities?.length) excl.push(...cfg.excludedIdentities);
  if (cfg.excludedSegments?.length) {
    excl.push(
      ...cfg.excludedSegments.map((s) =>
        s.segment ? `segment:${s.segment}` : `${s.trait}=${s.value}`
      )
    );
  }
  if (excl.length > 0) {
    targetParts.push(`Excluded (current): ${excl.join(", ")}`);
  }

  const first = cfg.stages?.[0];
  const firstStageLabel = first
    ? first.kind === "segment"
      ? `${first.name} (${first.segment || `${first.trait}=${first.value}`})`
      : `Step 1 (${Math.round((first.percentage ?? 10) / 2)}% of users see the new version)`
    : undefined;

  return {
    stagePlanSummary,
    targetingSummary: targetParts.length > 0 ? targetParts.join(" · ") : undefined,
    firstStageLabel,
  };
}
