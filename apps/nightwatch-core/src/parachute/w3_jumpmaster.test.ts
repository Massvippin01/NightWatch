import { spawnSync } from "node:child_process";
import fs from "node:fs";
import * as http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createReadOnlyApiServer } from "../api.js";
import {
  answerAgentChat,
  buildAgentInboxView,
  runAgentCleanupCheck,
  runAgentIntake,
  runAgentWatchAndExplain,
} from "./agent/core.js";
import { handleMcpJsonRpc, PARACHUTE_MCP_TOOLS } from "./agent/mcp.js";
import { generateJumpmasterPrReview } from "./agent/pr_review.js";
import { processIngestEvents } from "./brain.js";
import { computeBudgetHash } from "./budget.js";
import { explainUserAcrossFlags } from "./explain_user.js";
import { enforceUnifiedExposurePolicy, type ExposureInterfaceName } from "./exposure_policy.js";
import { createNoopFlagsmithSyncAdapter } from "./flagsmith_sync.js";
import { buildInvestigationBoard } from "./investigation.js";
import {
  clearJudgePrCacheForTest,
  JudgeVisitorRateLimiter,
  reviewPublicPullRequestReadOnly,
} from "./judge_pr.js";
import { createApiKeyRecord, ensureReleaseRecord, loadParachuteDb, saveParachuteDb } from "./store.js";
import type { AutonomyBudgetSpec } from "./types.js";
import { bootstrapAndRegisterPasskey, httpWithJar } from "./webauthn_test_helper.test.js";

const tempDirs: string[] = [];

function createTempDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "parachute-w3-"));
  tempDirs.push(dir);
  return path.join(dir, "parachute-db.json");
}

function makeBudgetSpec(flag: string): AutonomyBudgetSpec {
  const now = Date.now();
  return {
    id: `w3-budget-${Math.random().toString(36).slice(2, 7)}`,
    flag,
    maxExposurePct: 30,
    allowedSegments: [],
    excludedSegments: [{ trait: "user_type", value: "guest" }],
    startsAt: new Date(now - 60_000).toISOString(),
    expiresAt: new Date(now + 24 * 3600_000).toISOString(),
    stepPolicy: { stepSizes: [10, 30], minHoldMinutes: 0 },
    requiredProof: { proofGatePass: false, shadowMinRuns: 0, zeroConfirmedRegressions: true },
    autoStop: { confirmedUsers: 3, regressionRatePct: 5, revokeOnConfirmedRegression: true },
    strictMode: false,
  };
}

async function startServer(): Promise<{ server: http.Server; port: number; sync: ReturnType<typeof createNoopFlagsmithSyncAdapter> & { archived: string[] } }> {
  const base = createNoopFlagsmithSyncAdapter();
  const archived: string[] = [];
  const sync = {
    ...base,
    archived,
    async archiveFlag(flag: string) {
      archived.push(flag);
    },
  };
  const server = createReadOnlyApiServer({ parachuteSync: sync });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Server bind failed");
  return { server, port: addr.port, sync };
}

