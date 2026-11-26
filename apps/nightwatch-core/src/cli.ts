#!/usr/bin/env node
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import * as dotenv from "dotenv";
import {
  METRIC_NAMES,
  FEATURE_NAME,
  EXPERIMENT_NAME,
} from "@nightwatch/shared";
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
} from "@nightwatch/flagsmith-client";
import { getEventsDbPool, closeEventsDbPool } from "./events.js";
import {
  pauseExperiment,
  killExperiment,
  getOrCreateMetric,
  getOrCreateExperiment,
  resolveFeatureAndTreatmentOption,
  getFlagsmithCliPath,
} from "./flagsmith.js";
import { redactSensitiveText } from "./ai.js";
import { createReadOnlyApiServer } from "./api.js";
import { getDefaultRulesConfig } from "./rules.js";
import {
  createGithubClientFromEnv,
  formatDecisionComment,
  formatStatusComment,
} from "./github.js";
import { runWatchLoop } from "./loop.js";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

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
  featureName: string,
  hypothesis?: string,
  options: { mode?: "guarded" | "autopilot"; ship?: "auto" | "ask" } = {}
) {
  const existing = loadState();
  if (existing && (existing.status === "running" || existing.status === "paused" || existing.status === "waiting")) {
    console.error(
      `[nightwatch] Rollout for '${existing.featureName}' is already active (status: ${existing.status}). Pause/kill/complete it before starting another.`
    );
    process.exit(1);
  }

  const rolloutMode: "guarded" | "autopilot" =
    options.mode === "autopilot" || (options.mode === undefined && process.env.ROLLOUT_MODE === "autopilot")
      ? "autopilot"
      : "guarded";
  const shipMode: "auto" | "ask" =
    options.ship === "auto" || (options.ship === undefined && process.env.AUTOPILOT_SHIP === "auto")
      ? "auto"
      : "ask";

  console.log(`[nightwatch] Initializing ${rolloutMode} rollout for feature '${featureName}'...`);
  const { envApiKey, projectId } = getEnvConfig();
  const rulesCfg = getDefaultRulesConfig();
  const hypText = hypothesis || `Treatment ${featureName} increases conversions without increasing errors`;

  // 0. Dynamically resolve feature & keyed multivariate option via Flagsmith CLI
  const { featureId, mvOptionId } = await resolveFeatureAndTreatmentOption(projectId, featureName);

  // 1. Ensure metrics via Flagsmith CLI
  const errorMetricId = await getOrCreateMetric(envApiKey, {
    name: METRIC_NAMES.ERROR,
    aggregation: "occurrence",
    direction: "down",
    event: METRIC_NAMES.ERROR,
  });
  const checkoutMetricId = await getOrCreateMetric(envApiKey, {
    name: METRIC_NAMES.CHECKOUT,
    aggregation: "occurrence",
    direction: "up",
    event: METRIC_NAMES.CHECKOUT,
  });

  // 2. Create experiment in waiting state (0% rollout) via Flagsmith CLI
  const expName = featureName === FEATURE_NAME ? EXPERIMENT_NAME : `${featureName}_experiment`;
  const exp = await getOrCreateExperiment(envApiKey, {
    featureId,
    name: expName,
    hypothesis: hypText,
    errorMetricId,
    checkoutMetricId,
    mvOptionId,
    rolloutPercentage: 0,
  });

  const nowIso = new Date().toISOString();
  const state: RolloutState = {
    featureName,
    featureId,
    mvOptionId,
    experimentId: exp.id,
    rolloutMode,
    planApproved: rolloutMode === "autopilot" ? false : undefined,
    shipMode,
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
        details: `Created experiment #${exp.id} at 0% rollout`,
      },
    ],
    updatedAt: nowIso,
  };

  // 3. Open GitHub rollout issue + status comment + initial Step 1 decision comment
  const gh = createGithubClientFromEnv();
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
            })
          )
        : await gh.postComment(
            issue.issueNumber,
            formatDecisionComment("approve_step", { stepNumber: 1, treatmentShare: 5 })
          );
    state.decisionCommentId = decId;
    state.pendingDecision = rolloutMode === "autopilot" ? "approve_plan" : "approve_step";
    state.lastGithubPollAt = nowIso;

    console.log(`[nightwatch] GitHub issue opened: ${issue.issueUrl}`);
  } else {
    console.warn("[nightwatch] GITHUB_TOKEN / GITHUB_REPO not configured; skipping GitHub issue creation.");
  }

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
  updateState({ status: "paused", pauseReason: "cli_pause", timeline });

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
  const shopBase = process.env.DEMO_SHOP_URL?.trim().replace(/\/$/, "");
  const preKillIds = shopBase
    ? await findTreatmentProbeIdentities(`${shopBase}/checkout`).catch(() => [])
    : [];
  await killExperiment(envApiKey, state.experimentId, state.mvOptionId ?? mvOptionId, state.rolloutPercentage || 100);
  const patchReturnedAt = Date.now();
  const nowKillIso = new Date(patchReturnedAt).toISOString();
  const timeline = [...(state.timeline || []), { timestamp: nowKillIso, actor: "cli", source: "cli" as const, action: "kill" }];
  updateState({ status: "killed", killAppliedAt: nowKillIso, pendingDecision: undefined, timeline });

  const gh = createGithubClientFromEnv();
  if (gh && state.issueNumber) {
    await gh.postComment(
      state.issueNumber,
      `🛑 Killed via Nightwatch CLI. Treatment set to 0% (control gets 100%). Reply \`/abandon\` to complete on control.`
    );
  }
  console.log(`[nightwatch] Killed rollout '${state.featureName}': treatment weight set to 0% via Flagsmith CLI.`);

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

