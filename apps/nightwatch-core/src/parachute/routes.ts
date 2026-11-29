import crypto from "node:crypto";
import path from "node:path";
import type * as http from "node:http";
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
  updateReleaseSettings,
  undoReleaseSettings,
} from "./brain.js";
import {
  getLatestProofForFlag,
  listDecryptedCases,
  purgeExpiredCasesSync,
  recordProofRun,
  resolveCaseEncryptionKey,
} from "./case_store.js";
import {
  computeBudgetHash,
  requestExposure,
  signAutonomyBudget,
} from "./budget.js";
import { explainUserAcrossFlags } from "./explain_user.js";
import { enforceUnifiedExposurePolicy } from "./exposure_policy.js";
import { reviewPublicPullRequestReadOnly } from "./judge_pr.js";
import {
  JudgeError, advanceStory, checkStoryRate, createSandboxAccount, judgeEnabled, maybeAutoReset,
  resetJudgeSandbox, sandboxMayAccess, storyView, ensureJudgeWorkspace, hostedJudgeWorkspace, connectSandboxFlag, sendSandboxTraffic, runSandboxAgent, approveStoryBudget, isJudgeFlag,
} from "./judge.js";
import { computeWhoMovesPreview } from "./who_moves.js";
import { loadFunctionMap } from "./function_map.js";
import { exportRegressionTests } from "./export_tests.js";
import {
  createCliFlagsmithSyncAdapter,
  type FlagsmithSyncAdapter,
} from "./flagsmith_sync.js";
import {
  appendAuditLog,
  buildWhatChangesSummary,
  createApiKeyRecord,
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
  recordAgentFeedback,
  recordHumanClick,
  runAgentCleanupCheck,
  runAgentIntake,
  runAgentWatchAndExplain,
  upsertRepoLearningRule,
  type AgentRuntimeOptions,
} from "./agent/core.js";
import type { ParachuteKeyScope, ParachuteMode, UserAccountRecord } from "./types.js";
import {
  authenticateHumanSession,
  beginPasskeyLogin,
  beginPasskeyRegistration,
  beginPasskeyStepUp,
  buildClearCookieHeaders,
  buildSessionSetCookieHeaders,
  createUserSession,
  destroyHumanSession,
  finishPasskeyLogin,
  finishPasskeyRegistration,
  hashPassword,
  verifyPassword,
} from "./webauthn.js";

const sharedRateLimiter = new IngestRateLimiter();
const STREAM_TOKEN_TTL_MS = 5 * 60 * 1000;

function getStreamTokenSecret(): Buffer {
  const raw = (process.env.PARACHUTE_STREAM_SECRET || "").trim();
  if (raw) {
    return crypto.createHash("sha256").update(raw, "utf8").digest();
  }
  return resolveCaseEncryptionKey();
}

export function resolveAllowedDashboardOrigin(): string {
  const pub = (process.env.PARACHUTE_PUBLIC_URL || "").trim();
  if (pub) {
    try {
      return new URL(pub).origin;
    } catch {
      // ignore invalid URL
    }
  }
  return "http://localhost:3001";
}

export function mintStreamToken(flag: string, nowMs = Date.now()): { token: string; expiresAt: string } {
  const exp = nowMs + STREAM_TOKEN_TTL_MS;
  const payload = Buffer.from(JSON.stringify({ flag, exp }), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", getStreamTokenSecret()).update(payload).digest("base64url");
  return {
    token: `${payload}.${sig}`,
    expiresAt: new Date(exp).toISOString(),
  };
}

export function verifyStreamToken(token: string | null | undefined, flag: string, nowMs = Date.now()): boolean {
  if (!token || typeof token !== "string") return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expectedSig = crypto
    .createHmac("sha256", getStreamTokenSecret())
    .update(payload)
    .digest("base64url");
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      flag?: string;
      exp?: number;
    };
    return decoded.flag === flag && typeof decoded.exp === "number" && decoded.exp > nowMs;
  } catch {
    return false;
  }
}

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

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  cookies?: string[]
): void {
  if (cookies && cookies.length > 0) {
    res.setHeader("Set-Cookie", cookies);
  }
  res.statusCode = status;
  res.end(JSON.stringify(body));
}

function toPublicUser(u: UserAccountRecord) {
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    email: u.email,
    role: u.role,
    sandbox: Boolean(u.sandbox),
    passkeys: (u.passkeys ?? []).map((pk) => ({
      id: pk.id,
      name: pk.name,
      deviceType: pk.deviceType,
      backedUp: pk.backedUp,
      createdAt: pk.createdAt,
    })),
    createdAt: u.createdAt,
  };
}

