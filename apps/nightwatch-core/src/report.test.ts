import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  formatFlagsmithGuardedDescription,
  renderReleaseReport,
  saveReleaseReportFile,
  syncFlagsmithDescription,
  restoreFlagsmithDescription,
} from "./report.js";
import type { RolloutState } from "./state.js";

function sampleState(overrides: Partial<RolloutState> = {}): RolloutState {
  return {
    featureName: "new_checkout",
    featureId: 1,
    mvOptionId: 1,
    experimentId: 12,
    rolloutMode: "autopilot",
    planApproved: true,
    shipMode: "auto",
    status: "completed",
    currentStep: 3,
    rolloutPercentage: 100,
    startedAt: "2026-11-27T10:00:00.000Z",
    stepStartedAt: "2026-11-27T10:02:00.000Z",
    consecutiveKillBreaches: 0,
    issueNumber: 37,
    issueUrl: "https://github.com/Massvippin01/Test/issues/37",
    controlExposed: 140,
    controlErrors: 0,
    controlCheckouts: 62,
    treatmentExposed: 138,
    treatmentErrors: 0,
    treatmentCheckouts: 69,
    checkoutViews: 300,
    usersProtected: 162,
    protectedPercentage: 54,
    estimatedErrorsPrevented: 0,
    timeline: [
      { timestamp: "2026-11-27T10:00:00.000Z", actor: "cli", source: "cli", action: "start", details: "Created #12" },
      { timestamp: "2026-11-27T10:00:20.000Z", actor: "Massvippin01", source: "github", action: "approve_plan:step1" },
      { timestamp: "2026-11-27T10:01:00.000Z", actor: "nightwatch-autopilot", source: "accelerator", action: "auto_advance:step2" },
      { timestamp: "2026-11-27T10:02:00.000Z", actor: "nightwatch-autopilot", source: "accelerator", action: "auto_advance:step3" },
      { timestamp: "2026-11-27T10:03:00.000Z", actor: "nightwatch-autopilot", source: "accelerator", action: "auto_ship" },
    ],
    updatedAt: "2026-11-27T10:03:00.000Z",
    ...overrides,
  };
}

