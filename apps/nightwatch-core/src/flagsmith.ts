import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import {
  buildFeatureHealthWebhookPayload,
  FeatureHealthStatus,
  resolveFeatureHealthWebhookUrl,
} from "./health.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_CLI_TIMEOUT_MS = 10_000;

export interface FlagsmithCliOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: any;
  apiUrl?: string;
  masterApiKey?: string;
  timeoutMs?: number;
}

/**
 * Resolves the path to the flagsmith CLI binary.
 */
export function getFlagsmithCliPath(): string {
  if (process.env.FLAGSMITH_CLI_PATH && fs.existsSync(process.env.FLAGSMITH_CLI_PATH)) {
    return process.env.FLAGSMITH_CLI_PATH;
  }
  const localBin = path.resolve(__dirname, "../bin/flagsmith.exe");
  if (fs.existsSync(localBin)) {
    return localBin;
  }
  const rootBin = path.resolve(process.cwd(), "apps/nightwatch-core/bin/flagsmith.exe");
  if (fs.existsSync(rootBin)) {
    return rootBin;
  }
  return "flagsmith";
}

/**
 * Execute a Flagsmith API command strictly through the official flagsmith CLI binary.
 * Uses --no-input and an explicit timeout so a stalled or failing CLI never blocks the watch loop.
 */
export function flagsmithCliApi<T = any>(
  apiPath: string,
  options: FlagsmithCliOptions = {}
): T {
  const cliPath = getFlagsmithCliPath();
  const rawApiUrl = options.apiUrl || process.env.FLAGSMITH_API_URL || "http://localhost:8000/api/v1/";

  const urlObj = new URL(rawApiUrl);
  const origin = urlObj.origin;
  const host = urlObj.hostname;
  const port = urlObj.port;

  const hostScopedKey = port ? `FLAGSMITH_API_KEY_${host}_${port}` : `FLAGSMITH_API_KEY_${host}`;
  const masterKey =
    options.masterApiKey ||
    process.env.FLAGSMITH_MASTER_API_KEY ||
    process.env[hostScopedKey] ||
    process.env.FLAGSMITH_API_KEY;

  if (!masterKey) {
    throw new Error(
      "Missing FLAGSMITH_MASTER_API_KEY in environment. Set it in .env or run 'pnpm setup'."
    );
  }

  const cleanPath = apiPath.startsWith("/") ? apiPath : `/${apiPath}`;
  const method = options.method || "GET";
  const envTimeout = parseInt(process.env.FLAGSMITH_CLI_TIMEOUT_MS || "", 10);
  const timeoutMs =
    options.timeoutMs ?? (Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : DEFAULT_CLI_TIMEOUT_MS);

  const args: string[] = [
    "api",
    cleanPath,
    "--api-url",
    origin,
    "-X",
    method,
    "--no-input",
    "--json",
  ];

  if (options.body !== undefined) {
    args.push("--input", "-");
  }

  const env = {
    ...process.env,
    FLAGSMITH_API_KEY: masterKey,
    [hostScopedKey]: masterKey,
  };

  const input = options.body !== undefined ? JSON.stringify(options.body) : undefined;

  const result = spawnSync(cliPath, args, {
    input,
    env,
    encoding: "utf8",
    timeout: timeoutMs,
    killSignal: "SIGKILL",
  });

  if (result.error) {
    const isTimeout = (result.error as NodeJS.ErrnoException).code === "ETIMEDOUT";
    const msg = isTimeout
      ? `Flagsmith CLI timed out after ${timeoutMs}ms (${method} ${cleanPath})`
      : `Flagsmith CLI execution error (${method} ${cleanPath}): ${result.error.message}`;
    console.error(`[FLAGSMITH CLI ERROR] ${msg}`);
    throw new Error(msg);
  }

  if (result.signal) {
    const msg = `Flagsmith CLI killed by signal ${result.signal} (${method} ${cleanPath})`;
    console.error(`[FLAGSMITH CLI ERROR] ${msg}`);
    throw new Error(msg);
  }

  if (result.status !== 0) {
    const details = (result.stderr || result.stdout || "").trim();
    const msg = `Flagsmith CLI command failed (exit code ${result.status}) on ${method} ${cleanPath}: ${details}`;
    console.error(`[FLAGSMITH CLI ERROR] ${msg}`);
    throw new Error(msg);
  }

  try {
    return JSON.parse(result.stdout) as T;
  } catch {
    return result.stdout as unknown as T;
  }
}

/**
 * One-time setup bootstrap for initial user/org/master-key when Flagsmith is completely fresh.
 * Flagsmith CLI v2 requires an Organisation Master API key for headless API calls and cannot
 * log in with email/password non-interactively; once the Master API key is obtained, all
 * remaining setup and runtime writes go through flagsmithCliApi.
 */
