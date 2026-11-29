import type { CauseInvestigationBoard } from "../investigation.js";
import type { FunctionMapEntry, ParachuteMode, ParachuteSettings } from "../types.js";

export type AgentProposalKind =
  | "setup_shadow"
  | "mark_noise"
  | "draft_fix"
  | "go_live"
  | "release"
  | "budget_request"
  | "raise_exposure"
  | "cleanup_pr"
  | "archive_flag";

export type AgentStepType =
  | "intake"
  | "setup"
  | "watch"
  | "explain"
  | "explain_user"
  | "propose"
  | "abstain"
  | "lower_risk"
  | "fix_pr"
  | "cleanup_pr"
  | "archive"
  | "pr_review"
  | "chat"
  | "blocked_raise_risk";

export interface ProposalConfidence {
  level: "certain" | "statistical" | "abstain";
  basis: string;
  sampleSize: number;
  ratePct?: number;
  eValue?: number;
}

export interface RepoLearningRule {
  id: string;
  pattern: string;
  kind: "dismiss_suggestion" | "ignore_noise" | "feedback_down";
  reason: string;
  active: boolean;
  createdAt: string;
  updatedBy: string;
}

export interface JumpmasterRunStep {
  step: string;
  command?: string;
  decision: string;
  result: string;
  durationMs: number;
}

export interface JumpmasterRunRecord {
  id: string;
  flag: string;
  kind: "intake" | "setup" | "watch" | "exposure" | "pr_review" | "cleanup" | "explain_user";
  plan: {
    summary: string;
    steps: string[];
    budgetNeeded?: string;
    flagsmithCliCommands: string[];
    createdAt: string;
  };
  executionSteps: JumpmasterRunStep[];
  aiUsage: {
    calls: number;
    tokensEstimate: number;
    provider: string | null;
    model: string | null;
    estimatedCostUsd: 0;
  };
  totalDurationMs: number;
  status: "planned" | "completed" | "blocked" | "abstained";
  createdAt: string;
}

export interface AgentFeedbackRecord {
  id: string;
  targetId: string;
  flag: string;
  rating: "up" | "down";
  note?: string;
  pattern?: string;
  actor: string;
  createdAt: string;
}

export interface IntakeFunctionProposal {
  filePath: string;
  functionName: string;
  flagName: string;
  sideEffects: "none" | "yes";
  commitPointHint?: string;
  shadowKind: "refactor" | "behaviour_change";
  riskScore: number;
  reason: string;
  currentSnippet?: string;
  nextSnippet?: string;
}

export interface AgentPlanCard {
  id: string;
  flag: string;
  source: "pr" | "diff" | "coding_agent";
  prNumber?: number;
  title: string;
  functions: IntakeFunctionProposal[];
  proposedMode: "shadow";
  proposedTimeoutMs: number;
  shadowKind: "refactor" | "behaviour_change";
  sideEffects: "none" | "yes";
  codemodFiles: Array<{ path: string; content: string; summary: string }>;
  functionMapping?: FunctionMapEntry;
  reasons: string[];
  aiSummary?: string | null;
  aiLabel?: string;
  model?: string | null;
  tokensEstimate?: number;
  status: "pending_approval" | "applied" | "rejected";
  createdAt: string;
  appliedAt?: string;
  approvedBy?: string;
  approvalUrl: string;
  draftPr?: {
    number?: number;
    url?: string;
    branch: string;
    draft: true;
    merged: false;
  };
}

export interface AgentProposal {
  id: string;
  flag: string;
  kind: AgentProposalKind;
  title: string;
  reason: string;
  evidenceSummary: string;
  recommendedPatch?: Partial<ParachuteSettings>;
  noisePath?: string;
  targetMode?: ParachuteMode;
  requiresConfirmationToken: boolean;
  status: "pending" | "approved" | "rejected" | "executed";
  approvalUrl?: string;
  draftPrUrl?: string;
  draftPrNumber?: number;
  fixFiles?: Array<{ path: string; content: string; checksPassed: boolean; checkOutput?: string }>;
  aiSummary?: string | null;
  aiLabel?: string;
  confidence?: ProposalConfidence;
  investigationBoard?: CauseInvestigationBoard;
  feedback?: "up" | "down";
  prReviewMarkdown?: string;
  createdAt: string;
  resolvedAt?: string;
  resolvedBy?: string;
}

export interface AgentActivityEntry {
  id: string;
  timestamp: string;
  flag: string;
  stepType: AgentStepType;
  what: string;
  why: string;
  evidence?: string;
  flagsmithCliCommand?: string;
  actor: string;
  budgetStatus?: "inside_budget" | "needs_human" | "lower_risk";
  runId?: string;
  feedback?: "up" | "down";
  model?: string | null;
  cached?: boolean;
  tokensEstimate?: number;
}

export interface AgentTimeSavedSummary {
  agentSteps: number;
  humanClicks: number;
  estimatedHumanMinutesSaved: number;
  humanSecondsSpent: number;
  summaryText: string;
}

export interface AgentStateStore {
  plans: AgentPlanCard[];
  proposals: AgentProposal[];
  activity: AgentActivityEntry[];
  runs?: JumpmasterRunRecord[];
  learnings?: RepoLearningRule[];
  feedbackLog?: AgentFeedbackRecord[];
  humanClicksByFlag: Record<string, number>;
  releasedAtByFlag: Record<string, string>;
  aiCallsByFlag: Record<string, number>;
  lastLlmUsed?: { model: string | null; provider: string | null; cached: boolean; label: string };
}
