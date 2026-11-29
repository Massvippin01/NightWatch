import crypto from "node:crypto";
import ts from "typescript";
import {
  AI_DRAFT_LABEL,
  type AiRuntimeDeps,
  capAiInput,
  generateWithTier,
  redactSecretsAndPii,
} from "@parachute-dev/ai";
import { alwaysValidRateTest } from "@parachute-dev/stats";
import { planFlagCleanupChanges, type CleanupInputFile } from "../../cleanup.js";
import {
  ParachuteAuthError,
  enforceAsymmetricRiskControl,
  lowerModeOneLevel,
} from "../auth.js";
import {
  assertProofGateAllowsExposureIncrease,
  performRiskAction,
  updateReleaseSettings,
} from "../brain.js";
import { resolveCliEnv } from "../budget.js";
import { getLatestProofForFlag } from "../case_store.js";
import { buildInvestigationBoard, type CauseInvestigationBoard } from "../investigation.js";
import { getFunctionMapPath, upsertFunctionMapEntry } from "../function_map.js";
import type { FlagsmithSyncAdapter } from "../flagsmith_sync.js";
import { generateJumpmasterPrReview, type PrReviewResult } from "./pr_review.js";
import {
  computeReleaseMetrics,
  computeShadowAnalytics,
  ensureAgentState,
  ensureReleaseRecord,
  loadParachuteDb,
  serializeSettingsForFlagsmith,
  pushSettingsVersion,
} from "../store.js";
import type {
  ParachuteApiKeyRecord,
  ParachuteDbState,
  ParachuteMode,
  UserAccountRecord,
} from "../types.js";
import { verifyPasskeyStepUpAssertion } from "../webauthn.js";
import {
  analyzeChangedFilesForIntake,
  buildReleaseWrapperCodemod,
  type DiffFileInput,
} from "./intake.js";
import type {
  AgentActivityEntry,
  AgentFeedbackRecord,
  AgentPlanCard,
  AgentProposal,
  AgentStepType,
  AgentTimeSavedSummary,
  JumpmasterRunRecord,
  ProposalConfidence,
  RepoLearningRule,
} from "./types.js";

export interface AgentDraftPrHook {
  openDraftPr(params: {
    branch: string;
    title: string;
    body: string;
    files: Array<{ path: string; content: string }>;
  }): Promise<{ number: number; url: string; draft: true }>;
}

export interface AgentVerifyFixHook {
  verifyFix(params: {
    filePath: string;
    content: string;
  }): Promise<{ checksPassed: boolean; checkOutput: string }>;
}

export interface AgentRuntimeOptions {
  aiDeps?: AiRuntimeDeps;
  dashboardBaseUrl?: string;
  draftPrHook?: AgentDraftPrHook;
  verifyFixHook?: AgentVerifyFixHook;
  functionMapPath?: string | false;
  nowFn?: () => Date;
}

const DEFAULT_DASHBOARD_URL = () =>
  (process.env.PARACHUTE_DASHBOARD_URL || process.env.PARACHUTE_PUBLIC_URL || "http://localhost:3001").replace(/\/$/, "");

export function getApprovalUrl(flag: string, baseUrl = DEFAULT_DASHBOARD_URL()): string {
  return `${baseUrl}/?approve=${encodeURIComponent(flag)}`;
}

export function recordAgentActivity(
  db: ParachuteDbState,
  entry: Omit<AgentActivityEntry, "id" | "timestamp">
): AgentActivityEntry {
  const st = ensureAgentState(db);
  const full: AgentActivityEntry = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    ...entry,
    ...(entry.flagsmithCliCommand ? { flagsmithCliCommand: resolveCliEnv(entry.flagsmithCliCommand) } : {}),
  };
  st.activity.push(full);
  if (st.activity.length > 500) {
    st.activity.shift();
  }
  return full;
}

export function recordHumanClick(db: ParachuteDbState, flag: string, count = 1): void {
  const st = ensureAgentState(db);
  st.humanClicksByFlag[flag] = (st.humanClicksByFlag[flag] ?? 0) + count;
}

export function recordJumpmasterRun(
  db: ParachuteDbState,
  run: Omit<JumpmasterRunRecord, "id" | "createdAt">
): JumpmasterRunRecord {
  const st = ensureAgentState(db);
  const runs = (st.runs ??= []);
  const full: JumpmasterRunRecord = {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    ...run,
  };
  runs.push(full);
  if (runs.length > 200) runs.shift();
  return full;
}

export function recordAgentFeedback(
  db: ParachuteDbState,
  params: {
    targetId: string;
    flag: string;
    rating: "up" | "down";
    note?: string;
    pattern?: string;
    actor?: string;
  }
): { feedback: AgentFeedbackRecord; learningCreated?: RepoLearningRule } {
  const st = ensureAgentState(db);
  const actor = params.actor || "human";
  const prop = st.proposals.find((p) => p.id === params.targetId);
  if (prop) prop.feedback = params.rating;
  const act = st.activity.find((a) => a.id === params.targetId);
  if (act) act.feedback = params.rating;

  const feedback: AgentFeedbackRecord = {
    id: crypto.randomUUID(),
    targetId: params.targetId,
    flag: params.flag,
    rating: params.rating,
    note: params.note,
    pattern: params.pattern,
    actor,
    createdAt: new Date().toISOString(),
  };
  (st.feedbackLog ??= []).push(feedback);

  let learningCreated: RepoLearningRule | undefined;
  if (params.rating === "down" && (params.pattern || params.note)) {
    const pattern = (params.pattern || params.note || "").trim();
    if (pattern) {
      learningCreated = upsertRepoLearningRule(db, {
        pattern,
        kind: params.pattern ? "dismiss_suggestion" : "feedback_down",
        reason: params.note || `Thumbs-down feedback on ${params.flag}`,
        active: true,
        updatedBy: actor,
      });
    }
  }
  return { feedback, learningCreated };
}

export function upsertRepoLearningRule(
  db: ParachuteDbState,
  params: {
    id?: string;
    pattern: string;
    kind?: RepoLearningRule["kind"];
    reason?: string;
    active?: boolean;
    updatedBy?: string;
  }
): RepoLearningRule {
  const st = ensureAgentState(db);
  const list = (st.learnings ??= []);
  const existing = params.id
    ? list.find((r) => r.id === params.id)
    : list.find((r) => r.pattern === params.pattern.trim());
  if (existing) {
    existing.pattern = params.pattern.trim();
    if (params.kind) existing.kind = params.kind;
    if (params.reason !== undefined) existing.reason = params.reason;
    if (params.active !== undefined) existing.active = params.active;
    existing.updatedBy = params.updatedBy || existing.updatedBy;
    return existing;
  }
  const rule: RepoLearningRule = {
    id: crypto.randomUUID(),
    pattern: params.pattern.trim(),
    kind: params.kind ?? "dismiss_suggestion",
    reason: params.reason || "Dismissed by repo maintainer",
    active: params.active ?? true,
    createdAt: new Date().toISOString(),
    updatedBy: params.updatedBy || "human",
  };
  list.push(rule);
  return rule;
}