describe("Flagsmith Guarded Description & Release Report", () => {
  let tmpDir = "";

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-report-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("formats guarded description accurately across healthy, paused, killed, and shipped states", () => {
    const url = "https://github.com/Massvippin01/Test/issues/37";
    expect(
      formatFlagsmithGuardedDescription({ currentStep: 1, health: "healthy", issueUrl: url })
    ).toBe(`🪂 Protected by Parachute · step 1/3 · healthy · ${url}`);

    expect(
      formatFlagsmithGuardedDescription({ currentStep: 2, health: "paused", issueUrl: url })
    ).toBe(`🪂 Protected by Parachute · step 2/3 · paused · ${url}`);

    expect(
      formatFlagsmithGuardedDescription({ currentStep: 2, health: "killed", issueUrl: url })
    ).toBe(`🪂 Protected by Parachute · step 2/3 · killed · ${url}`);

    expect(
      formatFlagsmithGuardedDescription({ currentStep: 3, health: "shipped", issueUrl: url })
    ).toBe(`🪂 Protected by Parachute · step 3/3 · shipped · ${url}`);
  });

  it("renders shipped, killed (with Evidence + Flagsmith results), and abandoned reports and saves reports/<flag>-<YYYY-MM-DD-HHMM>-issue<N>.md", () => {
    const shippedMd = renderReleaseReport({
      state: sampleState(),
      outcome: "shipped",
      officialResults: {
        computed_at: "2026-11-27T10:03:00Z",
        evaluations: [
          {
            metric: { name: "checkout" },
            control: { metric_value: 0.44, exposures: 140 },
            variants: [{ variant_key: "treatment", metric_value: 0.5, exposures: 138, chance_to_win: 0.96, p_value: 0.04 }],
          },
        ],
      },
      generatedAt: new Date("2026-11-27T10:03:05.000Z"),
    });

    expect(shippedMd).toContain("Parachute Release Report — `new_checkout` (SHIPPED)");
    expect(shippedMd).toContain("**approve_plan:step1** by `@Massvippin01`");
    expect(shippedMd).toContain("**auto_ship** by `@nightwatch-autopilot`");
    expect(shippedMd).toContain("140");
    expect(shippedMd).toContain("96.0% win prob");

    const killedMd = renderReleaseReport({
      state: sampleState({
        status: "killed",
        currentStep: 1,
        rolloutPercentage: 10,
        treatmentErrors: 32,
        usersProtected: 1300,
        protectedPercentage: 95.1,
        estimatedErrorsPrevented: 610,
        timeToDetectMs: 18400,
        timeToKillMs: 0,
        killPropagationMs: 1120,
        evidence: {
          generatedAt: "2026-11-27T10:01:00Z",
          totalErrors: 32,
          topErrors: [{ message: "Cannot read properties of undefined (reading 'discount_code')", count: 32, sharePct: 100 }],
          topCodeLocation: { location: "app/api/checkout/route.ts:56", count: 32, sharePct: 100 },
          cohorts: [{ cohort: "guest users", count: 32, sharePct: 100 }],
          cohortSummary: "100% of errors: guest users (32/32)",
          oldErrorRatePct: 0,
          oldErrors: 0,
          oldExposed: 70,
          newErrorRatePct: 50,
          newErrors: 32,
          newExposed: 64,
          lastStepNumber: 1,
          lastStepPercentage: 10,
          firstErrorAt: "2026-11-27T10:00:25Z",
          errorOnsetSummary: "+5.0s after Step 1",
          markdown: "### 🔎 Evidence\n- Most common code location: `app/api/checkout/route.ts:56`\n- Cohort breakdown: 100% of errors: guest users",
        },
      }),
      outcome: "killed",
      generatedAt: new Date("2026-11-27T10:01:10.000Z"),
    });

    expect(killedMd).toContain("STOPPED");
    expect(killedMd).toContain("🔎 Evidence");
    expect(killedMd).toContain("app/api/checkout/route.ts:56");
    expect(killedMd).toContain("1.12 s");

    const abandonedMd = renderReleaseReport({
      state: sampleState({ status: "completed", currentStep: 2 }),
      outcome: "abandoned",
      generatedAt: new Date("2026-11-27T10:02:10.000Z"),
    });
    expect(abandonedMd).toContain("ABANDONED");
    expect(abandonedMd).toContain("reverted 100% of users to current version");

    const saved = saveReleaseReportFile("new_checkout", killedMd, {
      reportsDir: tmpDir,
      date: new Date("2026-11-27T10:01:10.000Z"),
      issueNumber: 37,
    });
    expect(path.basename(saved)).toBe("new_checkout-2026-11-27-1001-issue37.md");
    expect(fs.readFileSync(saved, "utf8")).toContain("Parachute Release Report");

    const savedSecond = saveReleaseReportFile("new_checkout", shippedMd, {
      reportsDir: tmpDir,
      date: new Date("2026-11-27T10:01:10.000Z"),
      issueNumber: 38,
    });
    expect(path.basename(savedSecond)).toBe("new_checkout-2026-11-27-1001-issue38.md");
    expect(fs.existsSync(saved)).toBe(true);
    expect(fs.existsSync(savedSecond)).toBe(true);
  });

  it("updates Flagsmith description only on state changes and restores original when rollout ends", async () => {
    const calls: Array<{ projectId: number; featureId: number; desc: string }> = [];
    const setter = async (projectId: number, featureId: number, desc: string) => {
      calls.push({ projectId, featureId, desc });
    };

    const st = sampleState({
      status: "running",
      currentStep: 1,
      originalFlagDescription: "Original checkout flag description",
    });

    // 1. Initial sync writes healthy step 1/3
    expect(await syncFlagsmithDescription(st, "healthy", setter)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].desc).toBe(
      "🪂 Protected by Parachute · step 1/3 · healthy · https://github.com/Massvippin01/Test/issues/37"
    );

    // 2. Repeated sync with identical state is skipped (no redundant CLI call)
    expect(await syncFlagsmithDescription(st, "healthy", setter)).toBe(false);
    expect(calls).toHaveLength(1);

    // 3. Pause triggers update
    st.status = "paused";
    expect(await syncFlagsmithDescription(st, "paused", setter)).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[1].desc).toContain("· step 1/3 · paused ·");

    // 4. Restore puts original description back cleanly (and skips duplicate restore)
    expect(await restoreFlagsmithDescription(st, setter)).toBe(true);
    expect(calls).toHaveLength(3);
    expect(calls[2].desc).toBe("Original checkout flag description");
    expect(await restoreFlagsmithDescription(st, setter)).toBe(false);
    expect(calls).toHaveLength(3);
  });
});
