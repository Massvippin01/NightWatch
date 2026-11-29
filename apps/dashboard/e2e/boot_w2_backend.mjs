import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const port = parseInt(process.env.TEST_CORE_PORT || "4020", 10);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "parachute-w2-e2e-"));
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