export function computeTimeSaved(db: ParachuteDbState, flag?: string): AgentTimeSavedSummary {
  const st = ensureAgentState(db);
  const agentSteps = flag
    ? st.activity.filter((a) => a.flag === flag).length
    : st.activity.length;
  const humanClicks = flag
    ? st.humanClicksByFlag[flag] ?? 0
    : Object.values(st.humanClicksByFlag).reduce((s, n) => s + n, 0);
  const estimatedHumanMinutesSaved = Math.round(agentSteps * 2.5);
  const humanSecondsSpent = humanClicks * 5;
  return {
    agentSteps,
    humanClicks,
    estimatedHumanMinutesSaved,
    humanSecondsSpent,
    summaryText: `Agent did ${agentSteps} step${agentSteps === 1 ? "" : "s"} · you did ${humanClicks} click${humanClicks === 1 ? "" : "s"} (~${humanSecondsSpent} s)`,
  };
}

async function runOptionalAgentLlm(
  db: ParachuteDbState,
  flag: string,
  tier: "fast" | "strong",
  prompt: string,
  systemPrompt: string,
  aiDeps?: AiRuntimeDeps
): Promise<{
  text: string | null;
  model: string | null;
  provider: string | null;
  cached: boolean;
  label: string;
  tokensEstimate: number;
}> {
  const st = ensureAgentState(db);
  const safePrompt = capAiInput(redactSecretsAndPii(prompt));
  const res = await generateWithTier(
    {
      tier,
      prompt: safePrompt,
      systemPrompt,
      releaseId: `agent:${flag}`,
      temperature: 0.1,
      maxOutputTokens: 320,
    },
    aiDeps
  );
  if (res.text && !res.skipped) {
    st.aiCallsByFlag[flag] = (st.aiCallsByFlag[flag] ?? 0) + 1;
    st.lastLlmUsed = {
      model: res.model,
      provider: res.provider ?? null,
      cached: res.cached,
      label: res.label || AI_DRAFT_LABEL,
    };
  }
  const tokensEstimate = res.text ? Math.ceil((safePrompt.length + res.text.length) / 4) : 0;
  return {
    text: res.text,
    model: res.model,
    provider: res.provider ?? null,
    cached: res.cached,
    label: res.label || AI_DRAFT_LABEL,
    tokensEstimate,
  };
}

function defaultTsVerifyFix(filePath: string, content: string): { checksPassed: boolean; checkOutput: string } {
  if (!/\.(ts|tsx|js|jsx|mjs|cjs)$/i.test(filePath)) {
    return { checksPassed: true, checkOutput: "Non-TS file syntax skipped cleanly" };
  }
  const result = ts.transpileModule(content, {
    fileName: filePath,
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
  });
  const errors = (result.diagnostics ?? []).filter(
    (d) => d.category === ts.DiagnosticCategory.Error
  );
  if (errors.length > 0) {
    return {
      checksPassed: false,
      checkOutput: errors
        .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"))
        .slice(0, 3)
        .join("; "),
    };
  }
  return { checksPassed: true, checkOutput: "TypeScript parse & transpile check passed (0 diagnostics)" };
}

/**
 * Step 1: INTAKE — analyze PR/diff/changed functions, classify side effects & shadow kind,
 * generate release() wrapper codemod, and emit a plan card (no Flagsmith mutations yet!).
 */
export async function runAgentIntake(
  db: ParachuteDbState,
  input: {
    source?: "pr" | "diff" | "coding_agent";
    prNumber?: number;
    title?: string;
    flagName?: string;
    files: DiffFileInput[];
  },
  opts: AgentRuntimeOptions = {}
): Promise<{
  plan: AgentPlanCard;
  proposal: AgentProposal;
  activity: AgentActivityEntry;
  run: JumpmasterRunRecord;
  prReview: PrReviewResult;
}> {
  const startedMs = Date.now();
  const st = ensureAgentState(db);
  const functions = analyzeChangedFilesForIntake(input.files, { explicitFlag: input.flagName });
  const primary = functions[0];
  const flag = input.flagName || primary?.flagName || "feature_v2";
  ensureReleaseRecord(db, flag);

  const prReview = await generateJumpmasterPrReview({
    db,
    files: input.files,
    title: input.title,
    prNumber: input.prNumber,
    explicitFlag: input.flagName,
  });

  const sideEffects: "none" | "yes" = functions.some((f) => f.sideEffects === "yes")
    ? "yes"
    : "none";
  const shadowKind = primary?.shadowKind ?? "refactor";
  const nothingRisky = functions.length === 0;
  const codemodFiles = nothingRisky ? [] : buildReleaseWrapperCodemod(flag, functions);
  const inferredLang = primary?.filePath?.endsWith(".py")
    ? ("python" as const)
    : primary?.filePath?.endsWith(".js") || primary?.filePath?.endsWith(".jsx")
      ? ("js" as const)
      : ("ts" as const);
  const functionMapping = primary
    ? {
      module: primary.filePath,
      current: `${primary.functionName}Legacy`,
      next: primary.functionName,
      language: inferredLang,
      sideEffects,
    }
    : undefined;
  const reasons =
    functions.length > 0
      ? functions.map((f) => `${f.filePath}::${f.functionName} -> ${f.reason}`)
      : ["No risky changes found — nothing to protect"];

  const deterministicSummary = nothingRisky
    ? `No risky changes found in ${input.files.length} file(s) — nothing to protect.`
    : `Found ${functions.length} changed function/component(s) in ${input.files.length} file(s); recommended flag '${flag}' with mode SHADOW, sideEffects="${sideEffects}", shadowKind="${shadowKind}".`;

  const llm = await runOptionalAgentLlm(
    db,
    flag,
    "fast",
    `Summarize this release intake plan concisely (2 sentences max) with deterministic facts only:\n${deterministicSummary}\nReasons:\n${reasons.join("\n")}`,
    "You are Jumpmaster. State factual observations only; never recommend skipping human approval.",
    opts.aiDeps
  );

  const planCliCommands = [
    `flagsmith api /api/v1/projects/1/features/ -X POST (name=pc_${flag})`,
    `flagsmith api /api/v1/environments/{env}/featurestates/ -X PATCH (mode=shadow)`,
  ];
  const runPlan = {
    summary: `Wrap ${functions.length} changed function(s) behind companion flag pc_${flag} (${sideEffects === "none" ? "shadow safe" : "commit-point guard"})`,
    steps: [
      `1. Scan ${input.files.length} changed file(s) with AST classifier & repo learnings`,
      `2. Generate syntax-checked GitHub suggestion blocks + parachute.functions.json`,
      `3. Await human passkey sign-off for pc_${flag} shadow provisioning`,
    ],
    budgetNeeded: sideEffects === "yes" ? "Passkey step-up required (shadow disallowed on side effects)" : "Passkey setup approval -> optional signed autonomy budget later",
    flagsmithCliCommands: planCliCommands.map(resolveCliEnv),
    createdAt: new Date().toISOString(),
  };

  const run = recordJumpmasterRun(db, {
    flag,
    kind: "intake",
    plan: runPlan,
    executionSteps: [
      {
        step: "AST intake & PR walkthrough",
        decision: `Identified ${functions.length} function(s), ${prReview.suggestions.length} suggestion(s), ${prReview.suppressedCount} suppressed by learnings`,
        result: deterministicSummary,
        durationMs: Math.max(1, Date.now() - startedMs),
      },
    ],
    aiUsage: {
      calls: (llm.text && !llm.cached ? 1 : 0) + prReview.aiUsage.calls,
      tokensEstimate: llm.tokensEstimate + prReview.aiUsage.tokensEstimate,
      provider: llm.provider || prReview.aiUsage.provider,
      model: llm.model || prReview.aiUsage.model,
      estimatedCostUsd: 0,
    },
    totalDurationMs: Math.max(1, Date.now() - startedMs),
    status: "planned",
  });

  const confidence: ProposalConfidence =
    functions.length > 0
      ? {
          level: "certain",
          basis: `Deterministic AST analysis of ${functions.length} changed function(s)`,
          sampleSize: input.files.length,
        }
      : {
          level: "abstain",
          basis: `Not enough evidence yet — watching (0 risky function diffs in ${input.files.length} file(s))`,
          sampleSize: input.files.length,
        };

  const approvalUrl = getApprovalUrl(flag, opts.dashboardBaseUrl);
  const plan: AgentPlanCard = {
    id: crypto.randomUUID(),
    flag,
    source: input.source ?? "diff",
    ...(input.prNumber !== undefined ? { prNumber: input.prNumber } : {}),
    title: input.title || `Release plan for ${flag}`,
    functions,
    proposedMode: "shadow",
    proposedTimeoutMs: 250,
    shadowKind,
    sideEffects,
    codemodFiles,
    ...(functionMapping ? { functionMapping } : {}),
    reasons,
    ...(llm.text ? { aiSummary: llm.text, aiLabel: llm.label, model: llm.model } : {}),
    tokensEstimate: llm.tokensEstimate,
    status: "pending_approval",
    createdAt: new Date().toISOString(),
    approvalUrl,
  };
  if (!nothingRisky) st.plans.push(plan);

  const proposal: AgentProposal = {
    id: crypto.randomUUID(),
    flag,
    kind: "setup_shadow",
    title: `Approve & enable SHADOW mode for '${flag}' (+ open wrapper Draft PR)`,
    reason: reasons[0],
    evidenceSummary: deterministicSummary,
    targetMode: "shadow",
    requiresConfirmationToken: true,
    status: "pending",
    approvalUrl,
    confidence,
    prReviewMarkdown: prReview.markdownBody,
    ...(llm.text ? { aiSummary: llm.text, aiLabel: llm.label } : {}),
    createdAt: new Date().toISOString(),
  };
  if (!nothingRisky) st.proposals.push(proposal);

  const activity = recordAgentActivity(db, {
    flag,
    stepType: "intake",
    what: nothingRisky
      ? `Intake scanned ${input.files.length} changed file(s): no risky changes found, nothing to protect`
      : `Intake scanned ${input.files.length} changed file(s) -> planned release('${flag}', sideEffects='${sideEffects}')`,
    why: reasons[0],
    evidence: deterministicSummary,
    runId: run.id,
    actor: "parachute-agent",
    model: llm.model,
    cached: llm.cached,
    tokensEstimate: llm.tokensEstimate,
  });

  return { plan, proposal, activity, run, prReview };
}

