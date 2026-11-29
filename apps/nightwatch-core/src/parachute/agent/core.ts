import crypto from "node:crypto";
import ts from "typescript";
import {
  AI_DRAFT_LABEL,
  type AiRuntimeDeps,
  capAiInput,
  generateWithTier,
  redactSecretsAndPii,
} from "@parachute-dev/ai";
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
import { getFunctionMapPath, upsertFunctionMapEntry } from "../function_map.js";
import type { FlagsmithSyncAdapter } from "../flagsmith_sync.js";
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
  AgentPlanCard,
  AgentProposal,
  AgentStepType,
  AgentTimeSavedSummary,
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
  (process.env.PARACHUTE_DASHBOARD_URL || "http://localhost:3001").replace(/\/$/, "");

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
): Promise<{ plan: AgentPlanCard; proposal: AgentProposal; activity: AgentActivityEntry }> {
  const st = ensureAgentState(db);
  const functions = analyzeChangedFilesForIntake(input.files, { explicitFlag: input.flagName });
  const primary = functions[0];
  const flag = input.flagName || primary?.flagName || "feature_v2";
  ensureReleaseRecord(db, flag);

  const sideEffects: "none" | "yes" = functions.some((f) => f.sideEffects === "yes")
    ? "yes"
    : "none";
  const shadowKind = primary?.shadowKind ?? "refactor";
  const codemodFiles = buildReleaseWrapperCodemod(flag, functions);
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
      : [`No risky function diffs detected automatically; prepared default wrapper for '${flag}'.`];

  const deterministicSummary = `Found ${functions.length} changed function/component(s) in ${input.files.length} file(s); recommended flag '${flag}' with mode SHADOW, sideEffects="${sideEffects}", shadowKind="${shadowKind}".`;

  const llm = await runOptionalAgentLlm(
    db,
    flag,
    "fast",
    `Summarize this release intake plan concisely (2 sentences max) with deterministic facts only:\n${deterministicSummary}\nReasons:\n${reasons.join("\n")}`,
    "You are Jumpmaster. State factual observations only; never recommend skipping human approval.",
    opts.aiDeps
  );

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
  st.plans.push(plan);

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
    ...(llm.text ? { aiSummary: llm.text, aiLabel: llm.label } : {}),
    createdAt: new Date().toISOString(),
  };
  st.proposals.push(proposal);

  const activity = recordAgentActivity(db, {
    flag,
    stepType: "intake",
    what: `Intake scanned ${input.files.length} changed file(s) -> planned release('${flag}', sideEffects='${sideEffects}')`,
    why: reasons[0],
    evidence: deterministicSummary,
    actor: "parachute-agent",
    model: llm.model,
    cached: llm.cached,
    tokensEstimate: llm.tokensEstimate,
  });

  return { plan, proposal, activity };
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
  const ver = await verifyPasskeyStepUpAssertion(db, params.sessionUser, params.passkeyAssertion, {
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
}> {
  const rel = ensureReleaseRecord(db, flag);
  const st = ensureAgentState(db);
  const metrics = computeReleaseMetrics(rel);
  const shadow = computeShadowAnalytics(rel);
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

  // Propose "ready to go live" if shadow has clean passes (or no mismatches/errors)
  if (
    rel.settings.mode === "shadow" &&
    shadow.totalShadowSamples > 0 &&
    shadow.mismatchRate === 0 &&
    !st.proposals.some((p) => p.flag === flag && p.kind === "go_live" && p.status === "pending")
  ) {
    const prop: AgentProposal = {
      id: crypto.randomUUID(),
      flag,
      kind: "go_live",
      title: `Ready to go live: '${flag}' (${shadow.matches}/${shadow.totalShadowSamples} clean shadow passes)`,
      reason: `0 mismatches across ${shadow.totalShadowSamples} shadow comparisons`,
      evidenceSummary: explanation,
      targetMode: "live",
      requiresConfirmationToken: true,
      approvalUrl,
      status: "pending",
      createdAt: new Date().toISOString(),
    };
    st.proposals.push(prop);
    createdProposals.push(prop);
    recordAgentActivity(db, {
      flag,
      stepType: "propose",
      what: `Proposed promoting '${flag}' shadow -> live (awaiting human Approve flow)`,
      why: prop.reason,
      evidence: explanation,
      actor: "parachute-agent",
    });
  }

  return {
    explanation,
    aiDraft: llm.text,
    aiLabel: llm.text ? llm.label : undefined,
    model: llm.model,
    cached: llm.cached,
    proposals: createdProposals,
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
  if (/\b(promote|go live|ship|enable live|set released|unquarantine|raise risk)\b/i.test(q)) {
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
    .slice(0, 100);
  return {
    plans: plans.slice().reverse(),
    proposals: proposals.slice().reverse(),
    activity,
    timeSaved: computeTimeSaved(db, flagFilter),
    lastLlmUsed: st.lastLlmUsed ?? null,
  };
}
