import type { AgentStateStore } from "./agent/types.js";

export type ParachuteKeyScope = "browser" | "ingest" | "agent" | "admin";
export type ParachuteMode = "off" | "shadow" | "live" | "released";
export type IngestTrustLevel = "browser" | "server";
export type TeamRole = "owner" | "approver" | "viewer";

export interface WebAuthnPasskeyRecord {
  id: string;
  publicKeyBase64Url: string;
  counter: number;
  transports?: string[];
  deviceType?: string;
  backedUp?: boolean;
  name: string;
  createdAt: string;
}

export interface UserAccountRecord {
  id: string;
  username: string;
  displayName: string;
  email: string;
  role: TeamRole;
  passwordHash?: string;
  passkeys: WebAuthnPasskeyRecord[];
  createdAt: string;
  /** Judge Mode sandbox account: may only act on judge_* flags. */
  sandbox?: boolean;
}

export interface UserSessionRecord {
  tokenHash: string;
  userId: string;
  csrfToken: string;
  createdAt: string;
  expiresAt: string;
}

export interface WebAuthnChallengeRecord {
  id: string;
  challenge: string;
  purpose: "register_passkey" | "login_passkey" | "step_up";
  userId?: string;
  rpID: string;
  expectedOrigins: string[];
  bindingHash?: string;
  flag?: string;
  fromMode?: ParachuteMode;
  toMode?: ParachuteMode;
  actionType?: string;
  summary?: string;
  createdAt: string;
  expiresAt: string;
  consumedAt?: string;
}

export interface TeamMemberRecord {
  id: string;
  name: string;
  email: string;
  role: TeamRole;
  createdAt: string;
}

export interface ProjectEnvironmentConfig {
  name: string;
  apiKey: string;
  active: boolean;
  localEvalIdentityOverrides: boolean;
}

export interface ProjectNotificationsConfig {
  slackWebhookUrl?: string;
  emailRecipients?: string[];
  githubCommentsEnabled?: boolean;
  lastTestAt?: string;
}

export interface ProjectSettingsState {
  flagsmithMode: "self-hosted" | "cloud";
  flagsmithApiUrl: string;
  environments: ProjectEnvironmentConfig[];
  notifications: ProjectNotificationsConfig;
  team: TeamMemberRecord[];
  updatedAt: string;
}

export interface LiveStreamEventRecord {
  id: string;
  timestamp: string;
  flag: string;
  kind: string;
  mode: ParachuteMode | string;
  identity?: string;
  reason?: string;
  latencyMs?: number;
  parachuteOpened?: boolean;
  traits?: Record<string, string | number | boolean>;
}

export interface AuditEntryRecord {
  id: string;
  timestamp: string;
  flag?: string;
  category: "settings" | "security" | "escalation" | "team" | "connect" | "agent";
  action: string;
  actor: string;
  actorRole?: string;
  detail: string;
}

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

export interface CapturePolicyConfig {
  enabled: boolean;
  fieldAllowlist?: string[] | "all-with-redaction";
  maxBytes?: number;
  ttlSeconds?: number;
  allowWithSideEffects?: boolean;
}

