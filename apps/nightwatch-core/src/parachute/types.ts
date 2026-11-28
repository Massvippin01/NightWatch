import type { AgentStateStore } from "./agent/types.js";

export type ParachuteKeyScope = "browser" | "ingest" | "agent" | "admin";
export type ParachuteMode = "off" | "shadow" | "live" | "released";
export type IngestTrustLevel = "browser" | "server";

export interface ParachuteApiKeyRecord {
  id: string;
  name: string;
  scope: ParachuteKeyScope;
  projectId: number;
  allowedFlags?: string[];
  keyHash: string;
  prefix: string;
  createdAt: string;
  revokedAt?: string;
}

export interface ConfirmationTokenRecord {
  token: string;
  flag: string;
  approver: string;
  actionType: string;
  targetMode?: ParachuteMode;
  summary: string;
  createdAt: string;
  expiresAt: string;
  consumedAt?: string;
}

export interface AutoActionConfig {
  confirmedUsers: number;
  regressionRatePct: number;
  minRateSamples: number;
  mismatchRatePct: number;
  quarantineTtlSeconds: number;
  quarantineCap: number;
  segmentTraits: string[];
}

export interface ParachuteSettings {
  mode: ParachuteMode;
  shadowSample: number;
  calibrationSample: number;
  shadowKind: "refactor" | "behaviour_change";
  compare: {
    ignorePaths?: string[];
    numericTolerance?: number;
    unorderedArrays?: boolean | string[];
  };
  timeoutMs: number;
  validators: {
    requiredFields?: string[];
    nonNegativeFields?: string[];
    maxFields?: Record<string, number>;
  };
  learnedContract?: {
    sampleCount: number;
    fields: Record<string, { types: string[]; nullRate: number }>;
  };
  enforceContractInBehaviourChange?: boolean;
  learnedContractMinSamples?: number;
  learnedContractNullMinSamples?: number;
  autoActions: AutoActionConfig;
  version: number;
  updatedAt: string;
  updatedBy: string;
}

export interface QuarantineRecord {
  flag: string;
  identity: string;
  identityId?: number;
  featureStateId?: number;
  reason: string;
  source?: IngestTrustLevel;
  traits?: Record<string, string | number | boolean>;
  createdAt: string;
  expiresAt: string;
}

export interface PendingBrowserEvent {
  identity: string;
  reason: string;
  errorMessage?: string;
  location?: string;
  traits?: Record<string, string | number | boolean>;
  timestamp: string;
}

export interface SegmentStopRecord {
  flag: string;
  trait: string;
  value: string;
  segmentId?: number;
  featureStateId?: number;
  featureSegmentId?: number;
  reason: string;
  actor: string;
  createdAt: string;
  active: boolean;
}

export interface RedactedMismatchExample {
  identity: string;
  diffs: unknown[];
  errorMessage?: string;
  timestamp: string;
}

export interface MismatchGroup {
  traitKey: string;
  traits: Record<string, string | number | boolean>;
  count: number;
  examples: RedactedMismatchExample[];
}

export interface NoiseReport {
  noisyPaths: string[];
  ignorePaths: string[];
  numericTolerance: number;
  unorderedArrays: boolean | string[];
}

export interface ShadowAnalytics {
  totalShadowSamples: number;
  matches: number;
  mismatches: number;
  errors: number;
  mismatchRate: number;
  mismatchGroups: MismatchGroup[];
  noiseReport: NoiseReport;
}

export interface ReleaseMetricsSummary {
  usersSaved: number;
  usersHarmed: number;
  quarantined: number;
  mismatchRate: number;
  droppedEvents: number;
  rateLimitedEvents: number;
  bothFailedCount: number;
  postCommitCount: number;
  asyncPostReturnCount: number;
  browserOnlyEvents: number;
  nextExecutions: number;
}

export interface EscalationActionRecord {
  id: string;
  timestamp: string;
  flag: string;
  action:
    | "quarantine"
    | "segment_stop"
    | "lower_mode"
    | "cleanup_quarantine"
    | "settings_update"
    | "raise_risk";
  actor: string;
  actorScope: ParachuteKeyScope | "system" | "human";
  reason: string;
  reversed?: boolean;
  revertedAt?: string;
  details?: Record<string, unknown>;
}

export interface FailureFingerprintRecord {
  fingerprint: string;
  message: string;
  topFrame: string;
  distinctUsers: string[];
  count: number;
}

export interface ReleaseRecord {
  flag: string;
  projectId: number;
  featureId?: number;
  mvOptionId?: number;
  experimentId?: number;
  settings: ParachuteSettings;
  settingsHistory: ParachuteSettings[];
  healthStatus: "healthy" | "unhealthy";
  healthReason?: string;
  metrics: {
    usersSaved: number;
    usersHarmed: number;
    nextExecutions: number;
    totalExecutions: number;
    confirmedRegressions: number;
    bothFailedCount: number;
    postCommitCount: number;
    asyncPostReturnCount: number;
    browserOnlyEvents: number;
    shadowMatches: number;
    shadowMismatches: number;
    shadowErrors: number;
    droppedEvents: number;
    rateLimitedEvents: number;
  };
  confirmedUserIds: string[];
  harmedUserIds: string[];
  savedUserIds: string[];
  postCommitUserIds: string[];
  lastServerRegressionAt?: string;
  pendingBrowserEvents: PendingBrowserEvent[];
  quarantines: QuarantineRecord[];
  segmentStops: SegmentStopRecord[];
  mismatchGroups: Record<string, MismatchGroup>;
  noisyPaths: string[];
  traitStats: Record<string, { trait: string; value: string; nextUsers: string[]; confirmedUsers: string[]; regressions: number }>;
  failureFingerprints: Record<string, FailureFingerprintRecord>;
  escalations: EscalationActionRecord[];
  updatedAt: string;
}

export interface ParachuteDbState {
  apiKeys: ParachuteApiKeyRecord[];
  confirmations: ConfirmationTokenRecord[];
  releases: Record<string, ReleaseRecord>;
  agent?: AgentStateStore;
  updatedAt: string;
}

export interface IncomingParachuteEvent {
  flag: string;
  kind: string;
  mode?: string;
  identity: string;
  traits?: Record<string, string | number | boolean>;
  reason?: string;
  location?: string;
  errorMessage?: string;
  latencyMs?: number;
  currentLatencyMs?: number;
  diffs?: unknown[];
  noisyPaths?: string[];
  learnedContract?: ParachuteSettings["learnedContract"];
  timestamp?: string;
}
