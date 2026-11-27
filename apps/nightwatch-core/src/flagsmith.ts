import { spawnSync } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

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
  const envs = flagsmithCliApi<{ results: Array<{ id: number; name: string; api_key: string }> }>(
    `/api/v1/environments/?project=${projectId}`,
    cliOpts
  );
  const existing = envs?.results?.find((e) => e.name === name);
  if (existing) return { id: existing.id, apiKey: existing.api_key };

  const created = flagsmithCliApi<{ id: number; api_key: string }>("/api/v1/environments/", {
    ...cliOpts,
    method: "POST",
    body: { name, project: projectId },
  });
  return { id: created.id, apiKey: created.api_key };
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
