import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const coreReq = createRequire(path.resolve("apps/nightwatch-core/package.json"));
const shopReq = createRequire(path.resolve("apps/demo-shop/package.json"));
const pg = coreReq("pg");
const { Flagsmith } = shopReq("@flagsmith/nodejs");

function loadEnvMap(): Record<string, string> {
  const out: Record<string, string> = {};
  const raw = fs.readFileSync(path.resolve(".env"), "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#") || !t.includes("=")) continue;
    const eq = t.indexOf("=");
    out[t.slice(0, eq).trim()] = t.slice(eq + 1).trim();
  }
  return out;
}

function cliApi<T = any>(
  apiPath: string,
  opts: { method?: string; body?: any; masterKey: string; apiUrl?: string }
): T {
  const cliPath = path.resolve("apps/nightwatch-core/bin/flagsmith.exe");
  const origin = new URL(opts.apiUrl || "http://localhost:8000/api/v1/").origin;
  const args = [
    "api",
    apiPath,
    "--api-url",
    origin,
    "-X",
    opts.method || "GET",
    "--no-input",
    "--json",
  ];
  if (opts.body !== undefined) args.push("--input", "-");
  const res = spawnSync(cliPath, args, {
    input: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    env: {
      ...process.env,
      FLAGSMITH_API_KEY: opts.masterKey,
      FLAGSMITH_API_KEY_localhost_8000: opts.masterKey,
    },
    encoding: "utf8",
    timeout: 15000,
  });
  if (res.status !== 0) {
    throw new Error(`CLI ${opts.method || "GET"} ${apiPath} failed: ${res.stderr || res.stdout}`);
  }
  try {
    return JSON.parse(res.stdout) as T;
  } catch {
    return res.stdout as unknown as T;
  }
}

function unwrap(res: any): any[] {
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.results)) return res.results;
  return [];
}

