import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { FlagsmithApiClient } from "@parachute-dev/flagsmith-client";
import { loadNightwatchConfig } from "./config.js";
import {
  bootstrapMasterApiKey,
  getOrCreateProject,
  getOrCreateEnvironment,
  enableIdentityOverridesInLocalEval,
  getOrCreateServerKey,
  getOrCreateWarehouse,
  getOrCreateMetric,
  getOrCreateFeature,
  getOrCreateMultivariateOption,
  getOrCreateFeatureHealthProvider,
} from "./flagsmith.js";
import { maskWebhookUrl } from "./health.js";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

const API_BASE = process.env.FLAGSMITH_API_URL || "http://localhost:8000/api/v1/";
const ADMIN_EMAIL = process.env.FLAGSMITH_ADMIN_EMAIL || "admin@nightwatch.local";
const ADMIN_PASSWORD = process.env.FLAGSMITH_ADMIN_PASSWORD || "NightwatchSecure2026!";

function maskSecret(val: string): string {
  if (!val) return "(none)";
  if (val.length <= 8) return "****";
  return `${val.slice(0, 4)}...${val.slice(-4)}`;
}

/**
 * Merge managed env keys into existing .env contents without wiping user-configured
 * keys such as GITHUB_TOKEN, GITHUB_REPO, GUARDRAIL thresholds, or NIGHTWATCH_CONFIG.
 */
export function mergeEnvContent(
  existingContent: string,
  updates: Record<string, string>
): string {
  const lines = existingContent ? existingContent.split(/\r?\n/) : [];
  const seenKeys = new Set<string>();
  const outputLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      if (line !== "" || outputLines.length > 0) {
        outputLines.push(line);
      }
      continue;
    }
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) {
      outputLines.push(line);
      continue;
    }
    const key = line.slice(0, eqIdx).trim();
    if (Object.prototype.hasOwnProperty.call(updates, key)) {
      if (!seenKeys.has(key)) {
        outputLines.push(`${key}=${updates[key]}`);
        seenKeys.add(key);
      }
    } else {
      outputLines.push(line);
      seenKeys.add(key);
    }
  }

  for (const [key, val] of Object.entries(updates)) {
    if (!seenKeys.has(key)) {
      outputLines.push(`${key}=${val}`);
      seenKeys.add(key);
    }
  }

  return outputLines.filter((l, idx) => !(idx === outputLines.length - 1 && l === "")).join("\n") + "\n";
}

export function writeMergedEnvFile(filePath: string, updates: Record<string, string>): void {
  const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
  const merged = mergeEnvContent(existing, updates);
  fs.writeFileSync(filePath, merged, "utf8");
}

export function persistEnvUpdatesToRepoRoot(updates: Record<string, string>, cwd = process.cwd()): void {
  let rootDir = cwd;
  while (!fs.existsSync(path.join(rootDir, "pnpm-workspace.yaml")) && path.dirname(rootDir) !== rootDir) {
    rootDir = path.dirname(rootDir);
  }
  const rootEnvPath = path.join(rootDir, ".env");
  const localEnvPath = path.resolve(cwd, ".env");
  if (fs.existsSync(rootEnvPath)) {
    writeMergedEnvFile(rootEnvPath, updates);
  }
  if (localEnvPath !== rootEnvPath && fs.existsSync(localEnvPath)) {
    writeMergedEnvFile(localEnvPath, updates);
  }
}

async function waitForFlagsmithReady(apiUrl: string, timeoutMs = 60_000): Promise<void> {
  const client = new FlagsmithApiClient({ apiUrl });
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      if (await client.checkHealth()) return;
    } catch {
      // Flagsmith container or DB migration still starting
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`Timed out waiting for Flagsmith health endpoint at ${apiUrl}`);
}