async function cmdInit() {
  console.log("=== NIGHTWATCH PRE-FLIGHT INIT ===");
  const apiUrl = process.env.FLAGSMITH_API_URL || "http://localhost:8000/api/v1/";
  const urlObj = new URL(apiUrl);
  const eventsApiUrl = `${urlObj.origin}/api`;
  const envApiKey = process.env.FLAGSMITH_CLIENT_KEY || "";
  const token = process.env.FLAGSMITH_MASTER_API_KEY || process.env.FLAGSMITH_USER_TOKEN || "";

  // 1. Flagsmith API reachability + metrics
  let flagsmithOk = false;
  if (envApiKey && token) {
    try {
      const roClient = new FlagsmithApiClient({ apiUrl, token });
      await roClient.listExperiments(envApiKey);
      const errId = await getOrCreateMetric(envApiKey, {
        name: METRIC_NAMES.ERROR,
        aggregation: "occurrence",
        direction: "down",
        event: METRIC_NAMES.ERROR,
      });
      const chkId = await getOrCreateMetric(envApiKey, {
        name: METRIC_NAMES.CHECKOUT,
        aggregation: "occurrence",
        direction: "up",
        event: METRIC_NAMES.CHECKOUT,
      });
      flagsmithOk = true;
      console.log(`✅ Flagsmith API & CLI reachable (error metric #${errId}, checkout metric #${chkId})`);
    } catch (err: any) {
      console.warn(`⚠️ Flagsmith check failed: ${err.message}`);
    }
  } else {
    console.warn("⚠️ Missing FLAGSMITH_CLIENT_KEY or master/user token. Run 'pnpm run setup' first.");
  }

  // 2. Postgres read-only check (SELECT allowed, INSERT denied)
  try {
    const pool = getEventsDbPool();
    await pool.query("SELECT COUNT(*)::int AS cnt FROM experimentation_sdkexperimentationevent");
    let insertBlocked = false;
    try {
      await pool.query("DELETE FROM experimentation_sdkexperimentationevent WHERE id = -1");
    } catch {
      insertBlocked = true;
    }
    console.log(`✅ Postgres readonly user verified (SELECT ok, write blocked: ${insertBlocked})`);
  } catch (err: any) {
    console.warn(`⚠️ Postgres readonly check failed: ${err.message}`);
  } finally {
    await closeEventsDbPool();
  }

  // 3. GitHub token & repo write-access check
  const gh = createGithubClientFromEnv();
  if (gh) {
    try {
      const login = await gh.getBotLogin();
      const perm = login ? await gh.checkPermission(login, "User") : { allowed: false, permission: "unknown" };
      console.log(`✅ GitHub configured (${gh.owner}/${gh.repo}, token user: ${login || "fine-grained PAT"}, perm: ${perm.permission || "scoped"})`);
    } catch (err: any) {
      console.warn(`⚠️ GitHub check failed: ${err.message}`);
    }
  } else {
    console.warn("⚠️ GITHUB_TOKEN or GITHUB_REPO not set in .env (human approvals require GitHub).");
  }

  // 4. Print 3-line Flagsmith Node SDK integration snippet (self-hosted eventsApiUrl included)
  console.log("\n--- Drop-in 3-line SDK Snippet for Your App ---");
  console.log(`const flagsmith = new Flagsmith({ environmentKey: process.env.FLAGSMITH_SERVER_SIDE_KEY!, apiUrl: "${apiUrl}", enableLocalEvaluation: true, environmentRefreshIntervalSeconds: 2, enableEvents: true, eventProcessorConfig: { eventsApiUrl: "${eventsApiUrl}" } });`);
  console.log(`const flag = await flagsmith.getExperimentFlag("${FEATURE_NAME}", userId); // on checkout render only`);
  console.log(`await flagsmith.trackEvent("checkout", { identifier: userId }); // or trackEvent("error", { identifier: userId, metadata: { message, stack } })`);
  console.log(`--- Init Status: ${flagsmithOk ? "READY" : "NEEDS CONFIG"} ---`);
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
      setHeader() {},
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

  const sampleSecret = "FLAGSMITH_MASTER_API_KEY=secret_xyz GITHUB_TOKEN=ghp_1234567890abcdef OPENAI_API_KEY=sk-proj-abc123";
  const redacted = redactSensitiveText(sampleSecret);
  const redactionOk =
    !redacted.includes("secret_xyz") &&
    !redacted.includes("ghp_1234567890abcdef") &&
    !redacted.includes("sk-proj-abc123");

  const flagsmithCliPath = getFlagsmithCliPath();
  const flagsmithCliAvailable =
    flagsmithCliPath === "flagsmith"
      ? spawnSync("flagsmith", ["--version"], { encoding: "utf8", timeout: 3000 }).status === 0
      : fs.existsSync(flagsmithCliPath);

  const ok = humanOnlyOk && readOnlyApiOk && redactionOk;
  const report = {
    ok,
    checks: {
      humanOnlyCliGuard: { ok: humanOnlyOk },
      readOnlyHttpApiGuard: { ok: readOnlyApiOk, rejectedMethods },
      secretRedactionGuard: { ok: redactionOk },
      flagsmithCliBinary: { available: flagsmithCliAvailable, path: flagsmithCliPath },
    },
  };

  if (jsonFlag) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log("Nightwatch Safety Boundary Verification:");
    console.log(`  ${humanOnlyOk ? "✅" : "❌"} Human-only CLI guard rejects non-human promotion commands`);
    console.log(`  ${readOnlyApiOk ? "✅" : "❌"} Dashboard HTTP API returns 405 for ${rejectedMethods.join(", ")}`);
    console.log(`  ${redactionOk ? "✅" : "❌"} AI log redaction strips credentials before LLM call`);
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
    case "start": {
      const feature = args[1] && !args[1].startsWith("--") ? args[1] : FEATURE_NAME;
      const hypothesis = parseFlagArg(args, "--hypothesis");
      const modeArg = parseFlagArg(args, "--mode");
      const shipArg = parseFlagArg(args, "--ship");
      if (modeArg && modeArg !== "guarded" && modeArg !== "autopilot") {
        console.error(`[nightwatch] Invalid --mode '${modeArg}'. Expected 'guarded' or 'autopilot'.`);
        process.exit(1);
      }
      if (shipArg && shipArg !== "auto" && shipArg !== "ask") {
        console.error(`[nightwatch] Invalid --ship '${shipArg}'. Expected 'auto' or 'ask'.`);
        process.exit(1);
      }
      await cmdStart(feature, hypothesis, {
        mode: modeArg as "guarded" | "autopilot" | undefined,
        ship: shipArg as "auto" | "ask" | undefined,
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
    case undefined:
    case "--help":
    case "-h":
      console.log(`Nightwatch Guarded Rollouts CLI
Commands:
  init                                  Check Flagsmith + Postgres + GitHub and print SDK snippet
  start <feature> [--mode guarded|autopilot] [--ship auto|ask] [--hypothesis "..."]
                                        Initialize guarded rollout and open GitHub issue
  status [feature] [--json]             Show current rollout state
  pause [feature]                       Pause active rollout via Flagsmith CLI
  kill [feature]                        Emergency brake: set treatment weight to 0%
  watch [--once] [--interval <s>]       Run the watch loop (GitHub 30s, Brake 30s, Accel 5m)
  verify-safety [--json]                Verify read-only API, human-only CLI, and AI redaction guards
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
