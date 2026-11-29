export interface PlainRolloutSummary {
  id: string;
  featureName: string;
  experimentId: number;
  status: string;
  currentStep: number;
  steps?: number[];
  rolloutPercentage: number;
  holdMinutes?: number;
  startedAt?: string;
  stepStartedAt?: string;
  health: "healthy" | "kill_proposed" | "killed" | "paused" | "waiting" | "completed" | "blocked";
  rolloutMode?: "guarded" | "autopilot";
  planApproved?: boolean;
  shipMode?: "auto" | "ask";
  pendingDecision?: "approve_step" | "approve_plan" | "kill_proposed" | "ship" | "resume";
  decisionCommentId?: number;
  decisionCommentUrl?: string;
  pauseReason?: string;
  usersHarmed?: number;
  usersProtected: number;
  protectedPercentage: number;
  estimatedErrorsPrevented: number;
  humanActionsCount?: number;
  issueUrl?: string;
  updatedAt: string;
}

export interface PlainEvidenceData {
  generatedAt: string;
  totalErrors: number;
  topErrors: Array<{ message: string; count: number; sharePct: number }>;
  topCodeLocation: {
    location: string;
    count: number;
    sharePct: number;
    sourceLine?: string;
  } | null;
  cohorts: Array<{ cohort: string; count: number; sharePct: number }>;
  cohortSummary: string;
  oldErrorRatePct: number;
  oldErrors: number;
  oldExposed: number;
  newErrorRatePct: number;
  newErrors: number;
  newExposed: number;
  lastStepNumber: number;
  lastStepPercentage: number;
  firstErrorAt: string | null;
  errorOnsetSummary: string;
  detectorName?: string;
  detectorHeadline?: string;
  latencySummaryLine?: string;
  markdown: string;
}

export interface PlainTimelineItem {
  timestamp: string;
  actor: string;
  source: string;
  action: string;
  details?: string;
}

export interface PlainStageConfig {
  name: string;
  kind: "segment" | "percentage";
  segment?: string;
  trait?: string;
  operator?: string;
  value?: string;
  percentage?: number;
  holdMinutes: number;
  approval: "auto" | "human";
}

export interface PlainSegmentRuleSpec {
  name?: string;
  segment?: string;
  trait?: string;
  operator?: string;
  value?: string;
}

export interface PlainPartialRollback {
  trait: string;
  value: string;
  humanLabel: string;
  triggeredAt: string;
  reason: string;
  actor: string;
  auto: boolean;
  confidence?: number;
}

export interface PlainRiskAssessment {
  level: "Low" | "Medium" | "High";
  score: number;
  reasons: string[];
  appliedActions: string[];
  prNumber?: number;
  prUrl?: string;
  prTitle?: string;
  filesChanged: number;
  linesChanged: number;
}

export interface PlainCleanupPr {
  number: number;
  url: string;
  branch: string;
  draft: boolean;
  cleanedFiles: string[];
  skippedFiles: Array<{ path: string; reason: string }>;
  merged?: boolean;
  archived?: boolean;
}

export interface PlainAiRiskHint {
  whatCouldBreak: string;
  forWhom: string;
  trait?: string;
  value?: string;
}

export interface PlainAiFixPr {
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
  createdAt: string;
}

export interface PlainAiIncidentSummary {
  text: string;
  label: string;
  model?: string | null;
  cached?: boolean;
  generatedAt: string;
}