async function main() {
  const env = loadEnvMap();
  const masterKey = env.FLAGSMITH_MASTER_API_KEY;
  const envKey = env.FLAGSMITH_CLIENT_KEY;
  const serverKey = env.FLAGSMITH_SERVER_SIDE_KEY;
  const featureId = parseInt(env.FLAGSMITH_FEATURE_ID || "1", 10);
  const mvOptionId = parseInt(env.FLAGSMITH_MV_OPTION_ID || "1", 10);
  const apiUrl = env.FLAGSMITH_API_URL || "http://localhost:8000/api/v1/";

  console.log("=== PHASE 12A PREFLIGHT SPIKE ===");

  const envObj = cliApi<{ id: number }>(`/api/v1/environments/${encodeURIComponent(envKey)}/`, {
    masterKey,
    apiUrl,
  });
  const envId = envObj.id;

  // 0. Create 0% waiting experiment (NOT started yet: status='waiting', started_at=null)
  const metricRes = cliApi<any>(`/api/v1/environments/${encodeURIComponent(envKey)}/metrics/`, { masterKey, apiUrl });
  const metrics = unwrap(metricRes);
  const errMetric = metrics.find((m: any) => m.name === "error")?.id || 1;
  const chkMetric = metrics.find((m: any) => m.name === "checkout")?.id || 2;
  const expsExisting = unwrap(
    cliApi<any>(`/api/v1/environments/${encodeURIComponent(envKey)}/experiments/`, { masterKey, apiUrl })
  );
  let waitingExp = expsExisting.find((e: any) => e.name === "spike_preflight_exp");
  if (!waitingExp) {
    waitingExp = cliApi<{ id: number; status: string; started_at: string | null }>(
      `/api/v1/environments/${encodeURIComponent(envKey)}/experiments/`,
      {
        method: "POST",
        body: {
          feature: featureId,
          name: "spike_preflight_exp",
          hypothesis: "spike test",
          metrics: [
            { metric: errMetric, expected_direction: "not_increase" },
            { metric: chkMetric, expected_direction: "increase" },
          ],
          experiment_rollout: {
            enabled: true,
            rollout_percentage: 0,
            feature_state_value: { type: "string", value: "control" },
            multivariate_feature_state_values: [
              { multivariate_feature_option: mvOptionId, percentage_allocation: 50.0 },
            ],
          },
        },
        masterKey,
        apiUrl,
      }
    );
  }
  console.log(
    "0. Waiting experiment (not started):",
    JSON.stringify({ id: waitingExp.id, status: waitingExp.status, started_at: waitingExp.started_at })
  );

  // 1. Create synthetic identity + Flagsmith traits (`nightwatch_synthetic`, `user_type`, `platform`)
  const synthIdentifier = `nw-synth-spike-${Date.now()}`;
  const createdId = cliApi<{ id: number }>(`/api/v1/environments/${encodeURIComponent(envKey)}/identities/`, {
    method: "POST",
    body: { identifier: synthIdentifier, environment: envId },
    masterKey,
    apiUrl,
  });
  console.log("1. Created synthetic identity:", synthIdentifier, "id=", createdId.id);

  // Set identity traits directly in Flagsmith Admin API (test value_type + string_value)
  for (const [k, v] of [
    ["nightwatch_synthetic", "true"],
    ["user_type", "guest"],
    ["platform", "mobile_ios"],
  ] as const) {
    const tr = cliApi<any>(
      `/api/v1/environments/${encodeURIComponent(envKey)}/identities/${createdId.id}/traits/`,
      {
        method: "POST",
        body: { trait_key: k, value_type: "unicode", string_value: v },
        masterKey,
        apiUrl,
      }
    );
    console.log(`2. Attached trait ${k}=${v} -> string_value=${tr.string_value}`);
  }

  // 3. Force NEW version ("treatment") via identity override while experiment is waiting (0%)
  const ov = cliApi<{ id: number }>(
    `/api/v1/environments/${encodeURIComponent(envKey)}/identities/${createdId.id}/featurestates/`,
    {
      method: "POST",
      body: {
        feature: featureId,
        enabled: true,
        feature_state_value: "treatment",
        multivariate_feature_state_values: [
          { multivariate_feature_option: mvOptionId, percentage_allocation: 100 },
        ],
      },
      masterKey,
      apiUrl,
    }
  );
  console.log("3. Identity override created (waiting 0% experiment) featureStateId=", ov.id);

  await new Promise((r) => setTimeout(r, 2500));

  // 4. Verify demo-shop serves Treatment to synthetic cookie AND Control to 10 real users
  const synthHtml = await fetch("http://localhost:3000/checkout", {
    headers: {
      Cookie: `nightwatch_user_id=${synthIdentifier}`,
      "x-nw-user-type": "guest",
      "x-nw-platform": "mobile_ios",
    },
  }).then((r) => r.text());
  const synthVariant = synthHtml.includes("Treatment: New Checkout Flow") ? "treatment" : "control";

  const realVariants: string[] = [];
  for (let i = 1; i <= 10; i++) {
    const html = await fetch("http://localhost:3000/checkout", {
      headers: { Cookie: `nightwatch_user_id=real-spike-${i}` },
    }).then((r) => r.text());
    realVariants.push(html.includes("Treatment: New Checkout Flow") ? "treatment" : "control");
  }
  console.log(`4. Demo-shop live check (0% waiting exp): synth=${synthVariant}, real_treatment=${realVariants.filter((x) => x === "treatment").length}/10`);

  // 5. SDK getExperimentFlag + trackEvent with nightwatch_synthetic=true
  const sdk = new Flagsmith({
    environmentKey: serverKey,
    apiUrl,
    enableLocalEvaluation: true,
    environmentRefreshIntervalSeconds: 2,
    enableEvents: true,
    eventProcessorConfig: {
      eventsApiUrl: "http://localhost:8000/api",
      flushInterval: 500,
    },
  });
  await sdk.updateEnvironment();
  const sdkFlag = await sdk.getExperimentFlag("new_checkout", synthIdentifier, {
    nightwatch_synthetic: "true",
    user_type: "guest",
    platform: "mobile_ios",
  });
  await sdk.trackEvent("error", {
    identifier: synthIdentifier,
    traits: { nightwatch_synthetic: "true", user_type: "guest", platform: "mobile_ios" },
    metadata: { message: "Spike synthetic test error" },
  });
  await new Promise((r) => setTimeout(r, 1500));
  console.log("5. SDK getExperimentFlag:", JSON.stringify(sdkFlag));

  // 6. Inspect Postgres events table + verify synthetic exclusion filter
  const pool = new pg.Pool({
    host: env.POSTGRES_HOST || "localhost",
    port: parseInt(env.POSTGRES_PORT || "5432", 10),
    database: env.POSTGRES_DB || "flagsmith",
    user: env.POSTGRES_READONLY_USER || "nightwatch_readonly",
    password: env.POSTGRES_READONLY_PASSWORD || "nightwatch_readonly_secure_pass",
  });
  const synthRows = await pool.query(
    `SELECT event, feature_name, value, traits FROM experimentation_sdkexperimentationevent WHERE identifier = $1 ORDER BY timestamp DESC`,
    [synthIdentifier]
  );
  const nonSynthFilter = `COALESCE(CASE WHEN traits IS NOT NULL AND left(ltrim(traits), 1) = '{' THEN traits::jsonb->>'nightwatch_synthetic' ELSE '' END, '') <> 'true'`;
  const nonSynthExposures = await pool.query(
    `SELECT COUNT(DISTINCT identifier)::int AS cnt FROM experimentation_sdkexperimentationevent WHERE event = '$flag_exposure' AND feature_name = 'new_checkout' AND value = 'treatment' AND ${nonSynthFilter}`
  );
  const exclErrors = await pool.query(
    `SELECT COUNT(*)::int AS cnt FROM experimentation_sdkexperimentationevent WHERE event = 'error' AND identifier = $1 AND ${nonSynthFilter}`,
    [synthIdentifier]
  );
  console.log("6a. Synth PG rows:", JSON.stringify(synthRows.rows));
  console.log("6b. Real treatment exposure count (expected 0):", nonSynthExposures.rows[0].cnt);
  console.log("6c. Synth errors after SQL filter (expected 0):", exclErrors.rows[0].cnt);

  // 7. Check Flagsmith experiment results (no synthetic pollution)
  const expResults = cliApi<any>(
    `/api/v1/environments/${encodeURIComponent(envKey)}/experiments/${waitingExp.id}/results/`,
    { masterKey, apiUrl }
  );
  console.log("7. Waiting experiment results (expected null/empty):", JSON.stringify(expResults));

  // 8. Delete synthetic identity -> confirm identity & override deleted
  cliApi(`/api/v1/environments/${encodeURIComponent(envKey)}/identities/${createdId.id}/`, {
    method: "DELETE",
    masterKey,
    apiUrl,
  });
  const afterDel = unwrap(
    cliApi<any>(
      `/api/v1/environments/${encodeURIComponent(envKey)}/identities/?q=${encodeURIComponent(synthIdentifier)}`,
      { masterKey, apiUrl }
    )
  );
  console.log("8. Remaining synthetic identities after DELETE:", afterDel.length);

  await pool.end();
}

main().catch((e) => {
  console.error("[SPIKE ERROR]", e);
  process.exit(1);
});
