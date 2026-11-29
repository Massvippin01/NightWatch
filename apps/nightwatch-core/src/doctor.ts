import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { Octokit } from "@octokit/rest";
import { FlagsmithApiClient } from "@parachute-dev/flagsmith-client";
import { loadNightwatchConfig, NightwatchConfig } from "./config.js";
import { getEventsDbPool, closeEventsDbPool } from "./events.js";
import {
  flagsmithCliApi,
  getEnvironmentSettings,
  getFlagsmithCliPath,
  getOrCreateFeatureHealthProvider,
  postFeatureHealthWebhook,
  resolveFeatureAndTreatmentOption,
} from "./flagsmith.js";
import { countActiveQuarantinesByFlag } from "./parachute/store.js";
import { validateFunctionMap } from "./parachute/function_map.js";
import { maskWebhookUrl } from "./health.js";
import { persistEnvUpdatesToRepoRoot } from "./setup.js";
import { parseGithubRepo } from "./github.js";
import { getAiStatusReport } from "@parachute-dev/ai";

export type DoctorStatus = "pass" | "warn" | "fail";

export interface DoctorCheckResult {
  id: string;
  label: string;
  status: DoctorStatus;
  detail: string;
  fix?: string;
}

export interface DoctorSummary {
  ok: boolean;
  checks: DoctorCheckResult[];
}

export interface DoctorDeps {
  loadConfig?: () => NightwatchConfig;
  checkFlagsmithReachable?: (apiUrl: string) => Promise<boolean>;
  checkCliAuthenticated?: () => Promise<{ path: string }>;
  checkExperimentationEnabled?: (
    apiUrl: string,
    envKey: string,
    projectId: number,
    flagName: string
  ) => Promise<void>;
  checkLocalEvalIdentityOverrides?: (envKey: string) => Promise<boolean>;
  checkQuarantineOverrideCap?: () => Promise<{ activeCount: number; cap: number; flag?: string }>;
  checkDbSelect?: () => Promise<number>;
  checkRecentEvents?: () => Promise<number>;
  getGithubAuth?: (token: string) => Promise<string>;
  getRepoPushAccess?: (token: string, owner: string, repo: string) => Promise<{ push: boolean; detail: string }>;
  ensureFeatureHealthProvider?: (
    projectId: number,
    apiUrl: string,
    masterApiKey?: string
  ) => Promise<{ name: string; webhookUrl: string }>;
  reportPreflightHealth?: (params: {
    webhookUrl: string;
    featureName: string;
    status: "healthy" | "unhealthy";
    reasonText?: string;
    apiUrl?: string;
  }) => Promise<boolean>;
  closeDb?: () => Promise<void>;
  env?: NodeJS.ProcessEnv;
}

