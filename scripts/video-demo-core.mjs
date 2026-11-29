// Boots a throwaway Parachute core for `pnpm video-demo`: REAL Flagsmith sync (identity overrides, segment overrides,
// Feature Health), throwaway state in a temp dir. Prints one JSON line when ready.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = process.cwd();
const port = parseInt(process.env.VIDEO_CORE_PORT || "4041", 10);
const flag = process.env.VIDEO_FLAG || "checkout_video";
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "parachute-video-"));
process.env.PARACHUTE_DB_PATH = path.join(tmpDir, "parachute-db.json");
process.env.STATE_FILE_PATH = path.join(tmpDir, "state.json");
process.env.HISTORY_FILE_PATH = path.join(tmpDir, "history.json");
process.env.DEMO_MODE = "true"; // lets the first owner register without a setup code (local video only)
const mapPath = path.join(tmpDir, "parachute.functions.json");
fs.writeFileSync(
  mapPath,
  JSON.stringify({ [flag]: { module: "src/pricing.ts", current: "priceLegacy", next: "priceNew", language: "ts", sideEffects: "none" } })
);
process.env.PARACHUTE_FUNCTIONS_PATH = mapPath;

const imp = (rel) => import(pathToFileURL(path.join(root, rel)).href);
const { createReadOnlyApiServer } = await imp("apps/nightwatch-core/dist/api.js");
const store = await imp("apps/nightwatch-core/dist/parachute/store.js");
const { recordObservedRealIdentity } = await imp("apps/nightwatch-core/dist/parachute/who_moves.js");
const { createCliFlagsmithSyncAdapter } = await imp("apps/nightwatch-core/dist/parachute/flagsmith_sync.js");

const sync = createCliFlagsmithSyncAdapter();
const db = store.loadParachuteDb();
const { rawKey: ingestKey } = store.createApiKeyRecord(db, "video-ingest", "ingest", { projectId: 1 });
const { rawKey: agentKey } = store.createApiKeyRecord(db, "jumpmaster-agent", "agent", { projectId: 1 });

const rel = store.ensureReleaseRecord(db, flag, 1);
const prov = await sync.ensureReleaseProvisioned(flag); // creates pc_<flag> in the live Flagsmith through the Flagsmith CLI
rel.featureId = prov.featureId;
rel.settings.mode = "shadow";
rel.settings.exposurePct = 0;
rel.settings.shadowSample = 1.0;
rel.settings.shadowKind = "refactor";
rel.settings.timeoutMs = 300;
rel.settings.capture = { ...rel.settings.capture, enabled: true, sampleRate: 1, maxCases: 50 };
rel.settings.autoActions.confirmedUsers = 3;
await sync.pushFlagConfig(flag, rel.featureId, store.serializeSettingsForFlagsmith(rel.settings));
rel.lastFlagsmithPushAt = new Date().toISOString();

// Real recent identities for the who-moves preview (the demo shop's users).
for (let i = 1; i <= 40; i++) recordObservedRealIdentity(db, flag, `member-${i}`, { user_type: "logged_in", plan: i % 2 ? "pro" : "standard" });
for (let i = 1; i <= 20; i++) recordObservedRealIdentity(db, flag, `guest-${i}`, { user_type: "guest", plan: "free" });
store.saveParachuteDb(db);

const server = createReadOnlyApiServer({});
server.listen(port, "127.0.0.1", () => {
  console.log(JSON.stringify({ ready: true, port, flag, ingestKey, agentKey, tmpDir }));
});
const shutdown = () => server.close(() => { fs.rmSync(tmpDir, { recursive: true, force: true }); process.exit(0); });
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