async function main() {
  console.log("=== PARACHUTE CLI-BACKED FLAGSMITH SETUP ===");
  console.log(`Connecting to Flagsmith API: ${API_BASE}`);
  await waitForFlagsmithReady(API_BASE);

  // 1 & 2. Bootstrap user, Organisation 'Parachute', and Master API Key for Flagsmith CLI
  console.log(`[1/7] Authenticating admin user (${ADMIN_EMAIL}) & ensuring Organisation 'Parachute'...`);
  const { token, orgId, masterApiKey } = await bootstrapMasterApiKey({
    apiUrl: API_BASE,
    email: ADMIN_EMAIL,
    password: ADMIN_PASSWORD,
    orgName: "Parachute",
    existingMasterKey: process.env.FLAGSMITH_MASTER_API_KEY,
  });
  console.log(`  -> Organisation id: ${orgId}`);
  console.log(`  -> Master API key ready: ${maskSecret(masterApiKey)}`);

  const cliOpts = { apiUrl: API_BASE, masterApiKey };

  // 3. Project (via Flagsmith CLI)
  console.log("[2/7] Ensuring Project 'Parachute Demo' via Flagsmith CLI...");
  const projectId = await getOrCreateProject("Parachute Demo", orgId, cliOpts);
  console.log(`  -> Project id: ${projectId}`);

  // 4. Environment (via Flagsmith CLI) + enable identity overrides in local evaluation
  console.log("[3/7] Ensuring Environment 'Production' + use_identity_overrides_in_local_eval via Flagsmith CLI...");
  const env = await getOrCreateEnvironment("Production", projectId, cliOpts);
  await enableIdentityOverridesInLocalEval(env.apiKey, cliOpts);
  console.log(`  -> Environment id: ${env.id}, client key: ${maskSecret(env.apiKey)} (local_eval_identity_overrides=true)`);

  // 5. Server Key (via Flagsmith CLI)
  console.log("[4/7] Ensuring Server-Side Environment Key via Flagsmith CLI...");
  const serverKey = await getOrCreateServerKey(env.apiKey, "Parachute Server Key", cliOpts);
  console.log(`  -> Server key: ${maskSecret(serverKey)}`);

  // 6. Warehouse Connection (via Flagsmith CLI)
  console.log("[5/7] Ensuring Warehouse Connection ('flagsmith_database') via Flagsmith CLI...");
  const whId = await getOrCreateWarehouse(env.apiKey, "Local Postgres", cliOpts);
  console.log(`  -> Warehouse id: ${whId}`);

  // 7. Metrics & Feature with keyed multivariate option (via Flagsmith CLI)
  const nwCfg = loadNightwatchConfig();
  console.log("[6/7] Ensuring Metrics via Flagsmith CLI...");
  const guardrailMetricIds: number[] = [];
  for (const gEvent of nwCfg.guardrailEvents) {
    const mId = await getOrCreateMetric(
      env.apiKey,
      {
        name: gEvent,
        aggregation: "occurrence",
        direction: "down",
        event: gEvent,
      },
      cliOpts
    );
    guardrailMetricIds.push(mId);
  }
  const errorMetricId = guardrailMetricIds[0];
  const checkoutMetricId = await getOrCreateMetric(
    env.apiKey,
    {
      name: nwCfg.successEvent,
      aggregation: "occurrence",
      direction: "up",
      event: nwCfg.successEvent,
    },
    cliOpts
  );
  console.log(
    `  -> Metrics: guardrails(${nwCfg.guardrailEvents.join(",")})=[${guardrailMetricIds.join(",")}], success(${nwCfg.successEvent})=${checkoutMetricId}`
  );

  console.log(`[7/7] Ensuring Feature Flag '${nwCfg.flag}' with treatment key via Flagsmith CLI...`);
  const featureId = await getOrCreateFeature(
    projectId,
    nwCfg.flag,
    "Protected Rollout Managed by Parachute",
    cliOpts
  );
  console.log(`  -> Feature flag id: ${featureId}`);

  const mvOptionId = await getOrCreateMultivariateOption(
    projectId,
    featureId,
    {
      stringValue: "treatment",
      key: "treatment",
      allocation: 50.0,
    },
    cliOpts
  );
  console.log(`  -> Multivariate option id: ${mvOptionId} (key='treatment')`);

  const healthProvider = await getOrCreateFeatureHealthProvider(projectId, cliOpts);
  console.log(`  -> Feature health provider (${healthProvider.name}): ${maskWebhookUrl(healthProvider.webhookUrl)}`);

  const envUpdates: Record<string, string> = {
    FLAGSMITH_API_URL: API_BASE,
    FLAGSMITH_CLIENT_KEY: env.apiKey,
    FLAGSMITH_SERVER_SIDE_KEY: serverKey,
    FLAGSMITH_USER_TOKEN: token,
    FLAGSMITH_MASTER_API_KEY: masterApiKey,
    FLAGSMITH_API_KEY_localhost_8000: masterApiKey,
    FLAGSMITH_PROJECT_ID: String(projectId),
    FLAGSMITH_FEATURE_ID: String(featureId),
    FLAGSMITH_MV_OPTION_ID: String(mvOptionId),
    FLAGSMITH_METRIC_ERROR_ID: String(errorMetricId),
    FLAGSMITH_METRIC_CHECKOUT_ID: String(checkoutMetricId),
    FLAGSMITH_HEALTH_WEBHOOK_URL: healthProvider.webhookUrl,
    FLAGSMITH_ADMIN_EMAIL: ADMIN_EMAIL,
    FLAGSMITH_ADMIN_PASSWORD: ADMIN_PASSWORD,
    POSTGRES_HOST: process.env.POSTGRES_HOST || "localhost",
    POSTGRES_PORT: process.env.POSTGRES_PORT || "5432",
    POSTGRES_DB: process.env.POSTGRES_DB || "flagsmith",
    POSTGRES_READONLY_USER: process.env.POSTGRES_READONLY_USER || "nightwatch_readonly",
    POSTGRES_READONLY_PASSWORD:
      process.env.POSTGRES_READONLY_PASSWORD || "nightwatch_readonly_secure_pass",
    DEMO_SHOP_PORT: process.env.DEMO_SHOP_PORT || "3000",
    DASHBOARD_PORT: process.env.DASHBOARD_PORT || "3001",
    NIGHTWATCH_PORT: process.env.NIGHTWATCH_PORT || "4000",
    STATE_FILE_PATH: process.env.STATE_FILE_PATH || ".nightwatch-data/state.json",
    OUTAGE_MODE: process.env.OUTAGE_MODE || "false",
    AUTO_KILL: process.env.AUTO_KILL || "false",
  };

  let rootDir = process.cwd();
  while (!fs.existsSync(path.join(rootDir, "pnpm-workspace.yaml")) && path.dirname(rootDir) !== rootDir) {
    rootDir = path.dirname(rootDir);
  }
  const rootEnvPath = path.join(rootDir, ".env");
  const localEnvPath = path.resolve(process.cwd(), ".env");
  const demoShopEnvPath = path.join(rootDir, "apps", "demo-shop", ".env");

  writeMergedEnvFile(rootEnvPath, envUpdates);
  if (localEnvPath !== rootEnvPath) {
    writeMergedEnvFile(localEnvPath, envUpdates);
  }
  writeMergedEnvFile(demoShopEnvPath, envUpdates);
  console.log(`\nSuccessfully updated ${rootEnvPath} and ${demoShopEnvPath} (preserved user env keys)`);
  console.log("=== PARACHUTE SETUP COMPLETED SUCCESSFULLY ===");
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]).toLowerCase().endsWith(`${path.sep}setup.js`);

if (isEntrypoint) {
  main().catch((err) => {
    console.error("Setup failed:", err);
    process.exit(1);
  });
}
