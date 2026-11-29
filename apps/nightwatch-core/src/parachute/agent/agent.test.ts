import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as http from "node:http";
import { spawnSync } from "node:child_process";
import { AI_DRAFT_LABEL, type AiRuntimeDeps } from "@parachute-dev/ai";
import { createReadOnlyApiServer } from "../../api.js";
import type { FlagsmithSyncAdapter } from "../flagsmith_sync.js";
import { processIngestEvents } from "../brain.js";
import { createApiKeyRecord, ensureReleaseRecord, loadParachuteDb, saveParachuteDb } from "../store.js";
import { bootstrapAndRegisterPasskey, httpWithJar } from "../webauthn_test_helper.test.js";
import {
  answerAgentChat,
  applyApprovedShadowSetup,
  approveAgentProposal,
  buildAgentInboxView,
  runAgentCleanupCheck,
  runAgentIntake,
  runAgentWatchAndExplain,
  type AgentRuntimeOptions,
} from "./core.js";
import { handleMcpJsonRpc, PARACHUTE_MCP_TOOLS } from "./mcp.js";

function httpJson(
  port: number,
  method: string,
  reqPath: string,
  options: { key?: string; body?: any } = {}
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const payload = options.body !== undefined ? JSON.stringify(options.body) : undefined;
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: reqPath,
        method,
        headers: {
          Host: `localhost:${port}`,
          ...(payload
            ? { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(payload)) }
            : {}),
          ...(options.key ? { "x-parachute-key": options.key } : {}),
        },
      },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          resolve({ status: res.statusCode || 0, body: data ? JSON.parse(data) : null });
        });
      }
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function createMockSync(): FlagsmithSyncAdapter & {
  pushedConfigs: Array<{ flag: string; mode: string }>;
  quarantines: Array<{ flag: string; identity: string }>;
  segmentStops: Array<{ flag: string; trait: string; value: string }>;
  archived: string[];
} {
  const pushedConfigs: Array<{ flag: string; mode: string }> = [];
  const quarantines: Array<{ flag: string; identity: string }> = [];
  const segmentStops: Array<{ flag: string; trait: string; value: string }> = [];
  const archived: string[] = [];

  return {
    pushedConfigs,
    quarantines,
    segmentStops,
    archived,
    async ensureReleaseProvisioned() {
      return { featureId: 42, mvOptionId: 101, experimentId: 7 };
    },
    async pushFlagConfig(flag, _fid, configJson) {
      const parsed = JSON.parse(configJson);
      pushedConfigs.push({ flag, mode: parsed.mode });
    },
    async quarantineIdentity(params) {
      quarantines.push({ flag: params.flag, identity: params.identity });
      return { identityId: 10, featureStateId: 20 };
    },
    async removeIdentityQuarantine() {},
    async stopSegment(params) {
      segmentStops.push({ flag: params.flag, trait: params.trait, value: params.value });
      return { segmentId: 30, featureStateId: 31, featureSegmentId: 32 };
    },
    async removeSegmentStop() {},
    async reportFeatureHealth() {},
    async archiveFlag(flag) {
      archived.push(flag);
    },
  };
}

