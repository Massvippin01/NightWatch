import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const port = parseInt(process.env.TEST_CORE_PORT || "4010", 10);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "parachute-ui-e2e-"));
process.env.PARACHUTE_DB_PATH = path.join(tmpDir, "parachute-db.json");
process.env.STATE_FILE_PATH = path.join(tmpDir, "state.json");
process.env.HISTORY_FILE_PATH = path.join(tmpDir, "history.json");
if (!process.env.DEMO_MODE) process.env.DEMO_MODE = "true";

const repoRoot = "c:/Users/massv/Desktop/NightWatch";
const { createReadOnlyApiServer } = await import(
  pathToFileURL(path.join(repoRoot, "apps/nightwatch-core/dist/api.js")).href
);
const { createApiKeyRecord, ensureReleaseRecord, loadParachuteDb, saveParachuteDb } = await import(
  pathToFileURL(path.join(repoRoot, "apps/nightwatch-core/dist/parachute/store.js")).href
);
const { processIngestEvents } = await import(
  pathToFileURL(path.join(repoRoot, "apps/nightwatch-core/dist/parachute/brain.js")).href
);

const mockSync = {
  async ensureReleaseProvisioned() {
    return { featureId: 7, mvOptionId: 11, experimentId: 3 };
  },
  async pushFlagConfig() {},
  async quarantineIdentity() {
    return { identityId: 101, featureStateId: 201 };
  },
  async removeIdentityQuarantine() {},
  async stopSegment() {
    return { segmentId: 5, featureStateId: 205, featureSegmentId: 305 };
  },
  async removeSegmentStop() {},
  async reportFeatureHealth() {},
  async archiveFlag() {},
};

// Seed realistic initial state for E2E UI tests
const db = loadParachuteDb();
const { rawKey: ingestKey } = createApiKeyRecord(db, "e2e-ingest", "ingest", { projectId: 1 });
const rel = ensureReleaseRecord(db, "pricing_v2", 1);
rel.featureId = 7;
rel.settings.mode = "live";
rel.settings.shadowSample = 1.0;
rel.settings.timeoutMs = 250;
rel.settings.autoActions.confirmedUsers = 3;
rel.lastFlagsmithPushAt = new Date().toISOString();

await processIngestEvents(
  db,
  mockSync,
  {
    events: [
      {
        flag: "pricing_v2",
        mode: "shadow",
        kind: "shadow_mismatch",
        identity: "guest-wp-1",
        traits: { user_type: "guest", coupon: "LOYALTY10" },
        diffs: [{ path: "$.total", kind: "value_mismatch", current: 116.99, next: 999.99 }],
        noisyPaths: ["requestId"],
        learnedContract: {
          sampleCount: 12,
          fields: {
            total: { types: ["number"], nullRate: 0 },
            discount: { types: ["number"], nullRate: 0 },
            couponCode: { types: ["string", "null"], nullRate: 0.25 },
          },
        },
      },
      {
        flag: "pricing_v2",
        mode: "live",
        kind: "execution",
        identity: "member-1",
        traits: { user_type: "logged_in", platform: "web" },
        latencyMs: 14,
      },
      {
        flag: "pricing_v2",
        mode: "live",
        kind: "regression_recovered",
        identity: "guest-1",
        traits: { user_type: "guest", platform: "web" },
        location: "api/checkout/route.ts:108",
        errorMessage: "Cannot read properties of undefined (reading 'discount_code')",
        latencyMs: 18,
      },
      {
        flag: "pricing_v2",
        mode: "live",
        kind: "regression_recovered",
        identity: "guest-2",
        traits: { user_type: "guest", platform: "web" },
        location: "api/checkout/route.ts:108",
        errorMessage: "Cannot read properties of undefined (reading 'discount_code')",
        latencyMs: 16,
      },
      {
        flag: "pricing_v2",
        mode: "live",
        kind: "regression_recovered",
        identity: "guest-3",
        traits: { user_type: "guest", platform: "web" },
        location: "api/checkout/route.ts:108",
        errorMessage: "Cannot read properties of undefined (reading 'discount_code')",
        latencyMs: 15,
      },
    ],
  },
  { trustLevel: "server", projectId: 1 }
);
saveParachuteDb(db);

const server = createReadOnlyApiServer({ parachuteSync: mockSync });
server.listen(port, "127.0.0.1", () => {
  console.log(JSON.stringify({ ready: true, port, ingestKey, tmpDir }));
});

const shutdown = () => {
  server.close(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    process.exit(0);
  });
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
