import { describe, it, expect } from "vitest";
import {
  evaluateBrakeRules,
  evaluateAcceleratorRules,
  betaZeroControlBeatsTreatment,
  computeImpactMetrics,
  estimateTimeToDecisionMinutes,
  BrakeRulesInput,
  RulesConfig,
  AcceleratorRulesInput,
} from "./rules.js";

const testConfig: RulesConfig = {
  KILL_CONFIDENCE: 0.95,
  KILL_MIN_RATIO: 1.5,
  MIN_IDENTITIES_PER_VARIANT: 50,
  MIN_ERROR_IDENTITIES: 5,
  NOT_YOUR_FAULT_RATIO: 3.0,
  SRM_P_THRESHOLD: 0.001,
  ACCEL_MAX_WORSE_CHANCE: 0.20,
  HOLD_MINUTES: 3.0,
  AUTO_KILL: false,
};

describe("Brake Decision Rules", () => {
  it("Kill requires every condition and 2 consecutive checks", () => {
    // Base healthy input
    const healthyInput: BrakeRulesInput = {
      control: { exposed: 100, errors: 2, checkouts: 40 },
      treatment: { exposed: 100, errors: 2, checkouts: 42 },
      checkoutViews: 250,
      windows: [],
      consecutiveKillBreaches: 0,
    };
    const healthyDecision = evaluateBrakeRules(healthyInput, testConfig);
    expect(healthyDecision.type).toBe("NONE");
    expect(healthyDecision.consecutiveKillBreaches).toBe(0);

    // Condition 1 fail: exposed identities < 50
    const lowExposedInput: BrakeRulesInput = {
      control: { exposed: 40, errors: 1, checkouts: 10 },
      treatment: { exposed: 45, errors: 10, checkouts: 10 }, // high error rate, but < 50 exposed
      checkoutViews: 100,
      windows: [],
      consecutiveKillBreaches: 0,
    };
    expect(evaluateBrakeRules(lowExposedInput, testConfig).type).toBe("NONE");

    // Condition 2 fail: treatment errors < 5
    const lowErrorsInput: BrakeRulesInput = {
      control: { exposed: 100, errors: 0, checkouts: 40 },
      treatment: { exposed: 100, errors: 4, checkouts: 40 }, // 4 < 5
      checkoutViews: 200,
      windows: [],
      consecutiveKillBreaches: 0,
    };
    expect(evaluateBrakeRules(lowErrorsInput, testConfig).type).toBe("NONE");

    // Condition 3 fail: treatment error rate < 1.5x control error rate
    const lowRatioInput: BrakeRulesInput = {
      control: { exposed: 100, errors: 10, checkouts: 40 }, // 10%
      treatment: { exposed: 100, errors: 12, checkouts: 40 }, // 12% (< 1.5x of 10%)
      checkoutViews: 200,
      windows: [],
      consecutiveKillBreaches: 0,
    };
    expect(evaluateBrakeRules(lowRatioInput, testConfig).type).toBe("NONE");

    // All conditions MET: treatment 25 errors in 100 users (25%) vs control 5 errors in 100 users (5%)
    // Ratio = 5.0x >= 1.5x, exposed = 100 >= 50, errors = 25 >= 5, confidence = 95.5% >= 95%
    const breachingInput: BrakeRulesInput = {
      control: { exposed: 100, errors: 5, checkouts: 40 },
      treatment: { exposed: 100, errors: 25, checkouts: 35 },
      checkoutViews: 250,
      windows: [],
      consecutiveKillBreaches: 0,
    };

    // First check: condition met, but 2 checks in a row required -> returns NONE with counter = 1
    const check1 = evaluateBrakeRules(breachingInput, testConfig);
    expect(check1.type).toBe("NONE");
    expect(check1.consecutiveKillBreaches).toBe(1);

    // Second check in a row: returns KILL_PROPOSED (or KILL_TRIGGERED if AUTO_KILL)
    const check2Input: BrakeRulesInput = {
      ...breachingInput,
      consecutiveKillBreaches: check1.consecutiveKillBreaches,
    };
    const check2 = evaluateBrakeRules(check2Input, testConfig);
    expect(check2.type).toBe("KILL_PROPOSED");
    expect(check2.consecutiveKillBreaches).toBe(2);

    // Verify AUTO_KILL=true triggers KILL_TRIGGERED
    const autoKillConfig: RulesConfig = { ...testConfig, AUTO_KILL: true };
    const checkAutoKill = evaluateBrakeRules(check2Input, autoKillConfig);
    expect(checkAutoKill.type).toBe("KILL_TRIGGERED");

    // If next check clears, breach counter resets to 0
    const cleared = evaluateBrakeRules({ ...healthyInput, consecutiveKillBreaches: 1 }, testConfig);
    expect(cleared.type).toBe("NONE");
    expect(cleared.consecutiveKillBreaches).toBe(0);
  });

  it("Not-your-fault platform issue pauses and overrides kill", () => {
    // Control has historical 2% error rate (2 out of 100)
    // In latest 2 windows, control spiked to 10% (3 errors out of 30) -> 5x baseline >= 3.0x threshold
    const windows = [
      { windowStart: new Date(Date.now() - 10000), variant: "control", exposed: 15, errors: 2 },
      { windowStart: new Date(Date.now() - 40000), variant: "control", exposed: 15, errors: 2 },
      { windowStart: new Date(Date.now() - 70000), variant: "control", exposed: 35, errors: 0 },
      { windowStart: new Date(Date.now() - 100000), variant: "control", exposed: 35, errors: 0 },
    ];

    const input: BrakeRulesInput = {
      control: { exposed: 100, errors: 4, checkouts: 30 },
      treatment: { exposed: 100, errors: 20, checkouts: 30 }, // treatment also high
      checkoutViews: 250,
      windows,
      consecutiveKillBreaches: 1,
    };

    const decision = evaluateBrakeRules(input, testConfig);
    expect(decision.type).toBe("PAUSE_NOT_YOUR_FAULT");
    expect(decision.message).toContain("errors rose in BOTH versions");
  });

  it("Not-your-fault catches sudden platform outage even within first 60s when spike is large fraction of control traffic", () => {
    // Baseline 101 exposed with 0 errors in window -35s; then 80 exposed with 21 errors in window -5s
    const windows = [
      { windowStart: new Date(Date.now() - 5000), variant: "control", exposed: 80, errors: 21 },
      { windowStart: new Date(Date.now() - 35000), variant: "control", exposed: 101, errors: 0 },
    ];
    const input: BrakeRulesInput = {
      control: { exposed: 181, errors: 21, checkouts: 55 },
      treatment: { exposed: 171, errors: 12, checkouts: 82 },
      checkoutViews: 352,
      windows,
      consecutiveKillBreaches: 0,
    };

    const decision = evaluateBrakeRules(input, testConfig);
    expect(decision.type).toBe("PAUSE_NOT_YOUR_FAULT");
  });

  it("Not-your-fault compares active windows against older windows even when window exposed sums exceed distinct exposed", () => {
    const windows = [
      { windowStart: new Date(Date.now() - 5000), variant: "control", exposed: 108, errors: 13 },
      { windowStart: new Date(Date.now() - 35000), variant: "control", exposed: 94, errors: 3 },
      { windowStart: new Date(Date.now() - 65000), variant: "control", exposed: 36, errors: 0 },
    ];
    const input: BrakeRulesInput = {
      control: { exposed: 174, errors: 16, checkouts: 67 },
      treatment: { exposed: 198, errors: 10, checkouts: 100 },
      checkoutViews: 372,
      windows,
      consecutiveKillBreaches: 0,
    };

    const decision = evaluateBrakeRules(input, testConfig);
    expect(decision.type).toBe("PAUSE_NOT_YOUR_FAULT");
  });

  it("Traffic-split alarm (SRM) pauses when p-value < 0.001 with >= 100 identities", () => {
    // Extreme split imbalance: 150 control vs 30 treatment (expected 50/50)
    const input: BrakeRulesInput = {
      control: { exposed: 150, errors: 2, checkouts: 40 },
      treatment: { exposed: 30, errors: 1, checkouts: 10 },
      checkoutViews: 200,
      windows: [],
      consecutiveKillBreaches: 0,
    };

    const decision = evaluateBrakeRules(input, testConfig);
    expect(decision.type).toBe("PAUSE_SRM_ALARM");
    expect(decision.message).toContain("Traffic-split alarm");
  });

  it("Checkout drop pauses for human review (never auto-kills) and respects min identities floor", () => {
    // Below 50 identities per variant: must NOT fire checkout drop prematurely
    const belowFloor: BrakeRulesInput = {
      control: { exposed: 42, errors: 0, checkouts: 42 },
      treatment: { exposed: 44, errors: 27, checkouts: 16 },
      checkoutViews: 86,
      windows: [],
      consecutiveKillBreaches: 0,
    };
    expect(evaluateBrakeRules(belowFloor, testConfig).type).toBe("NONE");

    // Control converts 50 out of 200 (25%), Treatment converts 5 out of 200 (2.5%)
    const input: BrakeRulesInput = {
      control: { exposed: 200, errors: 1, checkouts: 50 },
      treatment: { exposed: 200, errors: 1, checkouts: 5 },
      checkoutViews: 500,
      windows: [],
      consecutiveKillBreaches: 0,
    };

    const decision = evaluateBrakeRules(input, testConfig);
    expect(decision.type).toBe("PAUSE_CHECKOUT_DROP");
    expect(decision.message).toContain("Checkout drop");
  });
});

