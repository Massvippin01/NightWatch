import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getStateFilePath } from "../state.js";
import type {
  IncomingParachuteEvent,
  MismatchGroup,
  ParachuteApiKeyRecord,
  ParachuteDbState,
  ParachuteKeyScope,
  ParachuteMode,
  ParachuteSettings,
  QuarantineRecord,
  ReleaseMetricsSummary,
  ReleaseRecord,
  ShadowAnalytics,
} from "./types.js";

export const MODE_RISK_RANK: Record<ParachuteMode, number> = {
  off: 0,
  shadow: 1,
  live: 2,
  released: 3,
};

export function getParachuteDbPath(): string {
  const override = process.env.PARACHUTE_DB_PATH;
  if (override && override.trim()) return override.trim();
  return path.join(path.dirname(getStateFilePath()), "parachute-db.json");
}

export function createDefaultSettings(mode: ParachuteMode = "off"): ParachuteSettings {
  return {
    mode,
    shadowSample: 1.0,
    calibrationSample: 0.1,
    shadowKind: "refactor",
    compare: {},
    timeoutMs: 5000,
    validators: {},
    autoActions: {
      confirmedUsers: 3,
      regressionRatePct: 5,
      minRateSamples: 20,
      mismatchRatePct: 20,
      quarantineTtlSeconds: 86_400,
      quarantineCap: 1000,
      segmentTraits: ["user_type", "platform", "country"],
    },
    version: 1,
    updatedAt: new Date().toISOString(),
    updatedBy: "system",
  };
}

export function loadParachuteDb(dbPath = getParachuteDbPath()): ParachuteDbState {
  if (!fs.existsSync(dbPath)) {
    return { apiKeys: [], releases: {}, updatedAt: new Date().toISOString() };
  }
  try {
    const raw = fs.readFileSync(dbPath, "utf8");
    if (!raw.trim()) {
      return { apiKeys: [], releases: {}, updatedAt: new Date().toISOString() };
    }
    const parsed = JSON.parse(raw) as Partial<ParachuteDbState>;
    return {
      apiKeys: Array.isArray(parsed.apiKeys) ? parsed.apiKeys : [],
      releases: parsed.releases && typeof parsed.releases === "object" ? parsed.releases : {},
      updatedAt: parsed.updatedAt || new Date().toISOString(),
    };
  } catch {
    return { apiKeys: [], releases: {}, updatedAt: new Date().toISOString() };
  }
}