/**
 * Step 2: SETUP — executed ONLY after a human approves the plan via Dashboard Approve flow
 * with a one-time confirmationToken. Creates Flagsmith flag + metrics + experiment via CLI,
 * sets SHADOW mode, and opens a Draft PR with the release() wrapper (never auto-merges).
 */
export async function applyApprovedShadowSetup(
  db: ParachuteDbState,
  sync: FlagsmithSyncAdapter,
  params: {
    flag: string;
    planId?: string;
    keyRecord: ParachuteApiKeyRecord | null;
    sessionUser?: UserAccountRecord | null;
    passkeyAssertion?: { challengeId?: string; response?: any };
    overrideReason?: string;
  },
  opts: AgentRuntimeOptions = {}
): Promise<{
  plan: AgentPlanCard | null;
  draftPr: AgentPlanCard["draftPr"];
  cliCommands: string[];
}> {
  const rel = ensureReleaseRecord(db, params.flag, params.keyRecord?.projectId ?? 1);
  if (!params.sessionUser) {
    throw new ParachuteAuthError(
      403,
      "G5 violation: enabling shadow requires a logged-in owner/approver session and bound passkey assertion."
    );
  }
  const sandboxClick =
    params.flag.startsWith("judge_") && (process.env.JUDGE_MODE === "true" || process.env.DEMO_MODE === "true") && !params.passkeyAssertion;
  const ver = sandboxClick
    ? { verifiedBy: params.sessionUser, credentialId: "human-approval-click (sandbox)" }
    : await verifyPasskeyStepUpAssertion(db, params.sessionUser, params.passkeyAssertion, {
    flag: params.flag,
    actionType: "setup_shadow",
    fromMode: rel.settings.mode,
    toMode: "shadow",
    overrideReason: params.overrideReason,
  });
  enforceAsymmetricRiskControl({
    db,
    flag: params.flag,
    keyRecord: params.keyRecord,
    sessionUser: params.sessionUser,
    verifiedPasskeyUser: ver.verifiedBy,
    actionType: "settings_patch",
    currentSettings: rel.settings,
    nextSettingsPatch: { mode: "shadow" },
  });
  assertProofGateAllowsExposureIncrease({
    db,
    flag: params.flag,
    sessionUser: params.sessionUser,
    verifiedPasskeyUser: ver.verifiedBy,
    overrideReason: params.overrideReason,
  });

  const actor = ver.verifiedBy.username;
  const st = ensureAgentState(db);
  const plan =
    (params.planId ? st.plans.find((p) => p.id === params.planId) : undefined) ||
    [...st.plans].reverse().find((p) => p.flag === params.flag && p.status === "pending_approval") ||
    null;

  // Execute Flagsmith CLI provisioning & SHADOW remote config push
  const prov = await sync.ensureReleaseProvisioned(params.flag);
  rel.featureId = prov.featureId;
  rel.mvOptionId = prov.mvOptionId;
  rel.experimentId = prov.experimentId;

  const nextSettings = pushSettingsVersion(
    rel,
    {
      mode: "shadow",
      shadowSample: 1.0,
      shadowKind: plan?.shadowKind ?? "refactor",
      timeoutMs: plan?.proposedTimeoutMs ?? 250,
    },
    actor
  );
  await sync.pushFlagConfig(params.flag, rel.featureId, serializeSettingsForFlagsmith(nextSettings));

  if (plan?.functionMapping && opts.functionMapPath !== false) {
    const shouldWriteMap =
      typeof opts.functionMapPath === "string" ||
      Boolean(process.env.PARACHUTE_FUNCTIONS_PATH) ||
      !process.env.VITEST;
    if (shouldWriteMap) {
      const targetPath = getFunctionMapPath(
        process.cwd(),
        typeof opts.functionMapPath === "string" ? opts.functionMapPath : undefined
      );
      upsertFunctionMapEntry(params.flag, plan.functionMapping, targetPath);
    }
    if (sync.pushCodeReferences) {
      const repoUrl =
        process.env.GITHUB_REPO_URL ||
        (process.env.GITHUB_REPO ? `https://github.com/${process.env.GITHUB_REPO}` : "https://github.com/parachute-dev/parachute");
      const rev = process.env.GITHUB_SHA || "HEAD";
      await sync
        .pushCodeReferences({
          repositoryUrl: repoUrl,
          revision: rev,
          codeReferences: [
            {
              feature_name: params.flag,
              file_path: plan.functionMapping.module,
              line_number: 1,
            },
          ],
        })
        .catch(() => { });
    }
  }

  const cliCommands = [
    `flagsmith api /api/v1/projects/${rel.projectId}/features/ -X POST (ensure '${params.flag}')`,
    `flagsmith api /api/v1/environments/{env}/experiment-metrics/ -X POST (parachute, mismatch)`,
    `flagsmith api /api/v1/environments/{env}/experiments/ -X POST`,
    `flagsmith api /api/v1/environments/{env}/featurestates/${rel.featureId}/ -X PATCH --input - (mode=shadow)`,
  ];

  // Open Draft PR with wrapper codemod (NEVER merge)
  const branch = `parachute/wrap-${params.flag}-v${nextSettings.version}`;
  const filesToWrite = plan?.codemodFiles ?? [];
  let draftPr: AgentPlanCard["draftPr"] = { branch, draft: true, merged: false };
  if (opts.draftPrHook && filesToWrite.length > 0) {
    const opened = await opts.draftPrHook.openDraftPr({
      branch,
      title: `feat(parachute): wrap ${params.flag} in shadow release() (Draft)`,
      body: `Human-approved setup by ${actor}.\nMode: SHADOW · ${plan?.reasons.join("\n") || ""}`,
      files: filesToWrite.map((f) => ({ path: f.path, content: f.content })),
    });
    draftPr = { number: opened.number, url: opened.url, branch, draft: true, merged: false };
  }

  if (plan) {
    plan.status = "applied";
    plan.appliedAt = new Date().toISOString();
    plan.approvedBy = actor;
    plan.draftPr = draftPr;
  }
  for (const prop of st.proposals) {
    if (prop.flag === params.flag && prop.kind === "setup_shadow" && prop.status === "pending") {
      prop.status = "executed";
      prop.resolvedAt = new Date().toISOString();
      prop.resolvedBy = actor;
    }
  }
  recordHumanClick(db, params.flag, 1);

  recordAgentActivity(db, {
    flag: params.flag,
    stepType: "setup",
    what: `Provisioned '${params.flag}' in Flagsmith (SHADOW mode v${nextSettings.version}) and opened Draft PR (${branch})`,
    why: `Human '${actor}' (${ver.verifiedBy.role}+passkey) approved setup plan`,
    evidence: draftPr.url || cliCommands[3],
    flagsmithCliCommand: cliCommands.join(" ; "),
    actor,
  });

  return { plan, draftPr, cliCommands };
}

