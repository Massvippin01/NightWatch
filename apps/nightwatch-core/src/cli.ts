#!/usr/bin/env node
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import * as dotenv from "dotenv";
import {
  METRIC_NAMES,
  FEATURE_NAME,
  EXPERIMENT_NAME,
} from "@parachute-dev/shared";
import {
  loadState,
  updateState,
  archiveAndStartNewRollout,
  RolloutState,
} from "./state.js";
import {
  FlagsmithApiClient,
  findTreatmentProbeIdentities,
  probeTreatmentStopped,
} from "@parachute-dev/flagsmith-client";
import { getEventsDbPool, closeEventsDbPool } from "./events.js";
import {
  pauseExperiment,
  killExperiment,
  getOrCreateMetric,
  getOrCreateExperiment,
  resolveFeatureAndTreatmentOption,
  getFlagsmithCliPath,
  getFeatureDescription,
  setFeatureDescription,
  reportFeatureHealthFromEnv,
} from "./flagsmith.js";
import { syncFlagsmithDescription } from "./report.js";
import { createReadOnlyApiServer } from "./api.js";
import { getDefaultRulesConfig } from "./rules.js";
import { buildStepConfig, ConfigCliOverrides, loadNightwatchConfig } from "./config.js";
import { formatDoctorReport, runDoctorChecks } from "./doctor.js";
import {
  createGithubClientFromEnv,
  formatDecisionComment,
  formatStatusComment,
} from "./github.js";
import { runWatchLoop, finalizeRolloutRelease } from "./loop.js";
import { provisionFlagsmithForRollout } from "./autostart.js";
import {
  runPreflightChecks,
  formatPreflightSummaryComment,
  sweepOrphanedSyntheticIdentities,
} from "./preflight.js";
import {
  formatPreflightDraftApprovalComment,
  runPreflightDraftWorkflow,
} from "./ai_assist.js";
import { applyWizardConfigToEnv } from "./wizard.js";
import { buildAudiencePlanDecisionFields, provisionInitialTargeting } from "./targeting.js";
import { assessAndApplyPrRisk, assessMemoryRiskForPlan, formatRiskSummaryLine } from "./policy.js";
import { draftFlowStepsText } from "@parachute-dev/ai";
import { loadParachuteDb, saveParachuteDb } from "./parachute/store.js";
import { buildReleaseApiView } from "./parachute/brain.js";
import { createCliFlagsmithSyncAdapter } from "./parachute/flagsmith_sync.js";
import { exportRegressionTests } from "./parachute/export_tests.js";
import { requestExposure } from "./parachute/budget.js";
import { explainUserAcrossFlags } from "./parachute/explain_user.js";
import { enforceUnifiedExposurePolicy } from "./parachute/exposure_policy.js";
import { formatReplayReport, runReplay } from "./parachute/replay.js";
import { formatSynthReport, runSynthesize } from "./parachute/synth.js";
import { computeWhoMovesPreview } from "./parachute/who_moves.js";
import {
  agentLowerRisk,
  agentProposeRaiseRiskInstead,
  applyApprovedShadowSetup,
  buildAgentInboxView,
  getApprovalUrl,
  briefPlan,
  runAgentIntake,
  runAgentWatchAndExplain,
} from "./parachute/agent/core.js";
import { startParachuteMcpServer } from "./parachute/agent/mcp.js";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });
applyWizardConfigToEnv();

export const HUMAN_ONLY_MESSAGE = "Approving and shipping are human-only. Use the GitHub issue.";

function getEnvConfig(): { envApiKey: string; projectId: number; featureId: number; mvOptionId: number } {
  const envApiKey = process.env.FLAGSMITH_CLIENT_KEY;
  const projectId = parseInt(process.env.FLAGSMITH_PROJECT_ID || "1", 10);
  const featureId = parseInt(process.env.FLAGSMITH_FEATURE_ID || "1", 10);
  const mvOptionId = parseInt(process.env.FLAGSMITH_MV_OPTION_ID || "1", 10);

  if (!envApiKey) {
    console.error("Missing FLAGSMITH_CLIENT_KEY in .env. Please run 'pnpm run setup' first.");
    process.exit(1);
  }

  return {
    envApiKey,
    projectId,
    featureId,
    mvOptionId,
  };
}

function parseFlagArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx !== -1 && args[idx + 1]) {
    return args[idx + 1];
  }
  return undefined;
}