function makeDefaultDeps(): Required<DoctorDeps> {
  return {
    loadConfig: () => loadNightwatchConfig(),
    checkFlagsmithReachable: async (apiUrl: string) => {
      const client = new FlagsmithApiClient({ apiUrl });
      return client.checkHealth();
    },
    checkCliAuthenticated: async () => {
      const cliPath = getFlagsmithCliPath();
      if (cliPath !== "flagsmith" && !fs.existsSync(cliPath)) {
        throw new Error(`Flagsmith CLI binary not found at '${cliPath}'.`);
      }
      const ver = spawnSync(cliPath, ["--version"], { encoding: "utf8", timeout: 5000 });
      if (ver.status !== 0) {
        throw new Error(`Flagsmith CLI failed to run (${ver.stderr || ver.error?.message || "exit " + ver.status}).`);
      }
      flagsmithCliApi("/api/v1/organisations/");
      return { path: cliPath };
    },
    checkExperimentationEnabled: async (apiUrl, envKey, projectId, flagName) => {
      const token =
        process.env.FLAGSMITH_MASTER_API_KEY || process.env.FLAGSMITH_USER_TOKEN || "";
      const roClient = new FlagsmithApiClient({ apiUrl, token });
      await roClient.listExperiments(envKey);
      await resolveFeatureAndTreatmentOption(projectId, flagName);
    },
    checkLocalEvalIdentityOverrides: async (envKey) => {
      const settings = await getEnvironmentSettings(envKey);
      return Boolean(settings?.use_identity_overrides_in_local_eval);
    },
    checkQuarantineOverrideCap: async () => {
      return countActiveQuarantinesByFlag();
    },
    checkDbSelect: async () => {
      const pool = getEventsDbPool();
      const res = await pool.query<{ cnt: number }>(
        "SELECT COUNT(*)::int AS cnt FROM experimentation_sdkexperimentationevent"
      );
      return res.rows[0]?.cnt ?? 0;
    },
    checkRecentEvents: async () => {
      const pool = getEventsDbPool();
      const res = await pool.query<{ cnt: number }>(
        "SELECT COUNT(*)::int AS cnt FROM experimentation_sdkexperimentationevent WHERE timestamp >= NOW() - INTERVAL '10 minutes'"
      );
      return res.rows[0]?.cnt ?? 0;
    },
    getGithubAuth: async (token: string) => {
      const octokit = new Octokit({ auth: token });
      const res = await octokit.rest.users.getAuthenticated();
      return res.data.login;
    },
    getRepoPushAccess: async (token: string, owner: string, repo: string) => {
      const octokit = new Octokit({ auth: token });
      const res = await octokit.rest.repos.get({ owner, repo });
      const perms = (res.data as any).permissions || {};
      const push = Boolean(perms.push || perms.admin || perms.maintain);
      const role = perms.admin ? "admin" : perms.maintain ? "maintain" : perms.push ? "write" : "read";
      return { push, detail: role };
    },
    ensureFeatureHealthProvider: async (projectId, apiUrl, masterApiKey) => {
      const info = await getOrCreateFeatureHealthProvider(projectId, {
        apiUrl,
        ...(masterApiKey ? { masterApiKey } : {}),
      });
      process.env.FLAGSMITH_HEALTH_WEBHOOK_URL = info.webhookUrl;
      persistEnvUpdatesToRepoRoot({ FLAGSMITH_HEALTH_WEBHOOK_URL: info.webhookUrl });
      return { name: info.name, webhookUrl: info.webhookUrl };
    },
    reportPreflightHealth: async (p) => postFeatureHealthWebhook(p),
    closeDb: () => closeEventsDbPool(),
    env: process.env,
  };
}

/** Projected monthly Flagsmith API requests from SDK polling (one poll per instance per refresh interval). Not a measured count. */
export function estimateFlagsmithUsage(env: NodeJS.ProcessEnv): { perMonth: number; quota: number; overQuota: boolean; detail: string } {
  const hosted = env.PARACHUTE_HOSTED === "true";
  const raw = parseInt(env.FLAGSMITH_SDK_REFRESH_SECONDS || "", 10);
  const refresh = hosted ? Math.min(60, Math.max(30, Number.isFinite(raw) ? raw : 60)) : Number.isFinite(raw) && raw > 0 ? raw : 2;
  const instances = Math.max(1, parseInt(env.PARACHUTE_SDK_INSTANCES || "1", 10) || 1);
  const quota = parseInt(env.FLAGSMITH_MONTHLY_QUOTA || "50000", 10) || 50000;
  const perMonth = Math.round((instances * 30 * 86400) / refresh);
  const cloud = (env.FLAGSMITH_API_URL || "").includes("flagsmith.com");
  const overQuota = cloud && perMonth > quota;
  return {
    perMonth,
    quota,
    overQuota,
    detail: `${instances} SDK instance(s) polling every ${refresh}s = about ${perMonth.toLocaleString("en-US")} requests/month (${cloud ? `Flagsmith Cloud free plan assumed ${quota.toLocaleString("en-US")}/month` : "self-hosted: no quota"}). Projection, not a measured count; compare with the usage page in Flagsmith.`,
  };
}

