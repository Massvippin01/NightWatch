import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import type * as http from "node:http";
import { EXPERIMENT_NAME, FEATURE_NAME } from "@parachute-dev/shared";
import { getStateFilePath, archiveAndStartNewRollout, RolloutState } from "./state.js";
import { runDoctorChecks, DoctorCheckResult } from "./doctor.js";
import { buildStepConfig, loadNightwatchConfig } from "./config.js";
import { getDefaultRulesConfig } from "./rules.js";
import {
  bootstrapMasterApiKey,
  getOrCreateProject,
  getOrCreateEnvironment,
  enableIdentityOverridesInLocalEval,
  getOrCreateServerKey,
  getOrCreateWarehouse,
  getFeatureDescription,
  setFeatureDescription,
  getOrCreateFeatureHealthProvider,
  flagsmithCliApi,
} from "./flagsmith.js";
import { FlagsmithApiClient } from "@parachute-dev/flagsmith-client";
import { provisionFlagsmithForRollout } from "./autostart.js";
import { createGithubClientFromEnv, formatDecisionComment, formatStatusComment } from "./github.js";
import { syncFlagsmithDescription } from "./report.js";

export interface WizardSavedConfig {
  configured: boolean;
  flagsmithApiUrl: string;
  flagsmithDisplayUrl: string;
  flagsmithMasterApiKey: string;
  flagsmithClientKey: string;
  flagsmithServerKey: string;
  projectId: number;
  featureId: number;
  mvOptionId: number;
  flagsmithHealthWebhookUrl?: string;
  githubRepo: string;
  githubToken: string;
  mode: "guarded" | "autopilot";
  ship: "ask" | "auto";
  flagName: string;
  updatedAt: string;
}

export interface WizardPublicStatus {
  configured: boolean;
  setupCodeRequired: boolean;
  flagsmithUrl: string;
  githubRepo: string;
  mode: "guarded" | "autopilot";
  ship: "ask" | "auto";
  flagName: string;
  hasFlagsmithKey: boolean;
  hasGithubToken: boolean;
}

interface PendingWizardDraft {
  flagsmithApiUrl?: string;
  flagsmithDisplayUrl?: string;
  flagsmithMasterApiKey?: string;
  flagsmithClientKey?: string;
  flagsmithServerKey?: string;
  projectId?: number;
  featureId?: number;
  mvOptionId?: number;
  flagsmithHealthWebhookUrl?: string;
  githubRepo?: string;
  githubToken?: string;
  flagName?: string;
}

const PLACEHOLDERS = new Set([
  "",
  "your_client_key_here",
  "your_server_side_key_here",
  "your_master_api_key_here",
  "your_github_token_here",
  "your_admin_password_here",
  "owner/repo",
]);

function isRealValue(v: string | undefined): v is string {
  return Boolean(v && !PLACEHOLDERS.has(v.trim()));
}

export function getDataDir(): string {
  return path.dirname(getStateFilePath());
}

export function getWizardConfigPath(): string {
  return path.join(getDataDir(), "nightwatch-config.json");
}

export function getWizardSdkPath(): string {
  return path.join(getDataDir(), "wizard-sdk.json");
}

export function loadWizardConfig(): WizardSavedConfig | null {
  const filePath = getWizardConfigPath();
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as WizardSavedConfig;
  } catch {
    return null;
  }
}

export function isNightwatchConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const saved = loadWizardConfig();
  if (
    saved?.configured &&
    (isRealValue(saved.flagsmithClientKey) || isRealValue(saved.flagsmithMasterApiKey)) &&
    isRealValue(saved.githubToken) &&
    isRealValue(saved.githubRepo)
  ) {
    return true;
  }
  return (
    isRealValue(env.FLAGSMITH_CLIENT_KEY) &&
    isRealValue(env.FLAGSMITH_MASTER_API_KEY) &&
    isRealValue(env.GITHUB_TOKEN) &&
    isRealValue(env.GITHUB_REPO)
  );
}