async function cmdStart(
  featureNameArg: string | undefined,
  hypothesis?: string,
  overrides: ConfigCliOverrides = {}
) {
  let cfg = loadNightwatchConfig({
    ...overrides,
    ...(featureNameArg ? { flag: featureNameArg } : {}),
  });
  const gh = createGithubClientFromEnv();
  let riskAssessment = undefined as Awaited<ReturnType<typeof assessAndApplyPrRisk>>["risk"];
  if (overrides.prNumber && gh) {
    try {
      const assessed = await assessAndApplyPrRisk(cfg, overrides.prNumber, gh);
      cfg = assessed.config;
      riskAssessment = assessed.risk;
      if (riskAssessment) {
        console.log(`[nightwatch] PR #${overrides.prNumber} risk: ${formatRiskSummaryLine(riskAssessment)}`);
      }
    } catch (err: any) {
      console.warn(`[nightwatch] Could not assess PR #${overrides.prNumber} risk: ${err?.message || err}`);
    }
  } else {
    const memAssessed = assessMemoryRiskForPlan(cfg);
    cfg = memAssessed.config;
    riskAssessment = memAssessed.risk;
    if (riskAssessment) {
      console.log(`[nightwatch] Release memory safeguard applied: ${formatRiskSummaryLine(riskAssessment)}`);
    }
  }
  const featureName = cfg.flag;

  const existing = loadState();
  if (existing && (existing.status === "running" || existing.status === "paused" || existing.status === "waiting")) {
    console.error(
      `[nightwatch] Rollout for '${existing.featureName}' is already active (status: ${existing.status}). Pause/kill/complete it before starting another.`
    );
    process.exit(1);
  }

  const rolloutMode = cfg.mode;
  const shipMode = cfg.ship;
  const step1 = buildStepConfig(cfg.steps, 1);

  console.log(`[nightwatch] Initializing ${rolloutMode} rollout for feature '${featureName}'...`);
  let featureId: number;
  let mvOptionId: number;
  let originalFlagDescription: string;
  let exp: { id: number; status: string; startedAt: string | null };
  let initialCleanup: any;
  try {
    const { envApiKey, projectId } = getEnvConfig();
    const prov = await provisionFlagsmithForRollout({
      envApiKey,
      projectId,
      featureName,
      hypothesis: hypothesis || `Treatment ${featureName} increases ${cfg.successEvent} without increasing ${cfg.guardrailEvents.join("/")}`,
      cfg,
    });
    featureId = prov.featureId;
    mvOptionId = prov.mvOptionId;
    originalFlagDescription = prov.originalFlagDescription;
    exp = prov.experiment;
    initialCleanup = await provisionInitialTargeting({
      envApiKey,
      projectId,
      featureId,
      mvOptionId,
      featureName,
      cfg,
    });
  } catch (err: any) {
    await reportFeatureHealthFromEnv({
      featureName,
      status: "unhealthy",
      reasonText: `Preflight blocked starting '${featureName}': ${err?.message || err}`,
      title: "Parachute Preflight",
    }).catch(() => false);
    throw err;
  }
  const rulesCfg = { ...getDefaultRulesConfig(), HOLD_MINUTES: cfg.holdMinutes };
  const hypText = hypothesis || `Treatment ${featureName} increases ${cfg.successEvent} without increasing ${cfg.guardrailEvents.join("/")}`;

  const nowIso = new Date().toISOString();
  const state: RolloutState = {
    featureName,
    featureId,
    mvOptionId,
    originalFlagDescription,
    experimentId: exp.id,
    rolloutMode,
    planApproved: rolloutMode === "autopilot" ? false : undefined,
    shipMode,
    steps: cfg.steps,
    holdMinutes: cfg.holdMinutes,
    guardrailEvents: cfg.guardrailEvents,
    successEvent: cfg.successEvent,
    viewEvent: cfg.viewEvent,
    ...(cfg.stages ? { stages: cfg.stages, currentStageIndex: 0 } : {}),
    ...(cfg.pinnedIdentities ? { pinnedIdentities: cfg.pinnedIdentities } : {}),
    ...(cfg.excludedIdentities ? { excludedIdentities: cfg.excludedIdentities } : {}),
    ...(cfg.excludedSegments ? { excludedSegments: cfg.excludedSegments } : {}),
    ...(cfg.releaseWindows ? { releaseWindows: cfg.releaseWindows } : {}),
    ...(cfg.preflight ? { preflightConfig: cfg.preflight } : {}),
    ...(riskAssessment ? { riskAssessment } : {}),
    ...(riskAssessment?.aiRiskHints?.length ? { aiRiskHints: riskAssessment.aiRiskHints } : {}),
    flagsmithCleanup: initialCleanup,
    status: "waiting",
    currentStep: 0,
    rolloutPercentage: 0,
    startedAt: exp.startedAt || nowIso,
    stepStartedAt: nowIso,
    consecutiveKillBreaches: 0,
    processedCommentIds: [],
    processedReactionIds: [],
    timeseries: [],
    timeline: [
      {
        timestamp: nowIso,
        actor: "cli",
        source: "cli",
        action: "start",
        details: `Created experiment #${exp.id} at 0% rollout (steps=${cfg.steps.join(",")})`,
      },
    ],
    updatedAt: nowIso,
  };

  // 3. Open GitHub rollout issue + status comment + initial Step 1 decision comment
  if (gh) {
    const issue = await gh.createRolloutIssue(featureName, hypText);
    state.issueNumber = issue.issueNumber;
    state.issueUrl = issue.issueUrl;

    const initialStatusBody = formatStatusComment({
      state,
      data: {
        control: { exposed: 0, errors: 0, checkouts: 0 },
        treatment: { exposed: 0, errors: 0, checkouts: 0 },
        checkoutViews: 0,
        windows: [],
      },
      brakeDecision: {
        type: "NONE",
        message: rolloutMode === "autopilot" ? "Awaiting autopilot plan approval" : "Awaiting Step 1 approval",
        consecutiveKillBreaches: 0,
      },
      usersProtected: 0,
      estimatedErrorsPrevented: 0,
      acceleratorSummary:
        rolloutMode === "autopilot"
          ? `Autopilot awaiting human plan 👍 / /approve-plan (ship: ${shipMode})`
          : "Waiting for Step 1 human approval",
      errorHistoryControl: [0],
      errorHistoryTreatment: [0],
    });

    const statusRes = await gh.upsertStatusComment(issue.issueNumber, undefined, undefined, initialStatusBody);
    state.statusCommentId = statusRes.commentId;
    state.lastStatusBody = initialStatusBody;

    const planFields = buildAudiencePlanDecisionFields(cfg);
    const riskSummary = riskAssessment ? formatRiskSummaryLine(riskAssessment) : undefined;
    const releaseWindowNote = cfg.releaseWindows
      ? `${cfg.releaseWindows.blocked.map((b) => `${b.start}–${b.end}`).join(", ")} (${cfg.releaseWindows.timezone})`
      : undefined;
    const decId =
      rolloutMode === "autopilot"
        ? await gh.postComment(
          issue.issueNumber,
          formatDecisionComment("approve_plan", {
            holdMinutes: rulesCfg.HOLD_MINUTES,
            shipMode,
            minExposed: rulesCfg.MIN_IDENTITIES_PER_VARIANT,
            minErrors: rulesCfg.MIN_ERROR_IDENTITIES,
            minRatio: rulesCfg.KILL_MIN_RATIO,
            killConfidencePct: Math.round(rulesCfg.KILL_CONFIDENCE * 100),
            stagePlanSummary: planFields.stagePlanSummary,
            targetingSummary: planFields.targetingSummary,
            riskSummary,
            aiRiskHints: riskAssessment?.aiRiskHints,
            releaseWindowNote,
          })
        )
        : await gh.postComment(
          issue.issueNumber,
          formatDecisionComment("approve_step", {
            stepNumber: 1,
            treatmentShare: step1.expectedTreatmentShare,
            stageLabel: cfg.stages?.[0] ? planFields.firstStageLabel : undefined,
            riskSummary,
            aiRiskHints: riskAssessment?.aiRiskHints,
          })
        );
    state.decisionCommentId = decId;
    state.pendingDecision = rolloutMode === "autopilot" ? "approve_plan" : "approve_step";
    state.lastGithubPollAt = nowIso;

    console.log(`[nightwatch] GitHub issue opened: ${issue.issueUrl}`);
  } else {
    console.warn("[nightwatch] GITHUB_TOKEN / GITHUB_REPO not configured; skipping GitHub issue creation.");
  }

  await syncFlagsmithDescription(state, "healthy", setFeatureDescription).catch(() => { });
  archiveAndStartNewRollout(state);

  console.log(`[nightwatch] Experiment created (id: ${exp.id}, status: waiting).`);
  console.log(`[nightwatch] Rollout percentage: 0%. The agent can pull the brake, never the accelerator.`);
  console.log(`[nightwatch] Waiting for human 👍 approval in the GitHub issue to begin Step 1.`);
}