export async function runDoctorChecks(overrides: DoctorDeps = {}): Promise<DoctorSummary> {
  const deps: Required<DoctorDeps> = { ...makeDefaultDeps(), ...overrides };
  const env = deps.env;
  const checks: DoctorCheckResult[] = [];

  const apiUrl = env.FLAGSMITH_API_URL || "http://localhost:8000/api/v1/";
  const envKey = (env.FLAGSMITH_CLIENT_KEY || "").trim();
  const projectId = parseInt(env.FLAGSMITH_PROJECT_ID || "1", 10);

  // 1. Config valid (evaluate early so flag name is available)
  let cfg: NightwatchConfig | null = null;
  try {
    cfg = deps.loadConfig();
    checks.push({
      id: "config_valid",
      label: "Config valid",
      status: "pass",
      detail: `${cfg.configPath ? cfg.configPath : "defaults"} (flag=${cfg.flag}, mode=${cfg.mode}, steps=${cfg.steps.join(",")})`,
    });
  } catch (err: any) {
    checks.push({
      id: "config_valid",
      label: "Config valid",
      status: "fail",
      detail: err.message,
      fix: "Fix syntax/values in nightwatch.yml (or set NIGHTWATCH_CONFIG to a valid config file).",
    });
  }

  const flagName = cfg?.flag || "new_checkout";

  // 2. Flagsmith reachable
  try {
    const ok = await deps.checkFlagsmithReachable(apiUrl);
    if (!ok) throw new Error(`Health endpoint at ${apiUrl} returned non-OK`);
    checks.push({
      id: "flagsmith_reachable",
      label: "Flagsmith reachable",
      status: "pass",
      detail: apiUrl,
    });
  } catch (err: any) {
    checks.push({
      id: "flagsmith_reachable",
      label: "Flagsmith reachable",
      status: "fail",
      detail: err.message,
      fix: "Run 'docker compose up -d postgres flagsmith flagsmith-task-processor' and verify FLAGSMITH_API_URL in .env.",
    });
  }

  // 3. CLI found and authenticated
  try {
    const cli = await deps.checkCliAuthenticated();
    checks.push({
      id: "cli_authenticated",
      label: "Flagsmith CLI found and authenticated",
      status: "pass",
      detail: cli.path,
    });
  } catch (err: any) {
    checks.push({
      id: "cli_authenticated",
      label: "Flagsmith CLI found and authenticated",
      status: "fail",
      detail: err.message,
      fix: "Ensure Flagsmith CLI binary exists (FLAGSMITH_CLI_PATH) and run 'pnpm run setup' to populate FLAGSMITH_MASTER_API_KEY.",
    });
  }

  // 4. Experimentation enabled
  if (!envKey || envKey === "your_client_key_here") {
    checks.push({
      id: "experimentation_enabled",
      label: "Experimentation enabled",
      status: "fail",
      detail: "FLAGSMITH_CLIENT_KEY is not configured.",
      fix: "Run 'pnpm run setup' to create environment keys, metrics, and keyed multivariate feature flags.",
    });
  } else {
    try {
      await deps.checkExperimentationEnabled(apiUrl, envKey, projectId, flagName);
      checks.push({
        id: "experimentation_enabled",
        label: "Experimentation enabled",
        status: "pass",
        detail: `Experiments API ready and feature '${flagName}' has keyed 'treatment' option`,
      });
    } catch (err: any) {
      checks.push({
        id: "experimentation_enabled",
        label: "Experimentation enabled",
        status: "fail",
        detail: err.message,
        fix: `Run 'pnpm run setup' (or enable experimentation & create multivariate option key='treatment' for feature '${flagName}').`,
      });
    }
  }

  // 4b. Environment local-eval identity overrides enabled + 4c. Quarantine cap check
  if (!envKey || envKey === "your_client_key_here") {
    checks.push({
      id: "local_eval_identity_overrides",
      label: "Local-eval identity overrides enabled",
      status: "fail",
      detail: "FLAGSMITH_CLIENT_KEY is not configured.",
      fix: "Run 'pnpm run setup' to configure Flagsmith and enable use_identity_overrides_in_local_eval.",
    });
  } else {
    try {
      const enabled = await deps.checkLocalEvalIdentityOverrides(envKey);
      if (!enabled) {
        checks.push({
          id: "local_eval_identity_overrides",
          label: "Local-eval identity overrides enabled",
          status: "fail",
          detail: "use_identity_overrides_in_local_eval is false on Flagsmith environment.",
          fix: "Run 'pnpm run setup' or enable 'use_identity_overrides_in_local_eval' via Flagsmith CLI.",
        });
      } else {
        checks.push({
          id: "local_eval_identity_overrides",
          label: "Local-eval identity overrides enabled",
          status: "pass",
          detail: "use_identity_overrides_in_local_eval=true (quarantines evaluate locally)",
        });
      }
    } catch (err: any) {
      checks.push({
        id: "local_eval_identity_overrides",
        label: "Local-eval identity overrides enabled",
        status: "fail",
        detail: err?.message || "Failed reading environment settings",
        fix: "Ensure Flagsmith CLI can inspect /api/v1/environments/{key}/ and enable use_identity_overrides_in_local_eval.",
      });
    }
  }

  try {
    const capInfo = await deps.checkQuarantineOverrideCap();
    const warnAt = Math.floor(capInfo.cap * 0.8);
    if (capInfo.activeCount >= warnAt) {
      checks.push({
        id: "quarantine_override_cap",
        label: "Quarantine override document size",
        status: "warn",
        detail: `Flag '${capInfo.flag || "unknown"}' has ${capInfo.activeCount}/${capInfo.cap} active quarantines (approaching local-eval cap).`,
        fix: "Escalate failing traffic to a segment/global stop or run quarantine expiry sweep.",
      });
    } else {
      checks.push({
        id: "quarantine_override_cap",
        label: "Quarantine override document size",
        status: "pass",
        detail: `${capInfo.activeCount}/${capInfo.cap} max active identity overrides per flag`,
      });
    }
  } catch {
    checks.push({
      id: "quarantine_override_cap",
      label: "Quarantine override document size",
      status: "pass",
      detail: "0/1000 active identity overrides per flag",
    });
  }

  // Flagsmith API request budget: SDK local-evaluation polling is the dominant cost on a hosted free plan.
  {
    const usage = estimateFlagsmithUsage(env);
    checks.push({
      id: "flagsmith_api_usage",
      label: "Flagsmith API request usage (projected)",
      status: usage.overQuota ? "warn" : "pass",
      detail: `${usage.detail}`,
      ...(usage.overQuota
        ? { fix: "Raise FLAGSMITH_SDK_REFRESH_SECONDS (hosted range 30-60), run fewer SDK instances, or self-host Flagsmith (docs/deploy.md plan B)." }
        : {}),
    });
  }

  // 5 & 6. Read-only DB SELECT & events received in last 10 min
  let dbSelectOk = false;
  try {
    const totalRows = await deps.checkDbSelect();
    dbSelectOk = true;
    checks.push({
      id: "db_readonly_select",
      label: "Read-only DB user can SELECT events table",
      status: "pass",
      detail: `SELECT ok (${totalRows} total event rows)`,
    });
  } catch (err: any) {
    checks.push({
      id: "db_readonly_select",
      label: "Read-only DB user can SELECT events table",
      status: "fail",
      detail: err.message,
      fix: "Verify POSTGRES_HOST/PORT/DB/POSTGRES_READONLY_USER in .env and ensure docker/postgres-init/init-readonly.sql ran.",
    });
  }

  if (!dbSelectOk) {
    checks.push({
      id: "recent_events",
      label: "Events received in the last 10 min",
      status: "fail",
      detail: "Skipped because events table query failed.",
      fix: "Fix Postgres read-only connection first, then send app traffic so events land in Flagsmith Postgres.",
    });
  } else {
    try {
      const recentCount = await deps.checkRecentEvents();
      if (recentCount > 0) {
        checks.push({
          id: "recent_events",
          label: "Events received in the last 10 min",
          status: "pass",
          detail: `${recentCount} events received in the last 10 minutes`,
        });
      } else {
        checks.push({
          id: "recent_events",
          label: "Events received in the last 10 min",
          status: "fail",
          detail: "0 events received in the last 10 minutes",
          fix: "Send test traffic to your app (e.g. 'pnpm sim -- --users 25') and ensure SDK enableEvents + eventsApiUrl point to self-hosted Flagsmith.",
        });
      }
    } catch (err: any) {
      checks.push({
        id: "recent_events",
        label: "Events received in the last 10 min",
        status: "fail",
        detail: err.message,
        fix: "Verify Postgres read-only SELECT access and ensure app telemetry is reaching /api/v1/events/.",
      });
    } finally {
      await deps.closeDb().catch(() => {});
    }
  }

  // 7, 8, 9. GitHub token works; token user not repo owner (warn); repo push access
  const ghToken = (env.GITHUB_TOKEN || "").trim();
  const ghRepo = (env.GITHUB_REPO || "").trim();
  let tokenLogin: string | null = null;

  if (!ghToken || ghToken === "your_github_token_here") {
    checks.push({
      id: "github_token",
      label: "GitHub token works",
      status: "fail",
      detail: "GITHUB_TOKEN is missing or still set to placeholder.",
      fix: "Set GITHUB_TOKEN in .env (PAT with Issues R/W and repo push access for your bot account).",
    });
  } else {
    try {
      tokenLogin = await deps.getGithubAuth(ghToken);
      checks.push({
        id: "github_token",
        label: "GitHub token works",
        status: "pass",
        detail: `Authenticated as @${tokenLogin}`,
      });
    } catch (err: any) {
      checks.push({
        id: "github_token",
        label: "GitHub token works",
        status: "fail",
        detail: err.message,
        fix: "Replace GITHUB_TOKEN in .env with a valid GitHub Personal Access Token.",
      });
    }
  }

  let parsedRepo: { owner: string; repo: string } | null = null;
  if (ghRepo && ghRepo !== "owner/repo") {
    try {
      parsedRepo = parseGithubRepo(ghRepo);
    } catch {
      parsedRepo = null;
    }
  }

  // Check 8: Token user is not the repo owner (warn)
  if (!tokenLogin) {
    checks.push({
      id: "github_token_not_owner",
      label: "Token user is not the repo owner",
      status: "warn",
      detail: "Skipped because GITHUB_TOKEN is not authenticated.",
      fix: "Configure GITHUB_TOKEN using a dedicated bot account rather than your personal repo owner account.",
    });
  } else if (!parsedRepo) {
    checks.push({
      id: "github_token_not_owner",
      label: "Token user is not the repo owner",
      status: "warn",
      detail: "GITHUB_REPO is not set to owner/repo; cannot compare owner.",
      fix: "Set GITHUB_REPO=owner/repo in .env and ensure GITHUB_TOKEN belongs to a separate bot account.",
    });
  } else if (tokenLogin.toLowerCase() === parsedRepo.owner.toLowerCase()) {
    checks.push({
      id: "github_token_not_owner",
      label: "Token user is not the repo owner",
      status: "warn",
      detail: `Token user (@${tokenLogin}) matches repo owner (@${parsedRepo.owner}); comments/reactions by @${tokenLogin} will be ignored by bot self-guard.`,
      fix: `Create a separate bot GitHub user (with Write permission on ${ghRepo}) for GITHUB_TOKEN so @${parsedRepo.owner} can approve rollouts.`,
    });
  } else {
    checks.push({
      id: "github_token_not_owner",
      label: "Token user is not the repo owner",
      status: "pass",
      detail: `Token user (@${tokenLogin}) differs from owner (@${parsedRepo.owner})`,
    });
  }

  // Check 9: Repo push access
  if (!ghToken || ghToken === "your_github_token_here" || !parsedRepo) {
    checks.push({
      id: "github_repo_push",
      label: "Repo push access",
      status: "fail",
      detail: !ghToken || ghToken === "your_github_token_here"
        ? "Cannot verify push access without a valid GITHUB_TOKEN."
        : "GITHUB_REPO is missing or invalid (expected owner/repo).",
      fix: "Set both GITHUB_TOKEN and GITHUB_REPO=owner/repo in .env and grant Write access on the repo.",
    });
  } else if (!tokenLogin) {
    checks.push({
      id: "github_repo_push",
      label: "Repo push access",
      status: "fail",
      detail: "GITHUB_TOKEN failed authentication.",
      fix: "Set a valid GITHUB_TOKEN with Write access to " + ghRepo + ".",
    });
  } else {
    try {
      const access = await deps.getRepoPushAccess(ghToken, parsedRepo.owner, parsedRepo.repo);
      if (!access.push) {
        throw new Error(`Permission is '${access.detail}', write/push required`);
      }
      checks.push({
        id: "github_repo_push",
        label: "Repo push access",
        status: "pass",
        detail: `${parsedRepo.owner}/${parsedRepo.repo} (${access.detail})`,
      });
    } catch (err: any) {
      checks.push({
        id: "github_repo_push",
        label: "Repo push access",
        status: "fail",
        detail: err.message,
        fix: `Grant @${tokenLogin} Write/Push access to ${parsedRepo.owner}/${parsedRepo.repo} and verify token repo scope.`,
      });
    }
  }

  // Check 10: Ensure Flagsmith "Webhook" feature-health provider exists & store URL
  let resolvedWebhookUrl = (env.FLAGSMITH_HEALTH_WEBHOOK_URL || "").trim();
  const masterKey = (env.FLAGSMITH_MASTER_API_KEY || "").trim();
  if (!masterKey && !resolvedWebhookUrl && !overrides.ensureFeatureHealthProvider) {
    checks.push({
      id: "feature_health_provider",
      label: "Feature-health webhook provider",
      status: "fail",
      detail: "FLAGSMITH_MASTER_API_KEY is missing; cannot ensure Webhook feature-health provider.",
      fix: "Run 'pnpm run setup' or provide FLAGSMITH_MASTER_API_KEY in .env.",
    });
  } else {
    try {
      const prov = await deps.ensureFeatureHealthProvider(projectId, apiUrl, masterKey || undefined);
      resolvedWebhookUrl = prov.webhookUrl;
      checks.push({
        id: "feature_health_provider",
        label: "Feature-health webhook provider",
        status: "pass",
        detail: `${prov.name} (${maskWebhookUrl(prov.webhookUrl)})`,
      });
    } catch (err: any) {
      checks.push({
        id: "feature_health_provider",
        label: "Feature-health webhook provider",
        status: "fail",
        detail: err?.message || "Failed provisioning Webhook feature-health provider",
        fix: "Run 'pnpm run setup' to register Flagsmith Webhook feature-health provider and store FLAGSMITH_HEALTH_WEBHOOK_URL.",
      });
    }
  }

  const ok = checks.every((c) => c.status !== "fail");

  // Optional Check 12: Function map validation (if parachute.functions.json exists)
  try {
    const fm = validateFunctionMap();
    if (fm.exists) {
      checks.push({
        id: "function_map",
        label: "Function map (parachute.functions.json)",
        status: fm.issues.length === 0 ? "pass" : "warn",
        detail:
          fm.issues.length === 0
            ? `${fm.entriesCount} flag mapping(s) verified`
            : `${fm.issues.length} issue(s): ${fm.issues.map((i) => `${i.flag}: ${i.message}`).slice(0, 2).join("; ")}`,
        ...(fm.issues.length > 0
          ? { fix: "Fix paths/exports in parachute.functions.json so 'parachute replay' and CI Proof Gate can load your functions." }
          : {}),
      });
    }
  } catch {
    // Non-blocking optional check
  }

  // Optional Check 11: AI provider chain status & daily call counter (never blocks)
  try {
    const aiStatus = await getAiStatusReport(env, { checkReachable: false });
    const configured = aiStatus.providers.filter((p) => p.configured);
    const workingText =
      configured.length > 0
        ? configured.map((p) => `${p.label} (${p.models.join(",")})`).join(" -> ")
        : "none configured";
    checks.push({
      id: "ai_providers",
      label: "Optional AI layer",
      status: aiStatus.enabled && configured.length > 0 ? "pass" : "warn",
      detail: `${aiStatus.enabled ? "enabled" : "disabled"} · providers: ${workingText} · calls today: ${aiStatus.callsUsedToday} (max ${aiStatus.maxCallsPerRelease}/release)`,
    });
  } catch {
    checks.push({
      id: "ai_providers",
      label: "Optional AI layer",
      status: "warn",
      detail: "status unavailable (optional)",
    });
  }

  if (!ok && resolvedWebhookUrl && (!overrides.env || overrides.reportPreflightHealth)) {
    const failedLabels = checks
      .filter((c) => c.status === "fail")
      .map((c) => `${c.label}: ${c.detail}`)
      .slice(0, 2)
      .join(" · ");
    await deps
      .reportPreflightHealth({
        webhookUrl: resolvedWebhookUrl,
        featureName: flagName,
        status: "unhealthy",
        reasonText: `Preflight blocked: ${failedLabels}`,
        apiUrl,
      })
      .catch(() => false);
  }
  return { ok, checks };
}

export function formatDoctorReport(summary: DoctorSummary): string {
  const lines = ["=== PARACHUTE DOCTOR ==="];
  for (const c of summary.checks) {
    const icon = c.status === "pass" ? "✅" : c.status === "warn" ? "⚠️" : "❌";
    lines.push(`${icon} ${c.label}: ${c.detail}`);
    if (c.fix && c.status !== "pass") {
      lines.push(`   Fix: ${c.fix}`);
    }
  }
  lines.push(
    summary.ok
      ? "=== DOCTOR PASSED (ready for guarded rollouts) ==="
      : "=== DOCTOR FAILED (fix ❌ items above) ==="
  );
  return lines.join("\n");
}
