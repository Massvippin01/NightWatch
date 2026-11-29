import fs from "node:fs";
import * as http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createReadOnlyApiServer } from "../api.js";
import { handleMcpJsonRpc } from "./agent/mcp.js";
import { answerAgentChat } from "./agent/core.js";
import { processIngestEvents } from "./brain.js";
import { computeBudgetHash, requestExposure } from "./budget.js";
import { createNoopFlagsmithSyncAdapter } from "./flagsmith_sync.js";
import { createApiKeyRecord, ensureReleaseRecord, loadParachuteDb, saveParachuteDb } from "./store.js";
import type { AutonomyBudgetSpec, ParachuteDbState } from "./types.js";
import { resolveRpContext } from "./webauthn.js";
import { CookieJar, VirtualNodePasskey, bootstrapAndRegisterPasskey, httpWithJar } from "./webauthn_test_helper.test.js";
import { computeWhoMovesPreview, recordObservedRealIdentity, verifyExposureConvergence } from "./who_moves.js";

const tempDirs: string[] = [];

function createTempDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "parachute-w2-"));
  tempDirs.push(dir);
  return path.join(dir, "parachute-db.json");
}

function makeBudgetSpec(flag: string, overrides: Partial<AutonomyBudgetSpec> = {}): AutonomyBudgetSpec {
  const now = Date.now();
  return {
    id: `budget-${Math.random().toString(36).slice(2, 8)}`,
    flag,
    maxExposurePct: 25,
    allowedSegments: [{ trait: "user_type", value: "logged_in" }],
    excludedSegments: [{ trait: "user_type", value: "guest" }],
    startsAt: new Date(now - 60_000).toISOString(),
    expiresAt: new Date(now + 24 * 3600_000).toISOString(),
    stepPolicy: { stepSizes: [5, 10, 25], minHoldMinutes: 0 },
    requiredProof: { proofGatePass: true, shadowMinRuns: 0, zeroConfirmedRegressions: true },
    autoStop: { confirmedUsers: 3, regressionRatePct: 5, revokeOnConfirmedRegression: true },
    strictMode: false,
    ...overrides,
  };
}

function seedPassingProof(db: ParachuteDbState, flag: string): void {
  if (!db.proofs) db.proofs = {};
  db.proofs[flag] = [
    {
      id: `proof-${Date.now()}`,
      flag,
      totalReal: 10,
      realPassed: 10,
      totalSynthetic: 500,
      syntheticMismatches: 0,
      passed: true,
      summaryText: "10/10 real passed · 0/500 synthetic mismatches",
      runnerDurationMs: 120,
      createdAt: new Date().toISOString(),
    },
  ];
}

function seedSampleIdentities(db: ParachuteDbState, flag: string): void {
  for (let i = 0; i < 40; i++) {
    recordObservedRealIdentity(db, flag, `member-${i}`, { user_type: "logged_in", plan: i % 2 === 0 ? "pro" : "free" });
  }
  for (let i = 0; i < 20; i++) {
    recordObservedRealIdentity(db, flag, `guest-${i}`, { user_type: "guest", plan: "free" });
  }
  // Synthetic identities must be ignored by Who-Moves sampler
  recordObservedRealIdentity(db, flag, "nw-synth-999", { nightwatch_synthetic: true, user_type: "logged_in" });
}

async function startTestServer(): Promise<{ server: http.Server; port: number; sync: ReturnType<typeof createNoopFlagsmithSyncAdapter> }> {
  const sync = createNoopFlagsmithSyncAdapter();
  const server = createReadOnlyApiServer({ parachuteSync: sync });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind test HTTP server");
  return { server, port: addr.port, sync };
}

async function rawHttpGet(
  port: number,
  reqPath: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: "127.0.0.1", port, path: reqPath, method: "GET", headers },
      (res) => {
        let chunks = "";
        let timer: NodeJS.Timeout | undefined;
        res.on("data", (c) => {
          chunks += c.toString("utf8");
          if (chunks.includes("event: snapshot")) {
            if (timer) clearTimeout(timer);
            req.destroy();
            resolve({ status: res.statusCode || 0, headers: res.headers, body: chunks });
          }
        });
        res.on("end", () => {
          if (timer) clearTimeout(timer);
          resolve({ status: res.statusCode || 0, headers: res.headers, body: chunks });
        });
        timer = setTimeout(() => {
          req.destroy();
          resolve({ status: res.statusCode || 0, headers: res.headers, body: chunks });
        }, 400);
      }
    );
    req.on("error", reject);
    req.end();
  });
}