describe("Parachute Agent E2E, G5 Safety, LLM Fallback & Cleanup", () => {
  let tmpDir: string;
  let dbPath: string;
  let cacheDir: string;
  let prevAiEnabled: string | undefined;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "parachute-agent-test-"));
    dbPath = path.join(tmpDir, "parachute-db.json");
    cacheDir = path.join(tmpDir, "ai-cache");
    process.env.PARACHUTE_DB_PATH = dbPath;
    process.env.PARACHUTE_AI_CACHE_DIR = cacheDir;
    prevAiEnabled = process.env.AI_ENABLED;
    process.env.AI_ENABLED = "false";
  });

  afterEach(() => {
    if (prevAiEnabled === undefined) delete process.env.AI_ENABLED;
    else process.env.AI_ENABLED = prevAiEnabled;
    delete process.env.PARACHUTE_DB_PATH;
    delete process.env.PARACHUTE_AI_CACHE_DIR;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("says plainly when nothing is risky and prepares no wrapper or proposal", async () => {
    const db = loadParachuteDb();
    const res = await runAgentIntake(db, {
      flagName: "docs_only",
      files: [{ path: "README.md", oldContent: "# a", newContent: "# b" }],
    });
    expect(res.plan.reasons).toEqual(["No risky changes found — nothing to protect"]);
    expect(res.plan.codemodFiles).toEqual([]);
    expect(buildAgentInboxView(db, "docs_only").proposals).toHaveLength(0);
  });

  it("says plainly when nothing is risky and prepares no wrapper or proposal", async () => {
    const db = loadParachuteDb();
    const res = await runAgentIntake(db, {
      flagName: "docs_only",
      files: [{ path: "README.md", oldContent: "# a", newContent: "# b" }],
    });
    expect(res.plan.reasons).toEqual(["No risky changes found — nothing to protect"]);
    expect(res.plan.codemodFiles).toEqual([]);
    expect(buildAgentInboxView(db, "docs_only").proposals).toHaveLength(0);
  });

  it("blocks risk-raising across CLI, MCP, HTTP agent/admin keys, and Dashboard chat (G5)", async () => {
    const db = loadParachuteDb();
    const { rawKey: agentKey } = createApiKeyRecord(db, "ci-agent", "agent", { projectId: 1 });
    const { rawKey: adminKey } = createApiKeyRecord(db, "org-admin", "admin", { projectId: 1 });
    await runAgentIntake(db, {
      flagName: "pricing_v2",
      files: [
        {
          path: "src/pricing.ts",
          oldContent: "export function calcPrice(subtotal: number) { return subtotal * 100; }",
          newContent: "export function calcPrice(subtotal: number) { return subtotal * 90; }",
        },
      ],
    });
    saveParachuteDb(db);

    const inbox0 = buildAgentInboxView(loadParachuteDb(), "pricing_v2");
    const setupPropId = inbox0.proposals[0].id;

    const sync = createMockSync();
    const server = createReadOnlyApiServer({ parachuteSync: sync });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as any).port;

    try {
      // 1) HTTP: agent key & admin key alone CANNOT raise risk or confirm approvals
      const agentConfirm = await httpJson(port, "POST", "/api/parachute/releases/pricing_v2/confirmations", {
        key: agentKey,
        body: { approver: "Bot", action: "promote", targetMode: "shadow" },
      });
      expect(agentConfirm.status).toBe(403);

      const adminDirectPromote = await httpJson(port, "POST", "/api/parachute/releases/pricing_v2/actions", {
        key: adminKey,
        body: { action: "promote", targetMode: "live" },
      });
      expect(adminDirectPromote.status).toBe(403);

      const agentApproveSetup = await httpJson(
        port,
        "POST",
        `/api/parachute/agent/releases/pricing_v2/proposals/${setupPropId}/approve`,
        { key: agentKey, body: { approver: "Bot" } }
      );
      expect(agentApproveSetup.status).toBe(403);

      const adminApproveNoToken = await httpJson(
        port,
        "POST",
        `/api/parachute/agent/releases/pricing_v2/proposals/${setupPropId}/approve`,
        { key: adminKey, body: { approver: "AdminOnly" } }
      );
      expect(adminApproveNoToken.status).toBe(403);

      // 2) HTTP Chat asking to go live / ship is blocked with 403 & returns approval URL
      const chatRes = await httpJson(port, "POST", "/api/parachute/agent/chat", {
        key: agentKey,
        body: { flag: "pricing_v2", message: "Please promote pricing_v2 to live now" },
      });
      expect(chatRes.status).toBe(403);
      expect(chatRes.body.blockedRaiseRisk).toBe(true);
      expect(chatRes.body.approvalUrl).toContain("approve=pricing_v2");

      // 3) MCP tools/list exposes exact 6 safe W3 tools (no exposure-raising tool); request_budget returns approval link
      const toolsResp = await handleMcpJsonRpc({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      expect(toolsResp.result.tools.map((t: any) => t.name)).toEqual([
        "plan_release",
        "request_budget",
        "release_status",
        "explain",
        "explain_user",
        "lower_exposure",
      ]);
      expect(PARACHUTE_MCP_TOOLS).toHaveLength(6);

      const mcpRaise = await handleMcpJsonRpc(
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "raise_risk", arguments: { flag: "pricing_v2", targetMode: "live" } },
        },
        { sync }
      );
      const mcpRaiseData = JSON.parse(mcpRaise.result.content[0].text);
      expect(mcpRaiseData.approvalRequired).toBe(true);
      expect(mcpRaiseData.approvalUrl).toContain("approve=pricing_v2");
      expect(sync.pushedConfigs).toHaveLength(0);

      const mcpApplyNoTok = await handleMcpJsonRpc(
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "apply_shadow", arguments: { flag: "pricing_v2" } },
        },
        { sync }
      );
      const mcpApplyData = JSON.parse(mcpApplyNoTok.result.content[0].text);
      expect(mcpApplyData.approvalRequired).toBe(true);
      expect(sync.pushedConfigs).toHaveLength(0);

      // 4) CLI: `agent apply` without token and `agent promote` refuse & exit non-zero
      const cliPath = path.resolve(process.cwd(), "dist", "cli.js");
      const cliApplyFail = spawnSync(
        process.execPath,
        [cliPath, "agent", "apply", "--flag", "pricing_v2", "--json"],
        { env: { ...process.env, PARACHUTE_DB_PATH: dbPath }, encoding: "utf8" }
      );
      expect(cliApplyFail.status).not.toBe(0);
      expect(cliApplyFail.stderr).toContain("approvalUrl");

      const cliPromoteFail = spawnSync(
        process.execPath,
        [cliPath, "agent", "promote", "--flag", "pricing_v2", "--json"],
        { env: { ...process.env, PARACHUTE_DB_PATH: dbPath }, encoding: "utf8" }
      );
      expect(cliPromoteFail.status).not.toBe(0);
      expect(cliPromoteFail.stderr).toContain("approvalRequired");
    } finally {
      server.close();
    }
  });

  it("runs plan -> dashboard approve -> shadow -> watch/explain -> fix verification -> go live -> stop segment with LLM disabled", async () => {
    const sync = createMockSync();
    const prHooks: AgentRuntimeOptions["draftPrHook"][] = [];
    const openedPrs: Array<{ branch: string; title: string; files: Array<{ path: string; content: string }> }> = [];
    const agentOpts: AgentRuntimeOptions = {
      draftPrHook: {
        async openDraftPr(p) {
          openedPrs.push({ branch: p.branch, title: p.title, files: p.files });
          return { number: openedPrs.length + 10, url: `https://github.com/org/repo/pull/${openedPrs.length + 10}`, draft: true };
        },
      },
    };
    void prHooks;

    const server = createReadOnlyApiServer({ parachuteSync: sync, agentOpts });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as any).port;

    try {
      // 2) Human with session + WebAuthn passkey step-up approves shadow setup
      const { jar, passkey, user } = await bootstrapAndRegisterPasskey(port, "alice", "alice-pass-123");
      const planRes = await httpWithJar(port, "POST", "/api/parachute/agent/plan", {
        jar,
        body: {
          source: "pr",
          prNumber: 77,
          flagName: "pricing_v2",
          files: [
            {
              path: "src/app/api/checkout/route.ts",
              oldContent: `export async function calculateTotal(cents: number, coupon?: string) {\n  return cents;\n}`,
              newContent: `export async function calculateTotal(cents: number, coupon?: string) {\n  await db.orders.insert({ cents });\n  if (coupon === "LOYALTY10") return -50;\n  return cents;\n}`,
            },
          ],
        },
      });
      expect(planRes.status).toBe(201);
      expect(planRes.body.plan.sideEffects).toBe("yes");
      expect(planRes.body.plan.functions[0].commitPointHint).toBeTruthy();
      expect(planRes.body.plan.codemodFiles.length).toBeGreaterThan(0);

      const stepUpShadow = await httpWithJar(
        port,
        "POST",
        "/api/parachute/auth/passkey/step-up/options",
        {
          jar,
          body: { flag: "pricing_v2", action: "setup_shadow", targetMode: "shadow" },
        }
      );
      expect(stepUpShadow.status).toBe(201);
      const shadowAssert = passkey.signChallenge(
        stepUpShadow.body.options.challenge,
        `http://localhost:${port}`,
        "localhost",
        user.id
      );

      const setupPropId = planRes.body.proposal.id;
      const approved = await httpWithJar(
        port,
        "POST",
        `/api/parachute/agent/releases/pricing_v2/proposals/${setupPropId}/approve`,
        {
          jar,
          body: {
            passkeyAssertion: {
              challengeId: stepUpShadow.body.challengeId,
              response: shadowAssert,
            },
          },
        }
      );
      expect(approved.status).toBe(200);
      expect(approved.body.release.settings.mode).toBe("shadow");
      expect(sync.pushedConfigs.some((c) => c.flag === "pricing_v2" && c.mode === "shadow")).toBe(true);
      expect(openedPrs).toHaveLength(1);
      expect(openedPrs[0].branch).toContain("parachute/wrap-pricing_v2");

      // 3) Feed shadow mismatches for guest + LOYALTY10 plus volatile field
      const db1 = loadParachuteDb();
      await processIngestEvents(
        db1,
        sync,
        {
          events: [
            {
              flag: "pricing_v2",
              mode: "shadow",
              kind: "shadow_mismatch",
              identity: "u1",
              traits: { plan: "guest", coupon: "LOYALTY10" },
              diffs: [{ path: "$.totalCents", current: 1000, next: -50 }],
              noisyPaths: ["requestId"],
            },
            {
              flag: "pricing_v2",
              mode: "shadow",
              kind: "shadow_mismatch",
              identity: "u2",
              traits: { plan: "guest", coupon: "LOYALTY10" },
              diffs: [{ path: "$.totalCents", current: 1200, next: -50 }],
            },
          ],
        },
        { trustLevel: "server", projectId: 1 }
      );

      // Verify failing typecheck/syntax refuses Draft Fix PR and falls back to text-only
      const badFixWatch = await runAgentWatchAndExplain(db1, sync, "pricing_v2", {
        ...agentOpts,
        fixCandidateFiles: [{ path: "src/pricing.ts", content: "export function broken( { return 1; " }],
      });
      const badFixProp = badFixWatch.proposals.find((p) => p.kind === "draft_fix");
      expect(badFixProp).toBeDefined();
      expect(badFixProp?.draftPrUrl).toBeUndefined();
      expect(badFixProp?.fixFiles?.[0].checksPassed).toBe(false);
      // Mark pending bad fix rejected so verified fix can run next
      if (badFixProp) badFixProp.status = "rejected";

      // Valid fix passes checks and opens Draft Fix PR + mark_noise proposal works
      const goodWatch = await runAgentWatchAndExplain(db1, sync, "pricing_v2", {
        ...agentOpts,
        fixCandidateFiles: [{ path: "src/pricing.ts", content: "export function fixed(n: number) { return Math.max(0, n); }" }],
      });
      expect(goodWatch.aiDraft).toBeNull();
      expect(goodWatch.explanation).toContain("mismatch");
      const inboxMid = buildAgentInboxView(db1, "pricing_v2");
      const noiseProp = inboxMid.proposals.find((p) => p.kind === "mark_noise" && p.status === "pending");
      const fixProp = goodWatch.proposals.find((p) => p.kind === "draft_fix");
      expect(noiseProp?.noisePath).toBe("requestId");
      expect(fixProp?.draftPrUrl).toContain("https://github.com/org/repo/pull/");

      await approveAgentProposal(db1, sync, {
        flag: "pricing_v2",
        proposalId: noiseProp!.id,
        keyRecord: null,
        sessionUser: db1.users?.find((u) => u.id === user.id) ?? null,
      });
      expect(db1.releases.pricing_v2.settings.compare.ignorePaths).toContain("requestId");

      // 4) Clean shadow passes -> agent proposes go_live -> Alice approves with passkey -> live
      await processIngestEvents(
        db1,
        sync,
        {
          events: [
            { flag: "pricing_v2", mode: "shadow", kind: "shadow_match", identity: "u3", traits: { plan: "pro" } },
          ],
        },
        { trustLevel: "server", projectId: 1 }
      );
      db1.releases.pricing_v2.metrics.shadowMismatches = 0;
      db1.releases.pricing_v2.mismatchGroups = {};
      // Below threshold (< 20 shadow matches & no passing proof), Jumpmaster abstains
      const abstainWatch = await runAgentWatchAndExplain(db1, sync, "pricing_v2", agentOpts);
      expect(abstainWatch.abstainReason).toContain("Not enough evidence yet — watching");
      expect(abstainWatch.proposals.find((p) => p.kind === "go_live")).toBeUndefined();

      // Once threshold (>= 20 clean shadow runs) is met, Jumpmaster emits go_live with statistical basis
      db1.releases.pricing_v2.metrics.shadowMatches = 20;
      const readyWatch = await runAgentWatchAndExplain(db1, sync, "pricing_v2", agentOpts);
      const goLiveProp = readyWatch.proposals.find((p) => p.kind === "go_live");
      expect(goLiveProp).toBeDefined();
      expect(goLiveProp?.confidence?.level).toBe("statistical");
      expect(goLiveProp?.confidence?.sampleSize).toBe(20);
      saveParachuteDb(db1);

      const stepUpLive = await httpWithJar(port, "POST", "/api/parachute/auth/passkey/step-up/options", {
        jar,
        body: { flag: "pricing_v2", action: "settings_patch", settings: { mode: "live" }, targetMode: "live" },
      });
      expect(stepUpLive.status).toBe(201);
      const liveAssert = passkey.signChallenge(
        stepUpLive.body.options.challenge,
        `http://localhost:${port}`,
        "localhost",
        user.id
      );
      const liveApproved = await httpWithJar(
        port,
        "POST",
        `/api/parachute/agent/releases/pricing_v2/proposals/${goLiveProp!.id}/approve`,
        {
          jar,
          body: {
            passkeyAssertion: {
              challengeId: stepUpLive.body.challengeId,
              response: liveAssert,
            },
          },
        }
      );
      expect(liveApproved.status).toBe(200);
      expect(liveApproved.body.release.settings.mode).toBe("live");

      // 5) Live regression without segment isolation -> Agent autonomously lowers risk live -> shadow
      const db2 = loadParachuteDb();
      await processIngestEvents(
        db2,
        sync,
        {
          events: [
            {
              flag: "pricing_v2",
              mode: "live",
              kind: "regression_recovered",
              identity: "u10",
              traits: { region: "us" },
              errorMessage: "Pricing null ptr",
            },
            {
              flag: "pricing_v2",
              mode: "live",
              kind: "regression_recovered",
              identity: "u11",
              traits: { region: "eu" },
              errorMessage: "Pricing null ptr",
            },
            {
              flag: "pricing_v2",
              mode: "live",
              kind: "regression_recovered",
              identity: "u12",
              traits: { region: "ap" },
              errorMessage: "Pricing null ptr",
            },
          ],
        },
        { trustLevel: "server", projectId: 1 }
      );
      const explainDown = await runAgentWatchAndExplain(db2, sync, "pricing_v2", agentOpts);
      // Brain may already step down live->shadow OR agent lowers mode if still live
      expect(db2.releases.pricing_v2.settings.mode).toBe("shadow");
      expect(explainDown.explanation).toContain("3");

      const chatExplain = await answerAgentChat(db2, {
        flag: "pricing_v2",
        message: "why did you stop pricing_v2?",
      });
      expect(chatExplain.blockedRaiseRisk).toBeUndefined();
      expect(chatExplain.reply).toContain("pricing_v2");

      // Check Time Saved summary
      const inboxFinal = buildAgentInboxView(db2, "pricing_v2");
      expect(inboxFinal.timeSaved.agentSteps).toBeGreaterThanOrEqual(4);
      expect(inboxFinal.timeSaved.humanClicks).toBeGreaterThanOrEqual(2);
      expect(inboxFinal.timeSaved.summaryText).toContain("Agent did");
    } finally {
      server.close();
    }
  });

  it("handles mocked LLM fallback chain, retries 429, redacts PII/secrets, caches to disk, labels AI drafts, and caps 3 calls/release", async () => {
    process.env.AI_ENABLED = "true";
    process.env.GEMINI_API_KEY = "AIzaTestFakeKey123";
    process.env.GROQ_API_KEY = "gsk_testfake123";
    process.env.OPENROUTER_API_KEY = "sk-or-testfake123";

    const db = loadParachuteDb();
    let callLog: Array<{ providerUrl: string; bodyText: string }> = [];
    let geminiAttempts = 0;

    const aiDeps: AiRuntimeDeps = {
      env: {
        ...process.env,
        AI_ENABLED: "true",
        AI_DATA_DIR: cacheDir,
        AI_GEMINI_KEY: "AIzaTestFakeKey123",
        AI_MODEL_FAST: "gemini-2.5-flash",
        AI_GROQ_KEY: "gsk_testfake123",
        AI_GROQ_MODEL_FAST: "llama-3.1-8b-instant",
        AI_OPENROUTER_KEY: "sk-or-v1-testfake123",
        AI_OPENROUTER_MODEL_FAST: "meta-llama/llama-3.3-70b-instruct:free",
      },
      fetchFn: async (input, init) => {
        const url = typeof input === "string" ? input : String(input);
        const bodyText = String(init?.body || "");
        callLog.push({ providerUrl: url, bodyText });
        if (url.includes("generativelanguage.googleapis.com")) {
          geminiAttempts++;
          return new Response(JSON.stringify({ error: "rate limited" }), { status: 429 });
        }
        if (url.includes("api.groq.com")) {
          return new Response(JSON.stringify({ error: "upstream error" }), { status: 500 });
        }
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: "Guest LOYALTY10 coupon discount produced negative total." } }],
          }),
          { status: 200 }
        );
      },
    };

    const files = [
      {
        path: "src/secret.ts",
        oldContent: `const key = "sk_live_SUPERSECRET123456";\nconst user = "alice@example.com";\nexport function calc(x: number) { return x; }`,
        newContent: `const key = "sk_live_SUPERSECRET123456";\nconst user = "alice@example.com";\nexport function calc(x: number) { return x - 1; }`,
      },
    ];

    const res1 = await runAgentIntake(db, { flagName: "ai_test_flag", files }, { aiDeps });
    expect(geminiAttempts).toBe(2); // 1 initial + 1 retry on 429
    expect(res1.plan.aiLabel).toBe(AI_DRAFT_LABEL);
    expect(res1.plan.aiSummary).toContain("LOYALTY10");
    expect(callLog.some((c) => c.bodyText.includes("sk_live_SUPERSECRET123456"))).toBe(false);
    expect(callLog.some((c) => c.bodyText.includes("alice@example.com"))).toBe(false);

    // Repeat identical watch prompt -> hits disk cache with 0 network calls!
    const sync = createMockSync();
    await processIngestEvents(
      db,
      sync,
      {
        events: [
          {
            flag: "ai_test_flag",
            mode: "shadow",
            kind: "shadow_mismatch",
            identity: "u1",
            traits: { plan: "guest" },
            diffs: [{ path: "$.email", current: "bob@example.com", next: "redacted" }],
          },
        ],
      },
      { trustLevel: "server", projectId: 1 }
    );
    const beforeCacheCalls = callLog.length;
    const w1 = await runAgentWatchAndExplain(db, sync, "ai_test_flag", { aiDeps });
    expect(w1.aiLabel).toBe(AI_DRAFT_LABEL);
    expect(w1.cached).toBe(false);
    const callsAfterW1 = callLog.length;
    expect(callsAfterW1).toBeGreaterThan(beforeCacheCalls);

    const w2 = await runAgentWatchAndExplain(db, sync, "ai_test_flag", { aiDeps });
    expect(w2.cached).toBe(true);
    expect(callLog.length).toBe(callsAfterW1);

    // Enforce max 3 LLM calls per release
    await answerAgentChat(db, { flag: "ai_test_flag", message: "status?" }, { aiDeps }); // call #3
    const callsAfterChat = callLog.length;
    const chat4 = await answerAgentChat(db, { flag: "ai_test_flag", message: "another question" }, { aiDeps }); // #4 capped!
    expect(chat4.aiDraft).toBeNull();
    expect(callLog.length).toBe(callsAfterChat);
  });

  it("opens Cleanup Draft PR after N clean released days and archives flag via CLI once merged", async () => {
    const sync = createMockSync();
    const db = loadParachuteDb();
    const oldRel = ensureReleaseRecord(db, "old_flag", 1);
    oldRel.featureId = 99;
    oldRel.settings.mode = "released";
    oldRel.settings.updatedAt = "2026-01-01T00:00:00.000Z";

    const openedCleanupPrs: string[] = [];
    const res = await runAgentCleanupCheck(
      db,
      sync,
      {
        flag: "old_flag",
        cleanupAfterDays: 7,
        files: [
          {
            path: "src/checkout.ts",
            content: `import { release } from "@parachute-dev/sdk";\nexport async function checkout(userId: string) {\n  return await release("old_flag", {\n    current: () => oldFn(),\n    next: () => newFn(),\n    sideEffects: "none",\n  }, { identity: userId });\n}`,
          },
        ],
      },
      {
        nowFn: () => new Date("2026-01-10T00:00:00.000Z"),
        draftPrHook: {
          async openDraftPr(p) {
            openedCleanupPrs.push(p.branch);
            return { number: 88, url: "https://github.com/org/repo/pull/88", draft: true };
          },
        },
      }
    );
    expect(res.status).toBe("cleanup_draft_opened");
    expect(res.changedFiles?.[0]?.content).toContain("newFn()");
    expect(res.changedFiles?.[0]?.content).not.toContain("oldFn()");
    expect(openedCleanupPrs[0]).toContain("parachute/cleanup-old_flag");

    const archivedRes = await runAgentCleanupCheck(db, sync, {
      flag: "old_flag",
      cleanupPrMerged: true,
    });
    expect(archivedRes.status).toBe("archived");
    expect(sync.archived).toContain("old_flag");
  });
});