export interface PlainPreflightCohortVerdict {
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

export interface PlainPreflightResult {
  status: "passed" | "blocked";
  ranAt: string;
  completedAt: string;
  durationMs: number;
  source: "sql_7d" | "config_fallback" | "default";
  cohortsTested: number;
  syntheticIdentitiesCreated: number;
  cleanedUpCount: number;
  verdicts: PlainPreflightCohortVerdict[];
  summaryLine: string;
  evidenceMarkdown?: string;
}

export interface PlainRolloutDetail extends PlainRolloutSummary {
  controlExposed: number;
  controlErrors: number;
  controlCheckouts: number;
  treatmentExposed: number;
  treatmentErrors: number;
  treatmentCheckouts: number;
  checkoutViews: number;
  cohortBreakdown: { guestErrors: number; authenticatedErrors: number };
  stages?: PlainStageConfig[];
  currentStageIndex?: number;
  pinnedIdentities?: string[];
  excludedIdentities?: string[];
  excludedSegments?: PlainSegmentRuleSpec[];
  partialRollbacks?: PlainPartialRollback[];
  riskAssessment?: PlainRiskAssessment;
  releaseWindowStatus?: { allowed: boolean; timezone: string; reason?: string; nextOpenSummary?: string };
  cleanupPr?: PlainCleanupPr;
  preflight?: PlainPreflightResult;
  aiRiskHints?: PlainAiRiskHint[];
  aiFixPr?: PlainAiFixPr;
  aiIncidentSummary?: PlainAiIncidentSummary;
  gateChecklist?: {
    minExposed: boolean;
    minErrors: boolean;
    minRatio: boolean;
    minConfidence: boolean;
    consecutiveChecks: number;
  };
  timeToDetectMs?: number;
  timeToKillMs?: number;
  killPropagationMs?: number;
  timeToDecisionMinutes?: number | null;
  confidencePct?: number | null;
  evidence?: PlainEvidenceData;
  releaseReport?: string;
  releaseReportPath?: string;
  timeseries: Array<{
    timestamp: string;
    controlRate: number;
    treatmentRate: number;
    step: number;
    event?: string;
  }>;
  timeline: PlainTimelineItem[];
}

export type PlainStatusLabel =
  | "Waiting for approval"
  | "Rolling out"
  | "Healthy"
  | "Stopped"
  | "Blocked"
  | "Shipped";

export type SemanticTone = "amber" | "green" | "red";

export function formatFeatureTitle(flagName: string): string {
  // Sandbox releases on the hosted demo are stored as judge_<name>; show them as "<Name> (demo)".
  if (/^judge_/.test(flagName)) return `${formatFeatureTitle(flagName.slice("judge_".length))} (demo)`;
  return flagName
    .split(/[_-]+/)
    .filter(Boolean)
    .map((part) => (/^v\d+$/i.test(part) ? part.toLowerCase() : part[0].toUpperCase() + part.slice(1)))
    .join(" ");
}

export function deriveStatusDisplay(r: Pick<PlainRolloutSummary, "status" | "health" | "currentStep" | "pendingDecision">): {
  label: PlainStatusLabel;
  tone: SemanticTone;
} {
  if (r.status === "blocked" || r.health === "blocked") {
    return { label: "Blocked", tone: "red" };
  }
  if (r.status === "killed" || r.health === "killed") {
    return { label: "Stopped", tone: "red" };
  }
  if (r.status === "completed" || r.health === "completed") {
    return { label: "Shipped", tone: "green" };
  }
  if (
    r.status === "waiting" ||
    r.status === "paused" ||
    r.health === "waiting" ||
    r.health === "paused" ||
    r.health === "kill_proposed" ||
    Boolean(r.pendingDecision)
  ) {
    return { label: "Waiting for approval", tone: "amber" };
  }
  if (r.currentStep >= 3) {
    return { label: "Healthy", tone: "green" };
  }
  return { label: "Rolling out", tone: "green" };
}

export function needsHumanApproval(r: Pick<PlainRolloutSummary, "status" | "health" | "pendingDecision" | "issueUrl">): boolean {
  if (!r.issueUrl) return false;
  if (r.status === "completed" || r.status === "killed" || r.status === "blocked") return false;
  return Boolean(r.pendingDecision || r.status === "waiting" || r.status === "paused" || r.health === "kill_proposed");
}

export function stepTreatmentShare(rolloutPercentage: number, currentStep: number): number {
  if (currentStep === 0) return 0;
  if (rolloutPercentage > 0) return Math.round(rolloutPercentage / 2);
  if (currentStep === 1) return 5;
  if (currentStep === 2) return 25;
  return 50;
}

export function buildStatusSentence(r: PlainRolloutSummary): string {
  if (r.status === "blocked" || r.health === "blocked") {
    return "Blocked by Preflight before Step 1 — 0 real users affected.";
  }
  if (r.status === "killed" || r.health === "killed") {
    return "Stopped automatically after catching errors — rolled back to 0%.";
  }
  if (r.status === "completed" || r.health === "completed") {
    return "Shipped cleanly to 100% of users.";
  }
  if (r.health === "kill_proposed" || r.pendingDecision === "kill_proposed") {
    return "Problem found in the new version — waiting for your approval to stop.";
  }
  if (r.pendingDecision === "approve_plan" || (r.status === "waiting" && r.rolloutMode === "autopilot")) {
    return "Ready at 0% — waiting for your one-click plan approval in GitHub.";
  }
  if (r.status === "waiting" || r.pendingDecision === "approve_step") {
    return "Holding at the current step — waiting for your approval to advance.";
  }
  if (r.pendingDecision === "ship") {
    return "Healthy at Step 3 (50% of users) — ready to ship to 100%.";
  }
  if (r.status === "paused" || r.health === "paused") {
    return "Paused safely for review — current version serves 100% of users.";
  }

  const share = stepTreatmentShare(r.rolloutPercentage, r.currentStep);
  const holdMins = r.holdMinutes ?? 3;
  if (r.stepStartedAt) {
    const endMs = new Date(r.stepStartedAt).getTime() + holdMins * 60_000;
    const remMs = endMs - Date.now();
    if (Number.isFinite(remMs) && remMs > 0) {
      const minsLeft = Math.max(1, Math.ceil(remMs / 60_000));
      return `Live for ${share}% of users · healthy · next step in ${minsLeft} min`;
    }
  }
  return `Live for ${share}% of users · healthy · safety checks passing`;
}

export function formatShortDuration(ms?: number | null): string {
  if (ms === undefined || ms === null) return "—";
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

export function formatShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" });
}

export function shortenLocation(loc: string): string {
  const parts = loc.split("/");
  return parts[parts.length - 1] || loc;
}

export function shortenErrorPhrase(msg: string): string {
  const reading = msg.match(/reading ['"`]([^'"`]+)['"`]/i);
  if (reading?.[1] && /undefined/i.test(msg)) {
    return `'${reading[1]} undefined'`;
  }
  const clean = msg.trim();
  return clean.length > 48 ? `'${clean.slice(0, 45)}...'` : `'${clean}'`;
}

export function formatCauseOneLiner(ev?: PlainEvidenceData): string | null {
  if (!ev) return null;
  const parts: string[] = [];
  if (ev.topCodeLocation?.location) {
    parts.push(shortenLocation(ev.topCodeLocation.location));
  }
  if (ev.cohorts.length > 0) {
    const top = ev.cohorts[0];
    parts.push(top.sharePct === 100 ? `only ${top.cohort}` : `${top.sharePct}% ${top.cohort}`);
  }
  if (ev.topErrors.length > 0) {
    parts.push(shortenErrorPhrase(ev.topErrors[0].message));
  }
  if (parts.length === 0) return null;
  return `Cause: ${parts.join(" · ")}`;
}

export interface StoryStep {
  id: string;
  time: string;
  sentence: string;
  tone: SemanticTone;
}

export function buildStoryTimeline(rollout: PlainRolloutDetail): StoryStep[] {
  const steps: StoryStep[] = [];
  const raw = rollout.timeline || [];

  for (let i = 0; i < raw.length; i++) {
    const ev = raw[i];
    const time = formatShortTime(ev.timestamp);
    const act = ev.action;

    if (act === "start") {
      const fromPr = ev.actor === "nightwatch-autostart" || (ev.details || "").includes("PR");
      steps.push({
        id: `${i}-start`,
        time,
        sentence: fromPr
          ? `Merged code opened release at 0% (Current version safe)`
          : `Release created at 0% — waiting for approval`,
        tone: "amber",
      });
      continue;
    }

    if (act.startsWith("approve_plan:stage") || act.startsWith("approve:stage") || act.startsWith("auto_advance:stage")) {
      const stMatch = act.match(/stage(\d+)/);
      const stNum = stMatch ? parseInt(stMatch[1], 10) : 1;
      const stageCfg = rollout.stages?.[stNum - 1];
      const stageDesc = stageCfg
        ? stageCfg.kind === "segment"
          ? `stage '${stageCfg.name}' (${stageCfg.segment || `${stageCfg.trait}=${stageCfg.value}`})`
          : `${stageCfg.percentage}% rollout (${Math.round((stageCfg.percentage ?? 0) / 2)}% new version)`
        : `stage ${stNum}`;
      steps.push({
        id: `${i}-stage`,
        time,
        sentence:
          ev.source === "github"
            ? `Approved by @${ev.actor} — live for ${stageDesc}`
            : `Passed safety checks — advanced to ${stageDesc}`,
        tone: "green",
      });
      continue;
    }

    if (act.startsWith("approve_plan")) {
      steps.push({
        id: `${i}-plan`,
        time,
        sentence: `Approved by @${ev.actor} — rolled out to 5% of users`,
        tone: "green",
      });
      continue;
    }

    if (act.startsWith("approve:step") || act.startsWith("auto_advance:step")) {
      const stepMatch = act.match(/step(\d+)/);
      const stepNum = stepMatch ? parseInt(stepMatch[1], 10) : rollout.currentStep;
      const share = stepNum === 1 ? 5 : stepNum === 2 ? 25 : stepNum === 3 ? 50 : 100;
      steps.push({
        id: `${i}-adv`,
        time,
        sentence:
          ev.source === "github"
            ? `Approved by @${ev.actor} — rolled out to ${share}% of users`
            : `Passed hold window cleanly — rolled out to ${share}% of users`,
        tone: "green",
      });
      continue;
    }

    if (act === "auto_partial_kill" || act === "partial_kill") {
      steps.push({
        id: `${i}-partial-kill`,
        time,
        sentence: ev.details || `Stopped new version for failing segment only — healthy users kept rolling out`,
        tone: "amber",
      });
      continue;
    }

    if (act === "preflight_block") {
      steps.push({
        id: `${i}-preflight-block`,
        time,
        sentence: ev.details || `Preflight blocked release before Step 1 — 0 real users affected`,
        tone: "red",
      });
      continue;
    }

    if (act === "preflight_pass") {
      steps.push({
        id: `${i}-preflight-pass`,
        time,
        sentence: ev.details || `Preflight checks passed across all cohorts — 0 real users affected`,
        tone: "green",
      });
      continue;
    }

    if (act === "approve_preflight_draft") {
      steps.push({
        id: `${i}-approve-preflight-draft`,
        time,
        sentence: `Approved AI-drafted Preflight flows (@${ev.actor})`,
        tone: "green",
      });
      continue;
    }

    if (act === "cleanup_pr") {
      steps.push({
        id: `${i}-cleanup-pr`,
        time,
        sentence: ev.details || `Opened draft cleanup PR to remove old flag checks`,
        tone: "green",
      });
      continue;
    }

    if (act === "archive_flag") {
      steps.push({
        id: `${i}-archive-flag`,
        time,
        sentence: ev.details || `Cleanup PR merged — archived Flagsmith flag`,
        tone: "green",
      });
      continue;
    }

    if (act === "auto_kill" || act === "kill_triggered") {
      const ctrlPct =
        rollout.controlExposed > 0
          ? `${((rollout.controlErrors / rollout.controlExposed) * 100).toFixed(1)}%`
          : "0%";
      const newPct =
        rollout.treatmentExposed > 0
          ? `${((rollout.treatmentErrors / rollout.treatmentExposed) * 100).toFixed(1)}%`
          : "high";
      steps.push({
        id: `${i}-problem`,
        time,
        sentence: `Problem found — new version hit ${newPct} errors vs ${ctrlPct} on current version`,
        tone: "red",
      });
      steps.push({
        id: `${i}-autostop`,
        time,
        sentence: `Stopped automatically — rolled back to 0%`,
        tone: "red",
      });
      continue;
    }

    if (act === "kill" || act === "abort") {
      steps.push({
        id: `${i}-stop`,
        time,
        sentence: `Stopped by @${ev.actor} — rolled back to 0%`,
        tone: "red",
      });
      continue;
    }

    if (act === "kill_verified_live") {
      const cutoff = rollout.killPropagationMs ? formatShortDuration(rollout.killPropagationMs) : "under 2s";
      steps.push({
        id: `${i}-cutoff`,
        time,
        sentence: `Verified live traffic back on current version in ${cutoff}`,
        tone: "red",
      });
      continue;
    }

    if (act === "pause") {
      steps.push({
        id: `${i}-pause`,
        time,
        sentence:
          ev.source === "github" || ev.source === "cli"
            ? `Paused by @${ev.actor}`
            : `Paused safely — errors rose across both versions`,
        tone: "amber",
      });
      continue;
    }

    if (act === "resume") {
      steps.push({
        id: `${i}-resume`,
        time,
        sentence: `Resumed by @${ev.actor}`,
        tone: "green",
      });
      continue;
    }

    if (act === "ship" || act === "auto_ship") {
      steps.push({
        id: `${i}-ship`,
        time,
        sentence:
          ev.source === "github"
            ? `Shipped to 100% of users by @${ev.actor}`
            : `Safety checks passed — shipped to 100% of users`,
        tone: "green",
      });
      continue;
    }

    if (act === "abandon") {
      steps.push({
        id: `${i}-abandon`,
        time,
        sentence: `Reverted 100% of users to current version by @${ev.actor}`,
        tone: "amber",
      });
      continue;
    }
  }

  const cause = formatCauseOneLiner(rollout.evidence);
  if (cause) {
    steps.push({
      id: "evidence-cause",
      time: formatShortTime(rollout.evidence!.generatedAt),
      sentence: cause,
      tone: "red",
    });
  }

  return steps;
}
