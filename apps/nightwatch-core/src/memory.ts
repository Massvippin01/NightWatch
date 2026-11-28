import * as fs from "node:fs";
import * as path from "node:path";
import type { NightwatchConfig, RolloutStageConfig } from "./config.js";
import type { RolloutOutcome } from "./report.js";
import type { RolloutState } from "./state.js";

export interface ReleaseMemoryEntry {
  id: string;
  featureName: string;
  experimentId: number;
  issueNumber?: number;
  issueUrl?: string;
  prNumber?: number;
  prFiles: string[];
  outcome: RolloutOutcome;
  detector: string;
  cohort: string;
  topCodeLocation?: string;
  timeToDetectMs: number | null;
  usersHarmed: number;
  usersProtected: number;
  startedAt: string;
  finishedAt: string;
}

export interface RiskyCodeAreaSummary {
  area: string;
  stopCount: number;
  totalReleases: number;
  totalUsersHarmed: number;
  lastStopAt: string;
}

export interface ReleaseMemoryRiskResult {
  triggered: boolean;
  reasons: string[];
  matchedAreas: string[];
  appliedActions: string[];
  config: NightwatchConfig;
}

export interface ReleaseHistorySummary {
  releases: ReleaseMemoryEntry[];
  totals: {
    totalReleases: number;
    shipped: number;
    stoppedOrBlocked: number;
    totalUsersHarmed: number;
    totalUsersProtected: number;
  };
  harmedTrend: Array<{
    id: string;
    featureName: string;
    outcome: RolloutOutcome;
    usersHarmed: number;
    usersProtected: number;
    finishedAt: string;
  }>;
  riskiestAreas: RiskyCodeAreaSummary[];
}

export function resolveReleaseMemoryPath(memoryPathOverride?: string): string {
  if (memoryPathOverride?.trim()) return path.resolve(memoryPathOverride.trim());
  const explicit = process.env.NIGHTWATCH_MEMORY_PATH?.trim();
  if (explicit) return path.resolve(explicit);
  const statePath = process.env.STATE_FILE_PATH?.trim() || path.resolve(process.cwd(), ".nightwatch-data", "state.json");
  return path.join(path.dirname(path.resolve(statePath)), "release-memory.json");
}

export function loadReleaseMemory(memoryPathOverride?: string): ReleaseMemoryEntry[] {
  const filePath = resolveReleaseMemoryPath(memoryPathOverride);
  try {
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return Array.isArray(parsed) ? (parsed as ReleaseMemoryEntry[]) : [];
  } catch {
    return [];
  }
}

export function saveReleaseMemory(entries: ReleaseMemoryEntry[], memoryPathOverride?: string): void {
  const filePath = resolveReleaseMemoryPath(memoryPathOverride);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(entries, null, 2), "utf8");
  fs.renameSync(tmp, filePath);
}

/**
 * Normalize paths into readable module/file area keys (e.g. `apps/demo-shop/src/app/api/checkout/route.ts` -> `checkout/route.ts`).
 */
export function normalizeCodeAreaKey(rawPath: string): string {
  const cleaned = String(rawPath || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/:\d+(?::\d+)?$/, "");
  if (!cleaned) return "";
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
  }
  return parts[0] || cleaned;
}

export function extractReleaseMemoryEntry(
  state: RolloutState,
  outcome: RolloutOutcome,
  finishedAt = new Date().toISOString()
): ReleaseMemoryEntry {
  const prFiles = Array.from(
    new Set([
      ...(state.riskAssessment?.prFiles ?? []),
      ...(state.riskAssessment?.sensitiveFiles ?? []),
    ])
  );

  let detector = state.triggeredDetector?.name || "None";
  if (outcome === "blocked" && state.preflight?.status === "blocked") {
    detector = "Preflight synthetic probe";
  } else if (outcome === "killed" && detector === "None") {
    detector = "Overall error rate";
  }

  let cohort = "All users";
  if (outcome === "blocked" && state.preflight?.verdicts?.length) {
    const failed = state.preflight.verdicts.filter((v) => !v.passed).map((v) => v.label);
    if (failed.length > 0) cohort = failed.join(", ");
  } else if (state.partialRollbacks && state.partialRollbacks.length > 0) {
    cohort = state.partialRollbacks.map((p) => p.humanLabel).join(", ");
  } else if (state.evidence?.cohorts && state.evidence.cohorts.length > 0) {
    cohort = state.evidence.cohorts[0].cohort;
  }

  const usersHarmed =
    state.status === "blocked" || outcome === "blocked"
      ? 0
      : Math.max(0, state.usersHarmed ?? state.treatmentErrors ?? 0);

  return {
    id: `${state.featureName}-${state.experimentId}-${state.issueNumber ?? 0}-${state.startedAt}`,
    featureName: state.featureName,
    experimentId: state.experimentId,
    ...(state.issueNumber !== undefined ? { issueNumber: state.issueNumber } : {}),
    ...(state.issueUrl ? { issueUrl: state.issueUrl } : {}),
    ...(state.riskAssessment?.prNumber !== undefined ? { prNumber: state.riskAssessment.prNumber } : {}),
    prFiles,
    outcome,
    detector,
    cohort,
    ...(state.evidence?.topCodeLocation?.location
      ? { topCodeLocation: state.evidence.topCodeLocation.location }
      : {}),
    timeToDetectMs: state.timeToDetectMs ?? null,
    usersHarmed,
    usersProtected: Math.max(0, state.usersProtected ?? 0),
    startedAt: state.startedAt,
    finishedAt,
  };
}

