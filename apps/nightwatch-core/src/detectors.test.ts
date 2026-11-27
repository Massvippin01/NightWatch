import { describe, it, expect } from "vitest";
import {
  fingerprintError,
  detectNewErrorType,
  detectFailingSegment,
  detectLatencyRegression,
  detectDropoff,
  computePercentile,
} from "./detectors.js";
import { betaZeroControlBeatsTreatment, evaluateBrakeRules, getDefaultRulesConfig } from "./rules.js";

describe("Pure Bug Detectors (Phase 10A)", () => {
  it("fingerprintError normalizes volatile numbers/UUIDs and extracts top app frame", () => {
    const a = fingerprintError(
      "RangeError: Tax overflow for order 9981234 uuid 123e4567-e89b-12d3-a456-426614174000\nextra line",
      "RangeError: Tax overflow\n    at node:internal/process/task_queues:95:5\n    at computeLoyaltyTaxBucket (app/api/checkout/route.ts:68:9)"
    );
    const b = fingerprintError(
      "RangeError: Tax overflow for order 11223344 uuid 999e4567-e89b-12d3-a456-426614174999",
      "RangeError: Tax overflow\n    at computeLoyaltyTaxBucket (app/api/checkout/route.ts:68:9)"
    );
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(a.topFrame).toBe("app/api/checkout/route.ts:68");
  });

  it("detectNewErrorType fires ONLY when >=3 new-version users and 0 control users across >=2 checks", () => {
    const shared = {
      fingerprint: "Timeout @ gateway.ts:10",
      message: "Timeout",
      topFrame: "gateway.ts:10",
      distinctUsers: 5,
      count: 5,
    };
    const novel = {
      fingerprint: "RangeError: Tax overflow @ route.ts:68",
      message: "RangeError: Tax overflow",
      topFrame: "route.ts:68",
      distinctUsers: 3,
      count: 3,
    };

    // Only 2 distinct users -> not enough
    const tooFew = detectNewErrorType({
      controlFingerprints: [shared],
      treatmentFingerprints: [shared, { ...novel, distinctUsers: 2 }],
      consecutiveBreaches: 1,
    });
    expect(tooFew.conditionMet).toBe(false);
    expect(tooFew.triggered).toBe(false);

    // Check 1 with 3 distinct users -> conditionMet but not yet triggered
    const chk1 = detectNewErrorType({
      controlFingerprints: [shared],
      treatmentFingerprints: [shared, novel],
      consecutiveBreaches: 0,
    });
    expect(chk1.conditionMet).toBe(true);
    expect(chk1.consecutiveChecks).toBe(1);
    expect(chk1.triggered).toBe(false);

    // Check 2 -> triggers "new error type"
    const chk2 = detectNewErrorType({
      controlFingerprints: [shared],
      treatmentFingerprints: [shared, novel],
      consecutiveBreaches: chk1.consecutiveChecks,
    });
    expect(chk2.triggered).toBe(true);
    expect(chk2.signal).toBe("new error type");
  });

  it("detectFailingSegment applies Bonferroni correction across tested segments", () => {
    // k = 6 segments -> Bonferroni alpha = 0.05 / 6 = 0.00833 -> threshold = 0.9917
    const segments = [
      { trait: "platform", value: "mobile_ios", control: { exposed: 50, errors: 0 }, treatment: { exposed: 50, errors: 16 } }, // 32% vs 0%
      { trait: "platform", value: "web", control: { exposed: 50, errors: 1 }, treatment: { exposed: 50, errors: 1 } },
      { trait: "platform", value: "mobile_android", control: { exposed: 50, errors: 0 }, treatment: { exposed: 50, errors: 1 } },
      { trait: "user_type", value: "guest", control: { exposed: 50, errors: 1 }, treatment: { exposed: 50, errors: 2 } },
      { trait: "user_type", value: "logged_in", control: { exposed: 50, errors: 1 }, treatment: { exposed: 50, errors: 2 } },
      { trait: "country", value: "US", control: { exposed: 50, errors: 1 }, treatment: { exposed: 50, errors: 1 } },
    ];

    const c1 = detectFailingSegment({
      segments,
      consecutiveBreaches: 0,
      zeroControlPosteriorFn: betaZeroControlBeatsTreatment,
    });
    expect(c1.conditionMet).toBe(true);
    expect(c1.triggered).toBe(false);

    const c2 = detectFailingSegment({
      segments,
      consecutiveBreaches: c1.consecutiveChecks,
      zeroControlPosteriorFn: betaZeroControlBeatsTreatment,
    });
    expect(c2.triggered).toBe(true);
    expect(c2.signal).toBe("problem only in platform=mobile_ios");
    expect(c2.headline).toContain("Only iOS users affected: 32% vs 0%");
    expect(c2.failingSegment?.bonferroniThreshold).toBeCloseTo(1 - 0.05 / 6, 4);

    // Mild fluctuation below Bonferroni threshold must NOT trigger
    const mild = [
      { trait: "platform", value: "mobile_ios", control: { exposed: 30, errors: 1 }, treatment: { exposed: 30, errors: 3 } },
      { trait: "platform", value: "web", control: { exposed: 50, errors: 1 }, treatment: { exposed: 50, errors: 1 } },
      { trait: "platform", value: "android", control: { exposed: 50, errors: 1 }, treatment: { exposed: 50, errors: 1 } },
      { trait: "country", value: "US", control: { exposed: 50, errors: 1 }, treatment: { exposed: 50, errors: 1 } },
    ];
    expect(
      detectFailingSegment({
        segments: mild,
        consecutiveBreaches: 1,
        zeroControlPosteriorFn: betaZeroControlBeatsTreatment,
      }).triggered
    ).toBe(false);
  });

  it("detectLatencyRegression requires p95 >= 1.5x AND >= 200ms delta with enough samples across 2 checks", () => {
    const fast = Array.from({ length: 25 }, (_, i) => 20 + (i % 15)); // p95 ~ 34ms
    const smallDelta = Array.from({ length: 25 }, (_, i) => 100 + (i % 15)); // p95 ~ 114ms (3.3x, but delta 80ms < 200ms)
    expect(
      detectLatencyRegression({
        controlLatencies: fast,
        treatmentLatencies: smallDelta,
        consecutiveBreaches: 1,
      }).conditionMet
    ).toBe(false);

    const slow = Array.from({ length: 25 }, (_, i) => 330 + (i % 50)); // p95 = 353ms (>= 1.5x and +319ms >= 200ms)
    expect(computePercentile(slow, 95)).toBeGreaterThanOrEqual(350);

    const l1 = detectLatencyRegression({
      controlLatencies: fast,
      treatmentLatencies: slow,
      consecutiveBreaches: 0,
    });
    expect(l1.conditionMet).toBe(true);
    expect(l1.triggered).toBe(false);

    const l2 = detectLatencyRegression({
      controlLatencies: fast,
      treatmentLatencies: slow,
      consecutiveBreaches: l1.consecutiveChecks,
    });
    expect(l2.triggered).toBe(true);
    expect(l2.p95DeltaMs).toBeGreaterThanOrEqual(200);
  });

  it("detectDropoff triggers PAUSE_CHECKOUT_DROP (never kill) even when AUTO_KILL=true", () => {
    const drop = detectDropoff({
      controlViews: 120,
      controlCheckouts: 66,
      treatmentViews: 120,
      treatmentCheckouts: 12,
    });
    expect(drop.triggered).toBe(true);
    expect(drop.relativeDrop).toBeGreaterThan(0.5);

    const decision = evaluateBrakeRules(
      {
        control: { exposed: 120, errors: 0, checkouts: 66, views: 120 },
        treatment: { exposed: 120, errors: 0, checkouts: 12, views: 120 },
        checkoutViews: 240,
        windows: [],
        consecutiveKillBreaches: 0,
      },
      { ...getDefaultRulesConfig(), AUTO_KILL: true }
    );
    expect(decision.type).toBe("PAUSE_CHECKOUT_DROP");
  });

  it("evaluates rare-new-error through evaluateBrakeRules even when overall treatment errors < 5", () => {
    const cfg = { ...getDefaultRulesConfig(), AUTO_KILL: true };
    const input = {
      control: { exposed: 200, errors: 0, checkouts: 80, views: 200 },
      treatment: { exposed: 200, errors: 4, checkouts: 85, views: 200 }, // 4 < MIN_ERROR_IDENTITIES(5)
      checkoutViews: 400,
      windows: [],
      consecutiveKillBreaches: 0,
      controlFingerprints: [],
      treatmentFingerprints: [
        {
          fingerprint: "RangeError: Loyalty tax overflow @ route.ts:68",
          message: "RangeError: Loyalty tax overflow",
          topFrame: "route.ts:68",
          distinctUsers: 4,
          count: 4,
        },
      ],
    };

    const r1 = evaluateBrakeRules(input, cfg);
    expect(r1.type).toBe("NONE");
    expect(r1.details?.detectorBreaches?.newErrorType).toBe(1);

    const r2 = evaluateBrakeRules(
      { ...input, detectorBreaches: r1.details?.detectorBreaches, consecutiveKillBreaches: r1.consecutiveKillBreaches },
      cfg
    );
    expect(r2.type).toBe("KILL_TRIGGERED");
    expect(r2.details?.detector?.id).toBe("new_error_type");
  });
});
