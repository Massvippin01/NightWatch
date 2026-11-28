import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { computeUsersHarmed } from "./rules.js";
import {
  applyReleaseMemoryToPlan,
  buildReleaseHistorySummary,
  loadReleaseMemory,
  normalizeCodeAreaKey,
  recordFinishedReleaseToMemory,
} from "./memory.js";
import { assessAndApplyPrRisk, assessMemoryRiskForPlan } from "./policy.js";
import { loadNightwatchConfig } from "./config.js";
import { formatStatusComment } from "./github.js";
import { renderReleaseReport } from "./report.js";
import { createReadOnlyApiServer, toRolloutSummary } from "./api.js";
import { RolloutState, saveState } from "./state.js";

function makeBaseState(overrides: Partial<RolloutState> = {}): RolloutState {
  return {
    featureName: "new_checkout",
    experimentId: 1,
    rolloutMode: "autopilot",
    status: "killed",
    currentStep: 2,
    rolloutPercentage: 0,
    steps: [10, 50, 100],
    holdMinutes: 1,
    startedAt: "2026-11-28T10:00:00.000Z",
    stepStartedAt: "2026-11-28T10:01:00.000Z",
    consecutiveKillBreaches: 2,
    controlExposed: 100,
    controlErrors: 1,
    controlCheckouts: 80,
    treatmentExposed: 100,
    treatmentErrors: 18,
    treatmentCheckouts: 40,
    checkoutViews: 400,
    usersHarmed: 18,
    usersProtected: 300,
    protectedPercentage: 75,
    timeToDetectMs: 18500,
    issueNumber: 101,
    issueUrl: "https://github.com/org/repo/issues/101",
    updatedAt: "2026-11-28T10:02:00.000Z",
    ...overrides,
  };
}