describe("Accelerator Decision Rules", () => {
  it("Never advances automatically without human approval", () => {
    const input: AcceleratorRulesInput = {
      control: { exposed: 100, errors: 3, checkouts: 40 },
      treatment: { exposed: 100, errors: 1, checkouts: 45 },
      holdMinutesElapsed: 5.0, // >= 3 min
      brakeDecision: { type: "NONE", message: "", consecutiveKillBreaches: 0 },
    };

    const decision = evaluateAcceleratorRules(input, testConfig);
    expect(decision.readyForApproval).toBe(true);
    // NON-NEGOTIABLE SAFETY CONSTRAINT
    expect(decision.canAdvanceAutomatically).toBe(false);
  });

  it("Requires hold time before proposing advance", () => {
    const input: AcceleratorRulesInput = {
      control: { exposed: 100, errors: 3, checkouts: 40 },
      treatment: { exposed: 100, errors: 1, checkouts: 45 },
      holdMinutesElapsed: 1.5, // < 3.0 min
      brakeDecision: { type: "NONE", message: "", consecutiveKillBreaches: 0 },
    };

    const decision = evaluateAcceleratorRules(input, testConfig);
    expect(decision.readyForApproval).toBe(false);
    expect(decision.reason).toContain("Hold time requirement not met");
  });

  it("Does not advance if brake alarm is active", () => {
    const input: AcceleratorRulesInput = {
      control: { exposed: 100, errors: 2, checkouts: 40 },
      treatment: { exposed: 100, errors: 2, checkouts: 45 },
      holdMinutesElapsed: 5.0,
      brakeDecision: {
        type: "PAUSE_NOT_YOUR_FAULT",
        message: "errors rose in BOTH versions",
        consecutiveKillBreaches: 0,
      },
    };

    const decision = evaluateAcceleratorRules(input, testConfig);
    expect(decision.readyForApproval).toBe(false);
    expect(decision.reason).toContain("Brake alarm active");
  });
});