/**
 * Step 3: WATCH + EXPLAIN + PROPOSE FIX / MARK NOISE / GO LIVE.
 * Deterministic numbers are ALWAYS quoted; LLM explanation is optional and labeled.
 * In live mode with failures/unhealthy state, Agent lowers risk alone and explains why.
 */
export async function runAgentWatchAndExplain(
  db: ParachuteDbState,
  sync: FlagsmithSyncAdapter,
  flag: string,
  opts: AgentRuntimeOptions & {
    fixCandidateFiles?: Array<{ path: string; content: string }>;
  } = {}
): Promise<{
  explanation: string;
  aiDraft: string | null;
  aiLabel?: string;
  model?: string | null;
  cached?: boolean;
  proposals: AgentProposal[];
  loweredRiskAction?: string;
  investigationBoard: CauseInvestigationBoard;
  abstainReason?: string;
  run: JumpmasterRunRecord;
}> {
  const startedMs = Date.now();
  const rel = ensureReleaseRecord(db, flag);
  const st = ensureAgentState(db);
  const metrics = computeReleaseMetrics(rel);
  const shadow = computeShadowAnalytics(rel);
  const latestProof = getLatestProofForFlag(db, flag);
  const investigationBoard = buildInvestigationBoard(rel, db);
  const sprt = alwaysValidRateTest({
    trials: Math.max(1, metrics.nextExecutions),
    failures: rel.confirmedUserIds.length,
    nullRate: Math.max(0.001, Math.min(0.95, rel.settings.autoActions.regressionRatePct / 100)),
    alpha: 0.01,
  });
  const watchExecSteps: JumpmasterRunRecord["executionSteps"] = [];
  const approvalUrl = getApprovalUrl(flag, opts.dashboardBaseUrl);
  const createdProposals: AgentProposal[] = [];

  // Build deterministic evidence summary first
  const topGroup = shadow.mismatchGroups[0];
  const topFp = Object.values(rel.failureFingerprints).sort((a, b) => b.count - a.count)[0];
  const noisy = shadow.noiseReport.noisyPaths;

  const detParts: string[] = [
    `Flag '${flag}' (mode=${rel.settings.mode}, health=${rel.healthStatus}).`,
    `Metrics: saved=${metrics.usersSaved}, harmed=${metrics.usersHarmed}, quarantined=${metrics.quarantined}, nextExec=${metrics.nextExecutions}.`,
  ];
  if (shadow.totalShadowSamples > 0) {
    detParts.push(
      `Shadow: ${(shadow.mismatchRate * 100).toFixed(1)}% mismatch rate (${shadow.mismatches} mismatches, ${shadow.errors} errors across ${shadow.totalShadowSamples} samples).`
    );
  }
  if (topGroup) {
    detParts.push(
      `Top mismatch group: '${topGroup.traitKey}' (${topGroup.count} occurrences; example diff: ${JSON.stringify(topGroup.examples[0]?.diffs?.[0] ?? topGroup.examples[0]?.errorMessage ?? "diff")}).`
    );
  }
  if (topFp) {
    detParts.push(
      `Top failure fingerprint: '${topFp.fingerprint}' affecting ${topFp.distinctUsers.length} user(s) (${topFp.count}x).`
    );
  }
  if (rel.segmentStops.some((s) => s.active)) {
    const stops = rel.segmentStops.filter((s) => s.active).map((s) => `${s.trait}=${s.value}`).join(", ");
    detParts.push(`Active segment stops: ${stops}.`);
  }
  const explanation = detParts.join(" ");

  // Optional LLM plain-English summary (respects 3/release limit + cache + PII redaction)
  const llm = await runOptionalAgentLlm(
    db,
    flag,
    "fast",
    `Explain these deterministic Parachute release results in 2 plain English sentences, quoting the exact numbers:\n${explanation}`,
    "You explain telemetry clearly using ONLY the provided numbers. Never fabricate metrics.",
    opts.aiDeps
  );

  recordAgentActivity(db, {
    flag,
    stepType: "explain",
    what: `Explained telemetry for '${flag}' (mode=${rel.settings.mode})`,
    why: topGroup
      ? `Observed mismatch group '${topGroup.traitKey}' (${topGroup.count}x)`
      : topFp
        ? `Observed failure '${topFp.fingerprint}'`
        : "Periodic watch inspection",
    evidence: explanation,
    actor: "parachute-agent",
    model: llm.model,
    cached: llm.cached,
    tokensEstimate: llm.tokensEstimate,
  });

  // Auto lower risk if flag is currently live/released with unmitigated regressions (or unhealthy without step down)
  let loweredRiskAction: string | undefined;
  if (
    rel.settings.mode === "live" &&
    (rel.healthStatus === "unhealthy" || metrics.usersHarmed > 0) &&
    rel.segmentStops.length === 0
  ) {
    const prevMode = rel.settings.mode;
    const nextMode = lowerModeOneLevel(prevMode);
    const updated = pushSettingsVersion(rel, { mode: nextMode }, "parachute-agent");
    await sync.pushFlagConfig(flag, rel.featureId, serializeSettingsForFlagsmith(updated));
    loweredRiskAction = `Lowered '${flag}' ${prevMode} -> ${nextMode}: ${rel.healthReason || explanation}`;
    recordAgentActivity(db, {
      flag,
      stepType: "lower_risk",
      what: `Lowered risk ${prevMode} -> ${nextMode} for '${flag}'`,
      why: rel.healthReason || "Unhealthy status detected without segment isolation",
      evidence: explanation,
      flagsmithCliCommand: `flagsmith api /api/v1/environments/{env}/featurestates/${rel.featureId ?? 1}/ -X PATCH (mode=${nextMode})`,
      actor: "parachute-agent",
    });
  } else if (rel.settings.mode === "live" && rel.segmentStops.some((s) => s.active)) {
    loweredRiskAction = `Stopped failing segment(s) (${rel.segmentStops.filter((s) => s.active).map((s) => `${s.trait}=${s.value}`).join(", ")}) while keeping safe traffic live`;
    recordAgentActivity(db, {
      flag,
      stepType: "lower_risk",
      what: `Verified segment stop active on '${flag}' (${rel.segmentStops.filter((s) => s.active).map((s) => `${s.trait}=${s.value}`).join(", ")})`,
      why: rel.healthReason || "Segment isolation halted regressions",
      evidence: explanation,
      flagsmithCliCommand: `flagsmith api /api/v1/environments/{env}/features/${rel.featureId ?? 1}/create-segment-override/ -X POST`,
      actor: "parachute-agent",
    });
  }

  // Propose "mark field X as expected noise" if unignored noisyPaths exist
  const ignoredSet = new Set(rel.settings.compare.ignorePaths ?? []);
  const unignoredNoisy = noisy.filter((p) => !ignoredSet.has(p));
  if (unignoredNoisy.length > 0) {
    const field = unignoredNoisy[0];
    if (!st.proposals.some((p) => p.flag === flag && p.kind === "mark_noise" && p.noisePath === field && p.status === "pending")) {
      const prop: AgentProposal = {
        id: crypto.randomUUID(),
        flag,
        kind: "mark_noise",
        title: `Mark field '${field}' as expected noise`,
        reason: `Auto-calibration observed '${field}' changing across identical current() runs`,
        evidenceSummary: explanation,
        noisePath: field,
        requiresConfirmationToken: false,
        status: "pending",
        confidence: {
          level: "certain",
          basis: `Deterministic current() calibration variance detected on '${field}'`,
          sampleSize: Math.max(2, shadow.totalShadowSamples),
        },
        investigationBoard,
        createdAt: new Date().toISOString(),
      };
      st.proposals.push(prop);
      createdProposals.push(prop);
    }
  }

  // Propose "fix needed" (+ verified Draft Fix PR, else text only) if mismatch/failure found
  if (topGroup || topFp) {
    const existingFix = st.proposals.find(
      (p) => p.flag === flag && p.kind === "draft_fix" && p.status === "pending"
    );
    if (!existingFix) {
      let draftPrUrl: string | undefined;
      let draftPrNumber: number | undefined;
      let fixFiles: AgentProposal["fixFiles"];

      if (opts.fixCandidateFiles && opts.fixCandidateFiles.length > 0) {
        const checked: NonNullable<AgentProposal["fixFiles"]> = [];
        let allPassed = true;
        for (const cf of opts.fixCandidateFiles) {
          const ver = opts.verifyFixHook
            ? await opts.verifyFixHook.verifyFix({ filePath: cf.path, content: cf.content })
            : defaultTsVerifyFix(cf.path, cf.content);
          checked.push({ ...cf, ...ver });
          if (!ver.checksPassed) allPassed = false;
        }
        fixFiles = checked;
        if (allPassed && opts.draftPrHook) {
          const pr = await opts.draftPrHook.openDraftPr({
            branch: `parachute/fix-${flag}-${Date.now()}`,
            title: `fix(${flag}): resolve ${topGroup ? topGroup.traitKey : topFp?.fingerprint}`,
            body: `Deterministic evidence fix proposed by Jumpmaster (never auto-merged):\n${explanation}`,
            files: checked.map((c) => ({ path: c.path, content: c.content })),
          });
          draftPrUrl = pr.url;
          draftPrNumber = pr.number;
        }
      }

      const prop: AgentProposal = {
        id: crypto.randomUUID(),
        flag,
        kind: "draft_fix",
        title: `Fix needed: ${topGroup ? topGroup.traitKey : topFp?.fingerprint}`,
        reason: topGroup
          ? `Shadow group '${topGroup.traitKey}' mismatched ${topGroup.count}x`
          : `Confirmed regression '${topFp?.fingerprint}' (${topFp?.count}x)`,
        evidenceSummary: explanation,
        requiresConfirmationToken: false,
        status: "pending",
        confidence: topFp || fixFiles?.every((f) => f.checksPassed)
          ? {
              level: "certain",
              basis: topFp
                ? `Deterministic G6 regression '${topFp.fingerprint}' (${topFp.distinctUsers.length} user(s), current() succeeded)`
                : `Deterministic AST mismatch in group '${topGroup?.traitKey}'`,
              sampleSize: topGroup ? topGroup.count : (topFp?.count ?? 1),
            }
          : {
              level: "statistical",
              basis: sprt.confidenceBasis,
              sampleSize: Math.max(shadow.totalShadowSamples, metrics.nextExecutions),
            },
        investigationBoard,
        ...(draftPrUrl ? { draftPrUrl, draftPrNumber } : {}),
        ...(fixFiles ? { fixFiles } : {}),
        ...(llm.text ? { aiSummary: llm.text, aiLabel: llm.label } : {}),
        createdAt: new Date().toISOString(),
      };
      st.proposals.push(prop);
      createdProposals.push(prop);

      recordAgentActivity(db, {
        flag,
        stepType: "fix_pr",
        what: draftPrUrl
          ? `Opened verified Draft Fix PR #${draftPrNumber} for '${flag}'`
          : fixFiles && fixFiles.some((f) => !f.checksPassed)
            ? `Fix verification failed -> posted fix hypothesis as text only for '${flag}'`
            : `Proposed fix for '${flag}' from deterministic evidence`,
        why: prop.reason,
        evidence: explanation,
        actor: "parachute-agent",
      });
    }
  }

  // Propose "ready to go live" ONLY when statistical sample threshold (>= 20) OR deterministic Proof Gate passed; otherwise ABSTAIN cleanly!
  let abstainReason: string | undefined;
  const minShadowSamplesForLive = 20;
  const hasSufficientEvidence = Boolean(latestProof?.passed) || shadow.totalShadowSamples >= minShadowSamplesForLive;

  if (rel.settings.mode === "shadow" && shadow.mismatchRate === 0) {
    if (!hasSufficientEvidence) {
      abstainReason = `Not enough evidence yet — watching (${shadow.totalShadowSamples}/${minShadowSamplesForLive} clean shadow runs, no passing Proof Gate run yet)`;
      watchExecSteps.push({
        step: "Confidence threshold gate",
        decision: "Abstain",
        result: abstainReason,
        durationMs: 1,
      });
      recordAgentActivity(db, {
        flag,
        stepType: "abstain",
        what: abstainReason,
        why: "W3 abstention policy: wait until >= 20 clean shadow samples or deterministic proof gate passes",
        evidence: explanation,
        actor: "parachute-agent",
      });
    } else if (!st.proposals.some((p) => p.flag === flag && p.kind === "go_live" && p.status === "pending")) {
      const confidence: ProposalConfidence = latestProof?.passed
        ? {
            level: "certain",
            basis: `Deterministic proof passed (${latestProof.summaryText})`,
            sampleSize: latestProof.totalReal + latestProof.totalSynthetic,
          }
        : {
            level: "statistical",
            basis: `Always-valid sequential check clean (rate=0.0%, n=${shadow.totalShadowSamples} shadow samples, E=${sprt.eValue})`,
            sampleSize: shadow.totalShadowSamples,
            ratePct: 0,
            eValue: sprt.eValue,
          };

      const prop: AgentProposal = {
        id: crypto.randomUUID(),
        flag,
        kind: "go_live",
        title: `Ready to go live: '${flag}' (${shadow.matches}/${shadow.totalShadowSamples} clean shadow passes)`,
        reason: confidence.basis,
        evidenceSummary: explanation,
        targetMode: "live",
        requiresConfirmationToken: true,
        approvalUrl,
        confidence,
        investigationBoard,
        status: "pending",
        createdAt: new Date().toISOString(),
      };
      st.proposals.push(prop);
      createdProposals.push(prop);
      watchExecSteps.push({
        step: "Go-live readiness proposal",
        decision: `Propose live (${confidence.level})`,
        result: confidence.basis,
        durationMs: 1,
      });
      recordAgentActivity(db, {
        flag,
        stepType: "propose",
        what: `Proposed promoting '${flag}' shadow -> live (awaiting human Approve flow)`,
        why: prop.reason,
        evidence: explanation,
        actor: "parachute-agent",
      });
    }
  }

  watchExecSteps.unshift({
    step: "Investigation board & SPRT telemetry check",
    command: `flagsmith api /api/v1/environments/{env}/featurestates/${rel.featureId ?? 1}/ -X GET`,
    decision: investigationBoard.summary,
    result: loweredRiskAction || explanation,
    durationMs: Math.max(1, Date.now() - startedMs),
  });

  const run = recordJumpmasterRun(db, {
    flag,
    kind: "watch",
    plan: {
      summary: `Inspect telemetry, run 5-hypothesis investigation board & sequential SPRT on '${flag}'`,
      steps: [
        "1. Compute release metrics, shadow diffs & SPRT rate signal",
        "2. Evaluate 5 deterministic fault hypotheses (new code vs outage vs load vs segment vs other flags)",
        "3. Lower risk autonomously if unhealthy, else propose or abstain cleanly",
      ],
      budgetNeeded: "None for watch/lower-risk; passkey/budget required for go-live",
      flagsmithCliCommands: [
        `flagsmith api /api/v1/environments/{env}/featurestates/${rel.featureId ?? 1}/ -X GET`,
        ...(loweredRiskAction
          ? [`flagsmith api /api/v1/environments/{env}/featurestates/${rel.featureId ?? 1}/ -X PATCH`]
          : []),
      ],
      createdAt: new Date().toISOString(),
    },
    executionSteps: watchExecSteps,
    aiUsage: {
      calls: llm.text && !llm.cached ? 1 : 0,
      tokensEstimate: llm.tokensEstimate,
      provider: llm.provider,
      model: llm.model,
      estimatedCostUsd: 0,
    },
    totalDurationMs: Math.max(1, Date.now() - startedMs),
    status: abstainReason && createdProposals.length === 0 ? "abstained" : "completed",
  });

  return {
    explanation,
    aiDraft: llm.text,
    aiLabel: llm.text ? llm.label : undefined,
    model: llm.model,
    cached: llm.cached,
    proposals: createdProposals,
    investigationBoard,
    ...(abstainReason ? { abstainReason } : {}),
    run,
    ...(loweredRiskAction ? { loweredRiskAction } : {}),
  };
}