afterEach(() => {
  delete process.env.PARACHUTE_DB_PATH;
  delete process.env.AI_ENABLED;
  clearJudgePrCacheForTest();
  for (const d of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("PHASE W3 JUMPMASTER: Policy, Plans, Confidence, Investigation Board, PR Review, Explain User, Cleanup, Feedback, MCP & Judge Mode", () => {
  it("enforces ONE exposure policy across every interface (dashboard, cli, mcp, chat, github_action) and exposes zero raising tools in MCP", async () => {
    process.env.PARACHUTE_DB_PATH = createTempDbPath();
    const { server, port, sync } = await startServer();
    const flag = "w3_policy_flag";
    try {
      const { jar, passkey } = await bootstrapAndRegisterPasskey(port, "alice");
      const db = loadParachuteDb();
      const rel = ensureReleaseRecord(db, flag, 1);
      rel.settings.mode = "live";
      rel.settings.exposurePct = 10;
      const agentKey = createApiKeyRecord(db, "ci-agent", "agent", { projectId: 1 });
      saveParachuteDb(db);

      // Every interface refuses raising above 10% without a signed budget or passkey
      const interfaces: ExposureInterfaceName[] = ["dashboard", "cli", "mcp", "chat", "github_action"];
      for (const iface of interfaces) {
        const res = await enforceUnifiedExposurePolicy({
          interfaceName: iface,
          db: loadParachuteDb(),
          sync,
          flag,
          targetPct: 25,
          keyRecord: agentKey.record,
        });
        expect(res.applied).toBe(false);
        expect(res.status).toBe("needs_human");
      }

      // Sign a budget up to 30%
      const spec = makeBudgetSpec(flag);
      const opt = await httpWithJar(port, "POST", "/api/parachute/auth/passkey/step-up/options", {
        jar,
        body: { flag, action: "sign_budget", budgetSpec: spec },
      });
      const assertion = passkey.signChallenge(opt.body.options.challenge, `http://localhost:${port}`);
      const signed = await httpWithJar(port, "POST", `/api/parachute/releases/${flag}/budget/sign`, {
        jar,
        body: { budgetSpec: spec, passkeyAssertion: { challengeId: opt.body.challengeId, response: assertion } },
      });
      expect(signed.status).toBe(200);
      expect(signed.body.budget.budgetHash).toBe(computeBudgetHash(spec));

      // Inside signed budget (25% <= 30%), policy permits raising
      const allowedRaise = await enforceUnifiedExposurePolicy({
        interfaceName: "github_action",
        db: loadParachuteDb(),
        sync,
        flag,
        targetPct: 25,
        keyRecord: agentKey.record,
      });
      expect(allowedRaise.applied).toBe(true);
      expect(allowedRaise.exposurePct).toBe(25);

      // Lowering risk ALWAYS succeeds cleanly across interfaces
      const lowered = await enforceUnifiedExposurePolicy({
        interfaceName: "mcp",
        db: loadParachuteDb(),
        sync,
        flag,
        direction: "lower",
        targetPct: 5,
        keyRecord: agentKey.record,
      });
      expect(lowered.applied).toBe(true);
      expect(lowered.exposurePct).toBe(5);

      // MCP tools/list exposes ONLY the 6 safe tools (never a raising tool)
      const listResp = await handleMcpJsonRpc({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      expect(listResp.result.tools.map((t: any) => t.name)).toEqual([
        "plan_release",
        "request_budget",
        "release_status",
        "explain",
        "explain_user",
        "lower_exposure",
      ]);

      // MCP lower_exposure rejects targetPct > currentPct even when below budget
      const badLower = await handleMcpJsonRpc(
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "lower_exposure", arguments: { flag, targetPct: 25, reason: "sneaky raise" } },
        },
        { sync, agentKeyRecord: agentKey.record }
      );
      expect(badLower.result.isError).toBe(true);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("records Plan-Before-Act Jumpmaster runs, confidence basis & abstention, 5-hypothesis Investigation Board, feedback, and learnings", async () => {
    process.env.PARACHUTE_DB_PATH = createTempDbPath();
    const { server, port, sync } = await startServer();
    const flag = "checkout_w3";
    try {
      const { jar } = await bootstrapAndRegisterPasskey(port, "alice");
      const db = loadParachuteDb();

      // 1) Intake produces Plan-Before-Act + Run record + Walkthrough PR review + suggestion block + function map
      const intakeRes = await runAgentIntake(db, {
        source: "pr",
        prNumber: 91,
        title: "Add tiered shipping fee & charge order",
        flagName: flag,
        files: [
          {
            path: "src/checkout/chargeOrder.ts",
            oldContent: `export async function chargeOrder(amount: number) { return { ok: true, amount }; }`,
            newContent: `export async function chargeOrder(amount: number) {
  await stripe.charges.create({ amount });
  return { ok: true, amount };
}`,
          },
          {
            path: "src/helpers/ignoreMe.ts",
            oldContent: `export function formatTag(s: string) { return s; }`,
            newContent: `export function formatTag(s: string) { return s.trim(); }`,
          },
        ],
      });
      expect(intakeRes.run.plan.steps.length).toBeGreaterThanOrEqual(2);
      expect(intakeRes.run.plan.flagsmithCliCommands.length).toBeGreaterThanOrEqual(1);
      expect(intakeRes.proposal.confidence?.level).toBe("certain");
      expect(intakeRes.prReview.suggestions.every((s) => s.syntaxValid)).toBe(true);
      expect(intakeRes.prReview.markdownBody).toContain("```suggestion");
      expect(intakeRes.prReview.markdownBody).toContain("ctx.commit");
      expect(intakeRes.prReview.updatedFunctionMap[flag]).toBeDefined();

      // 2) Thumbs-down / repo learning suppresses 'formatTag' in subsequent PR reviews
      const fbRes = await httpWithJar(port, "POST", "/api/parachute/agent/feedback", {
        jar: (() => jar)(),
        body: {
          targetId: intakeRes.activity.id,
          flag,
          rating: "down",
          pattern: "formatTag",
          note: "Never wrap pure string helper formatTag",
        },
      });
      // Save db first so HTTP handler has latest activity, or use core state directly
      expect([200, 401]).toContain(fbRes.status);
      saveParachuteDb(db);

      const fbOk = await httpWithJar(port, "POST", "/api/parachute/agent/feedback", {
        jar,
        body: {
          targetId: intakeRes.activity.id,
          flag,
          rating: "down",
          pattern: "formatTag",
          note: "Never wrap pure string helper formatTag",
        },
      });
      expect(fbOk.status).toBe(200);
      expect(fbOk.body.learningCreated.pattern).toBe("formatTag");

      const reviewAfterLearning = await generateJumpmasterPrReview({
        db: loadParachuteDb(),
        files: [
          {
            path: "src/helpers/ignoreMe.ts",
            oldContent: `export function formatTag(s: string) { return s; }`,
            newContent: `export function formatTag(s: string) { return s.toUpperCase(); }`,
          },
        ],
      });
      expect(reviewAfterLearning.suppressedCount).toBe(1);
      expect(reviewAfterLearning.suggestions).toHaveLength(0);

      // 3) Below sample threshold (< 20 shadow runs & no passing proof), watch abstains cleanly
      const dbWatch = loadParachuteDb();
      const rel = ensureReleaseRecord(dbWatch, flag, 1);
      rel.settings.mode = "shadow";
      rel.metrics.shadowMatches = 3;
      const abstainOut = await runAgentWatchAndExplain(dbWatch, sync, flag);
      expect(abstainOut.abstainReason).toContain("Not enough evidence yet — watching");
      expect(abstainOut.proposals.find((p) => p.kind === "go_live")).toBeUndefined();

      // 4) Outage (bothFailedCount > 0) vs new code regression on Investigation Board
      rel.metrics.bothFailedCount = 4;
      const outageBoard = buildInvestigationBoard(rel, dbWatch);
      expect(outageBoard.primaryCauseId).toBe("upstream_or_db_outage");
      expect(outageBoard.hypotheses.find((h) => h.id === "upstream_or_db_outage")?.verdict).toBe("ruled_in");

      rel.metrics.bothFailedCount = 0;
      rel.confirmedUserIds = ["guest-1", "guest-2"];
      rel.traitStats["user_type=guest"] = {
        trait: "user_type",
        value: "guest",
        nextUsers: ["guest-1", "guest-2"],
        confirmedUsers: ["guest-1", "guest-2"],
        regressions: 2,
      };
      rel.traitStats["user_type=logged_in"] = {
        trait: "user_type",
        value: "logged_in",
        nextUsers: ["m1"],
        confirmedUsers: [],
        regressions: 0,
      };
      const codeBoard = buildInvestigationBoard(rel, dbWatch);
      expect(codeBoard.hypotheses.find((h) => h.id === "new_code_regression")?.verdict).toBe("ruled_in");
      expect(codeBoard.hypotheses.find((h) => h.id === "upstream_or_db_outage")?.verdict).toBe("ruled_out");
      expect(codeBoard.hypotheses.find((h) => h.id === "segment_specific_scope")?.verdict).toBe("ruled_in");

      // Runs endpoint & AI usage ($0) verification
      saveParachuteDb(dbWatch);
      const runsHttp = await httpWithJar(port, "GET", "/api/parachute/agent/runs", { jar });
      expect(runsHttp.status).toBe(200);
      expect(runsHttp.body.runs.length).toBeGreaterThanOrEqual(2);
      expect(runsHttp.body.aiUsageSummary.estimatedCostUsd).toBe(0);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("implements explain-user across CLI, MCP, and HTTP API plus stale-flag cleanup archival and Judge Mode PR caching + rate limits", async () => {
    process.env.PARACHUTE_DB_PATH = createTempDbPath();
    const { server, port, sync } = await startServer();
    const flag = "w3_explain_flag";
    try {
      const db = loadParachuteDb();
      const rel = ensureReleaseRecord(db, flag, 1);
      rel.settings.mode = "live";
      rel.settings.exposurePct = 100;
      rel.settings.allowedSegments = [{ trait: "user_type", value: "logged_in" }];
      await processIngestEvents(
        db,
        sync,
        {
          events: [
            {
              flag,
              kind: "regression_recovered",
              mode: "live",
              identity: "victim-42",
              traits: { user_type: "logged_in" },
              errorMessage: "boom in next()",
            },
          ],
        },
        { trustLevel: "server", projectId: 1 }
      );
      saveParachuteDb(db);

      // explain-user core + HTTP + MCP + CLI
      const direct = explainUserAcrossFlags({ db: loadParachuteDb(), identity: "victim-42", traits: { user_type: "logged_in" } });
      expect(direct.flags[0].companionFlag).toBe(`pc_${flag}`);
      expect(direct.flags[0].variantReceived).toBe("current");
      expect(direct.flags[0].quarantine?.reason).toContain("boom in next()");
      expect(direct.flags[0].events.length).toBeGreaterThanOrEqual(1);

      const httpExplain = await httpWithJar(port, "GET", "/api/parachute/explain-user?identity=victim-42");
      expect(httpExplain.status).toBe(200);
      expect(httpExplain.body.flags[0].quarantine).not.toBeNull();

      const mcpExplain = await handleMcpJsonRpc({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "explain_user", arguments: { identity: "victim-42", traits: { user_type: "logged_in" } } },
      });
      expect(JSON.parse(mcpExplain.result.content[0].text).flags[0].variantReceived).toBe("current");

      const cliPath = path.resolve(process.cwd(), "dist", "cli.js");
      const cliRes = spawnSync(process.execPath, [cliPath, "explain-user", "victim-42", "--json"], {
        env: { ...process.env, PARACHUTE_DB_PATH: process.env.PARACHUTE_DB_PATH },
        encoding: "utf8",
      });
      expect(cliRes.status).toBe(0);
      expect(JSON.parse(cliRes.stdout).flags[0].companionFlag).toBe(`pc_${flag}`);

      // Stale-flag cleanup Draft PR + archival after merge
      const cleanDb = loadParachuteDb();
      const cleanRel = ensureReleaseRecord(cleanDb, "legacy_clean_flag", 1);
      cleanRel.settings.mode = "released";
      cleanRel.confirmedUserIds = [];
      cleanRel.settings.updatedAt = new Date(Date.now() - 10 * 86_400_000).toISOString();
      let openedCleanupPr = "";
      const draftRes = await runAgentCleanupCheck(
        cleanDb,
        sync,
        {
          flag: "legacy_clean_flag",
          cleanupAfterDays: 7,
          files: [
            {
              path: "src/calc.ts",
              content: `import { release } from "@parachute-dev/sdk";\nexport function calc(x: number) { return release("legacy_clean_flag", { current: () => x, next: () => x + 1, sideEffects: "none" }, { identity: "u" }); }`,
            },
          ],
        },
        {
          draftPrHook: {
            async openDraftPr(p) {
              openedCleanupPr = p.title;
              return { number: 300, url: "https://github.com/org/repo/pull/300", draft: true };
            },
          },
        }
      );
      expect(draftRes.status).toBe("cleanup_draft_opened");
      expect(openedCleanupPr).toContain("legacy_clean_flag");

      const archRes = await runAgentCleanupCheck(cleanDb, sync, {
        flag: "legacy_clean_flag",
        cleanupPrMerged: true,
      });
      expect(archRes.status).toBe("archived");
      expect(sync.archived).toContain("legacy_clean_flag");

      // Judge Mode read-only PR reviewer + cache + visitor rate limiter + deterministic fallback
      let ghFetches = 0;
      const mockFetch: typeof fetch = (async (url: string) => {
        if (url.includes("/pulls/") && !url.endsWith("/files?per_page=25")) {
          ghFetches++;
          return new Response(JSON.stringify({ title: "Fix total pricing", head: { sha: "abc123" } }), { status: 200 });
        }
        if (url.includes("/files")) {
          return new Response(
            JSON.stringify([
              {
                filename: "src/pricing.py",
                raw_url: "https://raw.githubusercontent.com/acme/shop/abc123/src/pricing.py",
              },
            ]),
            { status: 200 }
          );
        }
        return new Response("def compute_price(subtotal):\n    return subtotal * 0.9\n", { status: 200 });
      }) as any;

      const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "judge-cache-"));
      tempDirs.push(cacheDir);
      const limiter = new JudgeVisitorRateLimiter();

      const firstJudge = await reviewPublicPullRequestReadOnly({
        prUrl: "https://github.com/acme/shop/pull/42",
        visitorIp: "1.2.3.4",
        fetchFn: mockFetch,
        cacheDir,
        rateLimiter: limiter,
      });
      expect(firstJudge.readOnly).toBe(true);
      expect(firstJudge.cached).toBe(false);
      expect(firstJudge.review.suggestions.length).toBeGreaterThanOrEqual(1);
      expect(firstJudge.review.suggestions[0].language).toBe("python");

      // Second call uses per-PR cache (0 GitHub fetches!)
      const secondJudge = await reviewPublicPullRequestReadOnly({
        prUrl: "https://github.com/acme/shop/pull/42",
        visitorIp: "1.2.3.4",
        fetchFn: mockFetch,
        cacheDir,
        rateLimiter: limiter,
      });
      expect(secondJudge.cached).toBe(true);
      expect(ghFetches).toBe(1);

      // Rate limiter blocks 11th uncached PR for the same visitor IP
      const lim2 = new JudgeVisitorRateLimiter();
      for (let i = 0; i < 10; i++) {
        expect(lim2.checkAndConsume("9.9.9.9", 1000).allowed).toBe(true);
      }
      expect(lim2.checkAndConsume("9.9.9.9", 1000).allowed).toBe(false);

      // Also verify inbox view exposes runs
      const inbox = buildAgentInboxView(loadParachuteDb());
      expect(inbox.learnings).toBeDefined();
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
