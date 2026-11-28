// shortcut: one JSON file, fine for one rollout at a time; move to SQLite if running many
import fs from "node:fs";
import path from "node:path";
import type { EvidenceReport } from "./evidence.js";
import type { PreflightConfig, RolloutStageConfig, SegmentRuleSpec } from "./config.js";
import type { FlagsmithTargetingCleanup } from "./flagsmith.js";
import type { PrRiskAssessment, ReleaseWindowsConfig } from "./policy.js";

export interface CleanupPrState {
  number: number;
  url: string;
  branch: string;
  draft: boolean;
  cleanedFiles: string[];
  skippedFiles: Array<{ path: string; reason: string }>;
  createdAt: string;
  merged?: boolean;
  mergedBy?: string;
  archived?: boolean;
  archivedAt?: string;
}

export interface PartialRollbackRecord {
  trait: string;
  value: string;
  humanLabel: string;
  segmentId?: number;
  featureSegmentId?: number;
  featureStateId?: number;
  triggeredAt: string;
  reason: string;
  actor: string;
  auto: boolean;
  confidence?: number;
}

export interface PendingPartialTarget {
  trait: string;
  value: string;
  humanLabel: string;
  confidence: number;
  bonferroniThreshold: number;
  controlExposed: number;
  controlErrors: number;
  treatmentExposed: number;
  treatmentErrors: number;
}

export interface TimeseriesPoint {
  timestamp: string;
  controlRate: number;
  treatmentRate: number;
  step: number;
  event?: string;
}

export interface TimelineEntry {
  timestamp: string;
  actor: string;
  source: "cli" | "github" | "brake" | "accelerator" | "system";
  action: string;
  details?: string;
}

export interface QueuedRolloutStart {
  issueNumber: number;
  issueUrl: string;
  featureName: string;
  hypothesis: string;
  queuedAt: string;
}

export interface PreflightCohortVerdict {
  trait: string;
  value: string;
  label: string;
  passed: boolean;
  identitiesTested: number;
  stepsRun: number;
  failedStep?: string;
  httpStatus?: number;
  errorMessage?: string;
  topCodeLocation?: string;
  variantObserved?: string;
}

export interface PreflightDraftFlowRecord {
  name: string;
  method: string;
  path: string;
  body?: string;
  expectStatus?: number;
  cohort?: { trait: string; value: string };
}

export interface PreflightDraftState {
  status: "pending_approval" | "approved";
  draftPath: string;
  commentId?: number;
  label: string;
  model?: string | null;
  generatedAt: string;
  approvedAt?: string;
  approvedBy?: string;
  flows: PreflightDraftFlowRecord[];
  droppedFlows: Array<{ name: string; method: string; path: string; reason: string }>;
}

export interface AiFixPrState {
  status: "draft_pr_opened" | "posted_as_text" | "skipped";
  label: string;
  model?: string | null;
  filePath: string;
  errorLocation: string;
  explanation: string;
  diffSummary: string;
  checkCommand?: string;
  checksPassed: boolean;
  checkOutput?: string;
  prNumber?: number;
  prUrl?: string;
  branch?: string;
  commentId?: number;
  createdAt: string;
}

export interface AiIncidentSummaryState {
  text: string;
  label: string;
  model?: string | null;
  cached?: boolean;
  generatedAt: string;
}

export interface PreflightResultState {
  status: "passed" | "blocked";
  ranAt: string;
  completedAt: string;
  durationMs: number;
  source: "sql_7d" | "config_fallback" | "default";
  cohortsTested: number;
  syntheticIdentitiesCreated: number;
  cleanedUpCount: number;
  verdicts: PreflightCohortVerdict[];
  summaryLine: string;
  evidence?: EvidenceReport;
  evidenceMarkdown?: string;
}