export async function bootstrapMasterApiKey(spec: {
  apiUrl: string;
  email: string;
  password: string;
  orgName: string;
  existingMasterKey?: string;
}): Promise<{ token: string; orgId: number; masterApiKey: string }> {
  const baseUrl = spec.apiUrl.endsWith("/") ? spec.apiUrl : `${spec.apiUrl}/`;

  const rawJson = async <T>(relPath: string, method: "GET" | "POST", body?: any, token?: string): Promise<T> => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = `Token ${token}`;
    const res = await fetch(`${baseUrl}${relPath.replace(/^\//, "")}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!res.ok) {
      throw new Error(`Flagsmith bootstrap error [${res.status}] ${relPath}: ${JSON.stringify(data)}`);
    }
    return data as T;
  };

  let token: string;
  try {
    const loginRes = await rawJson<{ key: string }>("auth/login/", "POST", {
      email: spec.email,
      password: spec.password,
    });
    token = loginRes.key;
  } catch {
    const regRes = await rawJson<{ key: string }>("auth/users/", "POST", {
      email: spec.email,
      password: spec.password,
      first_name: "Admin",
      last_name: "User",
    });
    token = regRes.key;
  }

  const orgs = await rawJson<{ results: Array<{ id: number; name: string }> }>("organisations/", "GET", undefined, token);
  let orgId = orgs.results?.find((o) => o.name === spec.orgName)?.id;
  if (!orgId) {
    const createdOrg = await rawJson<{ id: number }>("organisations/", "POST", { name: spec.orgName }, token);
    orgId = createdOrg.id;
  }

  let masterApiKey = spec.existingMasterKey || "";
  if (masterApiKey) {
    try {
      flagsmithCliApi("/api/v1/projects/", { apiUrl: spec.apiUrl, masterApiKey });
      return { token, orgId, masterApiKey };
    } catch {
      masterApiKey = "";
    }
  }

  const createdKey = await rawJson<{ id: number; key: string }>(
    `organisations/${orgId}/master-api-keys/`,
    "POST",
    { name: `Nightwatch Master Key ${Date.now()}` },
    token
  );
  masterApiKey = createdKey.key;

  return { token, orgId, masterApiKey };
}

export async function getOrCreateProject(
  name: string,
  orgId: number,
  cliOpts: FlagsmithCliOptions = {}
): Promise<number> {
  const projects = flagsmithCliApi<Array<{ id: number; name: string; organisation: number }>>(
    "/api/v1/projects/",
    cliOpts
  );
  const existing = Array.isArray(projects)
    ? projects.find((p) => p.name === name && p.organisation === orgId)
    : undefined;
  if (existing) return existing.id;

  const created = flagsmithCliApi<{ id: number }>("/api/v1/projects/", {
    ...cliOpts,
    method: "POST",
    body: { name, organisation: orgId },
  });
  return created.id;
}

export async function getOrCreateEnvironment(
  name: string,
  projectId: number,
  cliOpts: FlagsmithCliOptions = {}
): Promise<{ id: number; apiKey: string }> {
  const envs = flagsmithCliApi<{ results: Array<{ id: number; name: string; api_key: string; use_identity_overrides_in_local_eval?: boolean }> }>(
    `/api/v1/environments/?project=${projectId}`,
    cliOpts
  );
  const existing = envs?.results?.find((e) => e.name === name);
  if (existing) {
    if (!existing.use_identity_overrides_in_local_eval) {
      await enableIdentityOverridesInLocalEval(existing.api_key, cliOpts).catch(() => false);
    }
    return { id: existing.id, apiKey: existing.api_key };
  }

  const created = flagsmithCliApi<{ id: number; api_key: string }>("/api/v1/environments/", {
    ...cliOpts,
    method: "POST",
    body: { name, project: projectId, use_identity_overrides_in_local_eval: true },
  });
  await enableIdentityOverridesInLocalEval(created.api_key, cliOpts).catch(() => false);
  return { id: created.id, apiKey: created.api_key };
}

export interface EnvironmentSettingsInfo {
  id: number;
  name: string;
  api_key: string;
  use_identity_overrides_in_local_eval?: boolean;
}

/**
 * Read Flagsmith environment settings via the Flagsmith CLI.
 */
export async function getEnvironmentSettings(
  envApiKey: string,
  cliOpts: FlagsmithCliOptions = {}
): Promise<EnvironmentSettingsInfo> {
  return flagsmithCliApi<EnvironmentSettingsInfo>(
    `/api/v1/environments/${encodeURIComponent(envApiKey)}/`,
    cliOpts
  );
}

/**
 * Enable use_identity_overrides_in_local_eval on a Flagsmith environment via the CLI
 * so identity quarantines propagate inside the local-eval environment document.
 */
export async function enableIdentityOverridesInLocalEval(
  envApiKey: string,
  cliOpts: FlagsmithCliOptions = {}
): Promise<boolean> {
  const updated = flagsmithCliApi<{ use_identity_overrides_in_local_eval?: boolean }>(
    `/api/v1/environments/${encodeURIComponent(envApiKey)}/`,
    {
      ...cliOpts,
      method: "PATCH",
      body: { use_identity_overrides_in_local_eval: true },
    }
  );
  return Boolean(updated?.use_identity_overrides_in_local_eval ?? true);
}

/**
 * Patch an environment feature state's remote-config JSON value via the Flagsmith CLI.
 * Enforces Flagsmith's 20,000 character remote-config limit before sending.
 */
export async function patchEnvironmentFeatureConfig(
  envApiKey: string,
  featureId: number,
  configJson: string,
  cliOpts: FlagsmithCliOptions = {}
): Promise<{ featureStateId: number }> {
  if (configJson.length > 20_000) {
    throw new Error(
      `Parachute remote-config JSON exceeds Flagsmith 20,000 char limit (${configJson.length} chars).`
    );
  }
  const statesRaw = flagsmithCliApi(
    `/api/v1/environments/${encodeURIComponent(envApiKey)}/featurestates/?feature=${featureId}`,
    cliOpts
  );
  const states = unwrapResults<{ id: number; feature: number; enabled?: boolean }>(statesRaw);
  const existing = states.find((s) => s.feature === featureId) ?? states[0];
  if (!existing) {
    throw new Error(`No environment featurestate found for feature #${featureId}.`);
  }
  try {
    flagsmithCliApi(
      `/api/v1/environments/${encodeURIComponent(envApiKey)}/featurestates/${existing.id}/`,
      {
        ...cliOpts,
        method: "PATCH",
        body: {
          enabled: true,
          feature_state_value: configJson,
        },
      }
    );
  } catch (err) {
    // Environments with v2 feature versioning (Flagsmith Cloud default) reject direct feature-state edits:
    // publish the new value as a new environment feature version instead.
    if (!/v2 feature versioning/i.test(String((err as Error)?.message ?? err))) throw err;
    // The versions endpoint is keyed by the environment's numeric id, not its API key.
    const env = flagsmithCliApi<{ id: number }>(`/api/v1/environments/${encodeURIComponent(envApiKey)}/`, cliOpts);
    flagsmithCliApi(
      `/api/v1/environments/${env.id}/features/${featureId}/versions/`,
      {
        ...cliOpts,
        method: "POST",
        body: {
          publish_immediately: true,
          feature_states_to_update: [
            {
              feature_segment: null,
              enabled: true,
              feature_state_value: { type: "unicode", string_value: configJson },
            },
          ],
        },
      }
    );
  }
  return { featureStateId: existing.id };
}

/**
 * Write or update a per-identity remote-config JSON override (e.g. quarantine) via the Flagsmith CLI.
 */