function buildTeamView(db: ReturnType<typeof loadParachuteDb>) {
  return (db.users ?? []).map((u) => ({
    id: u.id,
    username: u.username,
    name: u.displayName || u.username,
    email: u.email,
    role: u.role,
    passkeyCount: u.passkeys?.length ?? 0,
    createdAt: u.createdAt,
  }));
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
    // Hosted demo workspace: keep the sample sandbox releases present (seeded after each hourly reset).
    if (hostedJudgeWorkspace() && (await ensureJudgeWorkspace(db))) saveParachuteDb(db);

    // Judge Mode sandbox accounts are confined to judge_* releases (never keys, settings, audit).
    {
      const peek = authenticateHumanSession(req, db, { requireCsrf: false });
      if (peek?.user.sandbox && !sandboxMayAccess(urlPath)) {
        sendJson(res, 403, { error: "Sandbox accounts can only use the Judge Mode sandbox." });
        return true;
      }
    }

    if (method === "GET" && urlPath === "/api/parachute/health") {
      sendJson(res, 200, { ok: true, releases: Object.keys(db.releases).length });
      return true;
    }

    if (method === "GET" && urlPath === "/api/parachute/judge/state") {
      if (!judgeEnabled()) {
        sendJson(res, 404, { error: "Judge Mode is not enabled on this deployment." });
        return true;
      }
      if (maybeAutoReset(db)) saveParachuteDb(db);
      sendJson(res, 200, await storyView(db));
      return true;
    }

    if (method === "GET" && urlPath === "/api/parachute/auth/session") {
      const sess = authenticateHumanSession(req, db, { requireCsrf: false });
      sendJson(res, 200, {
        authenticated: Boolean(sess),
        needsBootstrap: (db.users ?? []).filter((u) => !u.sandbox).length === 0,
        demoMode: process.env.DEMO_MODE === "true",
        user: sess ? toPublicUser(sess.user) : null,
      });
      return true;
    }

    if (method === "GET" && urlPath === "/api/parachute/releases") {
      const releases = Object.values(db.releases).map((r) => buildReleaseApiView(r, db));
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

    if (method === "GET" && urlPath === "/api/parachute/agent/runs") {
      const reqUrl = new URL(req.url || urlPath, "http://localhost");
      const flagFilter = reqUrl.searchParams.get("flag") || undefined;
      const inbox = buildAgentInboxView(db, flagFilter);
      sendJson(res, 200, {
        runs: inbox.runs,
        aiUsageSummary: inbox.aiUsageSummary,
      });
      return true;
    }

    if (method === "GET" && urlPath === "/api/parachute/agent/learnings") {
      sendJson(res, 200, { learnings: ensureAgentState(db).learnings ?? [] });
      return true;
    }

    if (method === "GET" && urlPath === "/api/parachute/explain-user") {
      const reqUrl = new URL(req.url || urlPath, "http://localhost");
      const identity = (reqUrl.searchParams.get("identity") || "").trim();
      if (!identity) {
        sendJson(res, 400, { error: "identity query parameter is required." });
        return true;
      }
      let traits: Record<string, string | number | boolean> = {};
      const rawTraits = reqUrl.searchParams.get("traits");
      if (rawTraits) {
        try {
          traits = JSON.parse(rawTraits);
        } catch {
          // ignore malformed optional traits json
        }
      }
      sendJson(res, 200, explainUserAcrossFlags({ db, identity, traits }));
      return true;
    }

    if (method === "GET" && urlPath.startsWith("/api/parachute/agent/releases/")) {
      const flag = decodeURIComponent(urlPath.slice("/api/parachute/agent/releases/".length));
      const inbox = buildAgentInboxView(db, flag);
      const release = db.releases[flag] ? buildReleaseApiView(db.releases[flag], db) : null;
      sendJson(res, 200, { flag, release, ...inbox });
      return true;
    }

    if (method === "GET" && urlPath.startsWith("/api/parachute/releases/") && urlPath.endsWith("/stream")) {
      const flag = decodeURIComponent(
        urlPath.slice("/api/parachute/releases/".length, -"/stream".length)
      );
      const reqUrl = new URL(req.url || urlPath, "http://localhost");
      const tokenParam = reqUrl.searchParams.get("token");
      if (!verifyStreamToken(tokenParam, flag)) {
        sendJson(res, 401, { error: "Valid short-lived signed stream token is required for live SSE." });
        return true;
      }
      const allowedOrigin = resolveAllowedDashboardOrigin();
      const reqOrigin = typeof req.headers.origin === "string" ? req.headers.origin : "";
      if (reqOrigin && reqOrigin !== allowedOrigin) {
        sendJson(res, 403, { error: "Stream origin not allowed." });
        return true;
      }
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "Access-Control-Allow-Origin": allowedOrigin,
        "Vary": "Origin",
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

    if (method === "GET" && urlPath.startsWith("/api/parachute/releases/") && urlPath.endsWith("/cases")) {
      const flag = decodeURIComponent(
        urlPath.slice("/api/parachute/releases/".length, -"/cases".length)
      );
      const cases = listDecryptedCases(db, flag);
      const fnMap = loadFunctionMap();
      sendJson(res, 200, {
        flag,
        total: cases.length,
        cases: cases.slice().reverse(),
        functionMapping: fnMap[flag] ?? null,
      });
      return true;
    }

    if (method === "GET" && urlPath.startsWith("/api/parachute/releases/") && urlPath.endsWith("/export-test")) {
      const flag = decodeURIComponent(
        urlPath.slice("/api/parachute/releases/".length, -"/export-test".length)
      );
      const format = new URL(req.url ?? "", "http://x").searchParams.get("format") === "pytest" ? "pytest" : "vitest";
      const cases = listDecryptedCases(db, flag);
      if (cases.length === 0) {
        sendJson(res, 404, { error: `No captured cases for '${flag}' yet, nothing to export.` });
        return true;
      }
      try {
        // Sandbox releases have no entry in parachute.functions.json; map them to the snippet the Connect page shows.
        const base = flag.replace(/^judge_/, "").replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
        const entryOverride = isJudgeFlag(flag)
          ? { module: format === "pytest" ? `app/${flag.replace(/^judge_/, "")}.py` : `src/lib/${flag.replace(/^judge_/, "")}.ts`, current: `${base}Legacy`, next: base, language: (format === "pytest" ? "python" : "ts") as "python" | "ts" }
          : undefined;
        const out = exportRegressionTests({ flag, format, db, cases, dryRun: true, entryOverride });
        sendJson(res, 200, {
          flag,
          format,
          casesCount: cases.length,
          filename: path.basename(out.testFilePath),
          fixturesFilename: path.basename(out.fixturesFilePath),
          content: out.content,
          fixtures: out.fixturesContent,
        });
      } catch (err: any) {
        sendJson(res, 404, { error: err?.message ?? "export failed" });
      }
      return true;
    }

    if (method === "GET" && urlPath.startsWith("/api/parachute/releases/") && urlPath.endsWith("/proofs")) {
      const flag = decodeURIComponent(
        urlPath.slice("/api/parachute/releases/".length, -"/proofs".length)
      );
      const proofs = (db.proofs?.[flag] ?? []).slice().reverse();
      sendJson(res, 200, {
        flag,
        latestProof: proofs[0] ?? null,
        proofs,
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
      sendJson(res, 200, { release: buildReleaseApiView(rel, db) });
      return true;
    }

    if (method === "GET" && urlPath === "/api/parachute/project-settings") {
      if (rawKey) {
        requireScopedKey(db, rawKey, ["admin", "agent"]);
      } else {
        const sess = authenticateHumanSession(req, db, { requireCsrf: false });
        if (!sess) {
          sendJson(res, 401, { error: "Authentication required to read project settings." });
          return true;
        }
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
      sendJson(res, 200, {
        projectSettings: { ...ps, team: buildTeamView(db) },
        keys: maskedKeys,
      });
      return true;
    }

    if (method === "GET" && urlPath === "/api/parachute/audit") {
      // On the hosted demo, visitors and sandbox accounts may read the sandbox part of the audit log (read-only).
      let sandboxOnly = false;
      if (rawKey) {
        requireScopedKey(db, rawKey, ["admin", "agent"]);
      } else {
        const sess = authenticateHumanSession(req, db, { requireCsrf: false });
        if (!sess || sess.user.sandbox) {
          if (!hostedJudgeWorkspace()) {
            sendJson(res, 401, { error: "Authentication required to read audit log." });
            return true;
          }
          sandboxOnly = true;
        }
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
        if (sandboxOnly && !(item.flag && isJudgeFlag(item.flag))) return false;
        if (flagFilter && item.flag !== flagFilter) return false;
        if (categoryFilter && item.category !== categoryFilter) return false;
        return true;
      });
      sendJson(res, 200, { entries: filtered.slice(0, 200) });
      return true;
    }

    if (method === "GET" && urlPath === "/api/parachute/keys") {
      if (rawKey) {
        requireScopedKey(db, rawKey, ["admin"]);
      } else {
        const sess = authenticateHumanSession(req, db, { requireCsrf: false });
        if (!sess) {
          sendJson(res, 401, { error: "Authentication required to list API keys." });
          return true;
        }
        if (sess.user.role !== "owner") {
          sendJson(res, 403, { error: "Forbidden: Only an owner can view project API keys." });
          return true;
        }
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

    // --- Authentication, Passkey Registration & Bound Step-Up (G5) ---
    if (urlPath === "/api/parachute/auth/bootstrap") {
      if ((db.users ?? []).filter((u) => !u.sandbox).length > 0) {
        sendJson(res, 403, { error: "Owner account already exists. Sign in instead." });
        return true;
      }
      const bootSecret = (process.env.PARACHUTE_BOOTSTRAP_SECRET || "").trim();
      if (bootSecret && String(body?.bootstrapSecret || "") !== bootSecret) {
        sendJson(res, 403, { error: "PARACHUTE_BOOTSTRAP_SECRET is required to create the first owner on this deployment." });
        return true;
      }
      const username = String(body?.username || "").trim();
      const password = String(body?.password || "");
      if (username.length < 2 || password.length < 4) {
        sendJson(res, 400, { error: "Username (>= 2 chars) and password (>= 4 chars) are required." });
        return true;
      }
      if (!Array.isArray(db.users)) db.users = [];
      const user: UserAccountRecord = {
        id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        username,
        displayName: String(body?.displayName || username).trim() || username,
        email: String(body?.email || `${username.toLowerCase()}@parachute.local`).trim(),
        role: "owner",
        passwordHash: hashPassword(password),
        passkeys: [],
        createdAt: new Date().toISOString(),
      };
      db.users.push(user);
      const { rawToken, csrfToken } = createUserSession(db, user.id);
      appendAuditLog(db, {
        category: "security",
        action: "owner_bootstrapped",
        actor: user.username,
        actorRole: "owner",
        detail: `Initial owner account '${user.username}' bootstrapped`,
      });
      saveParachuteDb(db);
      sendJson(
        res,
        201,
        { ok: true, user: toPublicUser(user), csrfToken },
        buildSessionSetCookieHeaders(rawToken, csrfToken)
      );
      return true;
    }

    if (urlPath === "/api/parachute/auth/login") {
      const username = String(body?.username || "").trim();
      const password = String(body?.password || "");
      const user = (db.users ?? []).find(
        (u) =>
          u.username.toLowerCase() === username.toLowerCase() ||
          u.email.toLowerCase() === username.toLowerCase()
      );
      if (!user || !verifyPassword(password, user.passwordHash)) {
        sendJson(res, 401, { error: "Invalid username or password." });
        return true;
      }
      const { rawToken, csrfToken } = createUserSession(db, user.id);
      appendAuditLog(db, {
        category: "security",
        action: "human_login_password",
        actor: user.username,
        actorRole: user.role,
        detail: `User '${user.username}' signed in with password`,
      });
      saveParachuteDb(db);
      sendJson(
        res,
        200,
        { ok: true, user: toPublicUser(user), csrfToken },
        buildSessionSetCookieHeaders(rawToken, csrfToken)
      );
      return true;
    }

    if (urlPath === "/api/parachute/auth/logout") {
      const existing = authenticateHumanSession(req, db, { requireCsrf: false });
      if (existing) {
        authenticateHumanSession(req, db, { requireCsrf: true });
        destroyHumanSession(req, db);
        saveParachuteDb(db);
      }
      sendJson(res, 200, { ok: true }, buildClearCookieHeaders());
      return true;
    }

    if (urlPath === "/api/parachute/auth/passkey/register/options") {
      const sess = authenticateHumanSession(req, db, { requireCsrf: true });
      if (!sess) {
        sendJson(res, 401, { error: "Sign in before registering a passkey." });
        return true;
      }
      const reg = await beginPasskeyRegistration(db, sess.user, req);
      saveParachuteDb(db);
      sendJson(res, 200, reg);
      return true;
    }

    if (urlPath === "/api/parachute/auth/passkey/register/verify") {
      const sess = authenticateHumanSession(req, db, { requireCsrf: true });
      if (!sess) {
        sendJson(res, 401, { error: "Sign in before verifying passkey registration." });
        return true;
      }
      const pk = await finishPasskeyRegistration(db, sess.user, {
        challengeId: String(body?.challengeId || ""),
        response: body?.response,
        name: typeof body?.name === "string" ? body.name : undefined,
      });
      appendAuditLog(db, {
        category: "security",
        action: "passkey_registered",
        actor: sess.user.username,
        actorRole: sess.user.role,
        detail: `Registered passkey '${pk.name}' (${pk.id.slice(0, 12)}...)`,
      });
      saveParachuteDb(db);
      sendJson(res, 200, { ok: true, passkey: { id: pk.id, name: pk.name, createdAt: pk.createdAt }, user: toPublicUser(sess.user) });
      return true;
    }

    if (urlPath === "/api/parachute/auth/passkey/login/options") {
      const opts = await beginPasskeyLogin(
        db,
        typeof body?.username === "string" ? body.username : undefined,
        req
      );
      saveParachuteDb(db);
      sendJson(res, 200, opts);
      return true;
    }

    if (urlPath === "/api/parachute/auth/passkey/login/verify") {
      const loginRes = await finishPasskeyLogin(db, {
        challengeId: String(body?.challengeId || ""),
        response: body?.response,
      });
      appendAuditLog(db, {
        category: "security",
        action: "human_login_passkey",
        actor: loginRes.user.username,
        actorRole: loginRes.user.role,
        detail: `User '${loginRes.user.username}' signed in with WebAuthn passkey`,
      });
      saveParachuteDb(db);
      sendJson(
        res,
        200,
        { ok: true, user: toPublicUser(loginRes.user), csrfToken: loginRes.csrfToken },
        buildSessionSetCookieHeaders(loginRes.rawToken, loginRes.csrfToken)
      );
      return true;
    }

    if (urlPath === "/api/parachute/stream-token") {
      const flag = String(body?.flag || "").trim();
      if (!flag) {
        sendJson(res, 400, { error: "flag is required to mint a stream token." });
        return true;
      }
      const { token, expiresAt } = mintStreamToken(flag);
      const coreSseBase = (process.env.PARACHUTE_CORE_PUBLIC_URL || "").trim().replace(/\/$/, "");
      const streamUrl = coreSseBase
        ? `${coreSseBase}/api/parachute/releases/${encodeURIComponent(flag)}/stream`
        : `/api/parachute/releases/${encodeURIComponent(flag)}/stream`;
      sendJson(res, 200, { ok: true, token, expiresAt, streamUrl });
      return true;
    }

    if (urlPath === "/api/parachute/auth/passkey/step-up/options") {
      const sess = authenticateHumanSession(req, db, { requireCsrf: true });
      if (!sess) {
        sendJson(res, 401, { error: "Human login session is required for passkey step-up." });
        return true;
      }
      const flag = String(body?.flag || "").trim();
      if (!flag) {
        sendJson(res, 400, { error: "Flag name is required for passkey step-up binding." });
        return true;
      }
      const rel = ensureReleaseRecord(db, flag, 1);
      const requestedAction = String(body?.action || "settings_patch");
      let actionType = requestedAction;
      let toMode: ParachuteMode = rel.settings.mode;
      let settingsPatch: Record<string, unknown> | undefined;
      let identity: string | undefined;
      let budgetHash: string | undefined;
      let whoMovesPreviewHash: string | undefined;
      let whoMovesResult: Awaited<ReturnType<typeof computeWhoMovesPreview>> | undefined;

      if (requestedAction === "sign_budget") {
        actionType = "sign_budget";
        const spec = body?.budgetSpec;
        if (!spec || typeof spec !== "object") {
          sendJson(res, 400, { error: "budgetSpec object is required for sign_budget step-up." });
          return true;
        }
        const normalizedSpec = {
          ...spec,
          flag,
          maxExposurePct: Math.max(0, Math.min(100, Number(spec.maxExposurePct))),
        };
        budgetHash = computeBudgetHash(normalizedSpec);
        toMode = normalizedSpec.maxExposurePct > 0 ? "live" : rel.settings.mode;
        whoMovesResult = await computeWhoMovesPreview({
          flag,
          db,
          proposed: {
            mode: toMode,
            exposurePct: normalizedSpec.maxExposurePct,
            allowedSegments: normalizedSpec.allowedSegments ?? [],
            excludedSegments: normalizedSpec.excludedSegments ?? [],
          },
        });
        whoMovesPreviewHash = whoMovesResult.previewHash;
      } else if (requestedAction === "request_exposure") {
        actionType = "request_exposure";
        const targetPct = Math.max(0, Math.min(100, Number(body?.targetPct ?? 100)));
        toMode = (body?.targetMode as ParachuteMode | undefined) ?? (targetPct >= 100 ? "released" : "live");
        settingsPatch = { exposurePct: targetPct };
      } else if (requestedAction === "settings_undo") {
        actionType = "settings_undo";
        const peekPrev = rel.settingsHistory[rel.settingsHistory.length - 1];
        toMode = peekPrev?.mode ?? rel.settings.mode;
      } else if (requestedAction === "setup_shadow") {
        actionType = "setup_shadow";
        toMode = "shadow";
      } else if (
        requestedAction === "promote" ||
        requestedAction === "raise_risk" ||
        requestedAction === "unquarantine"
      ) {
        actionType = requestedAction;
        toMode = (body?.targetMode as ParachuteMode | undefined) ?? rel.settings.mode;
        identity = typeof body?.identity === "string" ? body.identity : undefined;
      } else {
        actionType = "settings_patch";
        settingsPatch =
          body?.settings && typeof body.settings === "object"
            ? (body.settings as Record<string, unknown>)
            : {};
        toMode =
          (settingsPatch.mode as ParachuteMode | undefined) ??
          (body?.targetMode as ParachuteMode | undefined) ??
          rel.settings.mode;
      }

      const preview = buildWhatChangesSummary({
        rel,
        targetMode: toMode,
        actionType,
        nextShadowSample:
          typeof settingsPatch?.shadowSample === "number" ? settingsPatch.shadowSample : undefined,
      });

      const overrideReason =
        typeof body?.overrideReason === "string" && body.overrideReason.trim()
          ? body.overrideReason.trim()
          : undefined;
      const latestProof = getLatestProofForFlag(db, flag);

      const stepUp = await beginPasskeyStepUp(
        db,
        sess.user,
        {
          flag,
          actionType,
          fromMode: rel.settings.mode,
          toMode,
          ...(settingsPatch ? { settingsPatch } : {}),
          ...(identity ? { identity } : {}),
          ...(overrideReason ? { overrideReason } : {}),
          ...(budgetHash ? { budgetHash } : {}),
          ...(whoMovesPreviewHash ? { whoMovesPreviewHash } : {}),
          summary:
            requestedAction === "sign_budget" && whoMovesResult
              ? `Sign autonomy budget up to ${body.budgetSpec.maxExposurePct}% (${whoMovesResult.movingToNextCount} moving, ${whoMovesResult.stayingCount} staying)`
              : preview.summary,
        },
        req
      );
      saveParachuteDb(db);
      sendJson(res, 201, {
        ...stepUp,
        ...preview,
        ...(whoMovesResult ? { whoMoves: whoMovesResult } : {}),
        ...(budgetHash ? { budgetHash } : {}),
        latestProof,
        approver: sess.user.username,
        approverRole: sess.user.role,
      });
      return true;
    }

    if (urlPath === "/api/parachute/keys") {
      const keyRecord = rawKey ? requireScopedKey(db, rawKey, ["admin"]) : null;
      const sess = !keyRecord ? authenticateHumanSession(req, db, { requireCsrf: true }) : null;
      if (!keyRecord && !sess) {
        sendJson(res, 401, { error: "Owner session or admin API key required." });
        return true;
      }
      if (sess && sess.user.role !== "owner") {
        sendJson(res, 403, { error: "Forbidden: Only an owner can create API keys." });
        return true;
      }
      const actor = sess?.user.username || keyRecord?.name || "admin-key";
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
        actor,
        actorRole: sess?.user.role || "admin-key",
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
      const keyRecord = rawKey ? requireScopedKey(db, rawKey, ["admin"]) : null;
      const sess = !keyRecord ? authenticateHumanSession(req, db, { requireCsrf: true }) : null;
      if (!keyRecord && !sess) {
        sendJson(res, 401, { error: "Owner session or admin API key required." });
        return true;
      }
      if (sess && sess.user.role !== "owner") {
        sendJson(res, 403, { error: "Forbidden: Only an owner can revoke API keys." });
        return true;
      }
      const actor = sess?.user.username || keyRecord?.name || "admin-key";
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
        actor,
        actorRole: sess?.user.role || "admin-key",
        detail: `Revoked key '${found.name}' (${found.scope})`,
      });
      saveParachuteDb(db);
      sendJson(res, 200, { ok: true, id: found.id, revokedAt: found.revokedAt });
      return true;
    }

    if (urlPath === "/api/parachute/project-settings") {
      const keyRecord = rawKey ? requireScopedKey(db, rawKey, ["admin"]) : null;
      const sess = !keyRecord ? authenticateHumanSession(req, db, { requireCsrf: true }) : null;
      if (!keyRecord && !sess) {
        sendJson(res, 401, { error: "Owner session or admin API key required." });
        return true;
      }
      if (sess && sess.user.role !== "owner") {
        sendJson(res, 403, { error: "Forbidden: Only an owner can update project settings." });
        return true;
      }
      const actor = sess?.user.username || keyRecord?.name || "admin-key";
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
        actor,
        actorRole: sess?.user.role || "admin-key",
        detail: body?.testNotification
          ? `Tested project notifications (Slack=${Boolean(ps.notifications.slackWebhookUrl)}, GitHub=${Boolean(ps.notifications.githubCommentsEnabled)})`
          : `Updated Flagsmith (${ps.flagsmithMode}: ${ps.flagsmithApiUrl}) and notification settings`,
      });
      saveParachuteDb(db);
      sendJson(res, 200, { ok: true, projectSettings: { ...ps, team: buildTeamView(db) } });
      return true;
    }

    if (urlPath === "/api/parachute/project-settings/team") {
      // Strictly requires authenticated Owner session + CSRF (never API keys, never localhost, never non-owners)
      const sess = authenticateHumanSession(req, db, { requireCsrf: true });
      if (!sess) {
        sendJson(res, 401, { error: "Human owner session required to manage team accounts." });
        return true;
      }
      if (sess.user.role !== "owner") {
        sendJson(res, 403, { error: "Forbidden: Only an owner can add members or change roles." });
        return true;
      }
      if (!Array.isArray(db.users)) db.users = [];
      const ps = ensureProjectSettings(db);

      if (body?.member && typeof body.member.name === "string") {
        const username = String(body.member.username || body.member.name)
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9_.-]/g, "");
        const password = String(body.member.password || "");
        if (username.length < 2 || password.length < 4) {
          sendJson(res, 400, { error: "Member username (>= 2 chars) and initial password (>= 4 chars) are required." });
          return true;
        }
        if (db.users.some((u) => u.username.toLowerCase() === username)) {
          sendJson(res, 409, { error: `Username '${username}' already exists.` });
          return true;
        }
        const role =
          body.member.role === "owner" ||
            body.member.role === "approver" ||
            body.member.role === "viewer"
            ? body.member.role
            : "viewer";
        const newUser: UserAccountRecord = {
          id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          username,
          displayName: body.member.name.trim() || username,
          email: String(body.member.email || `${username}@parachute.local`).trim(),
          role,
          passwordHash: hashPassword(password),
          passkeys: [],
          createdAt: new Date().toISOString(),
        };
        db.users.push(newUser);
        appendAuditLog(db, {
          category: "team",
          action: "team_member_added",
          actor: sess.user.username,
          actorRole: "owner",
          detail: `Owner '${sess.user.username}' created user '${newUser.username}' with role '${newUser.role}'`,
        });
      } else if (
        typeof body?.memberId === "string" &&
        (body?.role === "owner" || body?.role === "approver" || body?.role === "viewer")
      ) {
        const target = db.users.find((u) => u.id === body.memberId);
        if (!target) {
          sendJson(res, 404, { error: "User account not found." });
          return true;
        }
        const ownerCount = db.users.filter((u) => u.role === "owner").length;
        if (target.role === "owner" && body.role !== "owner" && ownerCount <= 1) {
          sendJson(res, 400, { error: "Cannot demote the last remaining owner." });
          return true;
        }
        target.role = body.role;
        appendAuditLog(db, {
          category: "team",
          action: "team_role_changed",
          actor: sess.user.username,
          actorRole: "owner",
          detail: `Owner '${sess.user.username}' changed role of '${target.username}' to '${target.role}'`,
        });
      } else {
        sendJson(res, 400, { error: "Expected member creation payload or { memberId, role }." });
        return true;
      }
      ps.updatedAt = new Date().toISOString();
      saveParachuteDb(db);
      sendJson(res, 200, { ok: true, projectSettings: { ...ps, team: buildTeamView(db) } });
      return true;
    }

    if (urlPath === "/api/parachute/connect/test-event") {
      const keyRecord = rawKey ? requireScopedKey(db, rawKey, ["admin", "ingest"]) : null;
      const sess = !keyRecord ? authenticateHumanSession(req, db, { requireCsrf: true }) : null;
      if (!keyRecord && !sess) {
        sendJson(res, 401, { error: "Authenticated session or ingest/admin API key required." });
        return true;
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

      // Deprecated G5-vulnerable endpoint permanently disabled
      if (rest.endsWith("/confirmations")) {
        sendJson(res, 403, {
          error:
            "Forbidden: localhost / approver-name /confirmations endpoint has been permanently removed (G5). Risk-raising actions require a logged-in human session + WebAuthn passkey step-up assertion.",
        });
        return true;
      }

      if (rest.endsWith("/who-moves")) {
        const flag = decodeURIComponent(rest.slice(0, -"/who-moves".length));
        const keyRecord = rawKey ? requireScopedKey(db, rawKey, ["agent", "admin"]) : null;
        const sess = !keyRecord ? authenticateHumanSession(req, db, { requireCsrf: false }) : null;
        if (!keyRecord && !sess && !db.releases[flag]) {
          // allow logged-out preview if flag already exists or require auth for unknown creation
        }
        const preview = await computeWhoMovesPreview({
          flag,
          db,
          proposed: {
            mode: (body?.mode as ParachuteMode | undefined) ?? (Number(body?.exposurePct ?? 0) > 0 ? "live" : "off"),
            exposurePct: Number(body?.exposurePct ?? 100),
            allowedSegments: Array.isArray(body?.allowedSegments) ? body.allowedSegments : [],
            excludedSegments: Array.isArray(body?.excludedSegments) ? body.excludedSegments : [],
          },
          identities: Array.isArray(body?.identities) ? body.identities : undefined,
        });
        sendJson(res, 200, { ok: true, whoMoves: preview });
        return true;
      }

      if (rest.endsWith("/budget/sign")) {
        const flag = decodeURIComponent(rest.slice(0, -"/budget/sign".length));
        const sess = authenticateHumanSession(req, db, { requireCsrf: true });
        if (!sess) {
          sendJson(res, 401, { error: "G7 violation: authenticated owner/approver session required to sign budget." });
          return true;
        }
        if (!body?.budgetSpec || typeof body.budgetSpec !== "object") {
          sendJson(res, 400, { error: "budgetSpec is required." });
          return true;
        }
        const budget = await signAutonomyBudget({
          db,
          sync: syncAdapter,
          flag,
          spec: body.budgetSpec,
          sessionUser: sess.user,
          passkeyAssertion: body?.passkeyAssertion,
        });
        saveParachuteDb(db);
        sendJson(res, 200, { ok: true, budget, release: buildReleaseApiView(db.releases[flag], db) });
        return true;
      }

      if (rest.endsWith("/exposure")) {
        const flag = decodeURIComponent(rest.slice(0, -"/exposure".length));
        const keyRecord = rawKey ? requireScopedKey(db, rawKey, ["browser", "ingest", "agent", "admin"]) : null;
        const sess = !keyRecord ? authenticateHumanSession(req, db, { requireCsrf: true }) : null;
        if (!keyRecord && !sess) {
          sendJson(res, 401, { error: "Human login session or API key required." });
          return true;
        }
        if (keyRecord) {
          assertKeyOwnsFlag(keyRecord, flag, db.releases[flag]?.projectId);
        }
        const policyInterface =
          keyRecord?.name?.toLowerCase().includes("github") || keyRecord?.name?.toLowerCase().includes("action")
            ? ("github_action" as const)
            : ("dashboard" as const);
        const policyRes = await enforceUnifiedExposurePolicy({
          interfaceName: policyInterface,
          db,
          sync: syncAdapter,
          flag,
          targetPct: Number(body?.targetPct ?? 0),
          targetMode: body?.targetMode,
          allowedSegments: Array.isArray(body?.allowedSegments) ? body.allowedSegments : undefined,
          excludedSegments: Array.isArray(body?.excludedSegments) ? body.excludedSegments : undefined,
          keyRecord,
          sessionUser: sess?.user ?? null,
          passkeyAssertion: body?.passkeyAssertion,
          overrideReason: typeof body?.overrideReason === "string" ? body.overrideReason : undefined,
          dashboardBaseUrl: agentOpts.dashboardBaseUrl,
        });
        saveParachuteDb(db);
        const expRes = policyRes.exposureResult;
        sendJson(res, policyRes.applied ? 200 : 403, {
          ok: policyRes.applied,
          applied: policyRes.applied,
          status: policyRes.status,
          flag,
          fromPct: expRes?.fromPct ?? policyRes.exposurePct,
          toPct: expRes?.toPct ?? policyRes.exposurePct,
          reason: policyRes.reason,
          approvalUrl: policyRes.approvalUrl,
          budget: expRes?.budget,
          whoMoves: expRes?.whoMoves,
          verification: expRes?.verification,
          release: db.releases[flag] ? buildReleaseApiView(db.releases[flag], db) : null,
        });
        return true;
      }

      if (rest.endsWith("/cases/purge")) {
        const flag = decodeURIComponent(rest.slice(0, -"/cases/purge".length));
        const keyRecord = rawKey ? requireScopedKey(db, rawKey, ["agent", "admin"]) : null;
        const sess = !keyRecord ? authenticateHumanSession(req, db, { requireCsrf: true }) : null;
        if (!keyRecord && !sess) {
          sendJson(res, 401, { error: "Human login session or agent/admin API key required." });
          return true;
        }
        const purged = purgeExpiredCasesSync(db, flag);
        saveParachuteDb(db);
        sendJson(res, 200, { ok: true, purged });
        return true;
      }

      if (rest.endsWith("/settings/undo")) {
        const flag = decodeURIComponent(rest.slice(0, -"/settings/undo".length));
        const keyRecord = rawKey ? requireScopedKey(db, rawKey, ["admin"]) : null;
        const sess = !keyRecord ? authenticateHumanSession(req, db, { requireCsrf: true }) : null;
        if (!keyRecord && !sess) {
          sendJson(res, 401, { error: "Human login session or admin API key required." });
          return true;
        }
        const reverted = await undoReleaseSettings({
          db,
          sync: syncAdapter,
          flag,
          keyRecord,
          sessionUser: sess?.user ?? null,
          passkeyAssertion: body?.passkeyAssertion,
          overrideReason: typeof body?.overrideReason === "string" ? body.overrideReason : undefined,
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
        const sess = !keyRecord ? authenticateHumanSession(req, db, { requireCsrf: true }) : null;
        if (!keyRecord && !sess) {
          sendJson(res, 401, { error: "Human login session or API key required." });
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
          sessionUser: sess?.user ?? null,
          passkeyAssertion: body?.passkeyAssertion,
          overrideReason: typeof body?.overrideReason === "string" ? body.overrideReason : undefined,
        });
        saveParachuteDb(db);
        sendJson(res, 200, { ok: true, settings });
        return true;
      }

      if (rest.endsWith("/actions")) {
        const flag = decodeURIComponent(rest.slice(0, -"/actions".length));
        const keyRecord = rawKey ? requireScopedKey(db, rawKey, ["agent", "admin"]) : null;
        const sess = !keyRecord ? authenticateHumanSession(req, db, { requireCsrf: true }) : null;
        if (!keyRecord && !sess) {
          sendJson(res, 401, { error: "Human login session or API key required." });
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
          sessionUser: sess?.user ?? null,
          passkeyAssertion: body?.passkeyAssertion,
          overrideReason: typeof body?.overrideReason === "string" ? body.overrideReason : undefined,
          reason: typeof body?.reason === "string" ? body.reason : undefined,
          identity: typeof body?.identity === "string" ? body.identity : undefined,
          trait: typeof body?.trait === "string" ? body.trait : undefined,
          value: body?.value !== undefined ? String(body.value) : undefined,
          targetMode: body?.targetMode,
        });
        saveParachuteDb(db);
        sendJson(res, 200, { ok: true, release: buildReleaseApiView(rel, db) });
        return true;
      }
    }

    if (urlPath === "/api/parachute/proofs") {
      const keyRecord = rawKey ? requireScopedKey(db, rawKey, ["agent", "admin"]) : null;
      const sess = !keyRecord ? authenticateHumanSession(req, db, { requireCsrf: true }) : null;
      if (!keyRecord && !sess) {
        sendJson(res, 401, { error: "Human login session or agent/admin API key required." });
        return true;
      }
      const flag = String(body?.flag || "").trim();
      if (!flag) {
        sendJson(res, 400, { error: "flag is required." });
        return true;
      }
      ensureReleaseRecord(db, flag, keyRecord?.projectId ?? 1);
      const totalReal = Number(body?.totalReal ?? 0);
      const realPassed = Number(body?.realPassed ?? 0);
      const totalSynthetic = Number(body?.totalSynthetic ?? 0);
      const syntheticMismatches = Number(body?.syntheticMismatches ?? 0);
      const passed =
        typeof body?.passed === "boolean"
          ? body.passed
          : realPassed >= totalReal && syntheticMismatches === 0;
      const proof = recordProofRun(db, {
        id: String(body?.id || crypto.randomUUID()),
        flag,
        ...(body?.commitSha ? { commitSha: String(body.commitSha) } : {}),
        ...(body?.branch ? { branch: String(body.branch) } : {}),
        ...(body?.ref ? { ref: String(body.ref) } : {}),
        totalReal,
        realPassed,
        totalSynthetic,
        syntheticMismatches,
        passed,
        summaryText:
          typeof body?.summaryText === "string" && body.summaryText.trim()
            ? body.summaryText.trim()
            : `Proof: ${realPassed}/${totalReal} real cases · ${totalSynthetic} synthetic · ${Math.max(0, totalReal - realPassed) + syntheticMismatches} mismatches`,
        runnerDurationMs: Number(body?.runnerDurationMs ?? 0),
        createdAt: new Date().toISOString(),
        ...(Array.isArray(body?.caseResults) ? { caseResults: body.caseResults.slice(0, 50) } : {}),
      });
      saveParachuteDb(db);
      sendJson(res, 201, { ok: true, proof });
      return true;
    }

    if (urlPath === "/api/parachute/agent/plan") {
      const keyRecord = rawKey ? requireScopedKey(db, rawKey, ["agent", "admin"]) : null;
      const sess = !keyRecord ? authenticateHumanSession(req, db, { requireCsrf: true }) : null;
      if (!keyRecord && !sess) {
        sendJson(res, 401, { error: "Human login session or agent/admin API key required." });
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

    if (urlPath === "/api/parachute/agent/feedback") {
      const keyRecord = rawKey ? requireScopedKey(db, rawKey, ["agent", "admin"]) : null;
      const sess = !keyRecord ? authenticateHumanSession(req, db, { requireCsrf: true }) : null;
      if (!keyRecord && !sess) {
        sendJson(res, 401, { error: "Human login session or API key required to submit feedback." });
        return true;
      }
      const rating = body?.rating === "up" || body?.rating === "down" ? body.rating : null;
      const targetId = typeof body?.targetId === "string" ? body.targetId.trim() : "";
      const flag = typeof body?.flag === "string" ? body.flag.trim() : "general";
      if (!rating || !targetId) {
        sendJson(res, 400, { error: "targetId and rating ('up'|'down') are required." });
        return true;
      }
      const actor = sess?.user.username || keyRecord?.name || "human";
      const out = recordAgentFeedback(db, {
        targetId,
        flag,
        rating,
        note: typeof body?.note === "string" ? body.note : undefined,
        pattern: typeof body?.pattern === "string" ? body.pattern : undefined,
        actor,
      });
      saveParachuteDb(db);
      sendJson(res, 200, { ok: true, ...out, learnings: ensureAgentState(db).learnings ?? [] });
      return true;
    }

    if (urlPath === "/api/parachute/agent/learnings") {
      const keyRecord = rawKey ? requireScopedKey(db, rawKey, ["admin", "agent"]) : null;
      const sess = !keyRecord ? authenticateHumanSession(req, db, { requireCsrf: true }) : null;
      if (!keyRecord && !sess) {
        sendJson(res, 401, { error: "Human login session or admin API key required to edit repo learnings." });
        return true;
      }
      const pattern = typeof body?.pattern === "string" ? body.pattern.trim() : "";
      if (!pattern) {
        sendJson(res, 400, { error: "pattern is required." });
        return true;
      }
      const rule = upsertRepoLearningRule(db, {
        id: typeof body?.id === "string" ? body.id : undefined,
        pattern,
        kind: body?.kind,
        reason: typeof body?.reason === "string" ? body.reason : undefined,
        active: typeof body?.active === "boolean" ? body.active : true,
        updatedBy: sess?.user.username || keyRecord?.name || "human",
      });
      saveParachuteDb(db);
      sendJson(res, 200, { ok: true, rule, learnings: ensureAgentState(db).learnings ?? [] });
      return true;
    }

    if (urlPath.startsWith("/api/parachute/judge/") && urlPath !== "/api/parachute/judge/review-pr") {
      if (!judgeEnabled()) {
        sendJson(res, 404, { error: "Judge Mode is not enabled on this deployment." });
        return true;
      }
      const xff = req.headers["x-forwarded-for"];
      const ip = (Array.isArray(xff) ? xff[0] : xff)?.split(",")[0]?.trim() || req.socket?.remoteAddress || "anonymous";
      try {
        if (method === "POST" && (urlPath === "/api/parachute/judge/story/next" || urlPath === "/api/parachute/judge/story/reset")) {
          if (!checkStoryRate(ip)) {
            sendJson(res, 429, { error: "Rate limit: please slow down (sandbox story)." });
            return true;
          }
          maybeAutoReset(db);
          if (urlPath.endsWith("/reset")) {
            resetJudgeSandbox(db);
            if (hostedJudgeWorkspace()) await ensureJudgeWorkspace(db);
          } else await advanceStory(db, syncAdapter);
          saveParachuteDb(db);
          sendJson(res, 200, await storyView(db));
          return true;
        }
        if (method === "POST" && urlPath === "/api/parachute/judge/connect") {
          const out = await connectSandboxFlag(db, syncAdapter, String(body?.name ?? ""), ip);
          saveParachuteDb(db);
          sendJson(res, out.created ? 201 : 200, { ok: true, ...out });
          return true;
        }
        if (method === "POST" && urlPath === "/api/parachute/judge/approve") {
          // Human approval of the story budget with a click (sandbox only). Visitors without a session get a demo account.
          const sess = authenticateHumanSession(req, db, { requireCsrf: false });
          let user = sess?.user;
          let cookies: string[] | undefined;
          if (!user) {
            const acct = createSandboxAccount(db, ip);
            user = acct.user;
            cookies = buildSessionSetCookieHeaders(acct.rawToken, acct.csrfToken);
          }
          const flagArg = typeof body?.flag === "string" ? body.flag : undefined;
          const specArg = body?.budgetSpec && typeof body.budgetSpec === "object" ? body.budgetSpec : undefined;
          await approveStoryBudget(db, syncAdapter, user, flagArg, specArg);
          saveParachuteDb(db);
          sendJson(res, 200, await storyView(db), cookies);
          return true;
        }
        if (method === "POST" && urlPath === "/api/parachute/judge/agent") {
          const out = await runSandboxAgent(db, syncAdapter, String(body?.command ?? ""), String(body?.flag ?? ""), ip);
          saveParachuteDb(db);
          sendJson(res, 200, { ok: true, ...out });
          return true;
        }
        if (method === "POST" && urlPath === "/api/parachute/judge/traffic") {
          const out = await sendSandboxTraffic(db, syncAdapter, String(body?.flag ?? ""), String(body?.scenario ?? ""), ip);
          saveParachuteDb(db);
          sendJson(res, 200, { ok: true, ...out });
          return true;
        }
        if (method === "POST" && urlPath === "/api/parachute/judge/sandbox/signup") {
          const acct = createSandboxAccount(db, ip);
          saveParachuteDb(db);
          sendJson(res, 201, { ok: true, user: toPublicUser(acct.user), csrfToken: acct.csrfToken }, buildSessionSetCookieHeaders(acct.rawToken, acct.csrfToken));
          return true;
        }
      } catch (e) {
        if (e instanceof JudgeError) {
          saveParachuteDb(db);
          sendJson(res, e.status, { error: e.message });
          return true;
        }
        throw e;
      }
    }

    if (urlPath === "/api/parachute/judge/review-pr") {
      const prUrl = typeof body?.prUrl === "string" ? body.prUrl.trim() : "";
      if (!prUrl) {
        sendJson(res, 400, { error: "prUrl is required (e.g. https://github.com/owner/repo/pull/123)." });
        return true;
      }
      const xff = req.headers["x-forwarded-for"];
      const visitorIp =
        (Array.isArray(xff) ? xff[0] : xff)?.split(",")[0]?.trim() ||
        req.socket?.remoteAddress ||
        "anonymous";
      const result = await reviewPublicPullRequestReadOnly({
        prUrl,
        visitorIp,
        aiDeps: agentOpts.aiDeps,
      });
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }

    if (urlPath === "/api/parachute/agent/chat") {
      const keyRecord = rawKey ? requireScopedKey(db, rawKey, ["agent", "admin", "ingest"]) : null;
      const sess = !keyRecord ? authenticateHumanSession(req, db, { requireCsrf: true }) : null;
      if (!keyRecord && !sess) {
        sendJson(res, 401, { error: "Human login session or API key required." });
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
      const sess = !keyRecord ? authenticateHumanSession(req, db, { requireCsrf: true }) : null;
      if (!keyRecord && !sess) {
        sendJson(res, 401, { error: "Human login session or agent/admin API key required." });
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
            keyRecord,
            sessionUser: sess?.user ?? null,
            passkeyAssertion: body?.passkeyAssertion,
            overrideReason: typeof body?.overrideReason === "string" ? body.overrideReason : undefined,
          },
          agentOpts
        );
        saveParachuteDb(db);
        sendJson(res, 200, {
          ok: true,
          proposal,
          release: db.releases[flag] ? buildReleaseApiView(db.releases[flag], db) : null,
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
        const actor = sess?.user.username || keyRecord?.name || "human";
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
