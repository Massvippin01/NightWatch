import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const port = parseInt(process.env.TEST_CORE_PORT || "4040", 10);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "parachute-w4-e2e-"));
process.env.PARACHUTE_DB_PATH = path.join(tmpDir, "parachute-db.json");
process.env.STATE_FILE_PATH = path.join(tmpDir, "state.json");
process.env.HISTORY_FILE_PATH = path.join(tmpDir, "history.json");
if (!process.env.DEMO_MODE) process.env.DEMO_MODE = "true";

const repoRoot = process.cwd();
const { createReadOnlyApiServer } = await import(
  pathToFileURL(path.join(repoRoot, "apps/nightwatch-core/dist/api.js")).href
);
const { createApiKeyRecord, ensureReleaseRecord, loadParachuteDb, saveParachuteDb } = await import(
  pathToFileURL(path.join(repoRoot, "apps/nightwatch-core/dist/parachute/store.js")).href
);
const { recordObservedRealIdentity } = await import(
  pathToFileURL(path.join(repoRoot, "apps/nightwatch-core/dist/parachute/who_moves.js")).href
);
const { processIngestEvents } = await import(
  pathToFileURL(path.join(repoRoot, "apps/nightwatch-core/dist/parachute/brain.js")).href
);

const mockSync = {
  async ensureReleaseProvisioned() {
    return { featureId: 11, mvOptionId: 21, experimentId: 9 };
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
  async pushCodeReferences() {},
  async archiveFlag() {},
};

const db = loadParachuteDb();
const { rawKey: ingestKey } = createApiKeyRecord(db, "w2-ingest", "ingest", { projectId: 1 });
const { rawKey: agentKey } = createApiKeyRecord(db, "jumpmaster-agent", "agent", { projectId: 1 });

const flag = "checkout_w2";
const rel = ensureReleaseRecord(db, flag, 1);
rel.featureId = 11;
rel.settings.mode = "shadow";
rel.settings.exposurePct = 0;
rel.settings.shadowSample = 1.0;
rel.settings.timeoutMs = 300;
rel.settings.autoActions.confirmedUsers = 3;
rel.lastFlagsmithPushAt = new Date().toISOString();
rel.sdkPickedUpAt = new Date().toISOString();

db.proofs = {
  [flag]: [
    {
      id: "proof-w2-pass",
      flag,
      totalReal: 12,
      realPassed: 12,
      totalSynthetic: 500,
      syntheticMismatches: 0,
      passed: true,
      summaryText: "12/12 real passed · 0/500 synthetic mismatches",
      runnerDurationMs: 145,
      createdAt: new Date().toISOString(),
    },
  ],
};

for (let i = 0; i < 32; i++) {
  recordObservedRealIdentity(db, flag, `member-${i + 1}`, {
    user_type: "logged_in",
    plan: i % 2 === 0 ? "pro" : "standard",
  });
}
for (let i = 0; i < 16; i++) {
  recordObservedRealIdentity(db, flag, `guest-${i + 1}`, {
    user_type: "guest",
    plan: "free",
  });
}

await processIngestEvents(
  db,
  mockSync,
  {
    events: [
      {
        flag,
        mode: "shadow",
        kind: "shadow_match",
        identity: "member-1",
        traits: { user_type: "logged_in", plan: "pro" },
        latencyMs: 11,
      },
    ],
  },
  { trustLevel: "server", projectId: 1 }
);


// --- W4: second, richer release (pricing_v2) so every tab has real data ---
const relP = ensureReleaseRecord(db, "pricing_v2", 1);
relP.featureId = 7;
relP.settings.mode = "live";
relP.settings.shadowSample = 1.0;
relP.settings.timeoutMs = 250;
relP.settings.autoActions.confirmedUsers = 3;
relP.lastFlagsmithPushAt = new Date().toISOString();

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
        capturedCase: { input: { cart: [{ sku: "A1", qty: 2 }], coupon: "LOYALTY10" }, currentResult: { total: 116.99 }, nextResult: { total: 999.99 } },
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
        capturedCase: { input: { cart: [{ sku: "B1", qty: 1 }], coupon: null }, currentResult: { total: 10.0 }, nextError: "Cannot read properties of undefined (reading 'discount_code')" },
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
        capturedCase: { input: { cart: [{ sku: "B2", qty: 2 }], coupon: null }, currentResult: { total: 20.0 }, nextError: "Cannot read properties of undefined (reading 'discount_code')" },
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
        capturedCase: { input: { cart: [{ sku: "B3", qty: 3 }], coupon: null }, currentResult: { total: 30.0 }, nextError: "Cannot read properties of undefined (reading 'discount_code')" },
        location: "api/checkout/route.ts:108",
        errorMessage: "Cannot read properties of undefined (reading 'discount_code')",
        latencyMs: 15,
      },
    ],
  },
  { trustLevel: "server", projectId: 1 }
);
db.proofs = {
  ...(db.proofs ?? {}),
  pricing_v2: [
    {
      id: "proof-pricing-1",
      flag: "pricing_v2",
      totalReal: 4,
      realPassed: 3,
      totalSynthetic: 200,
      syntheticMismatches: 0,
      passed: false,
      summaryText: "3/4 real passed - 0/200 synthetic mismatches",
      runnerDurationMs: 212,
      createdAt: new Date().toISOString(),
      caseResults: [
        { caseId: "case-a1b2c3d4e5f6", kind: "shadow_mismatch", passed: false, reason: "$.total differs", durationMs: 12 },
        { caseId: "case-b2c3d4e5f6a1", kind: "regression_recovered", passed: true, durationMs: 9 },
        { caseId: "case-c3d4e5f6a1b2", kind: "regression_recovered", passed: true, durationMs: 8 },
        { caseId: "case-d4e5f6a1b2c3", kind: "regression_recovered", passed: true, durationMs: 9 },
      ],
    },
  ],
};
saveParachuteDb(db);

const server = createReadOnlyApiServer({ parachuteSync: mockSync });
server.listen(port, "127.0.0.1", () => {
  console.log(JSON.stringify({ ready: true, port, ingestKey, agentKey, tmpDir }));
});

const shutdown = () => {
  server.close(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    process.exit(0);
  });
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