export async function setIdentityFeatureConfig(
  envApiKey: string,
  identityId: number,
  spec: { featureId: number; configJson: string; mvOptionId?: number; enabled?: boolean },
  cliOpts: FlagsmithCliOptions = {}
): Promise<{ identityId: number; featureStateId: number }> {
  const existingRes = flagsmithCliApi(
    `/api/v1/environments/${encodeURIComponent(envApiKey)}/identities/${identityId}/featurestates/`,
    cliOpts
  );
  const existing = unwrapResults<{ id: number; feature: number }>(existingRes).find(
    (fsItem) => fsItem.feature === spec.featureId
  );

  const payload: Record<string, any> = {
    feature: spec.featureId,
    enabled: spec.enabled ?? true,
    feature_state_value: spec.configJson,
  };
  if (spec.mvOptionId) {
    payload.multivariate_feature_state_values = [
      { multivariate_feature_option: spec.mvOptionId, percentage_allocation: 0 },
    ];
  }

  if (existing) {
    try {
      const updated = flagsmithCliApi<{ id: number }>(
        `/api/v1/environments/${encodeURIComponent(envApiKey)}/identities/${identityId}/featurestates/${existing.id}/`,
        { ...cliOpts, method: "PUT", body: payload }
      );
      return { identityId, featureStateId: updated?.id ?? existing.id };
    } catch (err) {
      // Re-sending the multivariate values of an existing override is rejected; update the value alone.
      if (!/already exists/i.test(String((err as Error)?.message ?? err))) throw err;
      const { multivariate_feature_state_values: _mv, ...rest } = payload as Record<string, unknown>;
      flagsmithCliApi(
        `/api/v1/environments/${encodeURIComponent(envApiKey)}/identities/${identityId}/featurestates/${existing.id}/`,
        { ...cliOpts, method: "PATCH", body: rest }
      );
      return { identityId, featureStateId: existing.id };
    }
  }

  const created = flagsmithCliApi<{ id: number }>(
    `/api/v1/environments/${encodeURIComponent(envApiKey)}/identities/${identityId}/featurestates/`,
    { ...cliOpts, method: "POST", body: payload }
  );
  return { identityId, featureStateId: created.id };
}

/**
 * Create a segment override carrying a JSON config string (e.g. { mode: "off", quarantine: true }) via the CLI.
 */
export async function createSegmentConfigOverride(
  envApiKey: string,
  featureId: number,
  spec: {
    segmentId: number;
    configJson: string;
    mvOptionId?: number;
    priority?: number;
    envId?: number;
  },
  cliOpts: FlagsmithCliOptions = {}
): Promise<{ featureStateId: number; featureSegmentId: number }> {
  const body: Record<string, any> = {
    feature_segment: {
      segment: spec.segmentId,
      priority: spec.priority ?? 0,
    },
    enabled: true,
    feature_state_value: {
      type: "unicode",
      string_value: spec.configJson,
    },
  };
  if (spec.mvOptionId) {
    body.multivariate_feature_state_values = [
      { multivariate_feature_option: spec.mvOptionId, percentage_allocation: 0 },
    ];
  }
  // Re-running a stop for the same segment must not fail (Flagsmith rejects a second override for one segment).
  if (spec.envId !== undefined) {
    const existingFs = (await listFeatureSegments(spec.envId, featureId, cliOpts)).find((fs) => fs.segment === spec.segmentId);
    if (existingFs) return { featureStateId: 0, featureSegmentId: existingFs.id };
  }
  let created: { id: number; feature_segment?: { id: number; priority: number } };
  try {
    created = flagsmithCliApi<{
      id: number;
      feature_segment?: { id: number; priority: number };
    }>(
      `/api/v1/environments/${encodeURIComponent(envApiKey)}/features/${featureId}/create-segment-override/`,
      { ...cliOpts, method: "POST", body }
    );
  } catch (err) {
    // v2 feature versioning: create the segment override inside a new, immediately published feature version.
    if (!/v2 feature versioning/i.test(String((err as Error)?.message ?? err))) throw err;
    const envId =
      spec.envId ?? flagsmithCliApi<{ id: number }>(`/api/v1/environments/${encodeURIComponent(envApiKey)}/`, cliOpts).id;
    const already = (await listFeatureSegments(envId, featureId, cliOpts)).find((fs) => fs.segment === spec.segmentId);
    if (!already) {
      flagsmithCliApi(`/api/v1/environments/${envId}/features/${featureId}/versions/`, {
        ...cliOpts,
        method: "POST",
        body: { publish_immediately: true, feature_states_to_create: [{ ...body, feature_segment: { segment: spec.segmentId, priority: 0 } }] },
      });
    }
    const fsNow = (await listFeatureSegments(envId, featureId, cliOpts)).find((fs) => fs.segment === spec.segmentId);
    if (!fsNow) throw new Error("Flagsmith did not create the segment override in the new feature version.");
    return { featureStateId: 0, featureSegmentId: fsNow.id };
  }
  const featureSegmentId = created.feature_segment?.id;
  if (!featureSegmentId) {
    throw new Error("Flagsmith did not return feature_segment.id when creating segment config override.");
  }
  if ((spec.priority ?? 0) === 0 && spec.envId !== undefined) {
    await promoteFeatureSegmentToHighestPriority(spec.envId, featureId, featureSegmentId, cliOpts);
  }
  return { featureStateId: created.id, featureSegmentId };
}

export async function getOrCreateServerKey(
  envApiKey: string,
  name = "Nightwatch Server Key",
  cliOpts: FlagsmithCliOptions = {}
): Promise<string> {
  const keys = flagsmithCliApi<Array<{ id: number; name: string; key: string }>>(
    `/api/v1/environments/${envApiKey}/api-keys/`,
    cliOpts
  );
  const existing = Array.isArray(keys) ? keys.find((k) => k.name === name) : undefined;
  if (existing) return existing.key;

  const created = flagsmithCliApi<{ key: string }>(`/api/v1/environments/${envApiKey}/api-keys/`, {
    ...cliOpts,
    method: "POST",
    body: { name },
  });
  return created.key;
}

export async function getOrCreateWarehouse(
  envApiKey: string,
  name = "Local Postgres",
  cliOpts: FlagsmithCliOptions = {}
): Promise<number> {
  const whs = flagsmithCliApi<Array<{ id: number; name: string }>>(
    `/api/v1/environments/${envApiKey}/warehouse-connections/`,
    cliOpts
  );
  const existing = Array.isArray(whs) ? whs.find((w) => w.name === name) : undefined;
  if (existing) return existing.id;

  const created = flagsmithCliApi<{ id: number }>(
    `/api/v1/environments/${envApiKey}/warehouse-connections/`,
    {
      ...cliOpts,
      method: "POST",
      body: {
        warehouse_type: "postgres",
        name,
        config: { source: "flagsmith_database" },
      },
    }
  );
  return created.id;
}