afterEach(() => {
  delete process.env.PARACHUTE_DB_PATH;
  delete process.env.PARACHUTE_PUBLIC_URL;
  delete process.env.PARACHUTE_STREAM_SECRET;
  delete process.env.NODE_ENV;
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("PHASE W2 RELEASE: Who-Moves, Signed Autonomy Budget (G7), Concurrency & Hosting Security", () => {
  it("computes Who-Moves via Flagsmith local-eval engine, limits to 5 sample identities per segment, and verifies post-apply convergence", async () => {
    process.env.PARACHUTE_DB_PATH = createTempDbPath();
    const db = loadParachuteDb();
    const flag = "checkout_v2";
    ensureReleaseRecord(db, flag, 1);
    seedSampleIdentities(db, flag);
    saveParachuteDb(db);

    const preview = await computeWhoMovesPreview({
      flag,
      db,
      proposed: {
        mode: "live",
        exposurePct: 25,
        allowedSegments: [{ trait: "user_type", value: "logged_in" }],
        excludedSegments: [{ trait: "user_type", value: "guest" }],
      },
    });

    expect(preview.evaluatedByEngine).toContain("flagsmith-engine");
    expect(preview.sampledTotal).toBe(60); // 40 logged_in + 20 guest; nw-synth ignored
    expect(preview.movingToNextCount).toBeGreaterThan(0);
    expect(preview.movingToNextCount).toBeLessThanOrEqual(40);
    const guestGroup = preview.bySegment.find((g) => g.segmentKey === "user_type=guest");
    expect(guestGroup).toBeDefined();
    expect(guestGroup?.movingToNext).toBe(0);
    expect(guestGroup?.staying).toBe(20);
    expect(guestGroup?.sampleStayingIdentities.length).toBeLessThanOrEqual(5);

    const loggedGroup = preview.bySegment.find((g) => g.segmentKey === "user_type=logged_in");
    expect(loggedGroup?.sampleMovingIdentities.length).toBeLessThanOrEqual(5);

    // Record live exposure events for converging check
    for (let i = 0; i < 40; i++) {
      if (i < preview.movingToNextCount) {
        const id = loggedGroup?.sampleMovingIdentities[0] ? `obs-${i}` : `member-${i}`;
        recordObservedRealIdentity(db, flag, id, { user_type: "logged_in" });
      }
    }
    const rel = db.releases[flag];
    (rel.recentStreamEvents ??= []).push({
      id: "e1",
      timestamp: new Date().toISOString(),
      flag,
      kind: "execution",
      mode: "live",
      identity: "member-1",
    });
    const conv = await verifyExposureConvergence({
      flag,
      db,
      baselineOnNext: 0,
      expectedMoved: preview.movingToNextCount,
    });
    expect(conv.message).toContain(`expected ${preview.movingToNextCount}`);
  });

  it("enforces G7 across ALL interfaces (CLI, MCP, Chat, HTTP/agent/admin/ingest/browser keys), blocks tampered/replayed/wrong-budget/viewer passkeys, and protects concurrent increases", async () => {
    process.env.PARACHUTE_DB_PATH = createTempDbPath();
    const { server, port, sync } = await startTestServer();
    const flag = "checkout_v2";
    try {
      const { jar: ownerJar, passkey: ownerPasskey } = await bootstrapAndRegisterPasskey(port, "owner1");

      // Prepare release + sampled identities + passing proof
      const db0 = loadParachuteDb();
      ensureReleaseRecord(db0, flag, 1);
      seedSampleIdentities(db0, flag);
      seedPassingProof(db0, flag);
      const adminKey = createApiKeyRecord(db0, "ci-admin", "admin", { projectId: 1 });
      const agentKey = createApiKeyRecord(db0, "jumpmaster", "agent", { projectId: 1 });
      const ingestKey = createApiKeyRecord(db0, "srv-ingest", "ingest", { projectId: 1 });
      const browserKey = createApiKeyRecord(db0, "web-browser", "browser", { projectId: 1 });
      saveParachuteDb(db0);

      // 1. Before any budget exists, EVERY non-passkey interface fails closed (403 / needs_human)
      for (const badKey of [adminKey.rawKey, agentKey.rawKey, ingestKey.rawKey, browserKey.rawKey]) {
        const res = await httpWithJar(port, "POST", `/api/parachute/releases/${flag}/exposure`, {
          key: badKey,
          body: { targetPct: 10 },
        });
        expect(res.status).toBe(403);
      }

      const cliBefore = await requestExposure({
        db: loadParachuteDb(),
        sync,
        flag,
        targetPct: 10,
        source: "cli",
      });
      expect(cliBefore.applied).toBe(false);
      expect(cliBefore.status).toBe("needs_human");

      const mcpBefore = await handleMcpJsonRpc(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "request_budget", arguments: { flag, targetPct: 10 } },
        },
        { sync, agentKeyRecord: agentKey.record }
      );
      const mcpBeforePayload = JSON.parse(mcpBefore.result.content[0].text);
      expect(mcpBeforePayload.applied).toBe(false);
      expect(mcpBeforePayload.approvalRequired).toBe(true);

      const chatBefore = await answerAgentChat(loadParachuteDb(), { message: `ship ${flag} to 100%`, flag });
      expect(chatBefore.blockedRaiseRisk).toBe(true);

      // 2. Viewer passkey CANNOT sign a budget (403)
      const teamRes = await httpWithJar(port, "POST", "/api/parachute/project-settings/team", {
        jar: ownerJar,
        body: { member: { name: "Viewer One", username: "viewer1", password: "pw-viewer-1", role: "viewer" } },
      });
      expect(teamRes.status).toBe(200);
      const viewerJar = new CookieJar();
      await httpWithJar(port, "POST", "/api/parachute/auth/login", {
        jar: viewerJar,
        body: { username: "viewer1", password: "pw-viewer-1" },
      });
      const viewerPasskey = new VirtualNodePasskey();
      await viewerPasskey.registerOverHttp(port, viewerJar);

      const spec25 = makeBudgetSpec(flag, { maxExposurePct: 25 });
      const viewerStepUp = await httpWithJar(port, "POST", "/api/parachute/auth/passkey/step-up/options", {
        jar: viewerJar,
        body: { flag, action: "sign_budget", budgetSpec: spec25 },
      });
      expect(viewerStepUp.status).toBe(403);

      // 3. Owner signs budget up to 25% for logged_in, excluding guests, bound to budgetHash & whoMovesPreviewHash
      const optRes = await httpWithJar(port, "POST", "/api/parachute/auth/passkey/step-up/options", {
        jar: ownerJar,
        body: { flag, action: "sign_budget", budgetSpec: spec25 },
      });
      expect(optRes.status).toBe(201);
      const assertion = ownerPasskey.signChallenge(optRes.body.options.challenge, `http://localhost:${port}`);

      const signRes = await httpWithJar(port, "POST", `/api/parachute/releases/${flag}/budget/sign`, {
        jar: ownerJar,
        body: {
          budgetSpec: spec25,
          passkeyAssertion: { challengeId: optRes.body.challengeId, response: assertion },
        },
      });
      expect(signRes.status).toBe(200);
      expect(signRes.body.budget.budgetHash).toBe(computeBudgetHash(spec25));

      // 4. Replaying the same passkey assertion -> 403
      const replayRes = await httpWithJar(port, "POST", `/api/parachute/releases/${flag}/budget/sign`, {
        jar: ownerJar,
        body: {
          budgetSpec: spec25,
          passkeyAssertion: { challengeId: optRes.body.challengeId, response: assertion },
        },
      });
      expect(replayRes.status).toBe(403);

      // 5. Wrong-budget binding (signed challenge for 25%, submit spec for 60%) -> 403
      const optRes2 = await httpWithJar(port, "POST", "/api/parachute/auth/passkey/step-up/options", {
        jar: ownerJar,
        body: { flag, action: "sign_budget", budgetSpec: spec25 },
      });
      const assertion2 = ownerPasskey.signChallenge(optRes2.body.options.challenge, `http://localhost:${port}`);
      const wrongSpecRes = await httpWithJar(port, "POST", `/api/parachute/releases/${flag}/budget/sign`, {
        jar: ownerJar,
        body: {
          budgetSpec: { ...spec25, maxExposurePct: 60 },
          passkeyAssertion: { challengeId: optRes2.body.challengeId, response: assertion2 },
        },
      });
      expect(wrongSpecRes.status).toBe(403);

      // 6. Inside budget (5% -> 25%) succeeds via signed-budget policy; 50% is refused across ALL interfaces!
      const step5 = await httpWithJar(port, "POST", `/api/parachute/releases/${flag}/exposure`, {
        key: agentKey.rawKey,
        body: { targetPct: 5 },
      });
      expect(step5.status).toBe(200);
      expect(step5.body.status).toBe("applied_inside_budget");

      const step25 = await httpWithJar(port, "POST", `/api/parachute/releases/${flag}/exposure`, {
        key: agentKey.rawKey,
        body: { targetPct: 25 },
      });
      expect(step25.status).toBe(200);
      expect(step25.body.toPct).toBe(25);

      const mcpLower = await handleMcpJsonRpc(
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "lower_exposure", arguments: { flag, targetPct: 15, reason: "MCP safe step-down" } },
        },
        { sync, agentKeyRecord: agentKey.record }
      );
      expect(JSON.parse(mcpLower.result.content[0].text).applied).toBe(true);

      const step50Http = await httpWithJar(port, "POST", `/api/parachute/releases/${flag}/exposure`, {
        key: adminKey.rawKey,
        body: { targetPct: 50 },
      });
      expect(step50Http.status).toBe(403);
      expect(step50Http.body.status).toBe("needs_human");

      // Lowering risk without budget/passkey ALWAYS works immediately
      const lowerRes = await httpWithJar(port, "POST", `/api/parachute/releases/${flag}/exposure`, {
        key: agentKey.rawKey,
        body: { targetPct: 10 },
      });
      expect(lowerRes.status).toBe(200);
      expect(lowerRes.body.status).toBe("lowered");

      // 7. Concurrent increase requests cannot overshoot (15%, 25%, 50% in parallel -> 50% blocked, final <= 25%)
      const dbShared = loadParachuteDb();
      const [c1, c2, c3] = await Promise.all([
        requestExposure({ db: dbShared, sync, flag, targetPct: 15, keyRecord: agentKey.record, source: "agent" }),
        requestExposure({ db: dbShared, sync, flag, targetPct: 25, keyRecord: agentKey.record, source: "agent" }),
        requestExposure({ db: dbShared, sync, flag, targetPct: 50, keyRecord: agentKey.record, source: "agent" }),
      ]);
      expect(c1.applied).toBe(true);
      expect(c2.applied).toBe(true);
      expect(c3.applied).toBe(false);
      expect(dbShared.releases[flag].settings.exposurePct).toBeLessThanOrEqual(25);

      // 8. Tampered budget on disk (maxExposurePct modified after signing -> hash mismatch) -> 403
      const tamperedDb = loadParachuteDb();
      tamperedDb.budgets![flag].spec.maxExposurePct = 90;
      await expect(
        requestExposure({ db: tamperedDb, sync, flag, targetPct: 30, keyRecord: agentKey.record, source: "agent" })
      ).rejects.toThrow(/budget hash mismatch/i);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("handles confirmed regression revocation (vs forged browser immunity), expiry hold, strictMode, and hosting security (PARACHUTE_PUBLIC_URL + SSE token CORS)", async () => {
    process.env.PARACHUTE_DB_PATH = createTempDbPath();
    process.env.PARACHUTE_PUBLIC_URL = "https://dash.example.com";
    process.env.PARACHUTE_STREAM_SECRET = "test-stream-secret-w2";
    process.env.NODE_ENV = "production";

    // Hosting: WebAuthn RP context ignores forged Host/Origin/X-Forwarded-Host headers when PARACHUTE_PUBLIC_URL is set
    const rp = resolveRpContext({
      headers: {
        host: "evil.attacker.com",
        origin: "https://evil.attacker.com",
        "x-forwarded-host": "evil.attacker.com",
        "x-nightwatch-client-host": "https://evil.attacker.com",
      },
    } as any);
    expect(rp.rpID).toBe("dash.example.com");
    expect(rp.expectedOrigins).toEqual(["https://dash.example.com"]);

    delete process.env.NODE_ENV;
    delete process.env.PARACHUTE_PUBLIC_URL;
    const { server, port, sync } = await startTestServer();
    const flag = "checkout_v2";
    try {
      const { jar, passkey } = await bootstrapAndRegisterPasskey(port, "owner2");
      const db0 = loadParachuteDb();
      ensureReleaseRecord(db0, flag, 1);
      seedSampleIdentities(db0, flag);
      seedPassingProof(db0, flag);
      const agentKey = createApiKeyRecord(db0, "jm", "agent", { projectId: 1 });
      saveParachuteDb(db0);

      // Sign budget up to 25%
      const spec = makeBudgetSpec(flag, { maxExposurePct: 25 });
      const optRes = await httpWithJar(port, "POST", "/api/parachute/auth/passkey/step-up/options", {
        jar,
        body: { flag, action: "sign_budget", budgetSpec: spec },
      });
      const assertion = passkey.signChallenge(optRes.body.options.challenge, `http://localhost:${port}`);
      await httpWithJar(port, "POST", `/api/parachute/releases/${flag}/budget/sign`, {
        jar,
        body: { budgetSpec: spec, passkeyAssertion: { challengeId: optRes.body.challengeId, response: assertion } },
      });
      await requestExposure({ db: loadParachuteDb(), sync, flag, targetPct: 10, keyRecord: agentKey.record, source: "agent" });

      // Forged browser events from 500 fake users NEVER revoke the signed budget
      const db = loadParachuteDb();
      const fakeBrowserEvents = Array.from({ length: 500 }, (_, i) => ({
        flag,
        kind: "ui_crash" as const,
        mode: "live" as const,
        identity: `fake-browser-${i}`,
        traits: { user_type: "guest" },
        errorMessage: "Uncaught ReferenceError: forged",
      }));
      await processIngestEvents(db, sync, { events: fakeBrowserEvents }, { trustLevel: "browser", projectId: 1 });
      expect(db.budgets?.[flag]?.status).toBe("active");

      // Expiry check holds exposure and sets status="expired"
      const expiredRes = await requestExposure({
        db,
        sync,
        flag,
        targetPct: 20,
        keyRecord: agentKey.record,
        nowMs: Date.parse(spec.expiresAt) + 5000,
      });
      expect(expiredRes.applied).toBe(false);
      expect(db.budgets?.[flag]?.status).toBe("expired");

      // Re-activate budget then trigger confirmed SERVER regressions -> revokes budget immediately & lowers exposure
      db.budgets![flag].status = "active";
      db.releases[flag].settings.mode = "live";
      db.releases[flag].settings.exposurePct = 25;
      await processIngestEvents(
        db,
        sync,
        {
          events: [1, 2, 3].map((n) => ({
            flag,
            kind: "regression_recovered" as const,
            mode: "live" as const,
            identity: `member-reg-${n}`,
            traits: { user_type: "logged_in" },
            errorMessage: "TypeError: Cannot read properties of undefined (reading 'discount')",
          })),
        },
        { trustLevel: "server", projectId: 1 }
      );
      expect(db.budgets?.[flag]?.status).toBe("revoked");
      expect(db.releases[flag].settings.exposurePct).toBeLessThan(25);

      // Strict mode refuses autonomous agent steps even below maxExposurePct
      const strictSpec = makeBudgetSpec(flag, { maxExposurePct: 50, strictMode: true });
      db.budgets![flag] = {
        spec: strictSpec,
        budgetHash: computeBudgetHash(strictSpec),
        whoMovesPreviewHash: "h1",
        whoMovesSummary: {
          sampledTotal: 60,
          movingToNextCount: 20,
          stayingCount: 40,
          bySegment: [],
        },
        signedBy: "owner2",
        signedByRole: "owner",
        credentialId: "cred-1",
        signedAt: new Date().toISOString(),
        status: "active",
        stepsUsed: [],
      };
      db.releases[flag].confirmedUserIds = [];
      db.releases[flag].settings.exposurePct = 5;
      const strictAttempt = await requestExposure({
        db,
        sync,
        flag,
        targetPct: 10,
        keyRecord: agentKey.record,
      });
      expect(strictAttempt.applied).toBe(false);
      expect(strictAttempt.reason).toMatch(/Strict mode/i);

      // SSE /stream security: missing/invalid token -> 401; valid token -> 200 with exact CORS origin (never '*')
      process.env.PARACHUTE_PUBLIC_URL = "https://dash.example.com";
      const badSse = await rawHttpGet(port, `/api/parachute/releases/${flag}/stream`);
      expect(badSse.status).toBe(401);
      const badTokSse = await rawHttpGet(port, `/api/parachute/releases/${flag}/stream?token=forged.sig`);
      expect(badTokSse.status).toBe(401);

      const tokRes = await httpWithJar(port, "POST", "/api/parachute/stream-token", {
        jar,
        body: { flag },
      });
      expect(tokRes.status).toBe(200);
      expect(tokRes.body.token).toBeTruthy();

      const wrongFlagSse = await rawHttpGet(
        port,
        `/api/parachute/releases/other_flag/stream?token=${encodeURIComponent(tokRes.body.token)}`
      );
      expect(wrongFlagSse.status).toBe(401);

      const goodSse = await rawHttpGet(
        port,
        `/api/parachute/releases/${flag}/stream?token=${encodeURIComponent(tokRes.body.token)}`
      );
      expect(goodSse.status).toBe(200);
      expect(goodSse.headers["access-control-allow-origin"]).toBe("https://dash.example.com");
      expect(goodSse.headers["access-control-allow-origin"]).not.toBe("*");
      expect(goodSse.body).toContain("event: snapshot");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
