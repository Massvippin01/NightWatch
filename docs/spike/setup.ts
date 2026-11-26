/**
 * Clean setup script for Flagsmith using ONLY the REST API.
 * NO Django shell, NO direct database writes, NO scripts inside container.
 * Idempotent: can be run repeatedly without creating duplicates.
 */

const API_BASE = process.env.FLAGSMITH_API_URL || "http://localhost:8000/api/v1/";
const ADMIN_EMAIL = process.env.FLAGSMITH_ADMIN_EMAIL || "admin@nightwatch.local";
const ADMIN_PASSWORD = process.env.FLAGSMITH_ADMIN_PASSWORD || "NightwatchSecure2026!";

interface ApiError {
  status: number;
  data: any;
}

async function apiRequest<T = any>(
  path: string,
  options: {
    method?: string;
    token?: string;
    body?: any;
  } = {}
): Promise<T> {
  const url = path.startsWith("http") ? path : `${API_BASE}${path.replace(/^\//, "")}`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (options.token) {
    headers["Authorization"] = `Token ${options.token}`;
  }

  const res = await fetch(url, {
    method: options.method || "GET",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  if (!res.ok) {
    const err: ApiError = { status: res.status, data };
    throw err;
  }

  return data as T;
}

async function getOrCreateUserToken(): Promise<string> {
  console.log(`[1/8] Authenticating user (${ADMIN_EMAIL})...`);
  try {
    const loginRes = await apiRequest<{ key: string }>("auth/login/", {
      method: "POST",
      body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    console.log("  -> User logged in successfully.");
    return loginRes.key;
  } catch (err: any) {
    console.log("  -> User does not exist or login failed, registering new admin user...");
    const regRes = await apiRequest<{ key: string }>("auth/users/", {
      method: "POST",
      body: {
        email: ADMIN_EMAIL,
        password: ADMIN_PASSWORD,
        first_name: "Nightwatch",
        last_name: "Admin",
      },
    });
    console.log("  -> Admin user registered successfully.");
    return regRes.key;
  }
}

async function getOrCreateOrganisation(token: string): Promise<number> {
  console.log("[2/8] Ensuring Organisation 'Nightwatch'...");
  const orgs = await apiRequest<{ results: Array<{ id: number; name: string }> }>("organisations/", { token });
  const existing = orgs.results?.find((o) => o.name === "Nightwatch");
  if (existing) {
    console.log(`  -> Found existing organisation (id: ${existing.id}).`);
    return existing.id;
  }
  const created = await apiRequest<{ id: number }>("organisations/", {
    method: "POST",
    token,
    body: { name: "Nightwatch" },
  });
  console.log(`  -> Created organisation (id: ${created.id}).`);
  return created.id;
}

async function getOrCreateProject(token: string, orgId: number): Promise<number> {
  console.log("[3/8] Ensuring Project 'Nightwatch Demo'...");
  const projects = await apiRequest<Array<{ id: number; name: string; organisation: number }>>("projects/", { token });
  const existing = Array.isArray(projects)
    ? projects.find((p) => p.name === "Nightwatch Demo" && p.organisation === orgId)
    : undefined;
  if (existing) {
    console.log(`  -> Found existing project (id: ${existing.id}).`);
    return existing.id;
  }
  const created = await apiRequest<{ id: number }>("projects/", {
    method: "POST",
    token,
    body: { name: "Nightwatch Demo", organisation: orgId },
  });
  console.log(`  -> Created project (id: ${created.id}).`);
  return created.id;
}

async function getOrCreateEnvironment(token: string, projectId: number): Promise<{ id: number; apiKey: string }> {
  console.log("[4/8] Ensuring Environment 'Production'...");
  const envs = await apiRequest<{ results: Array<{ id: number; name: string; api_key: string }> }>(
    `environments/?project=${projectId}`,
    { token }
  );
  const existing = envs.results?.find((e) => e.name === "Production");
  if (existing) {
    console.log(`  -> Found existing environment (id: ${existing.id}, apiKey: ${existing.api_key}).`);
    return { id: existing.id, apiKey: existing.api_key };
  }
  const created = await apiRequest<{ id: number; api_key: string }>("environments/", {
    method: "POST",
    token,
    body: { name: "Production", project: projectId },
  });
  console.log(`  -> Created environment (id: ${created.id}, apiKey: ${created.api_key}).`);
  return { id: created.id, apiKey: created.api_key };
}

async function getOrCreateServerKey(token: string, envApiKey: string): Promise<string> {
  console.log("[5/8] Ensuring Server-Side Environment Key...");
  const keys = await apiRequest<Array<{ id: number; name: string; key: string }>>(
    `environments/${envApiKey}/api-keys/`,
    { token }
  );
  const existing = Array.isArray(keys) ? keys.find((k) => k.name === "Nightwatch Server Key") : undefined;
  if (existing) {
    console.log(`  -> Found existing server key: ${existing.key}`);
    return existing.key;
  }
  const created = await apiRequest<{ key: string }>(`environments/${envApiKey}/api-keys/`, {
    method: "POST",
    token,
    body: { name: "Nightwatch Server Key" },
  });
  console.log(`  -> Created server key: ${created.key}`);
  return created.key;
}

async function getOrCreateWarehouse(token: string, envApiKey: string): Promise<number> {
  console.log("[6/8] Ensuring Warehouse Connection ('flagsmith_database')...");
  const whs = await apiRequest<Array<{ id: number; name: string }>>(
    `environments/${envApiKey}/warehouse-connections/`,
    { token }
  );
  const existing = Array.isArray(whs) ? whs.find((w) => w.name === "Local Postgres") : undefined;
  if (existing) {
    console.log(`  -> Found existing warehouse connection (id: ${existing.id}).`);
    return existing.id;
  }
  const created = await apiRequest<{ id: number }>(`environments/${envApiKey}/warehouse-connections/`, {
    method: "POST",
    token,
    body: {
      warehouse_type: "postgres",
      name: "Local Postgres",
      config: { source: "flagsmith_database" },
    },
  });
  console.log(`  -> Created warehouse connection (id: ${created.id}).`);
  return created.id;
}

async function getOrCreateMetrics(
  token: string,
  envApiKey: string
): Promise<{ errorId: number; checkoutId: number }> {
  console.log("[7/8] Ensuring Experiment Metrics ('error' and 'checkout')...");
  const metrics = await apiRequest<{ results: Array<{ id: number; name: string }> }>(
    `environments/${envApiKey}/experiment-metrics/`,
    { token }
  );

  let errorId = metrics.results?.find((m) => m.name === "error")?.id;
  if (!errorId) {
    const createdError = await apiRequest<{ id: number }>(`environments/${envApiKey}/experiment-metrics/`, {
      method: "POST",
      token,
      body: {
        name: "error",
        aggregation: "occurrence",
        direction: "down",
        definition: { version: 1, event: "error" },
      },
    });
    errorId = createdError.id;
    console.log(`  -> Created error metric (id: ${errorId}).`);
  } else {
    console.log(`  -> Found existing error metric (id: ${errorId}).`);
  }

  let checkoutId = metrics.results?.find((m) => m.name === "checkout")?.id;
  if (!checkoutId) {
    const createdCheckout = await apiRequest<{ id: number }>(`environments/${envApiKey}/experiment-metrics/`, {
      method: "POST",
      token,
      body: {
        name: "checkout",
        aggregation: "occurrence",
        direction: "up",
        definition: { version: 1, event: "checkout" },
      },
    });
    checkoutId = createdCheckout.id;
    console.log(`  -> Created checkout metric (id: ${checkoutId}).`);
  } else {
    console.log(`  -> Found existing checkout metric (id: ${checkoutId}).`);
  }

  return { errorId, checkoutId };
}

async function getOrCreateFeatureAndExperiment(
  token: string,
  projectId: number,
  envApiKey: string,
  metrics: { errorId: number; checkoutId: number }
): Promise<{ featureId: number; mvOptionId: number; experimentId: number }> {
  console.log("[8/8] Ensuring Feature 'new_checkout' with keyed variant & Experiment...");

  // 1. Feature Flag
  const features = await apiRequest<{ results: Array<{ id: number; name: string }> }>(
    `projects/${projectId}/features/`,
    { token }
  );
  let featureId = features.results?.find((f) => f.name === "new_checkout")?.id;
  if (!featureId) {
    const created = await apiRequest<{ id: number }>(`projects/${projectId}/features/`, {
      method: "POST",
      token,
      body: {
        name: "new_checkout",
        project: projectId,
        type: "MULTIVARIATE",
        default_enabled: true,
        initial_value: "control",
        description: "Checkout experience rollout",
      },
    });
    featureId = created.id;
    console.log(`  -> Created multivariate feature flag (id: ${featureId}).`);
  } else {
    console.log(`  -> Found existing feature flag (id: ${featureId}).`);
  }

  // 2. Multivariate Option with key="treatment" via dedicated mv-options endpoint
  const mvOptions = await apiRequest<{ results: Array<{ id: number; string_value: string; key: string | null }> }>(
    `projects/${projectId}/features/${featureId}/mv-options/`,
    { token }
  );
  let treatmentOption = mvOptions.results?.find((o) => o.string_value === "treatment");
  let mvOptionId: number;

  if (!treatmentOption) {
    const createdMv = await apiRequest<{ id: number }>(
      `projects/${projectId}/features/${featureId}/mv-options/`,
      {
        method: "POST",
        token,
        body: {
          feature: featureId,
          type: "unicode",
          string_value: "treatment",
          default_percentage_allocation: 50.0,
          key: "treatment",
        },
      }
    );
    mvOptionId = createdMv.id;
    console.log(`  -> Created multivariate option with key='treatment' (id: ${mvOptionId}).`);
  } else {
    mvOptionId = treatmentOption.id;
    if (treatmentOption.key !== "treatment") {
      console.log(`  -> Updating existing multivariate option ${mvOptionId} to set key='treatment'...`);
      await apiRequest(`projects/${projectId}/features/${featureId}/mv-options/${mvOptionId}/`, {
        method: "PUT",
        token,
        body: {
          feature: featureId,
          type: "unicode",
          string_value: "treatment",
          default_percentage_allocation: 50.0,
          key: "treatment",
        },
      });
      console.log(`  -> Successfully updated option key to 'treatment'.`);
    } else {
      console.log(`  -> Found existing multivariate option with key='treatment' (id: ${mvOptionId}).`);
    }
  }

  // 3. Experiment
  const experiments = await apiRequest<{ results: Array<{ id: number; name: string; status: string }> }>(
    `environments/${envApiKey}/experiments/`,
    { token }
  );
  const existingExp = experiments.results?.find((e) => e.name === "new_checkout_experiment");
  let experimentId: number;

  if (existingExp) {
    experimentId = existingExp.id;
    console.log(`  -> Found existing experiment (id: ${experimentId}, status: ${existingExp.status}).`);
    if (existingExp.status === "created") {
      console.log("  -> Starting experiment via POST start/ endpoint...");
      await apiRequest(`environments/${envApiKey}/experiments/${experimentId}/start/`, {
        method: "POST",
        token,
      });
      console.log("  -> Experiment successfully started (started_at set by Flagsmith).");
    }
  } else {
    console.log("  -> Creating experiment 'new_checkout_experiment'...");
    const createdExp = await apiRequest<{ id: number }>(`environments/${envApiKey}/experiments/`, {
      method: "POST",
      token,
      body: {
        feature: featureId,
        name: "new_checkout_experiment",
        hypothesis: "Treatment checkout increases conversions without increasing errors",
        metrics: [
          { metric: metrics.errorId, expected_direction: "not_increase" },
          { metric: metrics.checkoutId, expected_direction: "increase" },
        ],
        experiment_rollout: {
          enabled: true,
          rollout_percentage: 10.0,
          feature_state_value: { type: "string", value: "control" },
          multivariate_feature_state_values: [
            { multivariate_feature_option: mvOptionId, percentage_allocation: 50.0 },
          ],
        },
      },
    });
    experimentId = createdExp.id;
    console.log(`  -> Experiment created (id: ${experimentId}). Starting it via start/ endpoint...`);
    await apiRequest(`environments/${envApiKey}/experiments/${experimentId}/start/`, {
      method: "POST",
      token,
    });
    console.log("  -> Experiment successfully started (started_at set by Flagsmith).");
  }

  return { featureId, mvOptionId, experimentId };
}

async function main() {
  console.log("=== NIGHTWATCH REST-ONLY FLAGSMITH SETUP ===");
  console.log(`Target: ${API_BASE}`);

  const token = await getOrCreateUserToken();
  const orgId = await getOrCreateOrganisation(token);
  const projectId = await getOrCreateProject(token, orgId);
  const env = await getOrCreateEnvironment(token, projectId);
  const serverKey = await getOrCreateServerKey(token, env.apiKey);
  const whId = await getOrCreateWarehouse(token, env.apiKey);
  const metrics = await getOrCreateMetrics(token, env.apiKey);
  const exp = await getOrCreateFeatureAndExperiment(token, projectId, env.apiKey, metrics);

  console.log("\n=== SETUP COMPLETE: ENVIRONMENT CONFIGURATION ===");
  console.log(`FLAGSMITH_API_URL=${API_BASE}`);
  console.log(`FLAGSMITH_CLIENT_KEY=${env.apiKey}`);
  console.log(`FLAGSMITH_SERVER_SIDE_KEY=${serverKey}`);
  console.log(`FLAGSMITH_USER_TOKEN=${token}`);
  console.log(`FLAGSMITH_EXPERIMENT_ID=${exp.experimentId}`);
  console.log(`FLAGSMITH_FEATURE_ID=${exp.featureId}`);
  console.log(`FLAGSMITH_MV_OPTION_ID=${exp.mvOptionId}`);
  console.log(`FLAGSMITH_METRIC_ERROR_ID=${metrics.errorId}`);
  console.log(`FLAGSMITH_METRIC_CHECKOUT_ID=${metrics.checkoutId}`);
  console.log("=================================================");
}

main().catch((err) => {
  console.error("Setup failed with error:", err);
  process.exit(1);
});