export async function getOrCreateFeature(
  projectId: number,
  name: string,
  description = "",
  cliOpts: FlagsmithCliOptions = {}
): Promise<number> {
  const features = flagsmithCliApi<{ results: Array<{ id: number; name: string }> }>(
    `/api/v1/projects/${projectId}/features/`,
    cliOpts
  );
  const existing = features?.results?.find((f) => f.name === name);
  if (existing) return existing.id;

  const created = flagsmithCliApi<{ id: number }>(`/api/v1/projects/${projectId}/features/`, {
    ...cliOpts,
    method: "POST",
    body: {
      name,
      project: projectId,
      type: "MULTIVARIATE",
      default_enabled: true,
      initial_value: "control",
      description,
    },
  });
  return created.id;
}

export async function getOrCreateMultivariateOption(
  projectId: number,
  featureId: number,
  spec: { stringValue: string; key: string; allocation?: number },
  cliOpts: FlagsmithCliOptions = {}
): Promise<number> {
  const mvOptions = flagsmithCliApi<{
    results: Array<{ id: number; string_value: string; key: string | null }>;
  }>(`/api/v1/projects/${projectId}/features/${featureId}/mv-options/`, cliOpts);

  const existing = mvOptions?.results?.find((o) => o.string_value === spec.stringValue);
  if (existing) {
    if (existing.key !== spec.key) {
      flagsmithCliApi(`/api/v1/projects/${projectId}/features/${featureId}/mv-options/${existing.id}/`, {
        ...cliOpts,
        method: "PUT",
        body: {
          feature: featureId,
          type: "unicode",
          string_value: spec.stringValue,
          default_percentage_allocation: spec.allocation ?? 50.0,
          key: spec.key,
        },
      });
    }
    return existing.id;
  }

  const created = flagsmithCliApi<{ id: number }>(
    `/api/v1/projects/${projectId}/features/${featureId}/mv-options/`,
    {
      ...cliOpts,
      method: "POST",
      body: {
        feature: featureId,
        type: "unicode",
        string_value: spec.stringValue,
        default_percentage_allocation: spec.allocation ?? 50.0,
        key: spec.key,
      },
    }
  );
  return created.id;
}

/**
 * Resolve any feature's Flagsmith featureId and keyed treatment mvOptionId via Flagsmith CLI.
 */
export async function resolveFeatureAndTreatmentOption(
  projectId: number,
  featureName: string,
  cliOpts: FlagsmithCliOptions = {}
): Promise<{ featureId: number; mvOptionId: number }> {
  const features = flagsmithCliApi<{ results: Array<{ id: number; name: string }> }>(
    `/api/v1/projects/${projectId}/features/`,
    cliOpts
  );
  const feat = features?.results?.find((f) => f.name === featureName);
  if (!feat) {
    throw new Error(
      `Feature '${featureName}' not found in Flagsmith project #${projectId}. Create it via Flagsmith CLI first.`
    );
  }

  const mvOptions = flagsmithCliApi<{
    results: Array<{ id: number; string_value: string; key: string | null }>;
  }>(`/api/v1/projects/${projectId}/features/${feat.id}/mv-options/`, cliOpts);

  const keyed =
    mvOptions?.results?.find((o) => o.key === "treatment" || o.string_value === "treatment") ||
    mvOptions?.results?.find((o) => Boolean(o.key));
  if (!keyed || !keyed.key) {
    throw new Error(
      `Feature '${featureName}' (#${feat.id}) has no multivariate option with a 'key' (e.g. key='treatment'). Flagsmith SDK requires option keys to record exposures.`
    );
  }

  return { featureId: feat.id, mvOptionId: keyed.id };
}

/**
 * Resolve a feature and its keyed 'treatment' multivariate option, or create them automatically via Flagsmith CLI.
 */
export async function ensureFeatureReady(
  projectId: number,
  featureName: string,
  cliOpts: FlagsmithCliOptions = {}
): Promise<{ featureId: number; mvOptionId: number }> {
  try {
    return await resolveFeatureAndTreatmentOption(projectId, featureName, cliOpts);
  } catch {
    const featureId = await getOrCreateFeature(projectId, featureName, "", cliOpts);
    const mvOptionId = await getOrCreateMultivariateOption(
      projectId,
      featureId,
      { stringValue: "treatment", key: "treatment", allocation: 50.0 },
      cliOpts
    );
    return { featureId, mvOptionId };
  }
}

/**
 * Start an experiment through the Flagsmith CLI.
 */
export async function startExperiment(envApiKey: string, expId: number): Promise<any> {
  return flagsmithCliApi(`/api/v1/environments/${envApiKey}/experiments/${expId}/start/`, {
    method: "POST",
  });
}

/**
 * Pause an experiment through the Flagsmith CLI.
 */
export async function pauseExperiment(envApiKey: string, expId: number): Promise<any> {
  return flagsmithCliApi(`/api/v1/environments/${envApiKey}/experiments/${expId}/pause/`, {
    method: "POST",
  });
}

/**
 * Patch rollout percentage and variant weights through the Flagsmith CLI.
 */
export async function patchRollout(
  envApiKey: string,
  expId: number,
  mvOptionId: number,
  rolloutPercentage: number,
  treatmentWeight: number = 50.0
): Promise<any> {
  const body = {
    enabled: true,
    rollout_percentage: rolloutPercentage,
    feature_state_value: { type: "string", value: "control" },
    multivariate_feature_state_values: [
      {
        multivariate_feature_option: mvOptionId,
        percentage_allocation: treatmentWeight,
      },
    ],
  };

  return flagsmithCliApi(`/api/v1/environments/${envApiKey}/experiments/${expId}/rollout/`, {
    method: "PATCH",
    body,
  });
}

/**
 * Kill a rollout: sets treatment weight to 0% (control gets 100%) through Flagsmith CLI.
 * The experiment keeps running so past data is preserved.
 */
export async function killExperiment(
  envApiKey: string,
  expId: number,
  mvOptionId: number,
  rolloutPercentage: number = 100.0
): Promise<any> {
  return patchRollout(envApiKey, expId, mvOptionId, rolloutPercentage, 0.0);
}

/**
 * Complete an experiment through the Flagsmith CLI.
 */
