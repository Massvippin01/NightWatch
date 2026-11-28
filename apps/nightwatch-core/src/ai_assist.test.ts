import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  buildPriorityCohortsFromHints,
  formatPreflightDraftApprovalComment,
  proposeAiFixAfterStopOrBlock,
  runPreflightDraftWorkflow,
  generateAiIncidentSummary,
} from "./ai_assist.js";
import { assessAndApplyPrRisk } from "./policy.js";
import { discoverPreflightCohorts } from "./preflight.js";
import { renderReleaseReport } from "./report.js";
import { applyGithubActionsCycle, FlagsmithActionHandlers } from "./loop.js";
import { loadNightwatchConfig } from "./config.js";
import { formatDecisionComment } from "./github.js";
import { loadState, saveState, RolloutState } from "./state.js";

describe("Phase 12B Optional AI Workflows (Mocked Provider Only, Zero Network)", () => {
  let tmpDir = "";
  const origEnv = { ...process.env };

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-ai-assist-"));
    process.env.STATE_FILE_PATH = path.join(tmpDir, "state.json");
    process.env.AI_DATA_DIR = tmpDir;
    process.env.AI_ENABLED = "true";
    process.env.AI_GEMINI_KEY = "test-gem-key";
    process.env.AI_MODEL_STRONG = "test-strong-model";
    process.env.AI_MODEL_FAST = "test-fast-model";
    process.env.FLAGSMITH_CLIENT_KEY = "env-client-key";
    process.env.FLAGSMITH_PROJECT_ID = "1";
    process.env.FLAGSMITH_FEATURE_ID = "1";
    process.env.FLAGSMITH_MV_OPTION_ID = "2";
  });

  afterEach(() => {
    process.env = { ...origEnv };
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("drafts flows per cohort, dry-runs against CURRENT version dropping failures, writes draft yml, and enforces 👍 approval before use", async () => {
    const srcDir = path.join(tmpDir, "src", "app", "api", "checkout");
    fs.mkdirSync(srcDir, { recursive: true });
    fs.writeFileSync(
      path.join(srcDir, "route.ts"),
      `export async function POST() { return Response.json({ ok: true }); }\n`,
      "utf8"
    );

    const deletedIds: number[] = [];
    const overrideVariants: string[] = [];
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  flows: [
                    { name: "View checkout", method: "GET", path: "/checkout", cohort: { trait: "user_type", value: "guest" } },
                    { name: "Broken control probe", method: "POST", path: "/api/broken-control", cohort: { trait: "user_type", value: "guest" } },
                    { name: "Submit checkout", method: "POST", path: "/api/checkout", body: '{"userId":"{{userId}}"}' },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200 }
      )
    );

    const draftPath = path.join(tmpDir, "nightwatch.preflight.draft.yml");
    const draft = await runPreflightDraftWorkflow(
      {
        featureName: "new_checkout",
        envApiKey: "env-client-key",
        featureId: 1,
        mvOptionId: 2,
        appBaseUrl: "http://localhost:3000",
        sourceDir: path.join(tmpDir, "src"),
        outputPath: draftPath,
        prDiffSummary: "apps/demo-shop/src/app/api/checkout/route.ts (+10/-2)",
      },
      {
        aiDeps: { fetchFn: fetchMock as any, env: process.env },
        getEnvironmentId: async () => 1,
        getOrCreateIdentity: async () => 901,
        setIdentityTraits: async () => {},
        setIdentityOverride: async (_k, id, spec) => {
          overrideVariants.push(spec.variant);
          return { identityId: id, featureStateId: 1001 };
        },
        deleteIdentity: async (_k, id) => {
          deletedIds.push(id);
        },
        sleep: async () => {},
        refreshWaitMs: 0,
        executeHttpStep: async (step) => {
          if (step.path === "/api/broken-control") {
            return { status: 500, ok: false, bodyText: "control failed" };
          }
          return { status: 200, ok: true, bodyText: "ok" };
        },
      }
    );

    expect(draft).not.toBeNull();
    expect(overrideVariants).toEqual(["control"]);
    expect(deletedIds).toEqual([901]);
    expect(draft!.flows.map((f) => f.path)).toEqual(["/checkout", "/api/checkout"]);
    expect(draft!.droppedFlows).toHaveLength(1);
    expect(draft!.droppedFlows[0].path).toBe("/api/broken-control");
    expect(draft!.status).toBe("pending_approval");
    expect(fs.readFileSync(draftPath, "utf8")).toContain("draft_approved: false");

    const comment = formatPreflightDraftApprovalComment(draft!);
    expect(comment).toContain("AI draft, may be wrong");
    expect(comment).toContain("/checkout");
    expect(comment).toContain("/api/broken-control");

    // Gate test: plan 👍 MUST NOT run unapproved drafted flows or start experiment while draft is pending_approval!
    const runPreflightSpy = vi.fn();
    const startExpSpy = vi.fn(async () => {});
    const state: RolloutState = {
      featureName: "new_checkout",
      featureId: 1,
      mvOptionId: 2,
      experimentId: 11,
      rolloutMode: "autopilot",
      status: "waiting",
      currentStep: 0,
      rolloutPercentage: 0,
      steps: [10, 50, 100],
      holdMinutes: 0.25,
      startedAt: "",
      stepStartedAt: "",
      consecutiveKillBreaches: 0,
      issueNumber: 55,
      decisionCommentId: 700,
      pendingDecision: "approve_plan",
      preflightConfig: { enabled: true, identitiesPerCohort: 3, traits: ["user_type", "platform"], flows: [] },
      preflightDraft: { ...draft!, commentId: 699 },
      updatedAt: new Date().toISOString(),
    };
    saveState(state);

    let pollStep = 0;
    const ghMock: any = {
      checkPermission: async () => ({ allowed: true, permission: "write" }),
      pollPendingActions: async () => {
        pollStep++;
        if (pollStep === 1) {
          return [{ source: "reaction", actionId: 1, username: "alice", userType: "User", command: "approve_plan", rawText: "+1", createdAt: new Date().toISOString() }];
        }
        if (pollStep === 2) {
          return [{ source: "reaction", actionId: 2, username: "alice", userType: "User", command: "approve_preflight_draft", rawText: "+1", createdAt: new Date().toISOString() }];
        }
        return [{ source: "reaction", actionId: 3, username: "alice", userType: "User", command: "approve_plan", rawText: "+1", createdAt: new Date().toISOString() }];
      },
      postComment: async () => 801,
      closeIssue: async () => {},
    };
    const handlers: FlagsmithActionHandlers = {
      startExperiment: startExpSpy,
      patchRollout: async () => {},
      killExperiment: async () => {},
      pauseExperiment: async () => {},
      completeExperiment: async () => {},
      runPreflight: runPreflightSpy,
    };

    await applyGithubActionsCycle(state, ghMock, handlers);
    expect(runPreflightSpy).not.toHaveBeenCalled();
    expect(startExpSpy).not.toHaveBeenCalled();

    // Now human reacts 👍 on draft comment -> approves flows cleanly
    await applyGithubActionsCycle(loadState()!, ghMock, handlers);
    expect(loadState()?.preflightDraft?.status).toBe("approved");
    expect(loadState()?.preflightConfig?.flows).toHaveLength(2);
    expect(fs.readFileSync(draftPath, "utf8")).toContain("draft_approved: true");

    // Next plan 👍 executes Preflight with the approved flows
    runPreflightSpy.mockResolvedValueOnce({
      status: "passed",
      ranAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      durationMs: 120,
      source: "default",
      cohortsTested: 4,
      syntheticIdentitiesCreated: 12,
      cleanedUpCount: 12,
      verdicts: [],
      summaryLine: "Preflight: 4 groups tested · ✅ All passed · 0 real users affected",
    });
    await applyGithubActionsCycle(loadState()!, ghMock, handlers);
    expect(runPreflightSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        preflightConfig: expect.objectContaining({
          flows: expect.arrayContaining([expect.objectContaining({ path: "/api/checkout" })]),
        }),
      })
    );
    expect(startExpSpy).toHaveBeenCalledTimes(1);
  });

  it("prioritizes AI risk-hinted cohorts first in preflight and labels hints in plan comment", async () => {
    const hints = [
      { whatCouldBreak: "Null discount throws for guests", forWhom: "guest users", trait: "user_type", value: "guest" },
      { whatCouldBreak: "Apple Pay fails", forWhom: "iOS users", trait: "platform", value: "mobile_ios" },
    ];
    const priority = buildPriorityCohortsFromHints(hints);
    const discovered = await discoverPreflightCohorts(
      {
        envApiKey: "env-client-key",
        priorityCohorts: priority,
      },
      {
        discoverSqlCohorts: async () => [
          { trait: "platform", value: "web" },
          { trait: "user_type", value: "logged_in" },
          { trait: "user_type", value: "guest" },
          { trait: "platform", value: "mobile_ios" },
        ],
      }
    );

    expect(discovered.cohorts.slice(0, 2)).toEqual([
      { trait: "user_type", value: "guest" },
      { trait: "platform", value: "mobile_ios" },
    ]);

    const planText = formatDecisionComment("approve_plan", {
      riskSummary: "**High** (score 5)",
      aiRiskHints: hints,
    });
    expect(planText).toContain("AI draft, may be wrong");
    expect(planText).toContain("guest users");
    expect(planText).toContain("Null discount throws for guests");

    // Verify risk policy gracefully returns without PR hints if AI_ENABLED=false
    process.env.AI_ENABLED = "false";
    const cfg = loadNightwatchConfig({}, tmpDir);
    const res = await assessAndApplyPrRisk(cfg, 99, {
      getPullRequestDiffFiles: async () => ({
        number: 99,
        url: "https://github.com/org/repo/pull/99",
        title: "Checkout tweak",
        files: [{ filename: "src/checkout/route.ts", additions: 20, deletions: 2 }],
      }),
    });
    expect(res.risk?.level).toBe("High");
    expect(res.risk?.aiRiskHints).toBeUndefined();
  });

  it("opens AI minimal fix Draft PR only when typecheck/tests pass, posts as text on failure, and writes 3-sentence AI incident summary leaving Evidence deterministic", async () => {
    const appDir = path.join(tmpDir, "app", "api", "checkout");
    fs.mkdirSync(appDir, { recursive: true });
    const buggySource = [
      "export function computeDiscount(isGuest: boolean) {",
      "  const discountConfig: { code: string } | undefined = isGuest ? undefined : { code: 'VIP' };",
      "  return (discountConfig as any).code;",
      "}",
    ].join("\n");
    fs.writeFileSync(path.join(appDir, "route.ts"), buggySource, "utf8");

    const baseState: RolloutState = {
      featureName: "new_checkout",
      experimentId: 12,
      status: "blocked",
      currentStep: 0,
      rolloutPercentage: 0,
      steps: [10, 50, 100],
      holdMinutes: 1,
      startedAt: new Date().toISOString(),
      stepStartedAt: new Date().toISOString(),
      consecutiveKillBreaches: 0,
      issueNumber: 88,
      issueUrl: "https://github.com/org/repo/issues/88",
      evidence: {
        generatedAt: new Date().toISOString(),
        totalErrors: 3,
        topErrors: [{ message: "Cannot read properties of undefined (reading 'code')", count: 3, sharePct: 100 }],
        topCodeLocation: { location: "app/api/checkout/route.ts:3", count: 3, sharePct: 100 },
        cohorts: [{ cohort: "guest", count: 3, sharePct: 100 }],
        cohortSummary: "100% of errors in guest users (3/3)",
        oldErrorRatePct: 0,
        oldErrors: 0,
        oldExposed: 0,
        newErrorRatePct: 25,
        newErrors: 3,
        newExposed: 12,
        lastStepNumber: 0,
        lastStepPercentage: 0,
        firstErrorAt: new Date().toISOString(),
        errorOnsetSummary: "during preflight",
        markdown: "### 🔎 Evidence (100% deterministic — no LLM)",
      },
      updatedAt: new Date().toISOString(),
    };

    const createFixPrSpy = vi.fn(async () => ({
      number: 123,
      url: "https://github.com/org/repo/pull/123",
      branch: "nightwatch/ai-fix-new_checkout-1",
    }));
    const postedComments: string[] = [];
    const ghClient = {
      listRepoCandidateSourceFiles: async () => ({
        defaultBranch: "main",
        baseCommitSha: "abc123",
        files: [{ path: "src/app/api/checkout/route.ts", content: buggySource }],
      }),
      createAiFixDraftPr: createFixPrSpy,
      postComment: async (_num: number, body: string) => {
        postedComments.push(body);
        return postedComments.length;
      },
    };

    // Case 1: valid TS fix -> typecheck passes -> opens Draft PR on new branch
    const goodFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  targetText: "  return (discountConfig as any).code;",
                  replacementText: "  return discountConfig?.code ?? null;",
                  explanation: "Safely guard undefined discountConfig for guest checkouts",
                }),
              },
            },
          ],
        }),
        { status: 200 }
      )
    );
    const fixOk = await proposeAiFixAfterStopOrBlock(
      { state: baseState, outcome: "blocked", sourceDir: tmpDir, githubClient: ghClient },
      { aiDeps: { fetchFn: goodFetch as any, env: process.env } }
    );
    expect(fixOk?.status).toBe("draft_pr_opened");
    expect(fixOk?.checksPassed).toBe(true);
    expect(fixOk?.prNumber).toBe(123);
    expect(createFixPrSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        branchName: expect.stringMatching(/^nightwatch\/ai-fix-/),
        filePath: "src/app/api/checkout/route.ts",
      })
    );

    // Case 2: invalid TypeScript patch -> typecheck fails -> NO PR created, posted as text
    createFixPrSpy.mockClear();
    const badFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  targetText: "  return (discountConfig as any).code;",
                  replacementText: "  return (({ invalid syntax ===;",
                  explanation: "Broken draft",
                }),
              },
            },
          ],
        }),
        { status: 200 }
      )
    );
    const brokenState: RolloutState = {
      ...baseState,
      experimentId: 13,
      evidence: {
        ...baseState.evidence!,
        topErrors: [{ message: "Different failure on broken candidate", count: 3, sharePct: 100 }],
      },
    };
    const fixFail = await proposeAiFixAfterStopOrBlock(
      { state: brokenState, outcome: "blocked", sourceDir: tmpDir, githubClient: ghClient },
      { aiDeps: { fetchFn: badFetch as any, env: process.env } }
    );
    expect(fixFail?.status).toBe("posted_as_text");
    expect(fixFail?.checksPassed).toBe(false);
    expect(createFixPrSpy).not.toHaveBeenCalled();
    expect(postedComments.some((c) => c.includes("AI draft, may be wrong") && c.includes("posted as text"))).toBe(true);

    // Case 3: 3-sentence AI incident summary in release report while keeping deterministic Evidence card unchanged
    const sumFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: "Guest checkouts crashed due to missing discount config. Logged-in users were unaffected. Nightwatch blocked the rollout before any real user saw it.",
              },
            },
          ],
        }),
        { status: 200 }
      )
    );
    const summary = await generateAiIncidentSummary(baseState, "blocked", {
      aiDeps: { fetchFn: sumFetch as any, env: process.env },
    });
    expect(summary?.label).toBe("AI draft, may be wrong");
    const reportMd = renderReleaseReport({
      state: { ...baseState, aiIncidentSummary: summary!, aiFixPr: fixOk! },
      outcome: "blocked",
    });
    expect(reportMd).toContain("### 🔎 Evidence (100% deterministic — no LLM)");
    expect(reportMd).toContain("### Incident Summary (AI draft, may be wrong)");
    expect(reportMd).toContain("Guest checkouts crashed due to missing discount config.");
    expect(reportMd).toContain("Draft PR:** [#123]");
  });
});