/**
 * Append a finished release entry to release-memory.json (idempotent per release ID).
 */
export function recordFinishedReleaseToMemory(
  state: RolloutState,
  outcome: RolloutOutcome,
  options: { memoryPath?: string; finishedAt?: string } = {}
): ReleaseMemoryEntry {
  const existing = loadReleaseMemory(options.memoryPath);
  const entry = extractReleaseMemoryEntry(state, outcome, options.finishedAt);
  const idx = existing.findIndex((e) => e.id === entry.id);
  const next =
    idx >= 0
      ? existing.map((e, i) => (i === idx ? entry : e))
      : [...existing, entry];
  saveReleaseMemory(next, options.memoryPath);
  return entry;
}

function entryMatchesArea(entry: ReleaseMemoryEntry, areaKey: string): boolean {
  if (!areaKey) return false;
  const targets = [
    ...entry.prFiles.map(normalizeCodeAreaKey),
    ...(entry.topCodeLocation ? [normalizeCodeAreaKey(entry.topCodeLocation)] : []),
  ].filter(Boolean);
  return targets.some(
    (t) => t === areaKey || t.endsWith(`/${areaKey}`) || areaKey.endsWith(`/${t}`)
  );
}

function isStopOutcome(outcome: RolloutOutcome): boolean {
  return outcome === "killed" || outcome === "blocked";
}

/**
 * Deterministic plan hardening from release memory:
 * Areas that caused stops/blocks before -> preflight mandatory, internal stage first, longer holds,
 * with human-readable reasons (e.g. "checkout/route.ts caused 2 of the last 5 stops").
 */
export function applyReleaseMemoryToPlan(
  cfg: NightwatchConfig,
  params: { prFiles?: string[]; featureName?: string; memoryPath?: string }
): ReleaseMemoryRiskResult {
  const history = loadReleaseMemory(params.memoryPath);
  const stops = history.filter((e) => isStopOutcome(e.outcome));
  if (stops.length === 0) {
    return {
      triggered: false,
      reasons: [],
      matchedAreas: [],
      appliedActions: [],
      config: cfg,
    };
  }

  const recentStops = stops.slice(-5);
  const recentDenom = recentStops.length;
  const areaCounts = new Map<string, number>();

  const candidatePaths = params.prFiles && params.prFiles.length > 0 ? params.prFiles : [];
  const candidateAreas = Array.from(new Set(candidatePaths.map(normalizeCodeAreaKey).filter(Boolean)));

  for (const area of candidateAreas) {
    const matchedInRecent = recentStops.filter((st) => entryMatchesArea(st, area)).length;
    if (matchedInRecent > 0) {
      areaCounts.set(area, matchedInRecent);
    }
  }

  // Fallback by feature flag name when PR file paths are not supplied
  const reasons: string[] = [];
  for (const [area, cnt] of areaCounts.entries()) {
    reasons.push(`${area} caused ${cnt} of the last ${recentDenom} stops`);
  }

  if (reasons.length === 0 && params.featureName) {
    const flagStops = recentStops.filter((st) => st.featureName === params.featureName).length;
    if (flagStops > 0) {
      reasons.push(`Flag '${params.featureName}' caused ${flagStops} of the last ${recentDenom} stops`);
    }
  }

  if (reasons.length === 0) {
    return {
      triggered: false,
      reasons: [],
      matchedAreas: [],
      appliedActions: [],
      config: cfg,
    };
  }

  const nextCfg: NightwatchConfig = {
    ...cfg,
    preflight: {
      enabled: true,
      identitiesPerCohort: cfg.preflight?.identitiesPerCohort ?? 3,
      traits: cfg.preflight?.traits ?? ["user_type", "platform"],
      ...(cfg.preflight?.cohorts ? { cohorts: cfg.preflight.cohorts } : {}),
      ...(cfg.preflight?.appBaseUrl ? { appBaseUrl: cfg.preflight.appBaseUrl } : {}),
      ...(cfg.preflight?.signedHeaderSecret ? { signedHeaderSecret: cfg.preflight.signedHeaderSecret } : {}),
      flows: cfg.preflight?.flows ?? [],
    },
  };

  const appliedActions: string[] = [];
  if (!cfg.preflight?.enabled) {
    appliedActions.push("Made Preflight mandatory");
  } else {
    appliedActions.push("Verified Preflight enabled");
  }

  const newHold = Math.max(cfg.holdMinutes * 2, cfg.holdMinutes);
  if (newHold > cfg.holdMinutes) {
    nextCfg.holdMinutes = newHold;
    appliedActions.push(`Increased hold time to ${newHold} min per stage`);
  }

  const updatedStages: RolloutStageConfig[] = nextCfg.stages
    ? nextCfg.stages.map((s) => ({
        ...s,
        holdMinutes: Math.max(s.holdMinutes, newHold),
      }))
    : nextCfg.steps.map((pct) => ({
        name: `rollout_${pct}%`,
        kind: "percentage" as const,
        percentage: pct,
        holdMinutes: newHold,
        approval: nextCfg.mode === "autopilot" ? ("auto" as const) : ("human" as const),
      }));

  const hasInternalFirst =
    updatedStages.length > 0 &&
    updatedStages[0].kind === "segment" &&
    (updatedStages[0].name === "internal" || updatedStages[0].trait === "is_internal");
  if (!hasInternalFirst) {
    updatedStages.unshift({
      name: "internal",
      kind: "segment",
      trait: "is_internal",
      operator: "EQUAL",
      value: "true",
      holdMinutes: newHold,
      approval: "human",
    });
    appliedActions.push("Added internal users stage first (is_internal=true)");
  }
  nextCfg.stages = updatedStages;

  return {
    triggered: true,
    reasons,
    matchedAreas: Array.from(areaCounts.keys()),
    appliedActions,
    config: nextCfg,
  };
}