export async function completeExperiment(
  envApiKey: string,
  expId: number,
  decision: "control" | "variant" | "disable",
  variantId?: number
): Promise<any> {
  const body: { rollout_decision: string; rollout_variant?: number } = {
    rollout_decision: decision,
  };
  if (decision === "variant" && variantId) {
    body.rollout_variant = variantId;
  }

  return flagsmithCliApi(`/api/v1/environments/${envApiKey}/experiments/${expId}/complete/`, {
    method: "POST",
    body,
  });
}

/**
 * Trigger Flagsmith official results refresh through the Flagsmith CLI (min interval 5m).
 */
export async function refreshExperimentResults(envApiKey: string, expId: number): Promise<any> {
  return flagsmithCliApi(`/api/v1/environments/${envApiKey}/experiments/${expId}/results/refresh/`, {
    method: "POST",
  });
}

/**
 * Get or create an experiment metric through the Flagsmith CLI.
 */
export async function getOrCreateMetric(
  envApiKey: string,
  spec: { name: string; aggregation: string; direction: string; event: string },
  cliOpts: FlagsmithCliOptions = {}
): Promise<number> {
  const metrics = flagsmithCliApi<{ results: Array<{ id: number; name: string }> }>(
    `/api/v1/environments/${envApiKey}/experiment-metrics/`,
    cliOpts
  );
  const existing = metrics?.results?.find((m) => m.name === spec.name);
  if (existing) return existing.id;

  const created = flagsmithCliApi<{ id: number }>(
    `/api/v1/environments/${envApiKey}/experiment-metrics/`,
    {
      ...cliOpts,
      method: "POST",
      body: {
        name: spec.name,
        aggregation: spec.aggregation,
        direction: spec.direction,
        definition: { version: 1, event: spec.event },
      },
    }
  );
  return created.id;
}

/**
 * Get or create an experiment through the Flagsmith CLI.
 */
export async function getOrCreateExperiment(
  envApiKey: string,
  spec: {
    featureId: number;
    name: string;
    hypothesis: string;
    errorMetricId: number;
    checkoutMetricId: number;
    mvOptionId: number;
    rolloutPercentage?: number;
  },
  cliOpts: FlagsmithCliOptions = {}
): Promise<{ id: number; status: string; startedAt: string | null }> {
  const experiments = flagsmithCliApi<{
    results: Array<{ id: number; name: string; status: string; started_at: string | null }>;
  }>(`/api/v1/environments/${envApiKey}/experiments/`, cliOpts);

  const existing = experiments?.results?.find((e) => e.name === spec.name);
  if (existing) {
    return { id: existing.id, status: existing.status, startedAt: existing.started_at };
  }

  const created = flagsmithCliApi<{ id: number; status: string; started_at: string | null }>(
    `/api/v1/environments/${envApiKey}/experiments/`,
    {
      ...cliOpts,
      method: "POST",
      body: {
        feature: spec.featureId,
        name: spec.name,
        hypothesis: spec.hypothesis,
        metrics: [
          { metric: spec.errorMetricId, expected_direction: "not_increase" },
          { metric: spec.checkoutMetricId, expected_direction: "increase" },
        ],
        experiment_rollout: {
          enabled: true,
          rollout_percentage: spec.rolloutPercentage ?? 10.0,
          feature_state_value: { type: "string", value: "control" },
          multivariate_feature_state_values: [
            { multivariate_feature_option: spec.mvOptionId, percentage_allocation: 50.0 },
          ],
        },
      },
    }
  );
  return { id: created.id, status: created.status, startedAt: created.started_at };
}

/**
 * Read a feature's current description via the Flagsmith CLI.
 */
export async function getFeatureDescription(
  projectId: number,
  featureId: number,
  cliOpts: FlagsmithCliOptions = {}
): Promise<string> {
  const feat = flagsmithCliApi<{ description?: string | null }>(
    `/api/v1/projects/${projectId}/features/${featureId}/`,
    cliOpts
  );
  return feat?.description ?? "";
}

/**
 * Update a feature's description via the Flagsmith CLI.
 */
export async function setFeatureDescription(
  projectId: number,
  featureId: number,
  description: string,
  cliOpts: FlagsmithCliOptions = {}
): Promise<void> {
  flagsmithCliApi(`/api/v1/projects/${projectId}/features/${featureId}/`, {
    ...cliOpts,
    method: "PATCH",
    body: { description },
  });
}

/**
 * Archive a Flagsmith feature flag cleanly via the Flagsmith CLI once cleanup PR is merged.
 */
export async function archiveFeature(
  projectId: number,
  featureId: number,
  cliOpts: FlagsmithCliOptions = {}
): Promise<void> {
  flagsmithCliApi(`/api/v1/projects/${projectId}/features/${featureId}/`, {
    ...cliOpts,
    method: "PATCH",
    body: { is_archived: true },
  });
}

export interface FlagsmithTargetingCleanup {
  segmentIds: number[];
  featureSegmentIds: number[];
  featureStateIds: number[];
  identityOverrides: Array<{ identityId: number; featureStateId: number }>;
}

function unwrapResults<T>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  if (res && typeof res === "object" && Array.isArray((res as any).results)) {
    return (res as any).results as T[];
  }
  return [];
}

/**
 * Look up the numeric environment ID from a Flagsmith client environment key via the CLI.
 */
export async function getEnvironmentIdByKey(
  envApiKey: string,
  cliOpts: FlagsmithCliOptions = {}
): Promise<number> {
  const env = flagsmithCliApi<{ id: number }>(
    `/api/v1/environments/${encodeURIComponent(envApiKey)}/`,
    cliOpts
  );
  if (!env || typeof env.id !== "number") {
    throw new Error(`Could not resolve Flagsmith environment ID for key '${envApiKey}'.`);
  }
  return env.id;
}

/**
 * List project segments via the Flagsmith CLI.
 */
export async function listProjectSegments(
  projectId: number,
  cliOpts: FlagsmithCliOptions = {}
): Promise<Array<{ id: number; name: string }>> {
  const res = flagsmithCliApi(`/api/v1/projects/${projectId}/segments/?page_size=200`, cliOpts);
  return unwrapResults<{ id: number; name: string }>(res);
}

/**
 * Get an existing project segment by name or create one from a trait rule via the Flagsmith CLI.
 */
