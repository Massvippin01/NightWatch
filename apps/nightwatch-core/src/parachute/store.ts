import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getStateFilePath } from "../state.js";
import type {
  AuditEntryRecord,
  ConfirmationTokenRecord,
  IncomingParachuteEvent,
  MismatchGroup,
  ParachuteApiKeyRecord,
  ParachuteDbState,
  ParachuteKeyScope,
  ParachuteMode,
  ParachuteSettings,
  ProjectSettingsState,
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
    capture: {
      enabled: false,
      fieldAllowlist: "all-with-redaction",
      maxBytes: 8192,
      ttlSeconds: 604_800,
      allowWithSideEffects: false,
    },
    autoActions: {
      confirmedUsers: 3,
      regressionRatePct: 5,
      minRateSamples: 20,
      mismatchRatePct: 20,
      quarantineTtlSeconds: 86_400,
      quarantineCap: 1000,
      segmentTraits: ["user_type", "platform", "country"],
    },
    notifications: {
      slack: false,
      email: false,
      github: true,
    },
    version: 1,
    updatedAt: new Date().toISOString(),
    updatedBy: "system",
  };
}

export function createDefaultProjectSettings(): ProjectSettingsState {
  const now = new Date().toISOString();
  const aliceId = "member-alice";
  return {
    flagsmithMode:
      (process.env.FLAGSMITH_API_URL || "").includes("api.flagsmith.com") ? "cloud" : "self-hosted",
    flagsmithApiUrl: process.env.FLAGSMITH_API_URL || "http://localhost:8000/api/v1/",
    environments: [
      {
        name: "Production",
        apiKey: process.env.FLAGSMITH_CLIENT_KEY || "env_prod",
        active: true,
        localEvalIdentityOverrides: true,
      },
      {
        name: "Staging",
        apiKey: "env_staging_optional",
        active: false,
        localEvalIdentityOverrides: true,
      },
    ],
    notifications: {
      slackWebhookUrl: process.env.PARACHUTE_SLACK_WEBHOOK_URL || "",
      emailRecipients: [],
      githubCommentsEnabled: true,
    },
    team: [],
    updatedAt: now,
  };
}

export function ensureProjectSettings(db: ParachuteDbState): ProjectSettingsState {
  if (!db.projectSettings) {
    db.projectSettings = createDefaultProjectSettings();
  }
  return db.projectSettings;
}

export function appendAuditLog(
  db: ParachuteDbState,
  entry: Omit<AuditEntryRecord, "id" | "timestamp">
): AuditEntryRecord {
  if (!Array.isArray(db.auditLog)) db.auditLog = [];
  const full: AuditEntryRecord = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    ...entry,
  };
  db.auditLog.push(full);
  if (db.auditLog.length > 500) db.auditLog.shift();
  return full;
}

export function createDefaultAgentState(): NonNullable<ParachuteDbState["agent"]> {
  return {
    plans: [],
    proposals: [],
    activity: [],
    runs: [],
    learnings: [],
    feedbackLog: [],
    humanClicksByFlag: {},
    releasedAtByFlag: {},
    aiCallsByFlag: {},
  };
}

export function ensureAgentState(db: ParachuteDbState): NonNullable<ParachuteDbState["agent"]> {
  if (!db.agent) {
    db.agent = createDefaultAgentState();
  }
  return db.agent;
}