export interface RolloutState {
  featureName: string;
  featureId?: number;
  mvOptionId?: number;
  experimentId: number;
  rolloutMode?: "guarded" | "autopilot";
  planApproved?: boolean;
  shipMode?: "auto" | "ask";
  steps?: number[];
  holdMinutes?: number;
  guardrailEvents?: string[];
  successEvent?: string;
  viewEvent?: string;
  stages?: RolloutStageConfig[];
  currentStageIndex?: number;
  stageStartedAt?: string;
  pinnedIdentities?: string[];
  excludedIdentities?: string[];
  excludedSegments?: SegmentRuleSpec[];
  partialRollbacks?: PartialRollbackRecord[];
  pendingPartialTarget?: PendingPartialTarget;
  flagsmithCleanup?: FlagsmithTargetingCleanup;
  releaseWindows?: ReleaseWindowsConfig;
  riskAssessment?: PrRiskAssessment;
  windowBlockedNoticeKey?: string;
  cleanupPr?: CleanupPrState;
  preflightConfig?: PreflightConfig;
  preflight?: PreflightResultState;
  preflightDraft?: PreflightDraftState;
  aiRiskHints?: Array<{ whatCouldBreak: string; forWhom: string; trait?: string; value?: string }>;
  aiFixPr?: AiFixPrState;
  aiIncidentSummary?: AiIncidentSummaryState;
  syntheticIdentityIds?: Array<{ identifier: string; identityId: number }>;
  status: "waiting" | "running" | "paused" | "killed" | "blocked" | "completed";
  currentStep: number;
  rolloutPercentage: number;
  startedAt: string;
  stepStartedAt: string;
  consecutiveKillBreaches: number;
  detectorBreaches?: {
    errorRate: number;
    newErrorType: number;
    segment: number;
    latency: number;
  };
  triggeredDetector?: {
    id: string;
    name: string;
    signal: string;
    headline: string;
  };
  latencySummary?: {
    controlMeanMs: number;
    treatmentMeanMs: number;
    controlP95Ms: number;
    treatmentP95Ms: number;
    p95Ratio: number;
  };
  pauseReason?: string;
  lastHealthStatus?: "healthy" | "unhealthy";
  lastHealthReason?: string;
  lastBrakeCheck?: string;
  lastBrakeAction?: string;
  lastAcceleratorCheck?: string;
  lastAcceleratorAction?: string;
  issueNumber?: number;
  issueUrl?: string;
  statusCommentId?: number;
  lastStatusBody?: string;
  decisionCommentId?: number;
  pendingDecision?:
  | "approve_step"
  | "approve_plan"
  | "approve_preflight_draft"
  | "kill_proposed"
  | "partial_kill_proposed"
  | "ship"
  | "resume";
  lastGithubPollAt?: string;
  processedCommentIds?: number[];
  processedReactionIds?: number[];
  timeseries?: TimeseriesPoint[];
  timeline?: TimelineEntry[];
  // Measured metrics & deterministic forensics
  controlExposed?: number;
  controlErrors?: number;
  controlCheckouts?: number;
  treatmentExposed?: number;
  treatmentErrors?: number;
  treatmentCheckouts?: number;
  checkoutViews?: number;
  usersHarmed?: number;
  usersProtected?: number;
  protectedPercentage?: number;
  estimatedErrorsPrevented?: number;
  cohortBreakdown?: { guestErrors: number; authenticatedErrors: number };
  gateChecklist?: {
    minExposed: boolean;
    minErrors: boolean;
    minRatio: boolean;
    minConfidence: boolean;
    consecutiveChecks: number;
  };
  firstBreachAt?: string;
  killProposedAt?: string;
  killAppliedAt?: string;
  killPropagationMs?: number;
  timeToDetectMs?: number;
  timeToKillMs?: number;
  timeToDecisionMinutes?: number | null;
  evidencePosted?: boolean;
  evidence?: EvidenceReport;
  originalFlagDescription?: string;
  lastFlagDescription?: string;
  releaseReportPosted?: boolean;
  releaseReportPath?: string;
  releaseReport?: string;
  queuedStarts?: QueuedRolloutStart[];
  handledStartIssueNumbers?: number[];
  history?: RolloutState[];
  updatedAt: string;
}

export class CorruptStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CorruptStateError";
  }
}

export function getStateFilePath(): string {
  const configured = process.env.STATE_FILE_PATH;
  if (configured && configured.trim().length > 0) {
    return path.resolve(configured.trim());
  }
  return path.resolve(process.cwd(), ".nightwatch-state.json");
}

export function loadState(): RolloutState | null {
  const filePath = getStateFilePath();
  if (!fs.existsSync(filePath)) {
    return null;
  }
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw) as RolloutState;
  } catch (err: any) {
    throw new CorruptStateError(
      `Corrupt state file: '${filePath}' exists but failed to parse JSON (${err.message}). Halting to prevent rollout state loss.`
    );
  }
}

/**
 * Atomic write using temporary file + rename to avoid partial state corruption on crash.
 */
export function saveState(state: RolloutState): void {
  const filePath = getStateFilePath();
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tempPath = `${filePath}.${Date.now()}.${Math.floor(Math.random() * 10000)}.tmp`;

  if (state.timeseries && state.timeseries.length > 500) {
    state.timeseries = state.timeseries.slice(-500);
  }
  state.updatedAt = new Date().toISOString();
  fs.writeFileSync(tempPath, JSON.stringify(state, null, 2), "utf8");
  fs.renameSync(tempPath, filePath);
}

export function updateState(updates: Partial<RolloutState>): RolloutState {
  const current = loadState();
  if (!current) {
    throw new Error("Cannot update state: no active rollout state found in state file");
  }
  const updated: RolloutState = {
    ...current,
    ...updates,
    updatedAt: new Date().toISOString(),
  };
  saveState(updated);
  return updated;
}

/**
 * Archive a completed/killed rollout into state.history (capped at 20) when starting a new rollout.
 */
export function archiveAndStartNewRollout(newState: RolloutState): RolloutState {
  const previous = loadState();
  const prevHistory = previous?.history || [];
  let nextHistory = [...prevHistory];

  if (previous && (previous.status === "killed" || previous.status === "completed")) {
    const {
      history: _ignored,
      lastStatusBody: _body,
      queuedStarts: _q,
      handledStartIssueNumbers: _h,
      ...snapshot
    } = previous;
    nextHistory = [snapshot as RolloutState, ...prevHistory].slice(0, 20);
  }

  const mergedHandled = Array.from(
    new Set([
      ...(previous?.handledStartIssueNumbers ?? []),
      ...(newState.handledStartIssueNumbers ?? []),
      ...(newState.issueNumber ? [newState.issueNumber] : []),
    ])
  );

  const nextState: RolloutState = {
    ...newState,
    queuedStarts: newState.queuedStarts ?? previous?.queuedStarts,
    handledStartIssueNumbers: mergedHandled,
    history: nextHistory,
  };
  saveState(nextState);
  return nextState;
}
