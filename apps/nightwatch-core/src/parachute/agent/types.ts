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
  | "propose"
  | "lower_risk"
  | "fix_pr"
  | "cleanup_pr"
  | "archive"
  | "chat"
  | "blocked_raise_risk";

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
  humanClicksByFlag: Record<string, number>;
  releasedAtByFlag: Record<string, string>;
  aiCallsByFlag: Record<string, number>;
  lastLlmUsed?: { model: string | null; provider: string | null; cached: boolean; label: string };
}