export function loadParachuteDb(dbPath = getParachuteDbPath()): ParachuteDbState {
  if (!fs.existsSync(dbPath)) {
    return {
      apiKeys: [],
      confirmations: [],
      releases: {},
      agent: createDefaultAgentState(),
      projectSettings: createDefaultProjectSettings(),
      users: [],
      sessions: [],
      webauthnChallenges: [],
      auditLog: [],
      cases: {},
      proofs: {},
      updatedAt: new Date().toISOString(),
    };
  }
  try {
    const raw = fs.readFileSync(dbPath, "utf8");
    if (!raw.trim()) {
      return {
        apiKeys: [],
        confirmations: [],
        releases: {},
        agent: createDefaultAgentState(),
        projectSettings: createDefaultProjectSettings(),
        users: [],
        sessions: [],
        webauthnChallenges: [],
        auditLog: [],
        cases: {},
        proofs: {},
        updatedAt: new Date().toISOString(),
      };
    }
    const parsed = JSON.parse(raw) as Partial<ParachuteDbState>;
    return {
      apiKeys: Array.isArray(parsed.apiKeys) ? parsed.apiKeys : [],
      confirmations: Array.isArray(parsed.confirmations) ? parsed.confirmations : [],
      releases: parsed.releases && typeof parsed.releases === "object" ? parsed.releases : {},
      agent: parsed.agent
        ? {
          plans: Array.isArray(parsed.agent.plans) ? parsed.agent.plans : [],
          proposals: Array.isArray(parsed.agent.proposals) ? parsed.agent.proposals : [],
          activity: Array.isArray(parsed.agent.activity) ? parsed.agent.activity : [],
          runs: Array.isArray(parsed.agent.runs) ? parsed.agent.runs : [],
          learnings: Array.isArray(parsed.agent.learnings) ? parsed.agent.learnings : [],
          feedbackLog: Array.isArray(parsed.agent.feedbackLog) ? parsed.agent.feedbackLog : [],
          humanClicksByFlag: parsed.agent.humanClicksByFlag || {},
          releasedAtByFlag: parsed.agent.releasedAtByFlag || {},
          aiCallsByFlag: parsed.agent.aiCallsByFlag || {},
          ...(parsed.agent.lastLlmUsed ? { lastLlmUsed: parsed.agent.lastLlmUsed } : {}),
        }
        : createDefaultAgentState(),
      projectSettings: parsed.projectSettings || createDefaultProjectSettings(),
      users: Array.isArray(parsed.users) ? parsed.users : [],
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      webauthnChallenges: Array.isArray(parsed.webauthnChallenges) ? parsed.webauthnChallenges : [],
      auditLog: Array.isArray(parsed.auditLog) ? parsed.auditLog : [],
      cases: parsed.cases && typeof parsed.cases === "object" ? parsed.cases : {},
      proofs: parsed.proofs && typeof parsed.proofs === "object" ? parsed.proofs : {},
      budgets: parsed.budgets && typeof parsed.budgets === "object" ? parsed.budgets : {},
      budgetHistory: Array.isArray(parsed.budgetHistory) ? parsed.budgetHistory : [],
      recentIdentities:
        parsed.recentIdentities && typeof parsed.recentIdentities === "object"
          ? parsed.recentIdentities
          : {},
      updatedAt: parsed.updatedAt || new Date().toISOString(),
    };
  } catch {
    return {
      apiKeys: [],
      confirmations: [],
      releases: {},
      agent: createDefaultAgentState(),
      projectSettings: createDefaultProjectSettings(),
      users: [],
      sessions: [],
      webauthnChallenges: [],
      auditLog: [],
      cases: {},
      proofs: {},
      budgets: {},
      budgetHistory: [],
      recentIdentities: {},
      updatedAt: new Date().toISOString(),
    };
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
  scope: ParachuteKeyScope,
  opts: { projectId?: number; allowedFlags?: string[] } = {}
): { record: ParachuteApiKeyRecord; rawKey: string } {
  const randomPart = crypto.randomBytes(18).toString("hex");
  const rawKey = `pk_${scope}_${randomPart}`;
  const record: ParachuteApiKeyRecord = {
    id: crypto.randomUUID(),
    name: name.trim() || `${scope}-key`,
    scope,
    projectId: opts.projectId ?? 1,
    ...(opts.allowedFlags && opts.allowedFlags.length > 0 ? { allowedFlags: opts.allowedFlags } : {}),
    keyHash: hashApiKey(rawKey),
    prefix: rawKey.slice(0, 15),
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

export function ensureReleaseRecord(db: ParachuteDbState, flag: string, projectId = 1): ReleaseRecord {
  if (!db.releases[flag]) {
    db.releases[flag] = {
      flag,
      projectId,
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
        browserOnlyEvents: 0,
        shadowMatches: 0,
        shadowMismatches: 0,
        shadowErrors: 0,
        droppedEvents: 0,
        rateLimitedEvents: 0,
      },
      confirmedUserIds: [],
      harmedUserIds: [],
      savedUserIds: [],
      postCommitUserIds: [],
      pendingBrowserEvents: [],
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

export function buildWhatChangesSummary(params: {
  rel: ReleaseRecord;
  targetMode?: ParachuteMode;
  actionType: string;
  nextShadowSample?: number;
}): {
  summary: string;
  fromMode: ParachuteMode;
  toMode: ParachuteMode;
  activeQuarantinesCount: number;
  activeSegmentStopsCount: number;
  audienceImpact: string;
} {
  const { rel, targetMode, actionType, nextShadowSample } = params;
  const fromMode = rel.settings.mode;
  const toMode = targetMode ?? fromMode;
  const activeQ = getActiveQuarantines(rel).length;
  const activeSegStops = rel.segmentStops.filter((s) => s.active).length;

  let audienceImpact = "All traffic evaluating this flag";
  if (toMode === "shadow") {
    const pct = Math.round((nextShadowSample ?? rel.settings.shadowSample) * 100);
    audienceImpact = `All users still receive current() cleanly; ${pct}% sampled in background shadow.`;
  } else if (toMode === "live") {
    audienceImpact =
      activeSegStops > 0
        ? `Users run next() with Parachute protection (except ${activeSegStops} stopped segment(s) & ${activeQ} quarantined user(s)).`
        : `Users run next() with Parachute protection (${activeQ} quarantined user(s) stay on current()).`;
  } else if (toMode === "released") {
    audienceImpact = `Users run next() until code cleanup; clears ${activeQ} active user quarantine(s).`;
  } else if (actionType === "unquarantine") {
    audienceImpact = `Restores next() execution for the selected identity.`;
  }

  const summary =
    fromMode !== toMode
      ? `Change '${rel.flag}' mode: ${fromMode} -> ${toMode}. ${audienceImpact}`
      : `Update '${rel.flag}' (${actionType}). ${audienceImpact}`;

  return {
    summary,
    fromMode,
    toMode,
    activeQuarantinesCount: activeQ,
    activeSegmentStopsCount: activeSegStops,
    audienceImpact,
  };
}

export function createConfirmationToken(
  db: ParachuteDbState,
  params: {
    flag: string;
    approver: string;
    actionType: string;
    targetMode?: ParachuteMode;
    summary: string;
    ttlSeconds?: number;
  }
): ConfirmationTokenRecord {
  const nowMs = Date.now();
  // Prune old expired/consumed confirmations to keep DB compact
  db.confirmations = db.confirmations
    .filter((c) => !c.consumedAt && new Date(c.expiresAt).getTime() > nowMs)
    .slice(-100);

  const rec: ConfirmationTokenRecord = {
    token: `pconf_${crypto.randomBytes(20).toString("hex")}`,
    flag: params.flag,
    approver: params.approver.trim(),
    actionType: params.actionType,
    ...(params.targetMode ? { targetMode: params.targetMode } : {}),
    summary: params.summary,
    createdAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + (params.ttlSeconds ?? 300) * 1000).toISOString(),
  };
  db.confirmations.push(rec);
  return rec;
}

export function consumeConfirmationToken(
  db: ParachuteDbState,
  params: { token: string; flag: string; approver?: string; targetMode?: ParachuteMode }
): ConfirmationTokenRecord | null {
  const nowMs = Date.now();
  const rec = db.confirmations.find(
    (c) =>
      c.token === params.token &&
      !c.consumedAt &&
      c.flag === params.flag &&
      new Date(c.expiresAt).getTime() > nowMs
  );
  if (!rec) return null;
  if (params.approver && params.approver.trim().toLowerCase() !== rec.approver.toLowerCase()) {
    return null;
  }
  if (params.targetMode && rec.targetMode && rec.targetMode !== params.targetMode) {
    return null;
  }
  rec.consumedAt = new Date(nowMs).toISOString();
  return rec;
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
    notifications: patch.notifications
      ? { ...(prev.notifications || {}), ...patch.notifications }
      : prev.notifications,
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
    ...(settings.capture ? { capture: settings.capture } : {}),
    ...(settings.exposurePct !== undefined ? { exposurePct: settings.exposurePct } : {}),
    ...(settings.allowedSegments && settings.allowedSegments.length > 0
      ? { allowedSegments: settings.allowedSegments }
      : {}),
    ...(settings.excludedSegments && settings.excludedSegments.length > 0
      ? { excludedSegments: settings.excludedSegments }
      : {}),
    autoActions: settings.autoActions,
    version: settings.version,
  };
  const json = JSON.stringify(fullPayload);
  if (json.length <= 19_500) return json;
  const compact = { ...fullPayload };
  delete (compact as any).learnedContract;
  const json2 = JSON.stringify(compact);
  if (json2.length <= 19_500) return json2;
  delete (compact as any).capture;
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
    rateLimitedEvents: rel.metrics.rateLimitedEvents ?? 0,
    bothFailedCount: rel.metrics.bothFailedCount,
    postCommitCount: rel.metrics.postCommitCount,
    asyncPostReturnCount: rel.metrics.asyncPostReturnCount,
    browserOnlyEvents: rel.metrics.browserOnlyEvents ?? 0,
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
