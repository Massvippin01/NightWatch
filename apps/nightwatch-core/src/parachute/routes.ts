import type * as http from "node:http";
import { isLocalhostRequest } from "../wizard.js";
import {
  IngestRateLimiter,
  ParachuteAuthError,
  assertKeyOwnsFlag,
  extractParachuteKey,
  requireScopedKey,
} from "./auth.js";
import {
  buildReleaseApiView,
  cleanupExpiredQuarantines,
  performRiskAction,
  processIngestEvents,
  subscribeReleaseStream,
  undoReleaseSettings,
  updateReleaseSettings,
} from "./brain.js";
import {
  createCliFlagsmithSyncAdapter,
  type FlagsmithSyncAdapter,
} from "./flagsmith_sync.js";
import {
  appendAuditLog,
  buildWhatChangesSummary,
  createApiKeyRecord,
  createConfirmationToken,
  ensureAgentState,
  ensureProjectSettings,
  ensureReleaseRecord,
  loadParachuteDb,
  saveParachuteDb,
} from "./store.js";
import {
  answerAgentChat,
  approveAgentProposal,
  buildAgentInboxView,
  recordAgentActivity,
  recordHumanClick,
  runAgentCleanupCheck,
  runAgentIntake,
  runAgentWatchAndExplain,
  type AgentRuntimeOptions,
} from "./agent/core.js";
import type { ParachuteKeyScope, ParachuteMode } from "./types.js";

const sharedRateLimiter = new IngestRateLimiter();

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
 * Handles all /api/parachute/* requests with:
 * - Scoped keys (browser, ingest, agent, admin) + per-project flag ownership + per-key/identity rate limits
 * - Human Dashboard 'Approve' confirmation flow for risk-raising changes (never any API key alone)
 */