export function applyWizardConfigToEnv(env: NodeJS.ProcessEnv = process.env): void {
  const saved = loadWizardConfig();
  if (!saved?.configured) return;
  if (saved.flagsmithApiUrl) env.FLAGSMITH_API_URL = saved.flagsmithApiUrl;
  if (isRealValue(saved.flagsmithClientKey)) env.FLAGSMITH_CLIENT_KEY = saved.flagsmithClientKey;
  if (isRealValue(saved.flagsmithServerKey)) env.FLAGSMITH_SERVER_SIDE_KEY = saved.flagsmithServerKey;
  if (isRealValue(saved.flagsmithMasterApiKey)) {
    env.FLAGSMITH_MASTER_API_KEY = saved.flagsmithMasterApiKey;
    try {
      const u = new URL(saved.flagsmithApiUrl);
      const scoped = u.port ? `FLAGSMITH_API_KEY_${u.hostname}_${u.port}` : `FLAGSMITH_API_KEY_${u.hostname}`;
      env[scoped] = saved.flagsmithMasterApiKey;
    } catch {}
  }
  if (saved.projectId) env.FLAGSMITH_PROJECT_ID = String(saved.projectId);
  if (saved.featureId) env.FLAGSMITH_FEATURE_ID = String(saved.featureId);
  if (saved.mvOptionId) env.FLAGSMITH_MV_OPTION_ID = String(saved.mvOptionId);
  if (isRealValue(saved.flagsmithHealthWebhookUrl)) {
    env.FLAGSMITH_HEALTH_WEBHOOK_URL = saved.flagsmithHealthWebhookUrl;
  }
  if (isRealValue(saved.githubToken)) env.GITHUB_TOKEN = saved.githubToken;
  if (isRealValue(saved.githubRepo)) env.GITHUB_REPO = saved.githubRepo;
  if (saved.mode) env.ROLLOUT_MODE = saved.mode;
  if (saved.ship) env.AUTOPILOT_SHIP = saved.ship;
}

// Module-scoped one-time setup code & draft (cleared once consumed)
let activeSetupCode: string | null = null;
let pendingDraft: PendingWizardDraft = {};

export function resetWizardRuntimeForTests(): void {
  activeSetupCode = null;
  pendingDraft = {};
}

export function initializeSetupCode(force = false): string | null {
  if (!force && isNightwatchConfigured()) {
    activeSetupCode = null;
    return null;
  }
  if (!activeSetupCode || force) {
    const hex = crypto.randomBytes(4).toString("hex").toUpperCase();
    activeSetupCode = `NW-${hex.slice(0, 4)}-${hex.slice(4, 8)}`;
  }
  return activeSetupCode;
}

export function getActiveSetupCode(): string | null {
  return activeSetupCode;
}