/**
 * Aggregate full historical summary for the Dashboard `/history` page and API.
 */
export function buildReleaseHistorySummary(memoryPathOverride?: string): ReleaseHistorySummary {
  const entries = loadReleaseMemory(memoryPathOverride);
  const chronological = [...entries].sort((a, b) => a.finishedAt.localeCompare(b.finishedAt));
  const newestFirst = [...chronological].reverse();

  let shipped = 0;
  let stoppedOrBlocked = 0;
  let totalUsersHarmed = 0;
  let totalUsersProtected = 0;

  const areaMap = new Map<string, RiskyCodeAreaSummary>();

  for (const e of chronological) {
    if (e.outcome === "shipped") shipped++;
    if (isStopOutcome(e.outcome)) stoppedOrBlocked++;
    totalUsersHarmed += e.usersHarmed ?? 0;
    totalUsersProtected += e.usersProtected ?? 0;

    const entryAreas = Array.from(
      new Set([
        ...e.prFiles.map(normalizeCodeAreaKey),
        ...(e.topCodeLocation ? [normalizeCodeAreaKey(e.topCodeLocation)] : []),
      ].filter(Boolean))
    );
    for (const area of entryAreas) {
      const prev = areaMap.get(area) || {
        area,
        stopCount: 0,
        totalReleases: 0,
        totalUsersHarmed: 0,
        lastStopAt: "",
      };
      prev.totalReleases++;
      prev.totalUsersHarmed += e.usersHarmed ?? 0;
      if (isStopOutcome(e.outcome)) {
        prev.stopCount++;
        if (!prev.lastStopAt || e.finishedAt > prev.lastStopAt) {
          prev.lastStopAt = e.finishedAt;
        }
      }
      areaMap.set(area, prev);
    }
  }

  const riskiestAreas = Array.from(areaMap.values())
    .filter((a) => a.stopCount > 0 || a.totalUsersHarmed > 0)
    .sort((a, b) => b.stopCount - a.stopCount || b.totalUsersHarmed - a.totalUsersHarmed || b.totalReleases - a.totalReleases);

  return {
    releases: newestFirst,
    totals: {
      totalReleases: entries.length,
      shipped,
      stoppedOrBlocked,
      totalUsersHarmed,
      totalUsersProtected,
    },
    harmedTrend: chronological.map((e) => ({
      id: e.id,
      featureName: e.featureName,
      outcome: e.outcome,
      usersHarmed: e.usersHarmed ?? 0,
      usersProtected: e.usersProtected ?? 0,
      finishedAt: e.finishedAt,
    })),
    riskiestAreas,
  };
}