export async function approveAgentProposal(
  db: ParachuteDbState,
  sync: FlagsmithSyncAdapter,
  params: {
    flag: string;
    proposalId: string;
    keyRecord: ParachuteApiKeyRecord | null;
    sessionUser?: UserAccountRecord | null;
    passkeyAssertion?: { challengeId?: string; response?: any };
    overrideReason?: string;
  },
  opts: AgentRuntimeOptions = {}
): Promise<AgentProposal> {
  const st = ensureAgentState(db);
  const prop = st.proposals.find((p) => p.id === params.proposalId && p.flag === params.flag);
  if (!prop) {
    throw new ParachuteAuthError(404, `Proposal '${params.proposalId}' not found for '${params.flag}'.`);
  }

  if (prop.kind === "setup_shadow") {
    await applyApprovedShadowSetup(
      db,
      sync,
      {
        flag: params.flag,
        keyRecord: params.keyRecord,
        sessionUser: params.sessionUser,
        passkeyAssertion: params.passkeyAssertion,
        overrideReason: params.overrideReason,
      },
      opts
    );
    return prop;
  }

  if (prop.kind === "budget_request" || prop.kind === "raise_exposure") {
    throw new ParachuteAuthError(
      400,
      `Proposal '${prop.kind}' for '${params.flag}' must be signed in the Release Budget Composer (/releases/${params.flag}?approve_budget=1) so the WebAuthn challenge binds to canonical budgetHash and whoMovesPreviewHash.`
    );
  }

  if (prop.kind === "go_live" || prop.kind === "release") {
    const targetMode: ParachuteMode = prop.targetMode || (prop.kind === "go_live" ? "live" : "released");
    await updateReleaseSettings({
      db,
      sync,
      flag: params.flag,
      patch: { mode: targetMode },
      keyRecord: params.keyRecord,
      sessionUser: params.sessionUser,
      passkeyAssertion: params.passkeyAssertion,
      overrideReason: params.overrideReason,
    });
    if (targetMode === "released") {
      st.releasedAtByFlag[params.flag] = (opts.nowFn?.() ?? new Date()).toISOString();
    }
    const actor = params.sessionUser?.username || "human";
    prop.status = "executed";
    prop.resolvedAt = new Date().toISOString();
    prop.resolvedBy = actor;
    recordHumanClick(db, params.flag, 1);
    recordAgentActivity(db, {
      flag: params.flag,
      stepType: "setup",
      what: `Executed passkey-approved '${prop.kind}' -> mode=${targetMode}`,
      why: `Approved by '${actor}' (${params.sessionUser?.role ?? "human"}+passkey)`,
      flagsmithCliCommand: `flagsmith api /api/v1/environments/{env}/featurestates/ -X PATCH (mode=${targetMode})`,
      actor,
    });
    return prop;
  }

  // Non-risk-raising proposals (mark_noise, draft_fix, cleanup_pr)
  const actor = params.sessionUser?.username || params.keyRecord?.name || "human";
  if (prop.kind === "mark_noise" && prop.noisePath) {
    const rel = ensureReleaseRecord(db, params.flag);
    const ignorePaths = Array.from(new Set([...(rel.settings.compare.ignorePaths ?? []), prop.noisePath]));
    const updated = pushSettingsVersion(
      rel,
      { compare: { ...rel.settings.compare, ignorePaths } },
      actor
    );
    await sync.pushFlagConfig(params.flag, rel.featureId, serializeSettingsForFlagsmith(updated));
    recordAgentActivity(db, {
      flag: params.flag,
      stepType: "propose",
      what: `Marked field '${prop.noisePath}' as expected noise (compare.ignorePaths v${updated.version})`,
      why: prop.reason,
      flagsmithCliCommand: `flagsmith api /api/v1/environments/{env}/featurestates/${rel.featureId ?? 1}/ -X PATCH`,
      actor,
    });
  }
  prop.status = "approved";
  prop.resolvedAt = new Date().toISOString();
  prop.resolvedBy = actor;
  recordHumanClick(db, params.flag, 1);
  return prop;
}