export function verifySetupCode(candidate: string | undefined): boolean {
  if (!activeSetupCode || !candidate) return false;
  const normalized = candidate.trim().toUpperCase();
  const a = Buffer.from(activeSetupCode, "utf8");
  const b = Buffer.from(normalized, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function consumeSetupCode(): void {
  activeSetupCode = null;
  pendingDraft = {};
}

function isLoopbackIp(addr: string | undefined): boolean {
  if (!addr) return false;
  const clean = addr.replace(/^::ffff:/, "").trim().toLowerCase();
  return clean === "127.0.0.1" || clean === "::1" || clean === "localhost";
}

function isDockerPrivateIp(addr: string | undefined): boolean {
  if (!addr) return false;
  const clean = addr.replace(/^::ffff:/, "").trim();
  return /^172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+$/.test(clean) || /^10\.\d+\.\d+\.\d+$/.test(clean) || /^192\.168\.\d+\.\d+$/.test(clean);
}

export function isLocalhostHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(hostHeader.trim());
}

/**
 * Enforce that setup endpoints are only reachable from localhost (directly or proxied from Dashboard).
 */
export function isLocalhostRequest(req: Pick<http.IncomingMessage, "headers" | "socket">): boolean {
  const remoteAddr = req.socket?.remoteAddress;
  const allowDockerProxy =
    process.env.NIGHTWATCH_ALLOW_DOCKER_PROXY === "true" &&
    req.headers["x-nightwatch-proxy"] === "dashboard";

  const ipOk = isLoopbackIp(remoteAddr) || (allowDockerProxy && isDockerPrivateIp(remoteAddr));
  if (!ipOk) return false;

  const xff = req.headers["x-forwarded-for"];
  if (xff) {
    const hops = String(xff)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (hops.some((h) => !isLoopbackIp(h))) return false;
  }

  const hostToCheck = allowDockerProxy
    ? (req.headers["x-nightwatch-client-host"] as string | undefined)
    : req.headers.host;

  return isLocalhostHostHeader(hostToCheck);
}

export function getWizardPublicStatus(): WizardPublicStatus {
  const saved = loadWizardConfig();
  const configured = isNightwatchConfigured();
  const rawDisplayUrl =
    saved?.flagsmithDisplayUrl ||
    process.env.FLAGSMITH_PUBLIC_URL ||
    (process.env.FLAGSMITH_API_URL?.includes("flagsmith:")
      ? "http://localhost:8000/api/v1/"
      : process.env.FLAGSMITH_API_URL || "http://localhost:8000/api/v1/");

  return {
    configured,
    setupCodeRequired: Boolean(activeSetupCode),
    flagsmithUrl: rawDisplayUrl,
    githubRepo:
      saved?.githubRepo ||
      (isRealValue(process.env.GITHUB_REPO) ? process.env.GITHUB_REPO! : ""),
    mode: (saved?.mode || (process.env.ROLLOUT_MODE === "autopilot" ? "autopilot" : "guarded")),
    ship: (saved?.ship || (process.env.AUTOPILOT_SHIP === "auto" ? "auto" : "ask")),
    flagName: saved?.flagName || process.env.FLAG_NAME || FEATURE_NAME,
    hasFlagsmithKey: Boolean(saved?.flagsmithClientKey || isRealValue(process.env.FLAGSMITH_CLIENT_KEY)),
    hasGithubToken: Boolean(saved?.githubToken || isRealValue(process.env.GITHUB_TOKEN)),
  };
}

function normalizeFlagsmithApiUrl(inputUrl: string): { internalUrl: string; displayUrl: string } {
  const trimmed = (inputUrl || "http://localhost:8000/api/v1/").trim();
  const parsed = new URL(trimmed.startsWith("http") ? trimmed : `http://${trimmed}`);
  let base = `${parsed.origin}/api/v1/`;
  const runningInDocker =
    process.env.NIGHTWATCH_ALLOW_DOCKER_PROXY === "true" ||
    (process.env.FLAGSMITH_API_URL || "").includes("flagsmith:");
  if (
    runningInDocker &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") &&
    parsed.port === "8000"
  ) {
    return { internalUrl: "http://flagsmith:8000/api/v1/", displayUrl: base };
  }
  return { internalUrl: base, displayUrl: base };
}

function writeSdkFile(apiUrl: string, serverKey: string, flagName: string): void {
  const dir = getDataDir();
  fs.mkdirSync(dir, { recursive: true });
  const sdkPath = getWizardSdkPath();
  fs.writeFileSync(
    sdkPath,
    JSON.stringify({ apiUrl, environmentKey: serverKey, flagName }, null, 2),
    { encoding: "utf8", mode: 0o644 }
  );
}

export async function testFlagsmithWizardStep(input: {
  flagsmithUrl: string;
  apiKey?: string;
  bootstrapLocal?: boolean;
  flagName?: string;
}): Promise<{
  ok: boolean;
  checks: DoctorCheckResult[];
  displayApiUrl: string;
  flagName: string;
  serverKey?: string;
  message: string;
}> {
  const { internalUrl, displayUrl } = normalizeFlagsmithApiUrl(input.flagsmithUrl);
  const flagName = (input.flagName || FEATURE_NAME).trim() || FEATURE_NAME;
  let masterKey = (input.apiKey || "").trim();

  if (input.bootstrapLocal && !masterKey) {
    const email = process.env.FLAGSMITH_ADMIN_EMAIL || "admin@nightwatch.local";
    const password = process.env.FLAGSMITH_ADMIN_PASSWORD || "NightwatchSecure2026!";
    const boot = await bootstrapMasterApiKey({
      apiUrl: internalUrl,
      email,
      password,
      orgName: "Parachute",
      existingMasterKey: process.env.FLAGSMITH_MASTER_API_KEY,
    });
    masterKey = boot.masterApiKey;
  }

  let provisioned: {
    projectId: number;
    envKey: string;
    serverKey: string;
    featureId: number;
    mvOptionId: number;
    healthWebhookUrl?: string;
  } | null = null;
  let provisionErr: string | null = null;

  if (masterKey) {
    try {
      const cliOpts = { apiUrl: internalUrl, masterApiKey: masterKey };
      const orgs = flagsmithCliApi<{ results: Array<{ id: number }> }>("/api/v1/organisations/", cliOpts);
      const orgId = orgs?.results?.[0]?.id || 1;
      const projectId = await getOrCreateProject("Parachute Demo", orgId, cliOpts);
      const healthProvider = await getOrCreateFeatureHealthProvider(projectId, cliOpts);
      const { apiKey: envKey } = await getOrCreateEnvironment("Production", projectId, cliOpts);
      await enableIdentityOverridesInLocalEval(envKey, cliOpts);
      const serverKey = await getOrCreateServerKey(envKey, "Parachute Server Key", cliOpts);
      await getOrCreateWarehouse(envKey, "Local Postgres", cliOpts);
      const cfg = loadNightwatchConfig({ flag: flagName });
      const { featureId, mvOptionId } = await provisionFlagsmithForRollout(
        {
          envApiKey: envKey,
          projectId,
          featureName: flagName,
          hypothesis: `New ${flagName} improves conversion without increasing errors`,
          cfg,
        },
        {
          ensureFeatureReady: (pid, fn) =>
            import("./flagsmith.js").then((m) => m.ensureFeatureReady(pid, fn, cliOpts)),
          getFeatureDescription: (pid, fid) => getFeatureDescription(pid, fid, cliOpts),
          getOrCreateMetric: (ek, spec) =>
            import("./flagsmith.js").then((m) => m.getOrCreateMetric(ek, spec, cliOpts)),
          getOrCreateExperiment: (ek, spec) =>
            import("./flagsmith.js").then((m) => m.getOrCreateExperiment(ek, spec, cliOpts)),
          setFeatureDescription: (pid, fid, desc) => setFeatureDescription(pid, fid, desc, cliOpts),
        }
      );
      provisioned = {
        projectId,
        envKey,
        serverKey,
        featureId,
        mvOptionId,
        healthWebhookUrl: healthProvider.webhookUrl,
      };
    } catch (err: any) {
      provisionErr = err?.message || "Failed to authenticate with Flagsmith API key.";
    }
  }

  const summary = await runDoctorChecks({
    env: {
      ...process.env,
      FLAGSMITH_API_URL: internalUrl,
      FLAGSMITH_CLIENT_KEY: provisioned?.envKey || "",
      FLAGSMITH_MASTER_API_KEY: masterKey,
      ...(provisioned?.projectId ? { FLAGSMITH_PROJECT_ID: String(provisioned.projectId) } : {}),
      ...(provisioned?.healthWebhookUrl ? { FLAGSMITH_HEALTH_WEBHOOK_URL: provisioned.healthWebhookUrl } : {}),
    },
    checkCliAuthenticated: async () => {
      if (!masterKey) {
        throw new Error("API key is empty.");
      }
      if (provisionErr) {
        throw new Error(provisionErr);
      }
      flagsmithCliApi("/api/v1/organisations/", { apiUrl: internalUrl, masterApiKey: masterKey });
      return { path: "flagsmith CLI" };
    },
    checkExperimentationEnabled: async (url, key) => {
      const client = new FlagsmithApiClient({ apiUrl: url, token: masterKey });
      await client.listExperiments(key);
    },
    ...(provisioned?.healthWebhookUrl
      ? {
          ensureFeatureHealthProvider: async () => ({
            name: "Webhook",
            webhookUrl: provisioned!.healthWebhookUrl!,
          }),
        }
      : {}),
  });

  const relevantIds = new Set([
    "flagsmith_reachable",
    "cli_authenticated",
    "experimentation_enabled",
    "local_eval_identity_overrides",
    "feature_health_provider",
  ]);
  const checks = summary.checks.filter((c) => relevantIds.has(c.id));
  const ok = checks.every((c) => c.status === "pass");

  if (ok && provisioned) {
    pendingDraft = {
      ...pendingDraft,
      flagsmithApiUrl: internalUrl,
      flagsmithDisplayUrl: displayUrl,
      flagsmithMasterApiKey: masterKey,
      flagsmithClientKey: provisioned.envKey,
      flagsmithServerKey: provisioned.serverKey,
      projectId: provisioned.projectId,
      featureId: provisioned.featureId,
      mvOptionId: provisioned.mvOptionId,
      ...(provisioned.healthWebhookUrl ? { flagsmithHealthWebhookUrl: provisioned.healthWebhookUrl } : {}),
      flagName,
    };
    writeSdkFile(internalUrl, provisioned.serverKey, flagName);
  }

  return {
    ok,
    checks,
    displayApiUrl: displayUrl,
    flagName,
    serverKey: ok ? provisioned?.serverKey : undefined,
    message: ok
      ? "Connected to Flagsmith and ready for rollouts."
      : checks.find((c) => c.status === "fail")?.fix || "Could not connect to Flagsmith.",
  };
}

export async function testGithubWizardStep(input: {
  githubRepo: string;
  githubToken: string;
}): Promise<{
  ok: boolean;
  checks: DoctorCheckResult[];
  message: string;
}> {
  const repo = (input.githubRepo || "").trim();
  const token = (input.githubToken || "").trim();

  const summary = await runDoctorChecks({
    env: {
      ...process.env,
      GITHUB_REPO: repo,
      GITHUB_TOKEN: token,
    },
  });

  const relevantIds = new Set(["github_token", "github_repo_push", "github_token_not_owner"]);
  const checks = summary.checks.filter((c) => relevantIds.has(c.id));
  const ok = checks.filter((c) => c.id !== "github_token_not_owner").every((c) => c.status === "pass");

  if (ok) {
    pendingDraft = {
      ...pendingDraft,
      githubRepo: repo,
      githubToken: token,
    };
  }

  return {
    ok,
    checks,
    message: ok
      ? "GitHub repository & bot token verified."
      : checks.find((c) => c.status === "fail")?.fix || "Verify repository slug and GitHub token.",
  };
}

export async function checkRecentEventsWizardStep(): Promise<{
  received: boolean;
  count: number;
  check: DoctorCheckResult;
}> {
  const summary = await runDoctorChecks();
  const evCheck = summary.checks.find((c) => c.id === "recent_events")!;
  const m = evCheck.detail.match(/^(\d+)\s+events/i);
  const count = m ? parseInt(m[1], 10) : 0;
  return {
    received: evCheck.status === "pass" && count > 0,
    count,
    check: evCheck,
  };
}

export function saveWizardConfiguration(input: {
  mode: "guarded" | "autopilot";
  ship: "ask" | "auto";
  flagName?: string;
  githubRepo?: string;
  githubToken?: string;
  flagsmithUrl?: string;
  apiKey?: string;
  finalize?: boolean;
}): WizardPublicStatus {
  const prev = loadWizardConfig();
  const flagName = (input.flagName || pendingDraft.flagName || prev?.flagName || FEATURE_NAME).trim();
  const { internalUrl, displayUrl } = normalizeFlagsmithApiUrl(
    input.flagsmithUrl || pendingDraft.flagsmithDisplayUrl || prev?.flagsmithDisplayUrl || "http://localhost:8000/api/v1/"
  );

  const saved: WizardSavedConfig = {
    configured: true,
    flagsmithApiUrl: pendingDraft.flagsmithApiUrl || prev?.flagsmithApiUrl || internalUrl,
    flagsmithDisplayUrl: displayUrl,
    flagsmithMasterApiKey:
      (isRealValue(input.apiKey) ? input.apiKey.trim() : undefined) ||
      pendingDraft.flagsmithMasterApiKey ||
      prev?.flagsmithMasterApiKey ||
      "",
    flagsmithClientKey: pendingDraft.flagsmithClientKey || prev?.flagsmithClientKey || process.env.FLAGSMITH_CLIENT_KEY || "",
    flagsmithServerKey: pendingDraft.flagsmithServerKey || prev?.flagsmithServerKey || process.env.FLAGSMITH_SERVER_SIDE_KEY || "",
    projectId: pendingDraft.projectId || prev?.projectId || parseInt(process.env.FLAGSMITH_PROJECT_ID || "1", 10),
    featureId: pendingDraft.featureId || prev?.featureId || parseInt(process.env.FLAGSMITH_FEATURE_ID || "1", 10),
    mvOptionId: pendingDraft.mvOptionId || prev?.mvOptionId || parseInt(process.env.FLAGSMITH_MV_OPTION_ID || "1", 10),
    ...(pendingDraft.flagsmithHealthWebhookUrl || prev?.flagsmithHealthWebhookUrl || process.env.FLAGSMITH_HEALTH_WEBHOOK_URL
      ? {
          flagsmithHealthWebhookUrl:
            pendingDraft.flagsmithHealthWebhookUrl ||
            prev?.flagsmithHealthWebhookUrl ||
            process.env.FLAGSMITH_HEALTH_WEBHOOK_URL,
        }
      : {}),
    githubRepo:
      (isRealValue(input.githubRepo) ? input.githubRepo.trim() : undefined) ||
      pendingDraft.githubRepo ||
      prev?.githubRepo ||
      "",
    githubToken:
      (isRealValue(input.githubToken) ? input.githubToken.trim() : undefined) ||
      pendingDraft.githubToken ||
      prev?.githubToken ||
      "",
    mode: input.mode === "autopilot" ? "autopilot" : "guarded",
    ship: input.ship === "auto" ? "auto" : "ask",
    flagName,
    updatedAt: new Date().toISOString(),
  };

  const dir = getDataDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(getWizardConfigPath(), JSON.stringify(saved, null, 2), {
    encoding: "utf8",
    mode: 0o600,
  });

  if (isRealValue(saved.flagsmithServerKey)) {
    writeSdkFile(saved.flagsmithApiUrl, saved.flagsmithServerKey, saved.flagName);
  }

  applyWizardConfigToEnv();

  if (input.finalize !== false) {
    consumeSetupCode();
  }

  return getWizardPublicStatus();
}

export async function startFirstReleaseFromWizard(): Promise<{ releaseId: string; issueUrl?: string }> {
  applyWizardConfigToEnv();
  const cfg = loadNightwatchConfig({ flag: process.env.FLAG_NAME || loadWizardConfig()?.flagName || FEATURE_NAME });
  const envApiKey = process.env.FLAGSMITH_CLIENT_KEY || "";
  const projectId = parseInt(process.env.FLAGSMITH_PROJECT_ID || "1", 10);
  const rulesCfg = { ...getDefaultRulesConfig(), HOLD_MINUTES: cfg.holdMinutes };
  const hypText = `New ${cfg.flag} increases ${cfg.successEvent} cleanly`;

  const { featureId, mvOptionId, originalFlagDescription, experiment } = await provisionFlagsmithForRollout({
    envApiKey,
    projectId,
    featureName: cfg.flag,
    hypothesis: hypText,
    cfg,
  });

  const nowIso = new Date().toISOString();
  const state: RolloutState = {
    featureName: cfg.flag,
    featureId,
    mvOptionId,
    originalFlagDescription,
    experimentId: experiment.id,
    rolloutMode: cfg.mode,
    planApproved: cfg.mode === "autopilot" ? false : undefined,
    shipMode: cfg.ship,
    steps: cfg.steps,
    holdMinutes: cfg.holdMinutes,
    guardrailEvents: cfg.guardrailEvents,
    successEvent: cfg.successEvent,
    viewEvent: cfg.viewEvent,
    status: "waiting",
    currentStep: 0,
    rolloutPercentage: 0,
    startedAt: experiment.startedAt || nowIso,
    stepStartedAt: nowIso,
    consecutiveKillBreaches: 0,
    processedCommentIds: [],
    processedReactionIds: [],
    timeseries: [],
    timeline: [
      {
        timestamp: nowIso,
        actor: "setup-wizard",
        source: "cli",
        action: "start",
        details: `Created experiment #${experiment.id} at 0% rollout`,
      },
    ],
    updatedAt: nowIso,
  };

  const gh = createGithubClientFromEnv();
  if (gh) {
    const issue = await gh.createRolloutIssue(cfg.flag, hypText);
    state.issueNumber = issue.issueNumber;
    state.issueUrl = issue.issueUrl;
    const step1 = buildStepConfig(cfg.steps, 1);

    const statusBody = formatStatusComment({
      state,
      data: {
        control: { exposed: 0, errors: 0, checkouts: 0 },
        treatment: { exposed: 0, errors: 0, checkouts: 0 },
        checkoutViews: 0,
        windows: [],
      },
      brakeDecision: {
        type: "NONE",
        message: cfg.mode === "autopilot" ? "Awaiting autopilot plan approval" : "Awaiting Step 1 approval",
        consecutiveKillBreaches: 0,
      },
      usersProtected: 0,
      estimatedErrorsPrevented: 0,
      acceleratorSummary: "Waiting for human approval",
      errorHistoryControl: [0],
      errorHistoryTreatment: [0],
    });
    const statusRes = await gh.upsertStatusComment(issue.issueNumber, undefined, undefined, statusBody);
    state.statusCommentId = statusRes.commentId;
    state.lastStatusBody = statusBody;

    state.decisionCommentId =
      cfg.mode === "autopilot"
        ? await gh.postComment(
            issue.issueNumber,
            formatDecisionComment("approve_plan", {
              holdMinutes: rulesCfg.HOLD_MINUTES,
              shipMode: cfg.ship,
              minExposed: rulesCfg.MIN_IDENTITIES_PER_VARIANT,
              minErrors: rulesCfg.MIN_ERROR_IDENTITIES,
              minRatio: rulesCfg.KILL_MIN_RATIO,
              killConfidencePct: Math.round(rulesCfg.KILL_CONFIDENCE * 100),
            })
          )
        : await gh.postComment(
            issue.issueNumber,
            formatDecisionComment("approve_step", {
              stepNumber: 1,
              treatmentShare: step1.expectedTreatmentShare,
            })
          );
    state.pendingDecision = cfg.mode === "autopilot" ? "approve_plan" : "approve_step";
    state.lastGithubPollAt = nowIso;
  }

  await syncFlagsmithDescription(state, "healthy", setFeatureDescription).catch(() => {});
  archiveAndStartNewRollout(state);
  consumeSetupCode();

  return { releaseId: state.featureName, issueUrl: state.issueUrl };
}