export async function handleParachuteRoutes(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  urlPath: string,
  syncAdapter: FlagsmithSyncAdapter = createCliFlagsmithSyncAdapter(),
  agentOpts: AgentRuntimeOptions = {}
): Promise<boolean> {
  if (!urlPath.startsWith("/api/parachute")) {
    return false;
  }

  try {
    const method = req.method || "GET";
    const db = loadParachuteDb();
    const rawKey = extractParachuteKey(req);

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

    if (method === "GET" && urlPath === "/api/parachute/agent/inbox") {
      const reqUrl = new URL(req.url || urlPath, "http://localhost");
      const flagFilter = reqUrl.searchParams.get("flag") || undefined;
      sendJson(res, 200, buildAgentInboxView(db, flagFilter));
      return true;
    }

    if (method === "GET" && urlPath.startsWith("/api/parachute/agent/releases/")) {
      const flag = decodeURIComponent(urlPath.slice("/api/parachute/agent/releases/".length));
      const inbox = buildAgentInboxView(db, flag);
      const release = db.releases[flag] ? buildReleaseApiView(db.releases[flag]) : null;
      sendJson(res, 200, { flag, release, ...inbox });
      return true;
    }

    if (method === "GET" && urlPath.startsWith("/api/parachute/releases/") && urlPath.endsWith("/stream")) {
      const flag = decodeURIComponent(
        urlPath.slice("/api/parachute/releases/".length, -"/stream".length)
      );
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "Access-Control-Allow-Origin": "*",
      });
      const existing = db.releases[flag];
      const initialEvents = (existing?.recentStreamEvents ?? []).slice(-25);
      res.write(`event: snapshot\ndata: ${JSON.stringify({ flag, events: initialEvents })}\n\n`);

      const unsubscribe = subscribeReleaseStream(flag, (ev) => {
        if (!res.writableEnded) {
          res.write(`event: parachute\ndata: ${JSON.stringify(ev)}\n\n`);
        }
      });
      const heartbeat = setInterval(() => {
        if (!res.writableEnded) {
          res.write(`event: ping\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);
        }
      }, 15_000);

      req.on("close", () => {
        clearInterval(heartbeat);
        unsubscribe();
      });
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

    if (method === "GET" && urlPath === "/api/parachute/project-settings") {
      if (!isLocalhostRequest(req)) {
        requireScopedKey(db, rawKey, ["admin", "agent"]);
      }
      const ps = ensureProjectSettings(db);
      const maskedKeys = db.apiKeys.map((k) => ({
        id: k.id,
        name: k.name,
        scope: k.scope,
        projectId: k.projectId,
        allowedFlags: k.allowedFlags,
        prefix: k.prefix,
        createdAt: k.createdAt,
        revokedAt: k.revokedAt,
      }));
      sendJson(res, 200, { projectSettings: ps, keys: maskedKeys });
      return true;
    }

    if (method === "GET" && urlPath === "/api/parachute/audit") {
      if (!isLocalhostRequest(req)) {
        requireScopedKey(db, rawKey, ["admin", "agent"]);
      }
      const reqUrl = new URL(req.url || urlPath, "http://localhost");
      const flagFilter = reqUrl.searchParams.get("flag") || "";
      const categoryFilter = reqUrl.searchParams.get("category") || "";
      const entries: Array<{
        id: string;
        timestamp: string;
        flag?: string;
        category: string;
        action: string;
        actor: string;
        actorRole?: string;
        detail: string;
      }> = [];
      for (const a of db.auditLog ?? []) {
        entries.push(a);
      }
      for (const rel of Object.values(db.releases)) {
        for (const e of rel.escalations) {
          entries.push({
            id: e.id,
            timestamp: e.timestamp,
            flag: e.flag,
            category: e.action === "settings_update" || e.action === "raise_risk" ? "settings" : "escalation",
            action: e.action,
            actor: e.actor,
            actorRole: e.actorScope,
            detail: e.reason,
          });
        }
      }
      for (const act of db.agent?.activity ?? []) {
        entries.push({
          id: act.id,
          timestamp: act.timestamp,
          flag: act.flag,
          category: "agent",
          action: act.stepType,
          actor: act.actor,
          actorRole: "agent",
          detail: `${act.what} (${act.why})`,
        });
      }
      entries.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
      const filtered = entries.filter((item) => {
        if (flagFilter && item.flag !== flagFilter) return false;
        if (categoryFilter && item.category !== categoryFilter) return false;
        return true;
      });
      sendJson(res, 200, { entries: filtered.slice(0, 200) });
      return true;
    }

    if (method === "GET" && urlPath === "/api/parachute/keys") {
      if (!isLocalhostRequest(req) || rawKey) {
        requireScopedKey(db, rawKey, ["admin"]);
      }
      const safeKeys = db.apiKeys.map((k) => ({
        id: k.id,
        name: k.name,
        scope: k.scope,
        projectId: k.projectId,
        allowedFlags: k.allowedFlags,
        prefix: k.prefix,
        createdAt: k.createdAt,
        revokedAt: k.revokedAt,
      }));
      sendJson(res, 200, { keys: safeKeys });
      return true;
    }

    if (method !== "POST") {
      sendJson(res, 405, { error: "Method Not Allowed" });
      return true;
    }

    const body = await readJsonBodyLimited(req);

    if (urlPath === "/api/parachute/keys") {
      if (!isLocalhostRequest(req) || rawKey) {
        requireScopedKey(db, rawKey, ["admin"]);
      }
      const scope = body?.scope as ParachuteKeyScope;
      if (scope !== "browser" && scope !== "ingest" && scope !== "agent" && scope !== "admin") {
        sendJson(res, 400, {
          error: "Invalid key scope (expected 'browser', 'ingest', 'agent', or 'admin').",
        });
        return true;
      }
      const created = createApiKeyRecord(db, String(body?.name || scope), scope, {
        projectId: typeof body?.projectId === "number" ? body.projectId : 1,
        allowedFlags: Array.isArray(body?.allowedFlags) ? body.allowedFlags.map(String) : undefined,
      });
      appendAuditLog(db, {
        category: "security",
        action: "api_key_created",
        actor: typeof body?.actor === "string" ? body.actor : "human",
        detail: `Created '${created.record.name}' (${created.record.scope} scope, prefix ${created.record.prefix}...)`,
      });
      saveParachuteDb(db);
      sendJson(res, 201, {
        key: {
          id: created.record.id,
          name: created.record.name,
          scope: created.record.scope,
          projectId: created.record.projectId,
          allowedFlags: created.record.allowedFlags,
          prefix: created.record.prefix,
          createdAt: created.record.createdAt,
        },
        secret: created.rawKey,
      });
      return true;
    }

    if (urlPath.startsWith("/api/parachute/keys/") && urlPath.endsWith("/revoke")) {
      if (!isLocalhostRequest(req) || rawKey) {
        requireScopedKey(db, rawKey, ["admin"]);
      }
      const keyId = decodeURIComponent(
        urlPath.slice("/api/parachute/keys/".length, -"/revoke".length)
      );
      const found = db.apiKeys.find((k) => k.id === keyId);
      if (!found) {
        sendJson(res, 404, { error: `API key '${keyId}' not found.` });
        return true;
      }
      found.revokedAt = new Date().toISOString();
      appendAuditLog(db, {
        category: "security",
        action: "api_key_revoked",
        actor: typeof body?.actor === "string" ? body.actor : "human",
        detail: `Revoked key '${found.name}' (${found.scope})`,
      });
      saveParachuteDb(db);
      sendJson(res, 200, { ok: true, id: found.id, revokedAt: found.revokedAt });
      return true;
    }

    if (urlPath === "/api/parachute/project-settings") {
      if (!isLocalhostRequest(req) || rawKey) {
        requireScopedKey(db, rawKey, ["admin"]);
      }
      const ps = ensureProjectSettings(db);
      if (body?.flagsmithMode === "cloud" || body?.flagsmithMode === "self-hosted") {
        ps.flagsmithMode = body.flagsmithMode;
      }
      if (typeof body?.flagsmithApiUrl === "string" && body.flagsmithApiUrl.trim()) {
        ps.flagsmithApiUrl = body.flagsmithApiUrl.trim();
      }
      if (Array.isArray(body?.environments)) {
        ps.environments = body.environments.map((e: any) => ({
          name: String(e?.name || "Production"),
          apiKey: String(e?.apiKey || ""),
          active: Boolean(e?.active),
          localEvalIdentityOverrides: e?.localEvalIdentityOverrides !== false,
        }));
      }
      if (body?.notifications && typeof body.notifications === "object") {
        ps.notifications = {
          slackWebhookUrl:
            typeof body.notifications.slackWebhookUrl === "string"
              ? body.notifications.slackWebhookUrl.trim()
              : ps.notifications.slackWebhookUrl,
          emailRecipients: Array.isArray(body.notifications.emailRecipients)
            ? body.notifications.emailRecipients.map(String).filter(Boolean)
            : ps.notifications.emailRecipients,
          githubCommentsEnabled:
            body.notifications.githubCommentsEnabled !== undefined
              ? Boolean(body.notifications.githubCommentsEnabled)
              : ps.notifications.githubCommentsEnabled,
          ...(body?.testNotification ? { lastTestAt: new Date().toISOString() } : {}),
        };
      }
      if (body?.testNotification) {
        ps.notifications.lastTestAt = new Date().toISOString();
      }
      ps.updatedAt = new Date().toISOString();
      appendAuditLog(db, {
        category: "settings",
        action: body?.testNotification ? "notification_test" : "project_settings_updated",
        actor: typeof body?.actor === "string" ? body.actor : "human",
        detail: body?.testNotification
          ? `Tested project notifications (Slack=${Boolean(ps.notifications.slackWebhookUrl)}, GitHub=${Boolean(ps.notifications.githubCommentsEnabled)})`
          : `Updated Flagsmith (${ps.flagsmithMode}: ${ps.flagsmithApiUrl}) and notification settings`,
      });
      saveParachuteDb(db);
      sendJson(res, 200, { ok: true, projectSettings: ps });
      return true;
    }

    if (urlPath === "/api/parachute/project-settings/team") {
      if (!isLocalhostRequest(req) || rawKey) {
        requireScopedKey(db, rawKey, ["admin"]);
      }
      const ps = ensureProjectSettings(db);
      if (typeof body?.activeMemberId === "string") {
        const m = ps.team.find((t) => t.id === body.activeMemberId);
        if (!m) {
          sendJson(res, 404, { error: "Team member not found." });
          return true;
        }
        ps.activeMemberId = m.id;
        appendAuditLog(db, {
          category: "team",
          action: "session_switched",
          actor: m.name,
          actorRole: m.role,
          detail: `Active human session switched to ${m.name} (${m.role})`,
        });
      } else if (body?.member && typeof body.member.name === "string") {
        const role =
          body.member.role === "owner" ||
          body.member.role === "approver" ||
          body.member.role === "viewer"
            ? body.member.role
            : "viewer";
        const newMember = {
          id: `member-${Date.now()}`,
          name: body.member.name.trim(),
          email: String(body.member.email || `${body.member.name.toLowerCase()}@parachute.local`),
          role,
          createdAt: new Date().toISOString(),
        };
        ps.team.push(newMember);
        appendAuditLog(db, {
          category: "team",
          action: "team_member_added",
          actor: typeof body?.actor === "string" ? body.actor : "Owner",
          detail: `Added team member ${newMember.name} with role '${newMember.role}'`,
        });
      } else if (typeof body?.memberId === "string" && (body?.role === "owner" || body?.role === "approver" || body?.role === "viewer")) {
        const target = ps.team.find((t) => t.id === body.memberId);
        if (!target) {
          sendJson(res, 404, { error: "Team member not found." });
          return true;
        }
        target.role = body.role;
        appendAuditLog(db, {
          category: "team",
          action: "team_role_changed",
          actor: typeof body?.actor === "string" ? body.actor : "Owner",
          detail: `Changed role of ${target.name} to '${target.role}'`,
        });
      }
      ps.updatedAt = new Date().toISOString();
      saveParachuteDb(db);
      sendJson(res, 200, { ok: true, projectSettings: ps });
      return true;
    }

    if (urlPath === "/api/parachute/connect/test-event") {
      if (!isLocalhostRequest(req)) {
        requireScopedKey(db, rawKey, ["admin", "ingest"]);
      }
      const flag = String(body?.flag || "new_checkout").trim() || "new_checkout";
      const kind = String(body?.kind || "execution");
      const rel = ensureReleaseRecord(db, flag, 1);
      await processIngestEvents(
        db,
        syncAdapter,
        {
          events: [
            {
              flag,
              kind,
              mode: rel.settings.mode,
              identity: String(body?.identity || `connect-probe-${Date.now().toString().slice(-4)}`),
              traits: body?.traits || { user_type: "guest", platform: "web" },
              latencyMs: 12,
              ...(kind === "regression_recovered" ? { errorMessage: "Demo Parachute test catch" } : {}),
            },
          ],
        },
        { trustLevel: "server", projectId: rel.projectId }
      );
      appendAuditLog(db, {
        flag,
        category: "connect",
        action: "first_event_verified",
        actor: "connect-wizard",
        detail: `Live Connect Wizard verified '${kind}' event for '${flag}'`,
      });
      saveParachuteDb(db);
      sendJson(res, 200, { ok: true, release: buildReleaseApiView(db.releases[flag]) });
      return true;
    }

    if (urlPath === "/api/parachute/ingest") {
      const keyRecord = requireScopedKey(db, rawKey, ["browser", "ingest", "admin"]);
      const events = Array.isArray(body?.events) ? body.events : [];

      // Enforce per-project / allowedFlags ownership + count per-identity batches for rate limit
      const identityCountsByFlag = new Map<string, Map<string, number>>();
      for (const ev of events) {
        if (!ev || !ev.flag) continue;
        const flagName = String(ev.flag);
        const existingRel = db.releases[flagName];
        assertKeyOwnsFlag(keyRecord, flagName, existingRel?.projectId);

        let idMap = identityCountsByFlag.get(flagName);
        if (!idMap) {
          idMap = new Map<string, number>();
          identityCountsByFlag.set(flagName, idMap);
        }
        const id = String(ev.identity || "anonymous");
        idMap.set(id, (idMap.get(id) ?? 0) + 1);
      }

      for (const [flagName, idMap] of identityCountsByFlag.entries()) {
        const rateRes = sharedRateLimiter.checkAndConsume({
          keyId: keyRecord.id,
          flag: flagName,
          identityCounts: idMap,
        });
        if (!rateRes.allowed) {
          const rel = ensureReleaseRecord(db, flagName, keyRecord.projectId);
          rel.metrics.rateLimitedEvents = (rel.metrics.rateLimitedEvents ?? 0) + events.length;
          saveParachuteDb(db);
          sendJson(res, 429, { error: rateRes.reason, rateLimited: true });
          return true;
        }
      }

      const trustLevel = keyRecord.scope === "browser" ? "browser" : "server";
      const result = await processIngestEvents(db, syncAdapter, body, {
        trustLevel,
        projectId: keyRecord.projectId,
      });
      saveParachuteDb(db);
      sendJson(res, 200, { ok: true, trustLevel, ...result });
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

      // Dashboard 'Approve' step 1: preview 'what changes, for whom' + mint one-time confirmationToken
      if (rest.endsWith("/confirmations")) {
        const flag = decodeURIComponent(rest.slice(0, -"/confirmations".length));
        const approver = typeof body?.approver === "string" ? body.approver.trim() : "";
        if (!approver) {
          sendJson(res, 400, { error: "Human 'approver' name is required to prepare confirmation." });
          return true;
        }
        const ps = ensureProjectSettings(db);
        const matchedMember =
          ps.team.find((m) => m.name.toLowerCase() === approver.toLowerCase()) ||
          ps.team.find((m) => m.id === ps.activeMemberId);
        if (matchedMember && matchedMember.role === "viewer") {
          sendJson(res, 403, {
            error: `Forbidden: '${matchedMember.name}' has role 'viewer'. Raising risk requires a logged-in approver or owner.`,
          });
          return true;
        }
        const keyRecord = rawKey ? requireScopedKey(db, rawKey, ["admin", "agent"]) : null;
        if (!keyRecord && !isLocalhostRequest(req)) {
          sendJson(res, 403, { error: "Dashboard Approve confirmation is only reachable from localhost." });
          return true;
        }
        if (keyRecord?.scope === "agent") {
          sendJson(res, 403, { error: "G5 violation: agent keys cannot mint human approval confirmations." });
          return true;
        }
        const rel = ensureReleaseRecord(db, flag, keyRecord?.projectId ?? 1);
        const actionType = String(body?.action || "settings_patch");
        const targetMode = (body?.targetMode ?? body?.settings?.mode) as ParachuteMode | undefined;
        const preview = buildWhatChangesSummary({
          rel,
          targetMode,
          actionType,
          nextShadowSample: body?.settings?.shadowSample,
        });
        const conf = createConfirmationToken(db, {
          flag,
          approver,
          actionType,
          targetMode: preview.toMode,
          summary: preview.summary,
        });
        saveParachuteDb(db);
        sendJson(res, 201, {
          confirmationToken: conf.token,
          approver: conf.approver,
          expiresAt: conf.expiresAt,
          ...preview,
        });
        return true;
      }

      if (rest.endsWith("/settings/undo")) {
        const flag = decodeURIComponent(rest.slice(0, -"/settings/undo".length));
        const keyRecord = rawKey ? requireScopedKey(db, rawKey, ["admin"]) : null;
        if (!keyRecord && !isLocalhostRequest(req)) {
          sendJson(res, 401, { error: "Missing API key or localhost human session." });
          return true;
        }
        const reverted = await undoReleaseSettings({
          db,
          sync: syncAdapter,
          flag,
          keyRecord,
          isLocalhostHuman: !keyRecord && isLocalhostRequest(req),
          approver: typeof body?.approver === "string" ? body.approver : undefined,
          confirmationToken:
            typeof body?.confirmationToken === "string" ? body.confirmationToken : undefined,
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
        const keyRecord = rawKey ? requireScopedKey(db, rawKey, ["agent", "admin"]) : null;
        if (!keyRecord && !isLocalhostRequest(req)) {
          sendJson(res, 401, { error: "Missing API key or localhost human session." });
          return true;
        }
        if (keyRecord) {
          assertKeyOwnsFlag(keyRecord, flag, db.releases[flag]?.projectId);
        }
        const settings = await updateReleaseSettings({
          db,
          sync: syncAdapter,
          flag,
          patch: body?.settings ?? body ?? {},
          keyRecord,
          isLocalhostHuman: !keyRecord && isLocalhostRequest(req),
          approver: typeof body?.approver === "string" ? body.approver : undefined,
          confirmationToken:
            typeof body?.confirmationToken === "string" ? body.confirmationToken : undefined,
        });
        saveParachuteDb(db);
        sendJson(res, 200, { ok: true, settings });
        return true;
      }

      if (rest.endsWith("/actions")) {
        const flag = decodeURIComponent(rest.slice(0, -"/actions".length));
        const keyRecord = rawKey ? requireScopedKey(db, rawKey, ["agent", "admin"]) : null;
        if (!keyRecord && !isLocalhostRequest(req)) {
          sendJson(res, 401, { error: "Missing API key or localhost human session." });
          return true;
        }
        if (keyRecord) {
          assertKeyOwnsFlag(keyRecord, flag, db.releases[flag]?.projectId);
        }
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
          isLocalhostHuman: !keyRecord && isLocalhostRequest(req),
          approver: typeof body?.approver === "string" ? body.approver : undefined,
          confirmationToken:
            typeof body?.confirmationToken === "string" ? body.confirmationToken : undefined,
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

    if (urlPath === "/api/parachute/agent/plan") {
      const keyRecord = rawKey ? requireScopedKey(db, rawKey, ["agent", "admin"]) : null;
      if (!keyRecord && !isLocalhostRequest(req)) {
        sendJson(res, 401, { error: "Missing API key or localhost human session." });
        return true;
      }
      const files = Array.isArray(body?.files)
        ? body.files
        : typeof body?.patch === "string"
        ? [{ path: String(body?.filePath || "diff.ts"), patch: body.patch }]
        : [];
      const result = await runAgentIntake(
        db,
        {
          source: body?.source,
          prNumber: typeof body?.prNumber === "number" ? body.prNumber : undefined,
          title: typeof body?.title === "string" ? body.title : undefined,
          flagName: typeof body?.flagName === "string" ? body.flagName : undefined,
          files,
        },
        agentOpts
      );
      saveParachuteDb(db);
      sendJson(res, 201, { ok: true, ...result });
      return true;
    }

    if (urlPath === "/api/parachute/agent/chat") {
      const keyRecord = rawKey ? requireScopedKey(db, rawKey, ["agent", "admin", "ingest"]) : null;
      if (!keyRecord && !isLocalhostRequest(req)) {
        sendJson(res, 401, { error: "Missing API key or localhost human session." });
        return true;
      }
      const message = typeof body?.message === "string" ? body.message : "";
      if (!message.trim()) {
        sendJson(res, 400, { error: "Chat message cannot be empty." });
        return true;
      }
      const reply = await answerAgentChat(
        db,
        { message, flag: typeof body?.flag === "string" ? body.flag : undefined },
        agentOpts
      );
      saveParachuteDb(db);
      sendJson(res, reply.blockedRaiseRisk ? 403 : 200, {
        ok: !reply.blockedRaiseRisk,
        ...reply,
      });
      return true;
    }

    if (urlPath.startsWith("/api/parachute/agent/releases/")) {
      const rest = urlPath.slice("/api/parachute/agent/releases/".length);
      const keyRecord = rawKey ? requireScopedKey(db, rawKey, ["agent", "admin"]) : null;
      if (!keyRecord && !isLocalhostRequest(req)) {
        sendJson(res, 401, { error: "Missing API key or localhost human session." });
        return true;
      }

      if (rest.endsWith("/watch")) {
        const flag = decodeURIComponent(rest.slice(0, -"/watch".length));
        if (keyRecord) assertKeyOwnsFlag(keyRecord, flag, db.releases[flag]?.projectId);
        const result = await runAgentWatchAndExplain(db, syncAdapter, flag, agentOpts);
        saveParachuteDb(db);
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }

      if (rest.endsWith("/cleanup")) {
        const flag = decodeURIComponent(rest.slice(0, -"/cleanup".length));
        if (keyRecord) assertKeyOwnsFlag(keyRecord, flag, db.releases[flag]?.projectId);
        const result = await runAgentCleanupCheck(
          db,
          syncAdapter,
          {
            flag,
            cleanupAfterDays:
              typeof body?.cleanupAfterDays === "number" ? body.cleanupAfterDays : undefined,
            files: Array.isArray(body?.files) ? body.files : undefined,
            cleanupPrMerged: Boolean(body?.cleanupPrMerged),
          },
          agentOpts
        );
        saveParachuteDb(db);
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }

      const approveMatch = rest.match(/^(.+)\/proposals\/([^/]+)\/approve$/);
      if (approveMatch) {
        const flag = decodeURIComponent(approveMatch[1]);
        const proposalId = decodeURIComponent(approveMatch[2]);
        if (keyRecord) assertKeyOwnsFlag(keyRecord, flag, db.releases[flag]?.projectId);
        const proposal = await approveAgentProposal(
          db,
          syncAdapter,
          {
            flag,
            proposalId,
            approver: typeof body?.approver === "string" ? body.approver : undefined,
            confirmationToken:
              typeof body?.confirmationToken === "string" ? body.confirmationToken : undefined,
            keyRecord,
          },
          agentOpts
        );
        saveParachuteDb(db);
        sendJson(res, 200, {
          ok: true,
          proposal,
          release: db.releases[flag] ? buildReleaseApiView(db.releases[flag]) : null,
        });
        return true;
      }

      const rejectMatch = rest.match(/^(.+)\/proposals\/([^/]+)\/reject$/);
      if (rejectMatch) {
        const flag = decodeURIComponent(rejectMatch[1]);
        const proposalId = decodeURIComponent(rejectMatch[2]);
        if (keyRecord) assertKeyOwnsFlag(keyRecord, flag, db.releases[flag]?.projectId);
        const st = ensureAgentState(db);
        const prop = st.proposals.find((p) => p.id === proposalId && p.flag === flag);
        if (!prop) {
          sendJson(res, 404, { error: `Proposal '${proposalId}' not found for '${flag}'.` });
          return true;
        }
        const actor = typeof body?.approver === "string" && body.approver.trim() ? body.approver.trim() : "human";
        prop.status = "rejected";
        prop.resolvedAt = new Date().toISOString();
        prop.resolvedBy = actor;
        recordHumanClick(db, flag, 1);
        recordAgentActivity(db, {
          flag,
          stepType: "propose",
          what: `Human '${actor}' rejected proposal '${prop.title}'`,
          why: typeof body?.reason === "string" ? body.reason : "Rejected in Dashboard",
          actor,
        });
        saveParachuteDb(db);
        sendJson(res, 200, { ok: true, proposal: prop });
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