export async function getOrCreateSegment(
  projectId: number,
  spec: { name: string; trait?: string; operator?: string; value?: string },
  cliOpts: FlagsmithCliOptions = {}
): Promise<{ segmentId: number; created: boolean }> {
  const segments = await listProjectSegments(projectId, cliOpts);
  const existing = segments.find((s) => s.name === spec.name);
  if (existing) {
    return { segmentId: existing.id, created: false };
  }
  if (!spec.trait || spec.value === undefined) {
    throw new Error(`Flagsmith segment '${spec.name}' does not exist and has no trait/value rule to create it.`);
  }

  const created = flagsmithCliApi<{ id: number }>(`/api/v1/projects/${projectId}/segments/`, {
    ...cliOpts,
    method: "POST",
    body: {
      name: spec.name,
      project: projectId,
      rules: [
        {
          type: "ALL",
          rules: [],
          conditions: [
            {
              property: spec.trait,
              operator: spec.operator || "EQUAL",
              value: String(spec.value),
            },
          ],
        },
      ],
    },
  });
  return { segmentId: created.id, created: true };
}

/**
 * Delete a Nightwatch-created project segment via the Flagsmith CLI.
 */
export async function deleteSegment(
  projectId: number,
  segmentId: number,
  cliOpts: FlagsmithCliOptions = {}
): Promise<void> {
  flagsmithCliApi(`/api/v1/projects/${projectId}/segments/${segmentId}/`, {
    ...cliOpts,
    method: "DELETE",
  });
}

/**
 * List feature-segment priority bindings for a feature in an environment via the Flagsmith CLI.
 */
export async function listFeatureSegments(
  envId: number,
  featureId: number,
  cliOpts: FlagsmithCliOptions = {}
): Promise<Array<{ id: number; segment: number; priority: number }>> {
  const res = flagsmithCliApi(
    `/api/v1/features/feature-segments/?environment=${envId}&feature=${featureId}`,
    cliOpts
  );
  return unwrapResults<{ id: number; segment: number; priority: number }>(res);
}

/**
 * Update segment override priorities for a feature via the Flagsmith CLI (0 = highest priority).
 */
export async function updateSegmentPriorities(
  priorities: Array<{ id: number; priority: number }>,
  cliOpts: FlagsmithCliOptions = {}
): Promise<void> {
  if (priorities.length === 0) return;
  flagsmithCliApi(`/api/v1/features/feature-segments/update-priorities/`, {
    ...cliOpts,
    method: "POST",
    body: priorities,
  });
}

/**
 * Promote one feature-segment override to priority 0 so it evaluates before experiment rollouts.
 */
export async function promoteFeatureSegmentToHighestPriority(
  envId: number,
  featureId: number,
  targetFeatureSegmentId: number,
  cliOpts: FlagsmithCliOptions = {}
): Promise<void> {
  const existing = await listFeatureSegments(envId, featureId, cliOpts);
  const sorted = [...existing].sort((a, b) => a.priority - b.priority);
  const orderedIds = [
    targetFeatureSegmentId,
    ...sorted.map((s) => s.id).filter((id) => id !== targetFeatureSegmentId),
  ];
  await updateSegmentPriorities(
    orderedIds.map((id, idx) => ({ id, priority: idx })),
    cliOpts
  );
}

/**
 * Create a segment override for a feature forcing treatment (100% MV) or control (0% MV) via the Flagsmith CLI.
 */
export async function createSegmentOverride(
  envApiKey: string,
  featureId: number,
  spec: {
    segmentId: number;
    mvOptionId: number;
    variant: "treatment" | "control";
    priority?: number;
    allocation?: number;
    envId?: number;
  },
  cliOpts: FlagsmithCliOptions = {}
): Promise<{ featureStateId: number; featureSegmentId: number }> {
  const pct = spec.variant === "treatment" ? (spec.allocation ?? 100) : 0;
  const created = flagsmithCliApi<{
    id: number;
    feature_segment?: { id: number; priority: number };
  }>(
    `/api/v1/environments/${encodeURIComponent(envApiKey)}/features/${featureId}/create-segment-override/`,
    {
      ...cliOpts,
      method: "POST",
      body: {
        feature_segment: {
          segment: spec.segmentId,
          priority: spec.priority ?? 0,
        },
        enabled: true,
        feature_state_value: {
          type: "unicode",
          string_value: spec.variant,
        },
        multivariate_feature_state_values: [
          {
            multivariate_feature_option: spec.mvOptionId,
            percentage_allocation: pct,
          },
        ],
      },
    }
  );
  const featureSegmentId = created.feature_segment?.id;
  if (!featureSegmentId) {
    throw new Error("Flagsmith did not return feature_segment.id when creating segment override.");
  }
  if (spec.priority === 0 && spec.envId !== undefined) {
    await promoteFeatureSegmentToHighestPriority(spec.envId, featureId, featureSegmentId, cliOpts);
  }
  return {
    featureStateId: created.id,
    featureSegmentId,
  };
}

/**
 * Delete a segment override cleanly via the Flagsmith CLI.
 */
export async function deleteSegmentOverride(
  ids: { featureStateId?: number; featureSegmentId?: number },
  cliOpts: FlagsmithCliOptions = {}
): Promise<void> {
  if (ids.featureStateId) {
    try {
      flagsmithCliApi(`/api/v1/features/featurestates/${ids.featureStateId}/`, {
        ...cliOpts,
        method: "DELETE",
      });
    } catch (err: any) {
      if (!String(err?.message || "").includes("404")) throw err;
    }
  }
  if (ids.featureSegmentId) {
    try {
      flagsmithCliApi(`/api/v1/features/feature-segments/${ids.featureSegmentId}/`, {
        ...cliOpts,
        method: "DELETE",
      });
    } catch (err: any) {
      if (!String(err?.message || "").includes("404")) throw err;
    }
  }
}

/**
 * Find or create a Flagsmith identity by identifier via the CLI.
 */
export async function getOrCreateIdentity(
  envApiKey: string,
  envId: number,
  identifier: string,
  cliOpts: FlagsmithCliOptions = {}
): Promise<number> {
  const search = flagsmithCliApi(
    `/api/v1/environments/${encodeURIComponent(envApiKey)}/identities/?q=${encodeURIComponent(identifier)}`,
    cliOpts
  );
  const match = unwrapResults<{ id: number; identifier: string }>(search).find(
    (item) => item.identifier === identifier
  );
  if (match) return match.id;

  const created = flagsmithCliApi<{ id: number }>(
    `/api/v1/environments/${encodeURIComponent(envApiKey)}/identities/`,
    {
      ...cliOpts,
      method: "POST",
      body: { identifier, environment: envId },
    }
  );
  return created.id;
}