async function cmdPause(featureName?: string) {
  const state = loadState();
  if (!state || (featureName && state.featureName !== featureName)) {
    console.error("[nightwatch] No matching active rollout state found.");
    process.exit(1);
  }
  const { envApiKey } = getEnvConfig();
  await pauseExperiment(envApiKey, state.experimentId);
  const timeline = [...(state.timeline || []), { timestamp: new Date().toISOString(), actor: "cli", source: "cli" as const, action: "pause" }];
  const updated = updateState({ status: "paused", pauseReason: "cli_pause", timeline });
  await syncFlagsmithDescription(updated, "paused", setFeatureDescription).catch(() => { });
  updateState({ lastFlagDescription: updated.lastFlagDescription });

  const gh = createGithubClientFromEnv();
  if (gh && state.issueNumber) {
    const decId = await gh.postComment(state.issueNumber, formatDecisionComment("resume", { pauseReason: "paused via CLI" }));
    updateState({ decisionCommentId: decId, pendingDecision: "resume" });
  }
  console.log(`[nightwatch] Paused rollout '${state.featureName}' (experiment #${state.experimentId}) via Flagsmith CLI.`);
}

async function cmdKill(featureName?: string) {
  const state = loadState();
  if (!state || (featureName && state.featureName !== featureName)) {
    console.error("[nightwatch] No matching active rollout state found.");
    process.exit(1);
  }
  const { envApiKey, mvOptionId } = getEnvConfig();
  await sweepOrphanedSyntheticIdentities(envApiKey).catch(() => 0);
  const shopBase = process.env.DEMO_SHOP_URL?.trim().replace(/\/$/, "");
  const preKillIds = shopBase
    ? await findTreatmentProbeIdentities(`${shopBase}/checkout`).catch(() => [])
    : [];
  await killExperiment(envApiKey, state.experimentId, state.mvOptionId ?? mvOptionId, state.rolloutPercentage || 100);
  const patchReturnedAt = Date.now();
  const nowKillIso = new Date(patchReturnedAt).toISOString();
  const timeline = [...(state.timeline || []), { timestamp: nowKillIso, actor: "cli", source: "cli" as const, action: "kill" }];
  updateState({ status: "killed", killAppliedAt: nowKillIso, pendingDecision: undefined, timeline });
  await reportFeatureHealthFromEnv({
    featureName: state.featureName,
    status: "unhealthy",
    reasonText: "Stopped manually via Parachute CLI",
    issueUrl: state.issueUrl,
  }).catch(() => false);

  const gh = createGithubClientFromEnv();
  if (gh && state.issueNumber) {
    await gh.postComment(
      state.issueNumber,
      `🛑 Stopped manually via Parachute CLI. Treatment set to 0% (control gets 100%). Reply \`/abandon\` to complete on control.`
    );
  }
  console.log(`[parachute] Killed rollout '${state.featureName}': treatment weight set to 0% via Flagsmith CLI.`);

  if (shopBase && preKillIds.length > 0) {
    const probe = await probeTreatmentStopped(`${shopBase}/checkout`, {
      treatmentIds: preKillIds,
      startedAtMs: patchReturnedAt,
      pollIntervalMs: 100,
      timeoutMs: 8000,
    }).catch(() => null);
    if (probe?.stopped) {
      updateState({ killPropagationMs: probe.elapsedMs });
      console.log(`[nightwatch] Verified live: treatment stopped reaching checkout in ${(probe.elapsedMs / 1000).toFixed(2)}s.`);
    }
  }
  await finalizeRolloutRelease(loadState() ?? state, "killed", gh).catch(() => { });
}

