import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  buildFeatureHealthWebhookPayload,
  formatBrakeHealthReason,
  formatCodeLocationShort,
  maskWebhookUrl,
  resolveFeatureHealthWebhookUrl,
} from "./health.js";
import { executeBrakeCycle, finalizeRolloutRelease } from "./loop.js";
import { saveState, loadState, RolloutState } from "./state.js";

describe("Feature Health Payload Mapping & Reason Formatting", () => {
  it("builds valid Flagsmith WebhookEvent payloads for unhealthy and healthy statuses", () => {
    const unhealthy = buildFeatureHealthWebhookPayload({
      feature: "new_checkout",
      environment: "Production",
      status: "unhealthy",
      reasonText: "iOS only: 31% errors vs 0.4% · route.ts:56",
      issueUrl: "https://github.com/acme/shop/issues/12",
    });

    expect(unhealthy).toEqual({
      feature: "new_checkout",
      environment: "Production",
      status: "unhealthy",
      reason: {
        text_blocks: [
          {
            title: "Nightwatch Brake",
            text: "iOS only: 31% errors vs 0.4% · route.ts:56",
          },
        ],
        url_blocks: [
          {
            title: "Release Issue",
            url: "https://github.com/acme/shop/issues/12",
          },
        ],
      },
    });

    const healthyNoReason = buildFeatureHealthWebhookPayload({
      feature: "new_checkout",
      environment: "Production",
      status: "healthy",
    });
    expect(healthyNoReason).toEqual({
      feature: "new_checkout",
      environment: "Production",
      status: "healthy",
    });
    expect(healthyNoReason.reason).toBeUndefined();
  });

  it("formats segment, latency, pause, and early brake signal reasons in plain words", () => {
    const iosReason = formatBrakeHealthReason({
      decision: {
        type: "KILL_TRIGGERED",
        message: "Only iOS users affected",
        consecutiveKillBreaches: 2,
        details: {
          failingSegment: {
            trait: "platform",
            value: "mobile_ios",
            humanLabel: "iOS users",
            controlExposed: 250,
            controlErrors: 1,
            controlErrorRatePct: 0.4,
            treatmentExposed: 100,
            treatmentErrors: 31,
            treatmentErrorRatePct: 31,
            confidence: 0.999,
            bonferroniThreshold: 0.994,
            testedSegments: 8,
            ratio: 77.5,
          },
        },
      },
      topFileLine: "app/api/checkout/route.ts:56",
    });
    expect(iosReason).toBe("iOS only: 31% errors vs 0.4% · route.ts:56");

    const latReason = formatBrakeHealthReason({
      decision: {
        type: "KILL_TRIGGERED",
        message: "Latency regression",
        consecutiveKillBreaches: 2,
        details: {
          detector: { id: "latency", name: "Latency", signal: "latency", headline: "Slow checkout" },
          latencySummary: {
            controlMeanMs: 90,
            treatmentMeanMs: 420,
            controlP95Ms: 210,
            treatmentP95Ms: 950,
            p95Ratio: 4.52,
          },
        },
      },
    });
    expect(latReason).toBe("Slow checkout p95: 950 ms vs 210 ms (4.5×)");

    const earlyReason = formatBrakeHealthReason({
      decision: {
        type: "NONE",
        message: "Early spike",
        consecutiveKillBreaches: 1,
      },
      controlRate: 0.005,
      treatmentRate: 0.18,
      topFileLine: "app/api/checkout/route.ts:56",
      earlyCheckNumber: 1,
    });
    expect(earlyReason).toBe("High error rate: 18% vs 0.5% · route.ts:56 (check 1/2)");

    const pauseReason = formatBrakeHealthReason({
      decision: {
        type: "PAUSE_NOT_YOUR_FAULT",
        message: "Control spiked",
        consecutiveKillBreaches: 0,
        details: { latestControlWindowErrorRate: 0.14 },
      },
    });
    expect(pauseReason).toBe("Paused (not your fault): current version errors spiked to 14%");
  });

  it("normalizes localhost vs docker compose origins and masks webhook tokens", () => {
    expect(
      resolveFeatureHealthWebhookUrl(
        "http://localhost:8000/api/v1/feature-health/abc123def456/",
        "http://flagsmith:8000/api/v1/"
      )
    ).toBe("http://flagsmith:8000/api/v1/feature-health/abc123def456/");

    expect(
      resolveFeatureHealthWebhookUrl(
        "https://flags.example.com/api/v1/feature-health/abc123/",
        "http://flagsmith:8000/api/v1/"
      )
    ).toBe("https://flags.example.com/api/v1/feature-health/abc123/");

    expect(formatCodeLocationShort("apps\\demo-shop\\src\\app\\api\\checkout\\route.ts:56")).toBe(
      "route.ts:56"
    );

    expect(maskWebhookUrl("http://localhost:8000/api/v1/feature-health/9d3a1f77-abcd:sig1234/")).toBe(
      "http://localhost:8000/api/v1/feature-health/9d3a1f...1234/"
    );
  });

  describe("Lifecycle Webhook Calls (Brake signal, Stop, Recovery, Ship) + Description Preservation", () => {
    let tmpDir = "";

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-health-loop-"));
      process.env.STATE_FILE_PATH = path.join(tmpDir, "state.json");
      process.env.HOLD_MINUTES = "3";
      process.env.AUTO_KILL = "true";
    });

    afterEach(() => {
      delete process.env.STATE_FILE_PATH;
      delete process.env.HOLD_MINUTES;
      delete process.env.AUTO_KILL;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    function makeBaseState(): RolloutState {
      return {
        featureName: "new_checkout",
        featureId: 1,
        mvOptionId: 1,
        originalFlagDescription: "Checkout flag",
        experimentId: 10,
        rolloutMode: "autopilot",
        planApproved: true,
        shipMode: "auto",
        steps: [10, 50, 100],
        currentStep: 1,
        rolloutPercentage: 10,
        status: "running",
        startedAt: "2026-11-28T05:00:00Z",
        stepStartedAt: "2026-11-28T05:00:00Z",
        consecutiveKillBreaches: 0,
        updatedAt: "2026-11-28T05:00:00Z",
      };
    }

    it("posts unhealthy on check 1/2 brake signal, recovers healthy when cleared, then posts healthy on ship while keeping description", async () => {
      const state = makeBaseState();
      saveState(state);

      const healthEvents: Array<{ status: string; reasonText?: string }> = [];
      const descriptions: string[] = [];

      const handlers = {
        startExperiment: vi.fn(),
        patchRollout: vi.fn(),
        killExperiment: vi.fn(),
        pauseExperiment: vi.fn(),
        completeExperiment: vi.fn(),
        setFeatureDescription: vi.fn(async (_pid: number, _fid: number, d: string) => {
          descriptions.push(d);
        }),
        reportFeatureHealth: vi.fn(async (p: { status: "healthy" | "unhealthy"; reasonText?: string }) => {
          healthEvents.push({ status: p.status, reasonText: p.reasonText });
          return true;
        }),
      };

      // 1. Check 1/2 brake breach -> posts unhealthy even before kill fires
      await executeBrakeCycle(loadState()!, null, {
        handlers,
        eventData: {
          control: { exposed: 100, errors: 0, checkouts: 50 },
          treatment: { exposed: 100, errors: 30, checkouts: 50 },
          checkoutViews: 400,
          windows: [],
        },
      });
      expect(healthEvents).toHaveLength(1);
      expect(healthEvents[0].status).toBe("unhealthy");
      expect(healthEvents[0].reasonText).toContain("check 1/2");

      // 2. Subsequent healthy cycle -> recovers and posts healthy
      await executeBrakeCycle(loadState()!, null, {
        handlers,
        eventData: {
          control: { exposed: 200, errors: 2, checkouts: 100 },
          treatment: { exposed: 200, errors: 2, checkouts: 100 },
          checkoutViews: 500,
          windows: [],
        },
      });
      expect(healthEvents).toHaveLength(2);
      expect(healthEvents[1].status).toBe("healthy");

      // 3. Ship -> posts healthy and restores description cleanly
      await finalizeRolloutRelease(loadState()!, "shipped", null, {
        handlers,
        reportsDir: tmpDir,
      });
      expect(healthEvents).toHaveLength(3);
      expect(healthEvents[2].status).toBe("healthy");
      expect(descriptions).toContain("Checkout flag");
    });

    it("posts unhealthy on check 2/2 full stop and pause events", async () => {
      const state = makeBaseState();
      saveState(state);

      const healthEvents: Array<{ status: string; reasonText?: string }> = [];
      const handlers = {
        startExperiment: vi.fn(),
        patchRollout: vi.fn(),
        killExperiment: vi.fn(),
        pauseExperiment: vi.fn(),
        completeExperiment: vi.fn(),
        setFeatureDescription: vi.fn(),
        reportFeatureHealth: vi.fn(async (p: { status: "healthy" | "unhealthy"; reasonText?: string }) => {
          healthEvents.push({ status: p.status, reasonText: p.reasonText });
          return true;
        }),
      };

      const badData = {
        control: { exposed: 100, errors: 0, checkouts: 50 },
        treatment: { exposed: 100, errors: 30, checkouts: 50 },
        checkoutViews: 400,
        windows: [],
      };
      await executeBrakeCycle(loadState()!, null, { handlers, eventData: badData });
      await executeBrakeCycle(loadState()!, null, { handlers, eventData: badData });

      expect(loadState()!.status).toBe("killed");
      expect(healthEvents.length).toBeGreaterThanOrEqual(2);
      expect(healthEvents[healthEvents.length - 1].status).toBe("unhealthy");
    });
  });
});