describe("Zero-control Beta-Binomial, Gate Checklist & Blast Radius Impact", () => {
  it("computes honest Beta(1,1) posterior when control has 0 errors instead of hardcoding 1.0", () => {
    const pStrong = betaZeroControlBeatsTreatment(50, 50, 5);
    expect(pStrong).toBeGreaterThan(0.95);
    expect(pStrong).toBeLessThan(1.0);

    const pWeak = betaZeroControlBeatsTreatment(50, 50, 2);
    expect(pWeak).toBeGreaterThan(0.5);
    expect(pWeak).toBeLessThan(0.95);
  });

  it("includes live 5-gate checklist and counterfactual errors prevented", () => {
    const decision = evaluateBrakeRules(
      {
        control: { exposed: 100, errors: 0, checkouts: 45 },
        treatment: { exposed: 100, errors: 10, checkouts: 30 },
        checkoutViews: 300,
        windows: [],
        consecutiveKillBreaches: 1,
      },
      testConfig
    );
    expect(decision.type).toBe("KILL_PROPOSED");
    expect(decision.details?.gateChecklist).toEqual({
      minExposed: true,
      minErrors: true,
      minRatio: true,
      minConfidence: true,
      consecutiveChecks: 2,
    });

    const impact = computeImpactMetrics(300, 100, 0.1);
    expect(impact).toEqual({
      usersProtected: 200,
      protectedPercentage: 66.7,
      estimatedErrorsPrevented: 20,
    });

    expect(estimateTimeToDecisionMinutes(0, 0, 1, 50)).toBeNull();
    expect(estimateTimeToDecisionMinutes(25, 25, 2, 50)).toBe(2);
    expect(estimateTimeToDecisionMinutes(50, 60, 2, 50)).toBe(0);
  });
});