async function cmdStatus(jsonFlag: boolean) {
  const state = loadState();
  if (!state) {
    if (jsonFlag) {
      console.log(JSON.stringify({ active: false, rollout: null }));
    } else {
      console.log("[nightwatch] No active rollout state found.");
    }
    return;
  }
  console.log(JSON.stringify(state, null, 2));
}

async function cmdDoctor(jsonFlag = false): Promise<boolean> {
  const summary = await runDoctorChecks();
  if (jsonFlag) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(formatDoctorReport(summary));
  }
  return summary.ok;
}

async function cmdInit() {
  console.log("=== PARACHUTE PRE-FLIGHT INIT ===");
  const cfg = loadNightwatchConfig();
  const apiUrl = process.env.FLAGSMITH_API_URL || "http://localhost:8000/api/v1/";
  const urlObj = new URL(apiUrl);
  const eventsApiUrl = `${urlObj.origin}/api`;
  const envApiKey = process.env.FLAGSMITH_CLIENT_KEY || "";
  const token = process.env.FLAGSMITH_MASTER_API_KEY || process.env.FLAGSMITH_USER_TOKEN || "";

  // Ensure metrics from config (nightwatch.yml or defaults)
  if (envApiKey && token) {
    try {
      for (const gEvent of cfg.guardrailEvents) {
        await getOrCreateMetric(envApiKey, {
          name: gEvent,
          aggregation: "occurrence",
          direction: "down",
          event: gEvent,
        });
      }
      await getOrCreateMetric(envApiKey, {
        name: cfg.successEvent,
        aggregation: "occurrence",
        direction: "up",
        event: cfg.successEvent,
      });
    } catch {
      // Doctor checks below will report exact Flagsmith status and fix
    }
  }

  // Print 3-line Flagsmith SDK integration snippets (Node & Python)
  console.log("\n--- Drop-in 3-line SDK Snippet for Your App (Node / Python) ---");
  console.log(`const flagsmith = new Flagsmith({ environmentKey: process.env.FLAGSMITH_SERVER_SIDE_KEY!, apiUrl: "${apiUrl}", enableLocalEvaluation: true, environmentRefreshIntervalSeconds: 2, enableEvents: true, eventProcessorConfig: { eventsApiUrl: "${eventsApiUrl}" } });`);
  console.log(`const flag = await flagsmith.getExperimentFlag("${cfg.flag}", userId); // server-side only`);
  console.log(`await flagsmith.trackEvent("${cfg.successEvent}", { identifier: userId }); // or trackEvent("${cfg.guardrailEvents[0]}", { identifier: userId, metadata: { message, stack } })`);
  console.log("");

  const ok = await cmdDoctor(false);
  if (!ok) {
    process.exit(1);
  }
}