describe("Phase 12C Users Harmed, Release Memory & History API", () => {
  let tmpDir = "";
  const origEnv = { ...process.env };

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-memory-"));
    process.env.STATE_FILE_PATH = path.join(tmpDir, "state.json");
    process.env.NIGHTWATCH_MEMORY_PATH = path.join(tmpDir, "release-memory.json");
    process.env.AI_ENABLED = "false";
  });

  afterEach(() => {
    process.env = { ...origEnv };
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("computes Users harmed cleanly and renders it in API summary, GitHub status comment, and release report", () => {
    expect(computeUsersHarmed(18)).toBe(18);
    expect(computeUsersHarmed(-3)).toBe(0);

    const killed = makeBaseState({ usersHarmed: 18, treatmentErrors: 18, usersProtected: 300 });
    expect(toRolloutSummary(killed).usersHarmed).toBe(18);

    const comment = formatStatusComment({
      state: killed,
      data: {
        control: { exposed: 100, errors: 1, checkouts: 80 },
        treatment: { exposed: 100, errors: 18, checkouts: 40 },
        checkoutViews: 400,
        windows: [],
      },
      brakeDecision: { type: "KILL_TRIGGERED", message: "Error spike", consecutiveKillBreaches: 2 },
      usersProtected: 300,
      estimatedErrorsPrevented: 54,
      acceleratorSummary: "Stopped",
      errorHistoryControl: [1],
      errorHistoryTreatment: [18],
    });
    expect(comment).toContain("Users harmed: **18**");
    expect(comment).toContain("Users protected so far: 300");

    const report = renderReleaseReport({ state: killed, outcome: "killed" });
    expect(report).toContain("**Users harmed:** 18 (distinct real users affected) · **Users protected:** 300");

    // Preflight-blocked release guarantees 0 real users harmed
    const blocked = makeBaseState({ status: "blocked", usersHarmed: 0, treatmentErrors: 0, usersProtected: 0 });
    expect(toRolloutSummary(blocked).usersHarmed).toBe(0);
    const blockedReport = renderReleaseReport({ state: blocked, outcome: "blocked" });
    expect(blockedReport).toContain("**Users harmed:** 0");
  });

  it("appends finished releases to release memory and hardens the next plan deterministically for repeat risky areas", async () => {
    expect(normalizeCodeAreaKey("apps/demo-shop/src/app/api/checkout/route.ts:149")).toBe("checkout/route.ts");

    // Seed 5 recent stops: 2 on checkout/route.ts, 2 on auth/login.ts, 1 on billing/invoice.ts
    const entries: Array<{ id: string; file: string; harmed: number; detector: string; cohort: string }> = [
      { id: "r1", file: "apps/demo-shop/src/app/api/checkout/route.ts", harmed: 12, detector: "Overall error rate", cohort: "guest users" },
      { id: "r2", file: "src/app/api/auth/login.ts", harmed: 4, detector: "New error type", cohort: "mobile_ios" },
      { id: "r3", file: "src/app/api/checkout/route.ts", harmed: 0, detector: "Preflight synthetic probe", cohort: "guest users" },
      { id: "r4", file: "src/app/api/billing/invoice.ts", harmed: 7, detector: "Latency p95", cohort: "All users" },
      { id: "r5", file: "src/app/api/auth/login.ts", harmed: 9, detector: "Per-segment scan", cohort: "iOS users" },
    ];
    entries.forEach((e, idx) => {
      recordFinishedReleaseToMemory(
        makeBaseState({
          experimentId: idx + 1,
          issueNumber: idx + 10,
          startedAt: `2026-11-28T0${idx}:00:00.000Z`,
          usersHarmed: e.harmed,
          treatmentErrors: e.harmed,
          triggeredDetector: { id: "d", name: e.detector, signal: "sig", headline: "bad" },
          riskAssessment: {
            level: "Medium",
            score: 3,
            reasons: ["r"],
            appliedActions: [],
            filesChanged: 1,
            linesChanged: 10,
            prFiles: [e.file],
            sensitiveFiles: [e.file],
            testsTouched: false,
          },
          evidence: {
            generatedAt: "2026-11-28T00:05:00.000Z",
            totalErrors: e.harmed,
            topErrors: [],
            topCodeLocation: { location: `${e.file}:50`, count: 1, sharePct: 100 },
            cohorts: [{ cohort: e.cohort, count: 1, sharePct: 100 }],
            cohortSummary: e.cohort,
            oldErrorRatePct: 0,
            oldErrors: 0,
            oldExposed: 10,
            newErrorRatePct: 20,
            newErrors: e.harmed,
            newExposed: 10,
            lastStepNumber: 1,
            lastStepPercentage: 10,
            firstErrorAt: null,
            errorOnsetSummary: "now",
            markdown: "ev",
          },
        }),
        e.harmed === 0 ? "blocked" : "killed",
        { finishedAt: `2026-11-28T0${idx}:10:00.000Z` }
      );
    });

    // Idempotent re-record does not duplicate existing entry
    recordFinishedReleaseToMemory(
      makeBaseState({
        experimentId: 1,
        issueNumber: 10,
        startedAt: "2026-11-28T00:00:00.000Z",
        usersHarmed: 12,
        riskAssessment: {
          level: "Medium",
          score: 3,
          reasons: ["r"],
          appliedActions: [],
          filesChanged: 1,
          linesChanged: 10,
          prFiles: ["apps/demo-shop/src/app/api/checkout/route.ts"],
          sensitiveFiles: ["apps/demo-shop/src/app/api/checkout/route.ts"],
          testsTouched: false,
        },
      }),
      "killed",
      { finishedAt: "2026-11-28T00:10:00.000Z" }
    );
    expect(loadReleaseMemory()).toHaveLength(5);

    // PR touching checkout/route.ts matches 2 of the last 5 stops -> preflight mandatory, internal stage first, longer hold
    const baseCfg = loadNightwatchConfig({}, tmpDir);
    expect(baseCfg.preflight?.enabled).not.toBe(true);
    const { config: hardenedCfg, risk } = await assessAndApplyPrRisk(baseCfg, 42, {
      getPullRequestDiffFiles: async () => ({
        number: 42,
        url: "https://github.com/org/repo/pull/42",
        title: "Refactor guest discount calculation",
        files: [{ filename: "apps/demo-shop/src/app/api/checkout/route.ts", additions: 5, deletions: 2 }],
      }),
    });
    expect(hardenedCfg.preflight?.enabled).toBe(true);
    expect(hardenedCfg.stages?.[0]).toMatchObject({ name: "internal", kind: "segment", trait: "is_internal", value: "true" });
    expect(hardenedCfg.holdMinutes).toBeGreaterThan(baseCfg.holdMinutes);
    expect(risk?.memoryReasons).toContain("checkout/route.ts caused 2 of the last 5 stops");

    // Unrelated clean area does not trigger memory hardening
    const untouched = applyReleaseMemoryToPlan(baseCfg, { prFiles: ["docs/README.md"] });
    expect(untouched.triggered).toBe(false);
    expect(untouched.reasons).toEqual([]);

    // Standalone start without PR still checks flag stops in memory
    const standalone = assessMemoryRiskForPlan(baseCfg);
    expect(standalone.risk?.reasons[0]).toContain("caused 5 of the last 5 stops");
  });

  it("builds chronological harmed trends & riskiest areas and serves read-only GET /api/history", async () => {
    saveState(makeBaseState({ usersHarmed: 14, usersProtected: 250 }));
    recordFinishedReleaseToMemory(
      makeBaseState({
        featureName: "new_checkout",
        experimentId: 1,
        usersHarmed: 14,
        usersProtected: 250,
        riskAssessment: {
          level: "High",
          score: 5,
          reasons: [],
          appliedActions: [],
          filesChanged: 1,
          linesChanged: 20,
          prFiles: ["src/app/api/checkout/route.ts"],
          sensitiveFiles: ["src/app/api/checkout/route.ts"],
          testsTouched: false,
        },
      }),
      "killed",
      { finishedAt: "2026-11-28T09:00:00.000Z" }
    );
    recordFinishedReleaseToMemory(
      makeBaseState({
        featureName: "fast_cart",
        experimentId: 2,
        issueNumber: 102,
        startedAt: "2026-11-28T11:00:00.000Z",
        usersHarmed: 0,
        treatmentErrors: 0,
        usersProtected: 900,
        riskAssessment: {
          level: "Low",
          score: 0,
          reasons: [],
          appliedActions: [],
          filesChanged: 1,
          linesChanged: 4,
          prFiles: ["src/app/cart/page.tsx"],
          sensitiveFiles: [],
          testsTouched: true,
        },
      }),
      "shipped",
      { finishedAt: "2026-11-28T11:30:00.000Z" }
    );

    const summary = buildReleaseHistorySummary();
    expect(summary.totals).toEqual({
      totalReleases: 2,
      shipped: 1,
      stoppedOrBlocked: 1,
      totalUsersHarmed: 14,
      totalUsersProtected: 1150,
    });
    expect(summary.harmedTrend.map((p) => p.usersHarmed)).toEqual([14, 0]);
    expect(summary.riskiestAreas[0]).toMatchObject({
      area: "checkout/route.ts",
      stopCount: 1,
      totalUsersHarmed: 14,
    });

    const server = createReadOnlyApiServer();
    let statusCode = 0;
    let body = "";
    server.emit(
      "request",
      { method: "GET", url: "/api/history" } as any,
      {
        statusCode: 0,
        setHeader() {},
        end(chunk?: string) {
          statusCode = this.statusCode;
          if (chunk) body += String(chunk);
        },
      } as any
    );
    expect(statusCode).toBe(200);
    const json = JSON.parse(body);
    expect(json.history.totals.totalUsersHarmed).toBe(14);
    expect(json.history.riskiestAreas[0].area).toBe("checkout/route.ts");
  });
});