/**
 * Pin or exclude a specific Flagsmith identity to treatment (100% MV) or control (0% MV) via the CLI.
 */
export async function setIdentityOverride(
  envApiKey: string,
  identityId: number,
  spec: {
    featureId: number;
    mvOptionId: number;
    variant: "treatment" | "control";
  },
  cliOpts: FlagsmithCliOptions = {}
): Promise<{ identityId: number; featureStateId: number }> {
  const pct = spec.variant === "treatment" ? 100 : 0;
  const existingRes = flagsmithCliApi(
    `/api/v1/environments/${encodeURIComponent(envApiKey)}/identities/${identityId}/featurestates/`,
    cliOpts
  );
  const existing = unwrapResults<{ id: number; feature: number }>(existingRes).find(
    (fsItem) => fsItem.feature === spec.featureId
  );

  const payload = {
    feature: spec.featureId,
    enabled: true,
    feature_state_value: spec.variant,
    multivariate_feature_state_values: [
      {
        multivariate_feature_option: spec.mvOptionId,
        percentage_allocation: pct,
      },
    ],
  };

  if (existing) {
    const updated = flagsmithCliApi<{ id: number }>(
      `/api/v1/environments/${encodeURIComponent(envApiKey)}/identities/${identityId}/featurestates/${existing.id}/`,
      { ...cliOpts, method: "PUT", body: payload }
    );
    return { identityId, featureStateId: updated?.id ?? existing.id };
  }

  const created = flagsmithCliApi<{ id: number }>(
    `/api/v1/environments/${encodeURIComponent(envApiKey)}/identities/${identityId}/featurestates/`,
    { ...cliOpts, method: "POST", body: payload }
  );
  return { identityId, featureStateId: created.id };
}

/**
 * Delete an identity override cleanly via the Flagsmith CLI.
 */
export async function deleteIdentityOverride(
  envApiKey: string,
  identityId: number,
  featureStateId: number,
  cliOpts: FlagsmithCliOptions = {}
): Promise<void> {
  try {
    flagsmithCliApi(
      `/api/v1/environments/${encodeURIComponent(envApiKey)}/identities/${identityId}/featurestates/${featureStateId}/`,
      { ...cliOpts, method: "DELETE" }
    );
  } catch (err: any) {
    if (!String(err?.message || "").includes("404")) throw err;
  }
}

/**
 * Remove every temporary segment override, identity override, and created segment tracked by Nightwatch.
 */
export async function cleanupNightwatchTargeting(
  params: {
    projectId: number;
    envApiKey: string;
    cleanup?: Partial<FlagsmithTargetingCleanup>;
  },
  cliOpts: FlagsmithCliOptions = {}
): Promise<{
  deletedIdentityOverrides: number;
  deletedOverrides: number;
  deletedSegments: number;
  errors: string[];
}> {
  const c = params.cleanup;
  if (!c) {
    return { deletedIdentityOverrides: 0, deletedOverrides: 0, deletedSegments: 0, errors: [] };
  }
  const errors: string[] = [];
  let deletedIdentityOverrides = 0;
  let deletedOverrides = 0;
  let deletedSegments = 0;

  for (const idOv of c.identityOverrides ?? []) {
    try {
      await deleteIdentityOverride(params.envApiKey, idOv.identityId, idOv.featureStateId, cliOpts);
      deletedIdentityOverrides++;
    } catch (err: any) {
      errors.push(`identityOverride ${idOv.identityId}/${idOv.featureStateId}: ${err?.message || err}`);
    }
  }

  const featureStates = c.featureStateIds ?? [];
  const featureSegments = c.featureSegmentIds ?? [];
  const maxOv = Math.max(featureStates.length, featureSegments.length);
  for (let i = 0; i < maxOv; i++) {
    try {
      await deleteSegmentOverride(
        { featureStateId: featureStates[i], featureSegmentId: featureSegments[i] },
        cliOpts
      );
      deletedOverrides++;
    } catch (err: any) {
      errors.push(`segmentOverride: ${err?.message || err}`);
    }
  }

  for (const segId of c.segmentIds ?? []) {
    try {
      await deleteSegment(params.projectId, segId, cliOpts);
      deletedSegments++;
    } catch (err: any) {
      if (!String(err?.message || "").includes("404")) {
        errors.push(`segment ${segId}: ${err?.message || err}`);
      }
    }
  }

  return { deletedIdentityOverrides, deletedOverrides, deletedSegments, errors };
}

export interface FeatureHealthProviderInfo {
  name: string;
  webhookUrl: string;
  project: number;
}

/**
 * Get or create the Flagsmith OSS "Webhook" Feature Health provider for a project via the Flagsmith CLI.
 */
export async function getOrCreateFeatureHealthProvider(
  projectId: number,
  cliOpts: FlagsmithCliOptions = {}
): Promise<FeatureHealthProviderInfo> {
  const basePath = `/api/v1/projects/${projectId}/feature-health/providers/`;
  const listRaw = flagsmithCliApi<unknown>(basePath, cliOpts);
  const existing = unwrapResults<{
    name?: string;
    webhook_url?: string;
    project?: number;
  }>(listRaw).find((p) => (p.name || "").toLowerCase() === "webhook" && Boolean(p.webhook_url));

  if (existing?.webhook_url) {
    return {
      name: existing.name || "Webhook",
      webhookUrl: existing.webhook_url,
      project: existing.project ?? projectId,
    };
  }

  const created = flagsmithCliApi<{
    name?: string;
    webhook_url?: string;
    project?: number;
  }>(basePath, {
    ...cliOpts,
    method: "POST",
    body: { name: "Webhook" },
  });

  if (!created?.webhook_url) {
    throw new Error(`Flagsmith Webhook feature-health provider created without webhook_url for project ${projectId}.`);
  }

  return {
    name: created.name || "Webhook",
    webhookUrl: created.webhook_url,
    project: created.project ?? projectId,
  };
}

/**
 * POST a feature health event ("healthy" | "unhealthy") to Flagsmith's Webhook provider URL.
 * Feature health webhooks authenticate via Django-signed URL token rather than admin credentials.
 */
