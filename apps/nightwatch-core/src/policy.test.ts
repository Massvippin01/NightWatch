import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  applyHighRiskPolicyToConfig,
  evaluatePrRisk,
  evaluateReleaseWindow,
  formatRiskSummaryLine,
  ReleaseWindowsConfig,
} from "./policy.js";
import { loadNightwatchConfig } from "./config.js";
import { formatAffectedUsersCsv, maskUserId } from "./events.js";

describe("Phase 10C Policy: Release Windows, PR Risk Score & Affected Users", () => {
  let tmpDir = "";
  const origEnv = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-policy-"));
    process.env.STATE_FILE_PATH = path.join(tmpDir, "state.json");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...origEnv };
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("evaluates weekly & daily release windows accurately across timezones", () => {
    const winCfg: ReleaseWindowsConfig = {
      timezone: "America/New_York", // UTC-5 in late Nov (EST)
      blocked: [{ start: "Fri 16:00", end: "Mon 09:00", reason: "Weekend freeze" }],
    };

    // 2026-11-27 is Friday. 20:59 UTC === 15:59 EST (1 min before freeze) -> allowed
    expect(evaluateReleaseWindow(winCfg, new Date("2026-11-27T20:59:00Z")).allowed).toBe(true);
    // 21:00 UTC === 16:00 EST -> blocked
    const friClosed = evaluateReleaseWindow(winCfg, new Date("2026-11-27T21:00:00Z"));
    expect(friClosed.allowed).toBe(false);
    expect(friClosed.reason).toBe("Weekend freeze");
    expect(friClosed.nextOpenSummary).toBe("Mon 09:00");

    // Sunday 15:00 UTC === Sunday 10:00 EST -> blocked
    expect(evaluateReleaseWindow(winCfg, new Date("2026-11-29T15:00:00Z")).allowed).toBe(false);
    // Monday 13:59 UTC === Monday 08:59 EST -> blocked
    expect(evaluateReleaseWindow(winCfg, new Date("2026-11-30T13:59:00Z")).allowed).toBe(false);
    // Monday 14:00 UTC === Monday 09:00 EST -> open again!
    expect(evaluateReleaseWindow(winCfg, new Date("2026-11-30T14:00:00Z")).allowed).toBe(true);

    // Daily overnight window wrapping midnight
    const dailyCfg: ReleaseWindowsConfig = {
      timezone: "UTC",
      blocked: [{ start: "22:00", end: "06:00", reason: "Overnight quiet hours" }],
    };
    expect(evaluateReleaseWindow(dailyCfg, new Date("2026-11-27T23:30:00Z")).allowed).toBe(false);
    expect(evaluateReleaseWindow(dailyCfg, new Date("2026-11-27T05:59:00Z")).allowed).toBe(false);
    expect(evaluateReleaseWindow(dailyCfg, new Date("2026-11-27T12:00:00Z")).allowed).toBe(true);
  });

  it("loads release_windows and risk_policy from nightwatch.yml", () => {
    const ymlPath = path.join(tmpDir, "nightwatch.yml");
    fs.writeFileSync(
      ymlPath,
      [
        "flag: checkout_v2",
        "mode: autopilot",
        "hold_minutes: 1",
        "release_windows:",
        "  timezone: America/New_York",
        "  blocked:",
        '    - start: "Fri 16:00"',
        '      end: "Mon 09:00"',
        '      reason: "No weekend ramps"',
        "risk_policy:",
        "  sensitive_paths: [checkout, payment, auth, billing]",
        "  high_risk_hold_multiplier: 3",
        "  high_risk_force_guarded: true",
        "  high_risk_internal_stage: true",
      ].join("\n"),
      "utf8"
    );

    const cfg = loadNightwatchConfig({}, tmpDir);
    expect(cfg.releaseWindows?.timezone).toBe("America/New_York");
    expect(cfg.releaseWindows?.blocked[0]).toEqual({
      start: "Fri 16:00",
      end: "Mon 09:00",
      reason: "No weekend ramps",
    });
    expect(cfg.riskPolicy?.highRiskHoldMultiplier).toBe(3);
  });

  it("scores PR diffs deterministically (Low/Medium/High) and upgrades High risk to guarded + internal + longer hold", () => {
    const low = evaluatePrRisk({
      prNumber: 10,
      files: [
        { filename: "src/components/Badge.tsx", additions: 12, deletions: 4 },
        { filename: "src/components/Badge.test.tsx", additions: 18, deletions: 0 },
      ],
    });
    expect(low.level).toBe("Low");
    expect(low.reasons.some((r) => r.includes("Includes test updates"))).toBe(true);

    const med = evaluatePrRisk({
      prNumber: 11,
      files: [
        { filename: "src/checkout/cart.ts", additions: 30, deletions: 10 },
        { filename: "src/checkout/cart.test.ts", additions: 25, deletions: 5 },
      ],
    });
    expect(med.level).toBe("Medium");
    expect(med.reasons.some((r) => r.includes("Touched sensitive path"))).toBe(true);

    const high = evaluatePrRisk({
      prNumber: 12,
      files: [
        { filename: "src/checkout/payment-flow.ts", additions: 180, deletions: 40 },
        { filename: "src/billing/invoice.ts", additions: 60, deletions: 10 },
        { filename: "src/lib/a.ts", additions: 10, deletions: 5 },
        { filename: "src/lib/b.ts", additions: 5, deletions: 2 },
      ],
    });
    expect(high.level).toBe("High");
    expect(high.testsTouched).toBe(false);
    expect(high.reasons.some((r) => r.includes("Touched sensitive path"))).toBe(true);
    expect(high.reasons.some((r) => r.includes("No test files modified"))).toBe(true);

    const baseCfg = loadNightwatchConfig({ mode: "autopilot", holdMinutes: 1 }, tmpDir);
    const { config: updated, risk } = applyHighRiskPolicyToConfig(baseCfg, high);
    expect(updated.mode).toBe("guarded");
    expect(updated.holdMinutes).toBe(2);
    expect(updated.stages?.[0]).toMatchObject({
      name: "internal",
      kind: "segment",
      trait: "is_internal",
      value: "true",
      approval: "human",
    });
    expect(formatRiskSummaryLine(risk)).toContain("**High**");
    expect(risk.appliedActions.length).toBeGreaterThanOrEqual(3);
  });

  it("holds accelerator ramps outside release windows while brake ALWAYS still triggers", async () => {
    vi.doMock("./flagsmith.js", async (orig) => {
      const a = await orig<typeof import("./flagsmith.js")>();
      return {
        ...a,
        patchRollout: vi.fn(),
        killExperiment: vi.fn().mockResolvedValue({}),
        completeExperiment: vi.fn(),
        refreshExperimentResults: vi.fn(),
        setFeatureDescription: vi.fn(),
      };
    });
    vi.doMock("./events.js", async (orig) => {
      const a = await orig<typeof import("./events.js")>();
      return {
        ...a,
        getBrakeEventsData: vi.fn().mockResolvedValue({
          control: { exposed: 100, errors: 1, checkouts: 50 },
          treatment: { exposed: 100, errors: 30, checkouts: 20 },
          checkoutViews: 200,
          windows: [],
        }),
        getKillErrorRows: vi.fn().mockResolvedValue([]),
      };
    });

    const stateMod = await import("./state.js");
    const { executeAcceleratorCycle, executeBrakeCycle } = await import("./loop.js");

    // 2026-11-28 is Saturday -> inside Fri 16:00-Mon 09:00 weekend freeze!
    const saturdayMs = Date.parse("2026-11-28T15:00:00Z");
    stateMod.saveState({
      featureName: "freeze_test",
      experimentId: 1,
      rolloutMode: "autopilot",
      planApproved: true,
      shipMode: "auto",
      steps: [10, 50, 100],
      holdMinutes: 0.2,
      releaseWindows: {
        timezone: "UTC",
        blocked: [{ start: "Fri 16:00", end: "Mon 09:00", reason: "Weekend freeze" }],
      },
      issueNumber: 88,
      status: "running",
      currentStep: 1,
      rolloutPercentage: 10,
      startedAt: new Date(saturdayMs - 120_000).toISOString(),
      stepStartedAt: new Date(saturdayMs - 120_000).toISOString(),
      consecutiveKillBreaches: 1,
      updatedAt: new Date(saturdayMs).toISOString(),
    });

    const ghMock = {
      postComment: vi.fn().mockResolvedValue(1),
      upsertStatusComment: vi.fn().mockResolvedValue({ commentId: 2, updated: true }),
      closeIssue: vi.fn(),
    } as any;
    const patchMock = vi.fn();
    const killMock = vi.fn().mockResolvedValue({});

    // 1. Ramp outside release window MUST wait and NOT call patchRollout
    await executeAcceleratorCycle(
      stateMod.loadState()!,
      { type: "NONE", message: "healthy", consecutiveKillBreaches: 0 },
      ghMock,
      {
        nowMs: saturdayMs,
        rawMetrics: {
          control: { exposed: 100, errors: 0, checkouts: 50 },
          treatment: { exposed: 100, errors: 0, checkouts: 50 },
          checkoutViews: 200,
          windows: [],
        },
        officialMetrics: null,
        handlers: {
          startExperiment: vi.fn(),
          patchRollout: patchMock,
          killExperiment: killMock,
          pauseExperiment: vi.fn(),
          completeExperiment: vi.fn(),
        },
      }
    );
    expect(patchMock).not.toHaveBeenCalled();
    expect(stateMod.loadState()!.lastAcceleratorAction).toBe("WAITING_RELEASE_WINDOW");
    expect(ghMock.postComment).toHaveBeenCalledWith(
      88,
      expect.stringContaining("outside release window")
    );

    // 2. Brake ALWAYS works even during weekend release freeze (2 consecutive checks -> auto-stop)
    const errEventData = {
      control: { exposed: 100, errors: 0, checkouts: 50 },
      treatment: { exposed: 100, errors: 30, checkouts: 45 },
      checkoutViews: 200,
      windows: [],
    };
    const brakeHandlers = {
      startExperiment: vi.fn(),
      patchRollout: patchMock,
      killExperiment: killMock,
      pauseExperiment: vi.fn(),
      completeExperiment: vi.fn(),
    };
    await executeBrakeCycle(stateMod.loadState()!, ghMock, {
      eventData: errEventData,
      handlers: brakeHandlers,
    });
    const brakeRes = await executeBrakeCycle(stateMod.loadState()!, ghMock, {
      eventData: errEventData,
      handlers: brakeHandlers,
    });
    expect(brakeRes.type).toBe("KILL_TRIGGERED");
    expect(killMock).toHaveBeenCalled();
    expect(stateMod.loadState()!.status).toBe("killed");
  });

  it("masks user IDs consistently and exports RFC-4180 CSV for affected users", () => {
    expect(maskUserId("user-42-108")).toBe("user***108");
    expect(maskUserId("guest-52")).toBe("gu***52");
    expect(maskUserId("abc")).toBe("**c");

    const csv = formatAffectedUsersCsv({
      featureName: "new_checkout",
      totalNewVersionUsers: 2,
      totalErrorUsers: 1,
      bySegment: [],
      users: [
        {
          maskedId: "gues***-1",
          sawNewVersionAt: "2026-11-27T12:00:00.000Z",
          hitError: true,
          errorAt: "2026-11-27T12:00:05.000Z",
          errorMessage: 'TypeError: Cannot read "discount"',
          platform: "mobile_ios",
          userType: "guest",
          country: "US",
          segments: { platform: "mobile_ios" },
        },
      ],
    });
    expect(csv).toContain("masked_user_id,saw_new_version_at,hit_error");
    expect(csv).toContain('"TypeError: Cannot read ""discount"""');
  });
});