export function saveParachuteDb(db: ParachuteDbState, dbPath = getParachuteDbPath()): void {
  const dir = path.dirname(dbPath);
  fs.mkdirSync(dir, { recursive: true });
  db.updatedAt = new Date().toISOString();
  const tmpPath = `${dbPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(db, null, 2), "utf8");
  fs.renameSync(tmpPath, dbPath);
}

export function hashApiKey(rawKey: string): string {
  return crypto.createHash("sha256").update(rawKey, "utf8").digest("hex");
}

export function createApiKeyRecord(
  db: ParachuteDbState,
  name: string,
  scope: ParachuteKeyScope
): { record: ParachuteApiKeyRecord; rawKey: string } {
  const randomPart = crypto.randomBytes(18).toString("hex");
  const rawKey = `pk_${scope}_${randomPart}`;
  const record: ParachuteApiKeyRecord = {
    id: crypto.randomUUID(),
    name: name.trim() || `${scope}-key`,
    scope,
    keyHash: hashApiKey(rawKey),
    prefix: rawKey.slice(0, 14),
    createdAt: new Date().toISOString(),
  };
  db.apiKeys.push(record);
  return { record, rawKey };
}

export function authenticateApiKey(
  db: ParachuteDbState,
  rawKey: string | undefined
): ParachuteApiKeyRecord | null {
  if (!rawKey) return null;
  const trimmed = rawKey.trim().replace(/^Bearer\s+/i, "");
  if (!trimmed) return null;
  const targetHash = hashApiKey(trimmed);
  const match = db.apiKeys.find((k) => !k.revokedAt && k.keyHash === targetHash);
  return match ?? null;
}

export function ensureReleaseRecord(db: ParachuteDbState, flag: string): ReleaseRecord {
  if (!db.releases[flag]) {
    db.releases[flag] = {
      flag,
      settings: createDefaultSettings("off"),
      settingsHistory: [],
      healthStatus: "healthy",
      metrics: {
        usersSaved: 0,
        usersHarmed: 0,
        nextExecutions: 0,
        totalExecutions: 0,
        confirmedRegressions: 0,
        bothFailedCount: 0,
        postCommitCount: 0,
        asyncPostReturnCount: 0,
        shadowMatches: 0,
        shadowMismatches: 0,
        shadowErrors: 0,
        droppedEvents: 0,
      },
      confirmedUserIds: [],
      harmedUserIds: [],
      savedUserIds: [],
      postCommitUserIds: [],
      quarantines: [],
      segmentStops: [],
      mismatchGroups: {},
      noisyPaths: [],
      traitStats: {},
      failureFingerprints: {},
      escalations: [],
      updatedAt: new Date().toISOString(),
    };
  }
  return db.releases[flag];
}

export function getActiveQuarantines(rel: ReleaseRecord, nowMs = Date.now()): QuarantineRecord[] {
  return rel.quarantines.filter((q) => new Date(q.expiresAt).getTime() > nowMs);
}

export function pushSettingsVersion(
  rel: ReleaseRecord,
  patch: Partial<Omit<ParachuteSettings, "version" | "updatedAt" | "updatedBy">>,
  updatedBy: string
): ParachuteSettings {
  const prev = rel.settings;
  rel.settingsHistory.push(structuredClone(prev));
  if (rel.settingsHistory.length > 50) {
    rel.settingsHistory.shift();
  }
  const nextSettings: ParachuteSettings = {
    ...prev,
    ...patch,
    compare: patch.compare ? { ...prev.compare, ...patch.compare } : prev.compare,
    validators: patch.validators ? { ...prev.validators, ...patch.validators } : prev.validators,
    autoActions: patch.autoActions ? { ...prev.autoActions, ...patch.autoActions } : prev.autoActions,
    version: prev.version + 1,
    updatedAt: new Date().toISOString(),
    updatedBy,
  };
  rel.settings = nextSettings;
  rel.updatedAt = nextSettings.updatedAt;
  return nextSettings;
}

export function undoSettingsVersion(rel: ReleaseRecord, updatedBy: string): ParachuteSettings | null {
  const prev = rel.settingsHistory.pop();
  if (!prev) return null;
  const reverted: ParachuteSettings = {
    ...prev,
    version: rel.settings.version + 1,
    updatedAt: new Date().toISOString(),
    updatedBy,
  };
  rel.settings = reverted;
  rel.updatedAt = reverted.updatedAt;
  return reverted;
}

/**
 * Strip heavy fields automatically so serialized Flagsmith remote-config JSON stays <= 20,000 chars.
 */
export function serializeSettingsForFlagsmith(settings: ParachuteSettings): string {
  const fullPayload = {
    mode: settings.mode,
    shadowSample: settings.shadowSample,
    calibrationSample: settings.calibrationSample,
    shadowKind: settings.shadowKind,
    compare: settings.compare,
    timeoutMs: settings.timeoutMs,
    validators: settings.validators,
    ...(settings.learnedContract ? { learnedContract: settings.learnedContract } : {}),
    ...(settings.enforceContractInBehaviourChange !== undefined
      ? { enforceContractInBehaviourChange: settings.enforceContractInBehaviourChange }
      : {}),
    ...(settings.learnedContractMinSamples !== undefined
      ? { learnedContractMinSamples: settings.learnedContractMinSamples }
      : {}),
    ...(settings.learnedContractNullMinSamples !== undefined
      ? { learnedContractNullMinSamples: settings.learnedContractNullMinSamples }
      : {}),
    autoActions: settings.autoActions,
    version: settings.version,
  };
  const json = JSON.stringify(fullPayload);
  if (json.length <= 19_500) return json;
  const compact = { ...fullPayload };
  delete (compact as any).learnedContract;
  return JSON.stringify(compact);
}

export function formatTraitComboKey(traits: Record<string, string | number | boolean> | undefined): string {
  if (!traits) return "(no traits)";
  const entries = Object.entries(traits)
    .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== "")
    .sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return "(no traits)";
  return entries.map(([k, v]) => `${k}=${String(v)}`).join(", ");
}

export function recordShadowGroupDiff(rel: ReleaseRecord, ev: IncomingParachuteEvent): void {
  const traits = ev.traits ?? {};
  const traitKey = formatTraitComboKey(traits);
  if (!rel.mismatchGroups[traitKey]) {
    rel.mismatchGroups[traitKey] = {
      traitKey,
      traits: { ...traits },
      count: 0,
      examples: [],
    };
  }
  const grp: MismatchGroup = rel.mismatchGroups[traitKey];
  grp.count += 1;
  if (grp.examples.length < 5) {
    grp.examples.push({
      identity: ev.identity,
      diffs: Array.isArray(ev.diffs) ? ev.diffs.slice(0, 10) : [],
      ...(ev.errorMessage ? { errorMessage: ev.errorMessage } : {}),
      timestamp: ev.timestamp || new Date().toISOString(),
    });
  }
}

export function computeShadowAnalytics(rel: ReleaseRecord): ShadowAnalytics {
  const matches = rel.metrics.shadowMatches;
  const mismatches = rel.metrics.shadowMismatches;
  const errors = rel.metrics.shadowErrors;
  const totalShadowSamples = matches + mismatches + errors;
  const mismatchRate = totalShadowSamples > 0 ? (mismatches + errors) / totalShadowSamples : 0;
  const mismatchGroups = Object.values(rel.mismatchGroups).sort((a, b) => b.count - a.count);

  return {
    totalShadowSamples,
    matches,
    mismatches,
    errors,
    mismatchRate,
    mismatchGroups,
    noiseReport: {
      noisyPaths: [...rel.noisyPaths],
      ignorePaths: [...(rel.settings.compare.ignorePaths ?? [])],
      numericTolerance: rel.settings.compare.numericTolerance ?? 0,
      unorderedArrays: rel.settings.compare.unorderedArrays ?? false,
    },
  };
}

export function computeReleaseMetrics(rel: ReleaseRecord, nowMs = Date.now()): ReleaseMetricsSummary {
  const shadow = computeShadowAnalytics(rel);
  const activeQuarantines = getActiveQuarantines(rel, nowMs);
  return {
    usersSaved: rel.savedUserIds.length,
    usersHarmed: rel.harmedUserIds.length,
    quarantined: activeQuarantines.length,
    mismatchRate: shadow.mismatchRate,
    droppedEvents: rel.metrics.droppedEvents,
    bothFailedCount: rel.metrics.bothFailedCount,
    postCommitCount: rel.metrics.postCommitCount,
    asyncPostReturnCount: rel.metrics.asyncPostReturnCount,
    nextExecutions: rel.metrics.nextExecutions,
  };
}

export function countActiveQuarantinesByFlag(dbPath = getParachuteDbPath()): {
  activeCount: number;
  cap: number;
  flag?: string;
} {
  const db = loadParachuteDb(dbPath);
  const now = Date.now();
  let maxCount = 0;
  let maxCap = 1000;
  let maxFlag: string | undefined;
  for (const rel of Object.values(db.releases)) {
    const active = getActiveQuarantines(rel, now).length;
    const cap = rel.settings?.autoActions?.quarantineCap ?? 1000;
    if (active > maxCount) {
      maxCount = active;
      maxCap = cap;
      maxFlag = rel.flag;
    }
  }
  return { activeCount: maxCount, cap: maxCap, flag: maxFlag };
}