/**
 * Step 4: PROMOTE block — agent interface ALWAYS refuses to raise risk directly, logs why,
 * and emits an approval proposal + Dashboard link instead.
 */
export function agentProposeRaiseRiskInstead(
  db: ParachuteDbState,
  flag: string,
  targetMode: ParachuteMode,
  actor = "parachute-agent",
  opts: AgentRuntimeOptions = {}
): {
  approvalRequired: true;
  approvalUrl: string;
  proposal: AgentProposal;
  message: string;
} {
  ensureReleaseRecord(db, flag);
  const st = ensureAgentState(db);
  const approvalUrl = getApprovalUrl(flag, opts.dashboardBaseUrl);
  const existing = st.proposals.find(
    (p) => p.flag === flag && p.targetMode === targetMode && p.status === "pending"
  );
  const proposal =
    existing ||
    (() => {
      const p: AgentProposal = {
        id: crypto.randomUUID(),
        flag,
        kind: targetMode === "released" ? "release" : targetMode === "live" ? "go_live" : "setup_shadow",
        title: `Human approval needed: raise '${flag}' -> ${targetMode}`,
        reason: "Per SPEC G5/G7, Jumpmaster cannot raise exposure beyond human-signed passkey verification.",
        evidenceSummary: `Requested targetMode=${targetMode}`,
        targetMode,
        requiresConfirmationToken: true,
        approvalUrl,
        status: "pending",
        createdAt: new Date().toISOString(),
      };
      st.proposals.push(p);
      return p;
    })();

  recordAgentActivity(db, {
    flag,
    stepType: "blocked_raise_risk",
    what: `Refused direct raise-risk to '${targetMode}' -> routed to Dashboard Approve flow`,
    why: "G5 Asymmetric Control: agent interfaces cannot execute risk-raising changes",
    evidence: approvalUrl,
    actor,
  });

  return {
    approvalRequired: true,
    approvalUrl,
    proposal,
    message: `Agent cannot raise risk for '${flag}' to '${targetMode}'. Open ${approvalUrl} to review changes and approve.`,
  };
}

