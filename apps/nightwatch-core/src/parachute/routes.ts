import type * as http from "node:http";
import { ParachuteAuthError, extractParachuteKey, requireScopedKey } from "./auth.js";
import {
  buildReleaseApiView,
  cleanupExpiredQuarantines,
  performRiskAction,
  processIngestEvents,
  undoReleaseSettings,
  updateReleaseSettings,
} from "./brain.js";
import {
  createCliFlagsmithSyncAdapter,
  type FlagsmithSyncAdapter,
} from "./flagsmith_sync.js";
import {
  createApiKeyRecord,
  loadParachuteDb,
  saveParachuteDb,
} from "./store.js";
import type { ParachuteKeyScope } from "./types.js";

function readJsonBodyLimited(req: http.IncomingMessage, maxBytes = 1_048_576): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new ParachuteAuthError(413, "Request payload exceeds 1MB limit"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new ParachuteAuthError(400, "Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.end(JSON.stringify(body));
}

/**
 * Handles all /api/parachute/* requests with per-project scoped keys and G5 enforcement.
 * Returns true if the URL matched /api/parachute/*, false otherwise.
 */
export async function handleParachuteRoutes(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  urlPath: string,
  syncAdapter: FlagsmithSyncAdapter = createCliFlagsmithSyncAdapter()
): Promise<boolean> {
  if (!urlPath.startsWith("/api/parachute")) {
    return false;
  }

  try {
    const method = req.method || "GET";
    const db = loadParachuteDb();
    const rawKey = extractParachuteKey(req);

    // 1. Read endpoints (allow unauthenticated GET for local dashboard polling or any valid key)
    if (method === "GET" && urlPath === "/api/parachute/health") {
      sendJson(res, 200, { ok: true, releases: Object.keys(db.releases).length });
      return true;
    }

    if (method === "GET" && urlPath === "/api/parachute/releases") {
      const releases = Object.values(db.releases).map(buildReleaseApiView);
      const totalDroppedEvents = releases.reduce((s, r) => s + r.metrics.droppedEvents, 0);
      sendJson(res, 200, { releases, totalDroppedEvents });
      return true;
    }

    if (method === "GET" && urlPath.startsWith("/api/parachute/releases/")) {
      const flag = decodeURIComponent(urlPath.slice("/api/parachute/releases/".length));
      const rel = db.releases[flag];
      if (!rel) {
        sendJson(res, 404, { error: `Parachute release '${flag}' not found` });
        return true;
      }
      sendJson(res, 200, { release: buildReleaseApiView(rel) });
      return true;
    }

    if (method === "GET" && urlPath === "/api/parachute/keys") {
      requireScopedKey(db, rawKey, ["admin"]);
      const safeKeys = db.apiKeys.map((k) => ({
        id: k.id,
        name: k.name,
        scope: k.scope,
        prefix: k.prefix,
        createdAt: k.createdAt,
        revokedAt: k.revokedAt,
      }));
      sendJson(res, 200, { keys: safeKeys });
      return true;
    }

    // 2. Write endpoints
    if (method !== "POST") {
      sendJson(res, 405, { error: "Method Not Allowed" });
      return true;
    }

    const body = await readJsonBodyLimited(req);

    if (urlPath === "/api/parachute/keys") {
      requireScopedKey(db, rawKey, ["admin"]);
      const scope = body?.scope as ParachuteKeyScope;
      if (scope !== "ingest" && scope !== "agent" && scope !== "admin") {
        sendJson(res, 400, { error: "Invalid key scope (expected 'ingest', 'agent', or 'admin')." });
        return true;
      }
      const created = createApiKeyRecord(db, String(body?.name || scope), scope);
      saveParachuteDb(db);
      sendJson(res, 201, {
        key: {
          id: created.record.id,
          name: created.record.name,
          scope: created.record.scope,
          prefix: created.record.prefix,
          createdAt: created.record.createdAt,
        },
        secret: created.rawKey,
      });
      return true;
    }

    if (urlPath === "/api/parachute/ingest") {
      requireScopedKey(db, rawKey, ["ingest", "admin"]);
      const result = await processIngestEvents(db, syncAdapter, body);
      saveParachuteDb(db);
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }

    if (urlPath === "/api/parachute/sweep") {
      requireScopedKey(db, rawKey, ["agent", "admin"]);
      const removed = await cleanupExpiredQuarantines(
        db,
        syncAdapter,
        typeof body?.flag === "string" ? body.flag : undefined
      );
      saveParachuteDb(db);
      sendJson(res, 200, { ok: true, removed });
      return true;
    }

    if (urlPath.startsWith("/api/parachute/releases/")) {
      const rest = urlPath.slice("/api/parachute/releases/".length);
      if (rest.endsWith("/settings/undo")) {
        const flag = decodeURIComponent(rest.slice(0, -"/settings/undo".length));
        const keyRecord = requireScopedKey(db, rawKey, ["admin"]);
        const reverted = await undoReleaseSettings({
          db,
          sync: syncAdapter,
          flag,
          keyRecord,
          approver: typeof body?.approver === "string" ? body.approver : undefined,
        });
        saveParachuteDb(db);
        if (!reverted) {
          sendJson(res, 400, { error: "No previous settings version available to undo." });
          return true;
        }
        sendJson(res, 200, { ok: true, settings: reverted });
        return true;
      }
      if (rest.endsWith("/settings")) {
        const flag = decodeURIComponent(rest.slice(0, -"/settings".length));
        const keyRecord = requireScopedKey(db, rawKey, ["agent", "admin"]);
        const settings = await updateReleaseSettings({
          db,
          sync: syncAdapter,
          flag,
          patch: body?.settings ?? body ?? {},
          keyRecord,
          approver: typeof body?.approver === "string" ? body.approver : undefined,
        });
        saveParachuteDb(db);
        sendJson(res, 200, { ok: true, settings });
        return true;
      }
      if (rest.endsWith("/actions")) {
        const flag = decodeURIComponent(rest.slice(0, -"/actions".length));
        const keyRecord = requireScopedKey(db, rawKey, ["agent", "admin"]);
        const action = String(body?.action || "");
        const allowed = new Set([
          "lower_mode",
          "quarantine",
          "stop_segment",
          "promote",
          "raise_risk",
          "unquarantine",
        ]);
        if (!allowed.has(action)) {
          sendJson(res, 400, { error: `Unknown Parachute action '${action}'.` });
          return true;
        }
        const rel = await performRiskAction({
          db,
          sync: syncAdapter,
          flag,
          action: action as any,
          keyRecord,
          approver: typeof body?.approver === "string" ? body.approver : undefined,
          reason: typeof body?.reason === "string" ? body.reason : undefined,
          identity: typeof body?.identity === "string" ? body.identity : undefined,
          trait: typeof body?.trait === "string" ? body.trait : undefined,
          value: body?.value !== undefined ? String(body.value) : undefined,
          targetMode: body?.targetMode,
        });
        saveParachuteDb(db);
        sendJson(res, 200, { ok: true, release: buildReleaseApiView(rel) });
        return true;
      }
    }

    sendJson(res, 404, { error: "Parachute API route not found" });
    return true;
  } catch (err: any) {
    if (err instanceof ParachuteAuthError) {
      sendJson(res, err.statusCode, { error: err.message });
      return true;
    }
    sendJson(res, 500, { error: err?.message || "Internal Parachute server error" });
    return true;
  }
}