export async function postFeatureHealthWebhook(params: {
  webhookUrl: string;
  featureName: string;
  status: FeatureHealthStatus;
  reasonText?: string;
  title?: string;
  issueUrl?: string;
  environment?: string;
  apiUrl?: string;
  timeoutMs?: number;
}): Promise<boolean> {
  const targetUrl = resolveFeatureHealthWebhookUrl(
    params.webhookUrl,
    params.apiUrl ?? process.env.FLAGSMITH_API_URL
  );
  if (!targetUrl) return false;

  const payload = buildFeatureHealthWebhookPayload({
    feature: params.featureName,
    environment: params.environment,
    status: params.status,
    reasonText: params.reasonText,
    title: params.title,
    issueUrl: params.issueUrl,
  });

  const res = await fetch(targetUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(params.timeoutMs ?? 5000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Feature health webhook POST returned HTTP ${res.status}: ${body.slice(0, 160)}`);
  }
  return true;
}

/**
 * Best-effort health webhook helper using FLAGSMITH_HEALTH_WEBHOOK_URL from env.
 * Never throws so webhook connectivity never blocks safety kills or rollout recovery.
 */
export async function reportFeatureHealthFromEnv(params: {
  featureName: string;
  status: FeatureHealthStatus;
  reasonText?: string;
  title?: string;
  issueUrl?: string;
  environment?: string;
}): Promise<boolean> {
  const webhookUrl = (process.env.FLAGSMITH_HEALTH_WEBHOOK_URL || "").trim();
  if (!webhookUrl) return false;
  try {
    return await postFeatureHealthWebhook({
      webhookUrl,
      featureName: params.featureName,
      status: params.status,
      reasonText: params.reasonText,
      title: params.title,
      issueUrl: params.issueUrl,
      environment: params.environment,
    });
  } catch (err: any) {
    console.warn(`[FLAGSMITH HEALTH] Non-blocking webhook error: ${err?.message || err}`);
    return false;
  }
}

/**
 * Attach string traits to a Flagsmith identity via the CLI.
 */
export async function setIdentityTraits(
  envApiKey: string,
  identityId: number,
  traits: Record<string, string>,
  cliOpts: FlagsmithCliOptions = {}
): Promise<void> {
  for (const [traitKey, traitVal] of Object.entries(traits)) {
    flagsmithCliApi(
      `/api/v1/environments/${encodeURIComponent(envApiKey)}/identities/${identityId}/traits/`,
      {
        ...cliOpts,
        method: "POST",
        body: {
          trait_key: traitKey,
          value_type: "unicode",
          string_value: String(traitVal),
        },
      }
    );
  }
}

/**
 * Delete a Flagsmith identity (and cascade-delete its feature overrides & traits) via the CLI.
 */
export async function deleteIdentity(
  envApiKey: string,
  identityId: number,
  cliOpts: FlagsmithCliOptions = {}
): Promise<void> {
  try {
    flagsmithCliApi(
      `/api/v1/environments/${encodeURIComponent(envApiKey)}/identities/${identityId}/`,
      { ...cliOpts, method: "DELETE" }
    );
  } catch (err: any) {
    if (!String(err?.message || "").includes("404")) throw err;
  }
}

/**
 * List any orphaned synthetic Flagsmith identities matching identifier prefix so crashes clean up reliably.
 */
export async function listSyntheticIdentities(
  envApiKey: string,
  prefix = "nw-synth-",
  cliOpts: FlagsmithCliOptions = {}
): Promise<Array<{ id: number; identifier: string }>> {
  const res = flagsmithCliApi(
    `/api/v1/environments/${encodeURIComponent(envApiKey)}/identities/?q=${encodeURIComponent(prefix)}&page_size=200`,
    cliOpts
  );
  return unwrapResults<{ id: number; identifier: string }>(res).filter((i) =>
    String(i.identifier || "").startsWith(prefix)
  );
}

/**
 * Build an optional HMAC-signed non-production test header for real apps supporting synthetic preflight routing.
 */
export function buildSignedPreflightHeader(params: {
  identifier: string;
  traits: Record<string, string>;
  secret: string;
  timestampMs?: number;
}): Record<string, string> {
  const ts = String(params.timestampMs ?? Date.now());
  const payloadObj = { identifier: params.identifier, traits: params.traits, ts };
  const encoded = Buffer.from(JSON.stringify(payloadObj), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", params.secret).update(encoded).digest("hex");
  return {
    "X-Nightwatch-Test": `${encoded}.${sig}`,
  };
}

/**
 * Execute one HTTP step of a synthetic preflight user flow against APP_BASE_URL.
 */
export async function executePreflightHttpStep(params: {
  baseUrl: string;
  method: string;
  path: string;
  body?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
}): Promise<{ status: number; bodyText: string; ok: boolean }> {
  const target = new URL(params.path, params.baseUrl.endsWith("/") ? params.baseUrl : `${params.baseUrl}/`).toString();
  const method = (params.method || "GET").toUpperCase();
  const headers: Record<string, string> = { ...(params.headers || {}) };
  if (params.body !== undefined && !Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(target, {
    method,
    headers,
    ...(params.body !== undefined && method !== "GET" && method !== "HEAD" ? { body: params.body } : {}),
    signal: AbortSignal.timeout(params.timeoutMs ?? 8000),
  });
  const bodyText = await res.text().catch(() => "");
  return {
    status: res.status,
    bodyText,
    ok: res.status >= 200 && res.status < 400,
  };
}

/**
 * Push code references (pc_<flag> call sites) to open-source Flagsmith via Flagsmith CLI.
 * Verified against Flagsmith OSS `projects/code_references/urls.py` (`POST /api/v1/projects/<id>/code-references/`).
 */
export async function pushFlagsmithCodeReferences(
  projectId: number,
  params: {
    repositoryUrl: string;
    revision: string;
    vcsProvider?: "GITHUB" | "GITLAB" | "BITBUCKET";
    codeReferences: Array<{
      feature_name: string;
      file_path: string;
      line_number: number;
    }>;
  },
  cliOpts: FlagsmithCliOptions = {}
): Promise<{ ok: boolean; count: number }> {
  if (params.codeReferences.length === 0) {
    return { ok: true, count: 0 };
  }
  await flagsmithCliApi(`/api/v1/projects/${projectId}/code-references/`, {
    ...cliOpts,
    method: "POST",
    body: {
      repository_url: params.repositoryUrl,
      vcs_provider: params.vcsProvider ?? "GITHUB",
      revision: params.revision,
      code_references: params.codeReferences,
    },
  });
  return { ok: true, count: params.codeReferences.length };
}