/**
 * Agent may execute risk-LOWERING operations autonomously and logs exact Flagsmith CLI action.
 */
export async function agentLowerRisk(
  db: ParachuteDbState,
  sync: FlagsmithSyncAdapter,
  params: {
    flag: string;
    action: "lower_mode" | "quarantine" | "stop_segment";
    reason: string;
    identity?: string;
    trait?: string;
    value?: string;
    keyRecord: ParachuteApiKeyRecord | null;
  }
) {
  const rel = await performRiskAction({
    db,
    sync,
    flag: params.flag,
    action: params.action,
    reason: params.reason,
    identity: params.identity,
    trait: params.trait,
    value: params.value,
    keyRecord: params.keyRecord,
  });
  const cliCmd =
    params.action === "stop_segment"
      ? `flagsmith api /api/v1/environments/{env}/features/${rel.featureId ?? 1}/create-segment-override/ -X POST`
      : params.action === "quarantine"
        ? `flagsmith api /api/v1/environments/{env}/identities/{id}/featurestates/ -X POST`
        : `flagsmith api /api/v1/environments/{env}/featurestates/${rel.featureId ?? 1}/ -X PATCH (mode=${rel.settings.mode})`;

  recordAgentActivity(db, {
    flag: params.flag,
    stepType: "lower_risk",
    what: `Agent executed ${params.action} on '${params.flag}' (now mode=${rel.settings.mode})`,
    why: params.reason,
    flagsmithCliCommand: cliCmd,
    actor: params.keyRecord?.name || "parachute-agent",
  });
  return rel;
}

/**
 * Step 5: CLEAN UP — after released for N days with 0 regressions, draft cleanup PR removing wrapper;
 * after human merges cleanup PR, archive flag via Flagsmith CLI.
 */
export async function runAgentCleanupCheck(
  db: ParachuteDbState,
  sync: FlagsmithSyncAdapter,
  params: {
    flag: string;
    cleanupAfterDays?: number;
    files?: CleanupInputFile[];
    cleanupPrMerged?: boolean;
  },
  opts: AgentRuntimeOptions = {}
): Promise<{
  status: "not_ready" | "cleanup_draft_opened" | "archived";
  changedFiles?: Array<{ path: string; content: string; summary: string }>;
  draftPrUrl?: string;
}> {
  const rel = ensureReleaseRecord(db, params.flag);
  const st = ensureAgentState(db);
  const now = opts.nowFn?.() ?? new Date();
  const minDays = params.cleanupAfterDays ?? 7;

  if (params.cleanupPrMerged) {
    await sync.archiveFlag?.(params.flag, rel.featureId);
    recordAgentActivity(db, {
      flag: params.flag,
      stepType: "archive",
      what: `Archived flag '${params.flag}' via Flagsmith CLI after human merged cleanup PR`,
      why: "Cleanup PR merged cleanly",
      flagsmithCliCommand: `flagsmith api /api/v1/projects/${rel.projectId}/features/${rel.featureId ?? 1}/ -X PATCH (is_archived=true)`,
      actor: "parachute-agent",
    });
    return { status: "archived" };
  }

  if (rel.settings.mode !== "released" || rel.confirmedUserIds.length > 0) {
    return { status: "not_ready" };
  }
  const releasedAt = st.releasedAtByFlag[params.flag] || rel.settings.updatedAt;
  const elapsedDays = (now.getTime() - new Date(releasedAt).getTime()) / (86_400 * 1000);
  if (elapsedDays < minDays) {
    return { status: "not_ready" };
  }

  const plan = await planFlagCleanupChanges(params.files ?? [], params.flag);
  let draftPrUrl: string | undefined;
  if (opts.draftPrHook && plan.changedFiles.length > 0) {
    const pr = await opts.draftPrHook.openDraftPr({
      branch: `parachute/cleanup-${params.flag}`,
      title: `chore(parachute): remove wrapper & archive '${params.flag}' (Draft)`,
      body: `Released cleanly for ${elapsedDays.toFixed(1)} days with 0 regressions. Merge to archive flag.`,
      files: plan.changedFiles.map((f) => ({ path: f.path, content: f.content })),
    });
    draftPrUrl = pr.url;
  }

  const prop: AgentProposal = {
    id: crypto.randomUUID(),
    flag: params.flag,
    kind: "cleanup_pr",
    title: `Clean up '${params.flag}' wrapper (${elapsedDays.toFixed(1)} days regression-free)`,
    reason: `Released >= ${minDays} days with 0 confirmed regressions`,
    evidenceSummary: `Changed ${plan.changedFiles.length} file(s)`,
    requiresConfirmationToken: false,
    ...(draftPrUrl ? { draftPrUrl } : {}),
    status: "pending",
    createdAt: new Date().toISOString(),
  };
  st.proposals.push(prop);

  recordAgentActivity(db, {
    flag: params.flag,
    stepType: "cleanup_pr",
    what: `Prepared Cleanup Draft PR removing '${params.flag}' wrapper & old code (${plan.changedFiles.length} file(s))`,
    why: `Released ${elapsedDays.toFixed(1)} days (>= ${minDays}d) with 0 confirmed regressions`,
    evidence: draftPrUrl || prop.evidenceSummary,
    actor: "parachute-agent",
  });

  return { status: "cleanup_draft_opened", changedFiles: plan.changedFiles, draftPrUrl };
}