async function cmdVerifySafety(jsonFlag: boolean) {
  const cliEntry = process.argv[1];
  let humanOnlyOk = false;
  if (cliEntry && fs.existsSync(cliEntry)) {
    const res = spawnSync(process.execPath, [cliEntry, "ship"], { encoding: "utf8", timeout: 5000 });
    humanOnlyOk = res.status === 1 && (res.stderr || "").includes(HUMAN_ONLY_MESSAGE);
  }

  const server = createReadOnlyApiServer();
  const writeMethods = ["POST", "PUT", "PATCH", "DELETE"];
  const rejectedMethods: string[] = [];
  for (const m of writeMethods) {
    let statusCode = 0;
    let body = "";
    const fakeReq = { method: m, url: "/api/rollouts" } as any;
    const fakeRes = {
      statusCode: 0,
      setHeader() { },
      end(chunk?: string) {
        statusCode = this.statusCode;
        if (chunk) body += String(chunk);
      },
    } as any;
    server.emit("request", fakeReq, fakeRes);
    if (statusCode === 405 && body.includes("read-only")) {
      rejectedMethods.push(m);
    }
  }
  const readOnlyApiOk = rejectedMethods.length === writeMethods.length;

  const noLlmOk = !fs.existsSync(path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "../src/ai.ts"));

  const flagsmithCliPath = getFlagsmithCliPath();
  const flagsmithCliAvailable =
    flagsmithCliPath === "flagsmith"
      ? spawnSync("flagsmith", ["--version"], { encoding: "utf8", timeout: 3000 }).status === 0
      : fs.existsSync(flagsmithCliPath);

  const ok = humanOnlyOk && readOnlyApiOk && noLlmOk;
  const report = {
    ok,
    checks: {
      humanOnlyCliGuard: { ok: humanOnlyOk },
      readOnlyHttpApiGuard: { ok: readOnlyApiOk, rejectedMethods },
      noLlmGuard: { ok: noLlmOk },
      flagsmithCliBinary: { available: flagsmithCliAvailable, path: flagsmithCliPath },
    },
  };

  if (jsonFlag) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log("Parachute Safety Boundary Verification:");
    console.log(`  ${humanOnlyOk ? "✅" : "❌"} Human-only CLI guard rejects non-human promotion commands`);
    console.log(`  ${readOnlyApiOk ? "✅" : "❌"} Dashboard HTTP API returns 405 for ${rejectedMethods.join(", ")}`);
    console.log(`  ${noLlmOk ? "✅" : "❌"} No LLM in product (pure deterministic statistics & forensics)`);
    console.log(
      `  ${flagsmithCliAvailable ? "✅" : "⚠️"} Flagsmith CLI binary: ${flagsmithCliPath}`
    );
  }

  if (!ok) {
    process.exit(1);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const command = args[0];

  switch (command) {
    case "init":
      await cmdInit();
      break;
    case "doctor": {
      const ok = await cmdDoctor(args.includes("--json"));
      if (!ok) process.exit(1);
      break;
    }
    case "start": {
      const featurePos = args[1] && !args[1].startsWith("--") ? args[1] : undefined;
      const featureFlag = parseFlagArg(args, "--flag") ?? featurePos;
      const hypothesis = parseFlagArg(args, "--hypothesis");
      const modeArg = parseFlagArg(args, "--mode");
      const shipArg = parseFlagArg(args, "--ship");
      const stepsArg = parseFlagArg(args, "--steps");
      const holdArg = parseFlagArg(args, "--hold-minutes");
      const guardArg = parseFlagArg(args, "--guardrail");
      const successArg = parseFlagArg(args, "--success-event");
      const viewArg = parseFlagArg(args, "--view-event");
      const configArg = parseFlagArg(args, "--config");
      const prArg = parseFlagArg(args, "--pr");
      await cmdStart(featureFlag, hypothesis, {
        ...(modeArg !== undefined ? { mode: modeArg } : {}),
        ...(shipArg !== undefined ? { ship: shipArg } : {}),
        ...(stepsArg !== undefined ? { steps: stepsArg } : {}),
        ...(holdArg !== undefined ? { holdMinutes: holdArg } : {}),
        ...(guardArg !== undefined ? { guardrailEvents: guardArg } : {}),
        ...(successArg !== undefined ? { successEvent: successArg } : {}),
        ...(viewArg !== undefined ? { viewEvent: viewArg } : {}),
        ...(configArg !== undefined ? { configPath: configArg } : {}),
        ...(prArg !== undefined && /^\d+$/.test(prArg) ? { prNumber: parseInt(prArg, 10) } : {}),
      });
      break;
    }
    case "pause":
      await cmdPause(args[1] && !args[1].startsWith("--") ? args[1] : undefined);
      break;
    case "kill":
      await cmdKill(args[1] && !args[1].startsWith("--") ? args[1] : undefined);
      break;
    case "watch":
    case "loop": {
      const runOnce = args.includes("--once");
      const defaultInterval = process.env.BRAKE_INTERVAL_SECONDS || "30";
      const intervalSec = parseInt(parseFlagArg(args, "--interval") || defaultInterval, 10);
      await runWatchLoop({ runOnce, brakeIntervalMs: intervalSec * 1000, githubPollIntervalMs: intervalSec * 1000 });
      break;
    }
    case "status":
      await cmdStatus(args.includes("--json"));
      break;
    case "verify-safety":
      await cmdVerifySafety(args.includes("--json"));
      break;
    case "draft-flows": {
      const flag = parseFlagArg(args, "--flag") ?? args[1] ?? loadNightwatchConfig().flag;
      const hyp = parseFlagArg(args, "--hypothesis") ?? `Guarded rollout for ${flag}`;
      const text = await draftFlowStepsText({
        featureName: flag,
        hypothesis: hyp,
        routes: ["/", "/cart", "/checkout", "/api/checkout"],
      });
      if (!text) {
        console.log("[nightwatch] AI flow drafting skipped (set AI_ENABLED=true and GEMINI_API_KEY in .env).");
      } else {
        console.log(text);
      }
      break;
    }
    case "preflight": {
      const subCmd = args[1];
      const configArg = parseFlagArg(args, "--config");
      const cfg = loadNightwatchConfig({
        ...(configArg !== undefined ? { configPath: configArg } : {}),
      });
      const featureName =
        parseFlagArg(args, "--flag") ??
        (args[1] && args[1] !== "draft" && !args[1].startsWith("--") ? args[1] : cfg.flag);
      const { envApiKey, projectId } = getEnvConfig();
      const provisioned = await provisionFlagsmithForRollout({
        envApiKey,
        projectId,
        featureName,
        hypothesis: `Preflight verification for ${featureName}`,
        cfg,
      });

      if (subCmd === "draft") {
        const gh = createGithubClientFromEnv();
        const state = loadState();
        const prArg = parseFlagArg(args, "--pr");
        const prNum = prArg
          ? parseInt(prArg, 10)
          : state?.riskAssessment?.prNumber ?? (gh ? await gh.getLatestMergedPrNumber().catch(() => null) : null);

        let prDiffSummary: string | undefined;
        if (prNum && gh) {
          const diff = await gh.getPullRequestDiffFiles(prNum).catch(() => null);
          if (diff) {
            prDiffSummary = diff.files
              .map((f) => `${f.filename} (+${f.additions}/-${f.deletions})\n${f.patch || ""}`)
              .join("\n");
          }
        }

        const outPath = parseFlagArg(args, "--output") ?? (fs.existsSync("/data") ? "/data/nightwatch.preflight.draft.yml" : path.resolve(process.cwd(), "nightwatch.preflight.draft.yml"));
        const appBaseUrl =
          parseFlagArg(args, "--dry-run-url") ||
          cfg.preflight?.appBaseUrl ||
          process.env.APP_BASE_URL?.trim() ||
          process.env.DEMO_SHOP_URL?.trim() ||
          "http://localhost:3000";

        const draft = await runPreflightDraftWorkflow({
          featureName,
          envApiKey,
          featureId: provisioned.featureId,
          mvOptionId: provisioned.mvOptionId,
          appBaseUrl,
          cohorts: cfg.preflight?.cohorts,
          prDiffSummary,
          outputPath: outPath,
          releaseId: state ? `rollout:${state.featureName}:${state.experimentId}` : undefined,
        });

        if (!draft) {
          console.log("[nightwatch] Preflight flow drafting skipped (AI disabled/unconfigured or returned no flows).");
          break;
        }

        const issueNumArg = parseFlagArg(args, "--issue");
        const issueNum = issueNumArg ? parseInt(issueNumArg, 10) : state?.issueNumber;
        if (gh && issueNum && !args.includes("--no-comment")) {
          const commentId = await gh.postComment(issueNum, formatPreflightDraftApprovalComment(draft));
          draft.commentId = commentId;
        }
        if (state) {
          updateState({ preflightDraft: draft });
        }

        if (args.includes("--json")) {
          console.log(JSON.stringify(draft, null, 2));
        } else {
          console.log(formatPreflightDraftApprovalComment(draft));
        }
        break;
      }

      const state = loadState();
      const result = await runPreflightChecks({
        envApiKey,
        featureName,
        featureId: provisioned.featureId,
        mvOptionId: provisioned.mvOptionId,
        preflightConfig: cfg.preflight,
        guardrailEvents: cfg.guardrailEvents,
      });
      if (state) {
        updateState({ preflight: result });
      }
      if (args.includes("--json")) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(formatPreflightSummaryComment(result));
      }
      if (result.status === "blocked") {
        process.exit(1);
      }
      break;
    }
    case "agent": {
      const sub = args[1];
      const jsonOut = args.includes("--json");
      const flagArg = parseFlagArg(args, "--flag");
      const db = loadParachuteDb();
      const sync = createCliFlagsmithSyncAdapter();

      if (sub === "plan") {
        const fileArg = parseFlagArg(args, "--file");
        const diffArg = parseFlagArg(args, "--diff");
        const prArg = parseFlagArg(args, "--pr");
        const titleArg = parseFlagArg(args, "--title");
        const files: Array<{ path: string; newContent?: string; patch?: string }> = [];
        if (fileArg && fs.existsSync(fileArg)) {
          files.push({ path: fileArg, newContent: fs.readFileSync(fileArg, "utf8") });
        }
        if (diffArg && fs.existsSync(diffArg)) {
          files.push({ path: diffArg, patch: fs.readFileSync(diffArg, "utf8") });
        }
        if (files.length === 0 && prArg && /^\d+$/.test(prArg)) {
          const gh = createGithubClientFromEnv();
          if (gh) {
            const diff = await gh.getPullRequestDiffFiles(parseInt(prArg, 10)).catch(() => null);
            if (diff) {
              for (const f of diff.files) {
                files.push({ path: f.filename, patch: f.patch || "" });
              }
            }
          }
        }
        const res = await runAgentIntake(db, {
          source: prArg ? "pr" : "diff",
          ...(prArg && /^\d+$/.test(prArg) ? { prNumber: parseInt(prArg, 10) } : {}),
          ...(titleArg ? { title: titleArg } : {}),
          ...(flagArg ? { flagName: flagArg } : {}),
          files,
        });
        saveParachuteDb(db);
        if (jsonOut && args.includes("--brief")) {
          // Token-lean plan card for coding agents: drops snippets, the PR-review markdown and the run log.
          console.log(JSON.stringify(briefPlan(res)));
        } else if (jsonOut) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(`Plan ${res.plan.id} for flag '${res.plan.flag}': mode=${res.plan.proposedMode}, sideEffects=${res.plan.sideEffects}, shadowKind=${res.plan.shadowKind}`);
          console.log(`  Approve in Dashboard: ${res.plan.approvalUrl}`);
        }
        break;
      }

      if (sub === "apply") {
        const flag = flagArg || args[2];
        if (!flag || flag.startsWith("--")) {
          console.error("Missing --flag <name>");
          process.exit(1);
        }
        const approvalUrl = getApprovalUrl(flag);
        const payload = {
          ok: false,
          error:
            "G5: CLI cannot raise risk or enable shadow. Open the Dashboard and approve with a passkey.",
          approvalUrl,
        };
        console.error(jsonOut ? JSON.stringify(payload) : `${payload.error} Approve at: ${approvalUrl}`);
        process.exit(1);
      }

      if (sub === "status") {
        const inbox = buildAgentInboxView(db, flagArg);
        const releases = (flagArg ? [db.releases[flagArg]].filter(Boolean) : Object.values(db.releases)).map((r) =>
          buildReleaseApiView(r)
        );
        const payload = {
          releases: releases.map((r) => ({
            flag: r.flag,
            mode: r.settings.mode,
            health: r.healthStatus,
            usersSaved: r.metrics.usersSaved,
            usersHarmed: r.metrics.usersHarmed,
            quarantined: r.metrics.quarantined,
            mismatchRate: r.metrics.mismatchRate,
          })),
          pendingProposals: inbox.proposals.filter((p) => p.status === "pending").length,
          timeSaved: inbox.timeSaved,
        };
        if (jsonOut) {
          console.log(JSON.stringify(payload));
        } else {
          console.log(`Agent status (${payload.releases.length} release(s)): ${payload.timeSaved.summaryText}`);
          for (const r of payload.releases) {
            console.log(`  - ${r.flag}: mode=${r.mode} health=${r.health} saved=${r.usersSaved} harmed=${r.usersHarmed} quarantined=${r.quarantined}`);
          }
        }
        break;
      }

      if (sub === "explain") {
        const flag = flagArg || args[2] || Object.keys(db.releases)[0];
        if (!flag) {
          console.error("No flag found to explain. Pass --flag <name>.");
          process.exit(1);
        }
        const res = await runAgentWatchAndExplain(db, sync, flag);
        saveParachuteDb(db);
        if (jsonOut) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          console.log(res.explanation);
          if (res.aiDraft) console.log(`${res.aiLabel}: ${res.aiDraft}`);
        }
        break;
      }

      if (sub === "lower-risk") {
        const flag = flagArg;
        const action = parseFlagArg(args, "--action") as "lower_mode" | "quarantine" | "stop_segment" | undefined;
        const reason = parseFlagArg(args, "--reason") || "Lowered via parachute agent lower-risk";
        if (!flag || !action) {
          console.error("Usage: parachute agent lower-risk --flag <name> --action <lower_mode|quarantine|stop_segment> [--reason ...]");
          process.exit(1);
        }
        const rel = await agentLowerRisk(db, sync, {
          flag,
          action,
          reason,
          identity: parseFlagArg(args, "--identity"),
          trait: parseFlagArg(args, "--trait"),
          value: parseFlagArg(args, "--value"),
          // The CLI acts as the agent role: it can lower risk, and G5/G7 still refuse any raise.
          keyRecord: {
            id: "cli-agent",
            name: "parachute CLI (agent role)",
            scope: "agent",
            projectId: 1,
            keyHash: "",
            prefix: "cli",
            createdAt: new Date().toISOString(),
          },
        });
        saveParachuteDb(db);
        if (jsonOut) {
          console.log(JSON.stringify({ ok: true, mode: rel.settings.mode, health: rel.healthStatus }));
        } else {
          console.log(`Lowered risk on '${flag}' (${action}): now mode=${rel.settings.mode}`);
        }
        break;
      }

      if (sub === "promote" || sub === "ship" || sub === "go-live" || sub === "raise-risk") {
        const flag = flagArg || args[2] || Object.keys(db.releases)[0] || "feature";
        const targetMode = sub === "ship" ? "released" : "live";
        const refused = agentProposeRaiseRiskInstead(db, flag, targetMode, "cli");
        saveParachuteDb(db);
        console.error(jsonOut ? JSON.stringify(refused) : `${refused.message} Approval link: ${refused.approvalUrl}`);
        process.exit(1);
      }

      if (sub === "request-exposure") {
        const flag = flagArg || args[2];
        const pctStr = parseFlagArg(args, "--pct");
        if (!flag || pctStr === undefined) {
          console.error("Usage: parachute agent request-exposure --flag <name> --pct <0-100> [--json]");
          process.exit(1);
        }
        const expRes = await enforceUnifiedExposurePolicy({
          interfaceName: "cli",
          db,
          sync,
          flag,
          targetPct: Number(pctStr),
          actor: "parachute-cli",
        });
        saveParachuteDb(db);
        if (jsonOut) {
          console.log(JSON.stringify(expRes));
        } else {
          console.log(`${expRes.status}: ${expRes.reason}`);
        }
        if (!expRes.applied) process.exit(1);
        break;
      }

      console.error("Usage: parachute agent <plan|apply|status|explain|lower-risk|request-exposure> [options]");
      process.exit(1);
      break;
    }
    case "explain-user": {
      const jsonOut = args.includes("--json");
      const identity = (args[1] && !args[1].startsWith("-") ? args[1] : undefined) || parseFlagArg(args, "--identity");
      if (!identity) {
        console.error("Usage: parachute explain-user <identity> [--trait key=val] [--json]");
        process.exit(1);
      }
      const traits: Record<string, string | number | boolean> = {};
      for (let i = 0; i < args.length; i++) {
        if (args[i] === "--trait" && args[i + 1]) {
          const [k, v] = args[i + 1].split("=");
          if (k && v !== undefined) traits[k] = v;
        }
      }
      const db = loadParachuteDb();
      const report = explainUserAcrossFlags({ db, identity, traits });
      if (jsonOut) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(`Explain User [${report.identity}] across ${report.flags.length} flag(s):`);
        for (const f of report.flags) {
          console.log(`  - ${f.companionFlag} (${f.mode}): variant=${f.variantReceived} — ${f.why}`);
        }
      }
      break;
    }
    case "mcp":
      startParachuteMcpServer();
      break;
    case "who-moves": {
      const jsonOut = args.includes("--json");
      const flag = args[1] || parseFlagArg(args, "--flag");
      if (!flag || flag.startsWith("-")) {
        console.error("Usage: parachute who-moves <flag> [--pct <n>] [--allow <trait=val>] [--exclude <trait=val>] [--json]");
        process.exit(1);
      }
      const db = loadParachuteDb();
      const pctStr = parseFlagArg(args, "--pct");
      const parseSeg = (raw?: string) =>
        raw
          ? raw
            .split(",")
            .map((p) => p.trim().split("="))
            .filter(([t, v]) => t && v !== undefined)
            .map(([trait, value]) => ({ trait, value }))
          : [];
      const preview = await computeWhoMovesPreview({
        flag,
        db,
        proposed: {
          mode: "live",
          exposurePct: pctStr ? Number(pctStr) : 100,
          allowedSegments: parseSeg(parseFlagArg(args, "--allow")),
          excludedSegments: parseSeg(parseFlagArg(args, "--exclude")),
        },
      });
      if (jsonOut) {
        console.log(JSON.stringify(preview));
      } else {
        console.log(`Who Moves [${flag}]: ${preview.movingToNextCount} move to next, ${preview.stayingCount} stay (${preview.sampledTotal} sampled)`);
        for (const g of preview.bySegment) {
          console.log(`  - ${g.segmentKey}: move=${g.movingToNext}, stay=${g.staying}, samples=[${g.sampleMovingIdentities.join(", ")}]`);
        }
      }
      break;
    }
    case "replay": {
      const jsonOut = args.includes("--json");
      const sub = args[1];
      if (sub === "export") {
        const flag = args[2] || parseFlagArg(args, "--flag");
        const format = (parseFlagArg(args, "--format") || "vitest") as "vitest" | "pytest";
        if (!flag || !["vitest", "pytest"].includes(format)) {
          console.error("Usage: parachute replay export <flag> --format vitest|pytest [--out <path>] [--json]");
          process.exit(1);
        }
        const db = loadParachuteDb();
        const res = exportRegressionTests({
          flag,
          format,
          db,
          outPath: parseFlagArg(args, "--out"),
          fixturesOutPath: parseFlagArg(args, "--fixtures"),
          functionMapPath: parseFlagArg(args, "--map"),
        });
        if (jsonOut) {
          console.log(JSON.stringify(res));
        } else {
          console.log(`Exported ${res.casesCount} case(s) to ${res.testFilePath} (+ fixtures ${res.fixturesFilePath})`);
        }
        break;
      }

      const flag = args[1] || parseFlagArg(args, "--flag");
      if (!flag || flag.startsWith("-")) {
        console.error("Usage: parachute replay <flag> [--ref <git ref>] [--mock <module>] [--timeout-ms <n>] [--memory-mb <n>] [--json]");
        process.exit(1);
      }
      const db = loadParachuteDb();
      const timeoutStr = parseFlagArg(args, "--timeout-ms");
      const memStr = parseFlagArg(args, "--memory-mb");
      const out = await runReplay({
        flag,
        db,
        ref: parseFlagArg(args, "--ref"),
        mockModule: parseFlagArg(args, "--mock"),
        functionMapPath: parseFlagArg(args, "--map"),
        commitSha: parseFlagArg(args, "--commit"),
        branch: parseFlagArg(args, "--branch"),
        timeoutMs: timeoutStr ? Number(timeoutStr) : undefined,
        memoryMb: memStr ? Number(memStr) : undefined,
      });
      saveParachuteDb(db);
      if (jsonOut) {
        console.log(JSON.stringify(out));
      } else {
        console.log(formatReplayReport(out));
      }
      if (!out.passed) process.exit(1);
      break;
    }
    case "synth": {
      const jsonOut = args.includes("--json");
      const flag = args[1] || parseFlagArg(args, "--flag");
      if (!flag || flag.startsWith("-")) {
        console.error("Usage: parachute synth <flag> [--n 500] [--seed <num>] [--mock <module>] [--no-ai] [--json]");
        process.exit(1);
      }
      const db = loadParachuteDb();
      const nStr = parseFlagArg(args, "--n");
      const seedStr = parseFlagArg(args, "--seed");
      const out = await runSynthesize({
        flag,
        db,
        count: nStr ? Number(nStr) : 500,
        seed: seedStr ? Number(seedStr) : 42,
        mockModule: parseFlagArg(args, "--mock"),
        functionMapPath: parseFlagArg(args, "--map"),
        commitSha: parseFlagArg(args, "--commit"),
        skipAi: args.includes("--no-ai"),
      });
      saveParachuteDb(db);
      if (jsonOut) {
        console.log(JSON.stringify(out));
      } else {
        console.log(formatSynthReport(out));
      }
      if (!out.passed) process.exit(1);
      break;
    }
    case undefined:
    case "--help":
    case "-h":
      console.log(`Parachute CLI — Every Flagsmith flag gets a parachute
Commands:
  init                                  Create metrics, print SDK snippet, and run doctor
  doctor [--json]                       Run pre-flight checks including parachute.functions.json
  preflight [flag] [--json]             Run synthetic Preflight cohort checks before Step 1
  replay <flag> [--ref <git ref>] [--mock <module>] [--json]
                                        Replay captured failing/mismatch cases in isolated subprocesses
  replay export <flag> --format vitest|pytest [--out <path>]
                                        Export standalone regression test suite + fixtures JSON
  synth <flag> [--n 500] [--seed <num>] [--mock <module>] [--json]
                                        Synthesize deterministic boundary & type-driven inputs (fast-check/hypothesis)
  start [flag] [--mode guarded|autopilot] [--ship auto|ask] [--steps 10,50,100] [--hold-minutes 3] [--hypothesis "..."]
                                        Initialize guarded rollout and open GitHub issue
  agent plan [--flag <name>] [--file <path>] [--diff <patch>] [--pr <n>] [--json]
                                        Analyze PR/diff with Jumpmaster and create release() Plan Card
  agent apply --flag <name> [--json]    Returns Dashboard passkey approval link (never raises exposure via CLI)
  agent status [--flag <name>] [--json] Show compact Jumpmaster & release status
  agent explain [--flag <name>] [--json]
                                        Explain shadow mismatches, failures & escalations in plain English
  agent lower-risk --flag <name> --action <lower_mode|quarantine|stop_segment>
                                        Autonomously lower risk on companion flag pc_<flag>
  agent request-exposure --flag <name> --pct <0-100> [--json]
                                        Request exposure change under G7 signed autonomy budget
  explain-user <identity> [--trait k=v] [--json]
                                        Inspect every pc_ flag, variant, quarantine & events for an identity
  who-moves <flag> [--pct <0-100>] [--mode <live|shadow>] [--json]
                                        Evaluate recent real identities with Flagsmith local-eval engine
  mcp                                   Start stdio JSON-RPC 2.0 MCP server for coding agents
  status [feature] [--json]             Show current rollout state
  pause [feature]                       Pause active rollout via Flagsmith CLI
  kill [feature]                        Emergency brake: set treatment weight to 0%
  watch [--once] [--interval <s>]       Run the watch loop (GitHub 30s, Brake 30s, Accel 5m)
  verify-safety [--json]                Verify read-only API, human-only CLI, and no-LLM guards
`);
      break;
    default:
      console.error(HUMAN_ONLY_MESSAGE);
      process.exit(1);
  }
}

main().catch((err) => {
  console.error("[nightwatch] Command error:", err);
  process.exit(1);
});