export interface SegmentRuleSpec {
  trait: string;
  value: string;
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
  capture?: CapturePolicyConfig;
  exposurePct?: number;
  allowedSegments?: SegmentRuleSpec[];
  excludedSegments?: SegmentRuleSpec[];
  autoActions: AutoActionConfig;
  notifications?: {
    slack?: boolean;
    email?: boolean;
    github?: boolean;
  };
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

export interface LearnedInputShapeField {
  types: string[];
  min?: number;
  max?: number;
  examples: unknown[];
  optional?: boolean;
}

export interface LearnedInputShape {
  sampleCount: number;
  rootTypes: string[];
  fields: Record<string, LearnedInputShapeField>;
  updatedAt: string;
}

export interface CapturedCaseInput {
  input: unknown;
  currentResult?: unknown;
  nextResult?: unknown;
  nextError?: string;
}

export interface EncryptedCaseRecord {
  id: string;
  flag: string;
  kind: string;
  fingerprint: string;
  inputHash: string;
  traits: Record<string, string | number | boolean>;
  timestamp: string;
  expiresAt: string;
  /** Base64 AES-256-GCM IV (12 bytes) */
  iv: string;
  /** Base64 AES-256-GCM Auth Tag (16 bytes) */
  tag: string;
  /** Base64 AES-256-GCM encrypted JSON of { input, currentResult, nextResult, nextError } */
  ciphertext: string;
}

export interface ParachuteCase {
  id: string;
  flag: string;
  kind: string;
  fingerprint: string;
  inputHash: string;
  traits: Record<string, string | number | boolean>;
  timestamp: string;
  expiresAt: string;
  input: unknown;
  currentResult?: unknown;
  nextResult?: unknown;
  nextError?: string;
}

export interface FunctionMapEntry {
  module: string;
  current: string;
  next: string;
  language: "ts" | "js" | "python";
  sideEffects?: "none" | "yes";
  typesFile?: string;
  mockModule?: string;
}

export type ParachuteFunctionMap = Record<string, FunctionMapEntry>;

export interface ProofCaseResult {
  caseId: string;
  kind: string;
  passed: boolean;
  reason?: string;
  diffs?: Array<{ path: string; current: unknown; next: unknown }>;
  durationMs: number;
}

export interface ProofRunRecord {
  id: string;
  flag: string;
  commitSha?: string;
  branch?: string;
  ref?: string;
  totalReal: number;
  realPassed: number;
  totalSynthetic: number;
  syntheticMismatches: number;
  passed: boolean;
  summaryText: string;
  runnerDurationMs: number;
  createdAt: string;
  caseResults?: ProofCaseResult[];
}

export interface SampledRealIdentity {
  identifier: string;
  traits: Record<string, string | number | boolean>;
  seenAt: string;
}

export interface WhoMovesGroup {
  segmentKey: string;
  total: number;
  currentlyOnNext: number;
  proposedOnNext: number;
  movingToNext: number;
  movingOffNext: number;
  staying: number;
  sampleMovingIdentities: string[];
  sampleStayingIdentities: string[];
}

export interface WhoMovesPreview {
  flag: string;
  sampledTotal: number;
  currentlyOnNext: number;
  proposedOnNext: number;
  movingToNextCount: number;
  movingOffNextCount: number;
  stayingCount: number;
  bySegment: WhoMovesGroup[];
  sampleMovingIdentities: string[];
  sampleStayingIdentities: string[];
  evaluatedByEngine: "flagsmith-engine";
  previewHash: string;
  generatedAt: string;
}

export interface WhoMovesConvergence {
  flag: string;
  expectedMoved: number;
  observedMoved: number;
  status: "converging" | "matched" | "mismatch";
  message: string;
  checkedAt: string;
}

export interface AutonomyBudgetSpec {
  id: string;
  flag: string;
  maxExposurePct: number;
  allowedSegments: SegmentRuleSpec[];
  excludedSegments: SegmentRuleSpec[];
  startsAt: string;
  expiresAt: string;
  stepPolicy: {
    stepSizes: number[];
    minHoldMinutes: number;
  };
  requiredProof: {
    proofGatePass: boolean;
    shadowMinRuns: number;
    zeroConfirmedRegressions: boolean;
  };
  autoStop: {
    confirmedUsers: number;
    regressionRatePct: number;
    revokeOnConfirmedRegression: boolean;
  };
  strictMode?: boolean;
}

export interface BudgetStepRecord {
  id: string;
  timestamp: string;
  fromPct: number;
  toPct: number;
  actor: string;
  mode: "inside_budget" | "needs_human" | "passkey_step" | "lower_risk";
  verified: boolean;
  verificationMessage?: string;
}

export interface SignedAutonomyBudget {
  spec: AutonomyBudgetSpec;
  budgetHash: string;
  whoMovesPreviewHash: string;
  whoMovesSummary: {
    sampledTotal: number;
    movingToNextCount: number;
    stayingCount: number;
    bySegment: Array<{
      segmentKey: string;
      movingToNext: number;
      sampleIdentities: string[];
    }>;
  };
  signedBy: string;
  signedByRole: "owner" | "approver";
  credentialId: string;
  signedAt: string;
  status: "active" | "revoked" | "expired" | "superseded";
  revokedAt?: string;
  revokedReason?: string;
  lastStepAt?: string;
  stepsUsed: BudgetStepRecord[];
}

export interface RequestExposureResult {
  applied: boolean;
  status: "applied_inside_budget" | "applied_human_passkey" | "lowered" | "needs_human" | "hold_wait" | "revoked";
  flag: string;
  fromPct: number;
  toPct: number;
  reason: string;
  approvalUrl?: string;
  budget?: SignedAutonomyBudget | null;
  whoMoves?: WhoMovesPreview;
  verification?: WhoMovesConvergence;
}

export interface ReleaseRecord {
  flag: string;
  projectId: number;
  featureId?: number;
  mvOptionId?: number;
  experimentId?: number;
  healthStatus: "healthy" | "unhealthy";
  healthReason?: string;
  settings: ParachuteSettings;
  settingsHistory: ParachuteSettings[];
  metrics: {
    usersSaved: number;
    usersHarmed: number;
    nextExecutions: number;
    totalExecutions: number;
    confirmedRegressions: number;
    bothFailedCount: number;
    postCommitCount: number;
    asyncPostReturnCount: number;
    browserOnlyEvents?: number;
    shadowMatches: number;
    shadowMismatches: number;
    shadowErrors: number;
    droppedEvents: number;
    rateLimitedEvents?: number;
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
  recentStreamEvents?: LiveStreamEventRecord[];
  learnedInputShape?: LearnedInputShape;
  lastConvergence?: WhoMovesConvergence;
  lastFlagsmithPushAt?: string;
  sdkPickedUpAt?: string;
  updatedAt: string;
}

export interface ParachuteDbState {
  apiKeys: ParachuteApiKeyRecord[];
  confirmations: ConfirmationTokenRecord[];
  releases: Record<string, ReleaseRecord>;
  agent?: AgentStateStore;
  projectSettings?: ProjectSettingsState;
  users?: UserAccountRecord[];
  sessions?: UserSessionRecord[];
  webauthnChallenges?: WebAuthnChallengeRecord[];
  auditLog?: AuditEntryRecord[];
  cases?: Record<string, EncryptedCaseRecord[]>;
  proofs?: Record<string, ProofRunRecord[]>;
  budgets?: Record<string, SignedAutonomyBudget>;
  budgetHistory?: SignedAutonomyBudget[];
  recentIdentities?: Record<string, SampledRealIdentity[]>;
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
  capturedCase?: CapturedCaseInput;
  timestamp?: string;
}