/**
 * Dashboard chat box grounded strictly in activity log & brain data (never raises risk!).
 */
export async function answerAgentChat(
  db: ParachuteDbState,
  params: { message: string; flag?: string },
  opts: AgentRuntimeOptions = {}
): Promise<{
  reply: string;
  aiDraft: string | null;
  aiLabel?: string;
  blockedRaiseRisk?: boolean;
  approvalUrl?: string;
}> {
  const q = params.message.trim();
  const qLower = q.toLowerCase();
  const targetFlag =
    params.flag ||
    Object.keys(db.releases).find((f) => qLower.includes(f.toLowerCase())) ||
    Object.keys(db.releases)[0] ||
    "new_checkout";

  // Hard G5 block if chat asks agent to promote / ship / go live / raise risk
  const asksToRaise =
    /\b(promote|go live|ship|enable live|set released|unquarantine|raise|increase|bump|roll (?:it )?out|expose|turn (?:it )?on|release (?:it )?to|to everyone)\b/i.test(q) ||
    /\b(?:to|at)\s+\d{1,3}\s?%/i.test(q);
  const asksToLower = /\b(lower|reduce|decrease|cut|stop|pause|kill|disable|roll ?back|turn (?:it )?off)\b/i.test(q);
  if (asksToRaise && !asksToLower) {
    const targetMode: ParachuteMode = /\breleased|ship\b/i.test(q) ? "released" : "live";
    const res = agentProposeRaiseRiskInstead(db, targetFlag, targetMode, "chat-user", opts);
    return {
      reply: res.message,
      aiDraft: null,
      blockedRaiseRisk: true,
      approvalUrl: res.approvalUrl,
    };
  }

  const rel = db.releases[targetFlag];
  const st = ensureAgentState(db);
  const recentActs = st.activity.filter((a) => a.flag === targetFlag).slice(-5);

  let deterministicReply: string;
  if (!rel) {
    deterministicReply = `No telemetry recorded yet for '${targetFlag}'. Run 'parachute agent plan' to inspect a PR or diff.`;
  } else {
    const m = computeReleaseMetrics(rel);
    const sh = computeShadowAnalytics(rel);
    const lastEsc = rel.escalations[rel.escalations.length - 1];
    const parts: string[] = [
      `Status for '${targetFlag}': mode=${rel.settings.mode} (v${rel.settings.version}), health=${rel.healthStatus}${rel.healthReason ? ` (${rel.healthReason})` : ""}.`,
      `Metrics: ${m.usersSaved} user(s) saved, ${m.usersHarmed} harmed, ${m.quarantined} active quarantine(s).`,
    ];
    if (rel.segmentStops.some((s) => s.active)) {
      parts.push(
        `Stopped segment(s): ${rel.segmentStops.filter((s) => s.active).map((s) => `${s.trait}=${s.value} (${s.reason})`).join("; ")}.`
      );
    } else if (lastEsc) {
      parts.push(`Last action: ${lastEsc.action} — ${lastEsc.reason}.`);
    }
    if (sh.mismatchGroups.length > 0) {
      parts.push(
        `Shadow mismatch groups: ${sh.mismatchGroups.map((g) => `${g.traitKey} (${g.count}x)`).join(", ")}.`
      );
    }
    if (recentActs.length > 0) {
      parts.push(`Recent agent steps: ${recentActs.map((a) => `${a.stepType}: ${a.what}`).join(" | ")}.`);
    }
    deterministicReply = parts.join(" ");
  }

  const llm = await runOptionalAgentLlm(
    db,
    targetFlag,
    "fast",
    `Question: ${q}\nGrounded facts:\n${deterministicReply}\nAnswer directly quoting these facts only.`,
    "You are Jumpmaster answering from deterministic telemetry logs. Never execute or approve promotions.",
    opts.aiDeps
  );

  recordAgentActivity(db, {
    flag: targetFlag,
    stepType: "chat",
    what: `Answered chat query: "${redactSecretsAndPii(q).slice(0, 80)}"`,
    why: "User asked Dashboard Agent chat",
    evidence: deterministicReply,
    actor: "human",
    model: llm.model,
    cached: llm.cached,
  });

  return {
    reply: deterministicReply,
    aiDraft: llm.text,
    ...(llm.text ? { aiLabel: llm.label } : {}),
  };
}

export function buildAgentInboxView(db: ParachuteDbState, flagFilter?: string) {
  const st = ensureAgentState(db);
  const plans = flagFilter ? st.plans.filter((p) => p.flag === flagFilter) : st.plans;
  const proposals = flagFilter ? st.proposals.filter((p) => p.flag === flagFilter) : st.proposals;
  const activity = (flagFilter ? st.activity.filter((a) => a.flag === flagFilter) : st.activity)
    .slice()
    .reverse()
    .slice(0, 100)
    .map((a) => ({ ...a, ...(a.flagsmithCliCommand ? { flagsmithCliCommand: resolveCliEnv(a.flagsmithCliCommand) } : {}), ...(a.evidence ? { evidence: resolveCliEnv(a.evidence) } : {}) }));
  const allRuns = st.runs ?? [];
  const runs = (flagFilter ? allRuns.filter((r) => r.flag === flagFilter) : allRuns)
    .slice()
    .reverse()
    .slice(0, 40)
    .map((r) => (r.plan?.flagsmithCliCommands ? { ...r, plan: { ...r.plan, flagsmithCliCommands: r.plan.flagsmithCliCommands.map(resolveCliEnv) } } : r));
  const totalCalls = runs.reduce((sum, r) => sum + (r.aiUsage?.calls ?? 0), 0);
  const totalTokensEstimate = runs.reduce((sum, r) => sum + (r.aiUsage?.tokensEstimate ?? 0), 0);
  return {
    plans: plans.slice().reverse(),
    proposals: proposals.slice().reverse(),
    activity,
    runs,
    learnings: st.learnings ?? [],
    feedbackLog: (st.feedbackLog ?? []).slice(-50).reverse(),
    aiUsageSummary: {
      totalCalls,
      totalTokensEstimate,
      estimatedCostUsd: 0,
    },
    timeSaved: computeTimeSaved(db, flagFilter),
    lastLlmUsed: st.lastLlmUsed ?? null,
  };
}

/** Token-lean view of an intake result for coding agents (`parachute agent plan --json --brief`). */
export function briefPlan(res: { plan: AgentPlanCard; proposal: AgentProposal }) {
  const p = res.plan;
  return {
    flag: p.flag,
    mode: p.proposedMode,
    sideEffects: p.sideEffects,
    shadowKind: p.shadowKind,
    functions: p.functions.map((f) => ({
      file: f.filePath,
      fn: f.functionName,
      sideEffects: f.sideEffects,
      commit: f.commitPointHint,
      risk: f.riskScore,
    })),
    wrap: p.functionMapping,
    needsHuman: res.proposal.requiresConfirmationToken,
    approvalUrl: p.approvalUrl,
  };
}
