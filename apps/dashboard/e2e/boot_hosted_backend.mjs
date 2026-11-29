// Hosted-mode core for the W6 test: NODE_ENV=production, PARACHUTE_PUBLIC_URL = the dashboard origin, Judge Mode on,
// a mock Flagsmith sync (no network), listening on a DIFFERENT origin than the dashboard. DB dir can persist across restarts.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const port = parseInt(process.env.TEST_CORE_PORT || "4101", 10);
const dir = process.env.TEST_DB_DIR || fs.mkdtempSync(path.join(os.tmpdir(), "parachute-hosted-e2e-"));
fs.mkdirSync(dir, { recursive: true });
process.env.PARACHUTE_DB_PATH = path.join(dir, "parachute-db.json");
process.env.STATE_FILE_PATH = path.join(dir, "state.json");
process.env.HISTORY_FILE_PATH = path.join(dir, "history.json");
process.env.NODE_ENV = "production";
process.env.JUDGE_MODE = "true";
process.env.PARACHUTE_CASE_ENCRYPTION_KEY ||= "hosted-e2e-case-key";
process.env.PARACHUTE_STREAM_SECRET ||= "hosted-e2e-stream-secret";

const root = process.cwd();
const { createReadOnlyApiServer } = await import(pathToFileURL(path.join(root, "apps/nightwatch-core/dist/api.js")).href);
const { createNoopFlagsmithSyncAdapter } = await import(pathToFileURL(path.join(root, "apps/nightwatch-core/dist/parachute/flagsmith_sync.js")).href);

const server = createReadOnlyApiServer({ parachuteSync: createNoopFlagsmithSyncAdapter() });
server.listen(port, "127.0.0.1", () => console.log(JSON.stringify({ ready: true, port, dir })));
const bye = () => server.close(() => process.exit(0));
process.on("SIGTERM", bye);
process.on("SIGINT", bye);
