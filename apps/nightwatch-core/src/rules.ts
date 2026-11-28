import {
  compare_to_control,
  srm_p_value,
  lgamma,
  VariantStats,
  Inference,
} from "@parachute-dev/stats";
import {
  ErrorFingerprintStat,
  SegmentVariantStats,
  FailingSegmentDetail,
  DetectorThresholds,
  getDefaultDetectorThresholds,
  detectNewErrorType,
  detectFailingSegment,
  detectLatencyRegression,
  detectDropoff,
  fingerprintError,
  computePercentile,
} from "./detectors.js";

export {
  detectNewErrorType,
  detectFailingSegment,
  detectLatencyRegression,
  detectDropoff,
  fingerprintError,
  computePercentile,
};
export type { ErrorFingerprintStat, SegmentVariantStats, FailingSegmentDetail, DetectorThresholds };

export interface VariantMetrics {
  exposed: number;
  errors: number;
  checkouts: number;
  views?: number;
}

export interface WindowMetrics {
  windowStart: Date;
  variant: string;
  exposed: number;
  errors: number;
}

export interface DetectorBreachCounters {
  errorRate: number;
  newErrorType: number;
  segment: number;
  latency: number;
}

export interface TriggeredDetectorInfo {
  id: "error_rate" | "new_error_type" | "segment" | "latency" | "dropoff" | "browser_error";
  name: string;
  signal: string;
  headline: string;
}

export interface BrakeRulesInput {
  control: VariantMetrics;
  treatment: VariantMetrics;
  checkoutViews: number;
  windows: WindowMetrics[];
  consecutiveKillBreaches: number;
  controlFingerprints?: ErrorFingerprintStat[];
  treatmentFingerprints?: ErrorFingerprintStat[];
  segmentStats?: SegmentVariantStats[];
  controlLatencies?: number[];
  treatmentLatencies?: number[];
  browserErrorUsers?: number;
  detectorBreaches?: Partial<DetectorBreachCounters>;
}

export interface RulesConfig {
  KILL_CONFIDENCE: number;
  KILL_MIN_RATIO: number;
  MIN_IDENTITIES_PER_VARIANT: number;
  MIN_ERROR_IDENTITIES: number;
  NOT_YOUR_FAULT_RATIO: number;
  SRM_P_THRESHOLD: number;
  ACCEL_MAX_WORSE_CHANCE: number;
  HOLD_MINUTES: number;
  AUTO_KILL: boolean;
  DETECTION?: Partial<DetectorThresholds>;
}

export function getDefaultRulesConfig(): RulesConfig {
  return {
    KILL_CONFIDENCE: parseFloat(process.env.KILL_CONFIDENCE || "0.95"),
    KILL_MIN_RATIO: parseFloat(process.env.KILL_MIN_RATIO || "1.5"),
    MIN_IDENTITIES_PER_VARIANT: parseInt(process.env.MIN_IDENTITIES_PER_VARIANT || "50", 10),
    MIN_ERROR_IDENTITIES: parseInt(process.env.MIN_ERROR_IDENTITIES || "5", 10),
    NOT_YOUR_FAULT_RATIO: parseFloat(process.env.NOT_YOUR_FAULT_RATIO || "3.0"),
    SRM_P_THRESHOLD: parseFloat(process.env.SRM_P_THRESHOLD || "0.001"),
    ACCEL_MAX_WORSE_CHANCE: parseFloat(process.env.ACCEL_MAX_WORSE_CHANCE || "0.20"),
    HOLD_MINUTES: parseFloat(process.env.HOLD_MINUTES || "3.0"),
    AUTO_KILL: process.env.AUTO_KILL === "true",
    DETECTION: getDefaultDetectorThresholds(),
  };
}

export type BrakeDecisionType =
  | "NONE"
  | "KILL_PROPOSED"
  | "KILL_TRIGGERED"
  | "PAUSE_NOT_YOUR_FAULT"
  | "PAUSE_SRM_ALARM"
  | "PAUSE_CHECKOUT_DROP";

export interface GateChecklist {
  minExposed: boolean;
  minErrors: boolean;
  minRatio: boolean;
  minConfidence: boolean;
  consecutiveChecks: number;
}

export interface BrakeDecision {
  type: BrakeDecisionType;
  message: string;
  consecutiveKillBreaches: number;
  details?: {
    srmPValue?: number | null;
    controlErrorRate?: number;
    treatmentErrorRate?: number;
    errorRateRatio?: number;
    chanceControlBeatsTreatmentOnError?: number;
    chanceTreatmentWorseOnCheckout?: number;
    latestControlWindowErrorRate?: number;
    gateChecklist?: GateChecklist;
    detector?: TriggeredDetectorInfo;
    failingSegment?: FailingSegmentDetail;
    detectorBreaches?: DetectorBreachCounters;
    latencySummary?: {
      controlMeanMs: number;
      treatmentMeanMs: number;
      controlP95Ms: number;
      treatmentP95Ms: number;
      p95Ratio: number;
    };
  };
}

/**
 * Closed-form Bayesian posterior P(p_treatment > p_control) under Beta(1, 1) priors
 * when control has 0 observed errors (so stats.py relative-lift SE is undefined).
 */
export function betaZeroControlBeatsTreatment(
  controlExposed: number,
  treatmentExposed: number,
  treatmentErrors: number
): number {
  if (controlExposed <= 0 || treatmentExposed <= 0 || treatmentErrors <= 0) {
    return 0;
  }
  const at = treatmentErrors + 1;
  const bt = Math.max(1, treatmentExposed - treatmentErrors + 1);
  const k = controlExposed + 1;
  const logProbCtrlBetterOrEqual =
    lgamma(at + bt) - lgamma(bt) + lgamma(bt + k) - lgamma(at + bt + k);
  const probCtrlBetterOrEqual = Math.min(1, Math.max(0, Math.exp(logProbCtrlBetterOrEqual)));
  return 1 - probCtrlBetterOrEqual;
}

/**
 * Pure evaluation function for Brake Rules (executed every 30 seconds).
 */
export function evaluateBrakeRules(
  input: BrakeRulesInput,
  config: RulesConfig = getDefaultRulesConfig()
): BrakeDecision {
  const { control, treatment, windows, consecutiveKillBreaches } = input;

  const totalIdentities = control.exposed + treatment.exposed;

  // 1. Traffic-split alarm (SRM Check)
  // When total identities >= 100 and SRM p-value < 0.001 -> pause and warn
  if (totalIdentities >= 100) {
    const srmPVal = srm_p_value([control.exposed, treatment.exposed], [0.5, 0.5]);
    if (srmPVal !== null && srmPVal < config.SRM_P_THRESHOLD) {
      return {
        type: "PAUSE_SRM_ALARM",
        message: "Traffic-split alarm: total identities >= 100 and SRM p-value < 0.001. Results not trustworthy.",
        consecutiveKillBreaches: 0,
        details: { srmPValue: srmPVal },
      };
    }
  }

  // 2. "Not your fault" platform issue check
  // If control's error rate in the latest 2 windows is >= 3x its own prior baseline -> PAUSE
  const allControlWindows = windows
    .filter((w) => w.variant === "control")
    .sort((a, b) => b.windowStart.getTime() - a.windowStart.getTime());

  const recentCutoff = Date.now() - 90 * 1000;
  const recentControlWindows = allControlWindows.filter(
    (w) => w.windowStart.getTime() >= recentCutoff
  );

  // If recent windows exist (within 90s), use up to 2 newest; otherwise fallback to top 2 newest windows
  const activeControlWindows = (
    recentControlWindows.length > 0 ? recentControlWindows : allControlWindows
  ).slice(0, 2);

  const overallControlRate = control.exposed > 0 ? control.errors / control.exposed : 0;

  if (activeControlWindows.length >= 1) {
    const latestErrors = activeControlWindows.reduce((s, w) => s + w.errors, 0);
    const latestExposed = activeControlWindows.reduce((s, w) => s + w.exposed, 0);
    const latestRate = latestExposed > 0 ? latestErrors / latestExposed : 0;

    // Compare against older control windows (excluding the active windows directly, since per-window
    // exposed sums can exceed distinct control.exposed when users span multiple windows).
    const activeSet = new Set(activeControlWindows);
    const olderControlWindows = allControlWindows.filter((w) => !activeSet.has(w));

    let isSpike = false;

    if (olderControlWindows.length > 0) {
      const priorExposed = olderControlWindows.reduce((s, w) => s + w.exposed, 0);
      const priorErrors = olderControlWindows.reduce((s, w) => s + w.errors, 0);
      const priorRate = priorExposed > 0 ? priorErrors / priorExposed : 0;
      isSpike =
        latestErrors >= 2 &&
        priorExposed > 0 &&
        (priorRate === 0 || latestRate >= config.NOT_YOUR_FAULT_RATIO * priorRate);
    } else if (activeControlWindows.length >= 2) {
      // Only 2 windows exist so far: compare newest window against the earlier window(s)
      const newest = activeControlWindows[0];
      const newestRate = newest.exposed > 0 ? newest.errors / newest.exposed : 0;
      const earlierWindows = activeControlWindows.slice(1);
      const earlierExposed = earlierWindows.reduce((s, w) => s + w.exposed, 0);
      const earlierErrors = earlierWindows.reduce((s, w) => s + w.errors, 0);
      const earlierRate = earlierExposed > 0 ? earlierErrors / earlierExposed : overallControlRate;
      isSpike =
        newest.errors >= 2 &&
        earlierExposed > 0 &&
        (earlierRate === 0 || newestRate >= config.NOT_YOUR_FAULT_RATIO * earlierRate);
    } else {
      isSpike =
        latestErrors >= 2 &&
        (overallControlRate === 0 || latestRate >= config.NOT_YOUR_FAULT_RATIO * overallControlRate);
    }

    if (isSpike) {
      return {
        type: "PAUSE_NOT_YOUR_FAULT",
        message: "errors rose in BOTH versions, looks like a platform problem",
        consecutiveKillBreaches: 0,
        details: {
          controlErrorRate: overallControlRate,
          latestControlWindowErrorRate: latestRate,
        },
      };
    }
  }

  // 3. Kill rule on error
  // Propose kill when ALL are true:
  // - chance that control beats treatment on error >= 0.95 (ported stats)
  // - treatment error rate >= 1.5 * control error rate
  // - >= 50 exposed identities per variant
  // - >= 5 error identities in treatment
  // - same result on 2 consecutive checks
  const ctrlErrorRate = control.exposed > 0 ? control.errors / control.exposed : 0;
  const trtErrorRate = treatment.exposed > 0 ? treatment.errors / treatment.exposed : 0;

  const hasMinExposed =
    control.exposed >= config.MIN_IDENTITIES_PER_VARIANT &&
    treatment.exposed >= config.MIN_IDENTITIES_PER_VARIANT;

  const hasMinErrors = treatment.errors >= config.MIN_ERROR_IDENTITIES;

  const ratio = ctrlErrorRate > 0 ? trtErrorRate / ctrlErrorRate : (trtErrorRate > 0 ? Infinity : 0);
  const hasMinRatio = ratio >= config.KILL_MIN_RATIO;

  let chanceControlBeatsTreatment = 0;
  if (control.exposed >= 2 && treatment.exposed >= 2 && ctrlErrorRate > 0) {
    const ctrlErrorStats: VariantStats = {
      n: control.exposed,
      sum: control.errors,
      sum_squares: control.errors,
    };
    const trtErrorStats: VariantStats = {
      n: treatment.exposed,
      sum: treatment.errors,
      sum_squares: treatment.errors,
    };
    const errorInf = compare_to_control(ctrlErrorStats, trtErrorStats);
    if (errorInf !== null) {
      chanceControlBeatsTreatment = errorInf.chance_to_win;
    }
  } else if (trtErrorRate > 0 && ctrlErrorRate === 0 && control.exposed >= 2) {
    // Closed-form Beta(1, 1) posterior when control has 0 errors
    chanceControlBeatsTreatment = betaZeroControlBeatsTreatment(
      control.exposed,
      treatment.exposed,
      treatment.errors
    );
  }

  const detThresholds: DetectorThresholds = {
    ...getDefaultDetectorThresholds(),
    ...(config.DETECTION ?? {}),
  };
  const prevCounters: DetectorBreachCounters = {
    errorRate: input.detectorBreaches?.errorRate ?? consecutiveKillBreaches,
    newErrorType: input.detectorBreaches?.newErrorType ?? 0,
    segment: input.detectorBreaches?.segment ?? 0,
    latency: input.detectorBreaches?.latency ?? 0,
  };

  const hasConfidence = chanceControlBeatsTreatment >= config.KILL_CONFIDENCE;
  const killConditionMet = hasMinExposed && hasMinErrors && hasMinRatio && hasConfidence;
  const nextErrorRateBreaches = killConditionMet ? prevCounters.errorRate + 1 : 0;

  const gateChecklist: GateChecklist = {
    minExposed: hasMinExposed,
    minErrors: hasMinErrors,
    minRatio: hasMinRatio,
    minConfidence: hasConfidence,
    consecutiveChecks: nextErrorRateBreaches,
  };

  // Additional specialized kill detectors (pure, thresholded, consecutive-checked)
  const newErrRes = detectNewErrorType(
    {
      controlFingerprints: input.controlFingerprints ?? [],
      treatmentFingerprints: input.treatmentFingerprints ?? [],
      consecutiveBreaches: prevCounters.newErrorType,
    },
    detThresholds
  );

  const segRes = detectFailingSegment(
    {
      segments: input.segmentStats ?? [],
      consecutiveBreaches: prevCounters.segment,
      zeroControlPosteriorFn: betaZeroControlBeatsTreatment,
    },
    detThresholds
  );

  const latRes = detectLatencyRegression(
    {
      controlLatencies: input.controlLatencies ?? [],
      treatmentLatencies: input.treatmentLatencies ?? [],
      consecutiveBreaches: prevCounters.latency,
    },
    detThresholds
  );

  const nextCounters: DetectorBreachCounters = {
    errorRate: nextErrorRateBreaches,
    newErrorType: newErrRes.consecutiveChecks,
    segment: segRes.consecutiveChecks,
    latency: latRes.consecutiveChecks,
  };

  const overallTriggered = nextErrorRateBreaches >= 2;
  const anyTriggered =
    overallTriggered || newErrRes.triggered || segRes.triggered || latRes.triggered;
  const maxPendingBreaches = Math.max(
    nextCounters.errorRate,
    nextCounters.newErrorType,
    nextCounters.segment,
    nextCounters.latency
  );

  const latencySummary =
    (input.controlLatencies?.length || 0) > 0 || (input.treatmentLatencies?.length || 0) > 0
      ? {
          controlMeanMs: latRes.controlMeanMs,
          treatmentMeanMs: latRes.treatmentMeanMs,
          controlP95Ms: latRes.controlP95Ms,
          treatmentP95Ms: latRes.treatmentP95Ms,
          p95Ratio: latRes.p95Ratio,
        }
      : undefined;

  if (anyTriggered) {
    let detector: TriggeredDetectorInfo;
    const isBrowserMajority =
      (input.browserErrorUsers ?? 0) > 0 &&
      (input.browserErrorUsers ?? 0) >= Math.max(1, Math.ceil(treatment.errors * 0.5));

    // Prefer surgical root-cause detectors when applicable
    const segmentExplainsMajority =
      Boolean(segRes.triggered && segRes.failingSegment) &&
      (treatment.errors === 0 ||
        segRes.failingSegment!.treatmentErrors / treatment.errors >= 0.6 ||
        !overallTriggered);

    if (segmentExplainsMajority && segRes.failingSegment) {
      detector = {
        id: "segment",
        name: "Per-segment scan",
        signal: segRes.signal || "problem only in segment",
        headline: segRes.headline!,
      };
    } else if (isBrowserMajority) {
      detector = {
        id: "browser_error",
        name: "Browser JS errors (source=browser)",
        signal: newErrRes.triggered ? "new error type" : "browser error",
        headline:
          newErrRes.headline ||
          `Browser JS errors (${input.browserErrorUsers} users, ${(trtErrorRate * 100).toFixed(1)}% vs ${(ctrlErrorRate * 100).toFixed(1)}%)`,
      };
    } else if (newErrRes.triggered && (!overallTriggered || treatment.errors < config.MIN_ERROR_IDENTITIES)) {
      detector = {
        id: "new_error_type",
        name: "New error type",
        signal: "new error type",
        headline: newErrRes.headline!,
      };
    } else if (latRes.triggered) {
      detector = {
        id: "latency",
        name: "Latency regression (p95)",
        signal: "latency",
        headline: latRes.headline!,
      };
    } else {
      detector = {
        id: "error_rate",
        name: "Overall error rate",
        signal: "error_rate",
        headline: `New version error rate ${(trtErrorRate * 100).toFixed(1)}% vs ${(ctrlErrorRate * 100).toFixed(1)}%`,
      };
    }

    return {
      type: config.AUTO_KILL ? "KILL_TRIGGERED" : "KILL_PROPOSED",
      message: config.AUTO_KILL
        ? `KILL TRIGGERED [${detector.name}]: ${detector.headline}`
        : `KILL PROPOSED [${detector.name}]: ${detector.headline}`,
      consecutiveKillBreaches: maxPendingBreaches,
      details: {
        controlErrorRate: ctrlErrorRate,
        treatmentErrorRate: trtErrorRate,
        errorRateRatio: ratio,
        chanceControlBeatsTreatmentOnError: chanceControlBeatsTreatment,
        gateChecklist,
        detector,
        ...(detector.id === "segment" && segRes.failingSegment
          ? { failingSegment: segRes.failingSegment }
          : {}),
        detectorBreaches: nextCounters,
        latencySummary,
      },
    };
  }

  if (maxPendingBreaches > 0) {
    const firstSignal = segRes.conditionMet
      ? segRes.headline
      : newErrRes.conditionMet
      ? newErrRes.headline
      : latRes.conditionMet
      ? latRes.headline
      : "Overall error threshold met on 1st check.";
    return {
      type: "NONE",
      message: `Kill condition met on 1st check (${firstSignal}). Awaiting confirmation on 2nd consecutive check.`,
      consecutiveKillBreaches: maxPendingBreaches,
      details: {
        controlErrorRate: ctrlErrorRate,
        treatmentErrorRate: trtErrorRate,
        errorRateRatio: ratio,
        chanceControlBeatsTreatmentOnError: chanceControlBeatsTreatment,
        gateChecklist,
        detectorBreaches: nextCounters,
        latencySummary,
      },
    };
  }

  // 4. Checkout drop check (view -> checkout completion per version; ALWAYS pause-and-ask, never auto-kill)
  const hasPerVariantViews =
    typeof control.views === "number" && typeof treatment.views === "number";
  if (hasPerVariantViews) {
    const dropRes = detectDropoff(
      {
        controlViews: control.views!,
        controlCheckouts: control.checkouts,
        treatmentViews: treatment.views!,
        treatmentCheckouts: treatment.checkouts,
      },
      detThresholds
    );
    if (dropRes.triggered) {
      return {
        type: "PAUSE_CHECKOUT_DROP",
        message: dropRes.headline || "Checkout drop: significant conversion drop in new version. Pausing for human review.",
        consecutiveKillBreaches: 0,
        details: {
          chanceTreatmentWorseOnCheckout: dropRes.chanceTreatmentWorse,
          gateChecklist,
          detector: {
            id: "dropoff",
            name: "Checkout completion drop-off",
            signal: "dropoff",
            headline: dropRes.headline!,
          },
          detectorBreaches: nextCounters,
          latencySummary,
        },
      };
    }
  } else if (hasMinExposed && control.checkouts > 0) {
    const ctrlCheckoutStats: VariantStats = {
      n: control.exposed,
      sum: control.checkouts,
      sum_squares: control.checkouts,
    };
    const trtCheckoutStats: VariantStats = {
      n: treatment.exposed,
      sum: treatment.checkouts,
      sum_squares: treatment.checkouts,
    };
    const checkoutInf = compare_to_control(ctrlCheckoutStats, trtCheckoutStats);
    if (checkoutInf !== null) {
      const chanceTreatmentWorse = 1.0 - checkoutInf.chance_to_win;
      if (chanceTreatmentWorse >= 0.95) {
        return {
          type: "PAUSE_CHECKOUT_DROP",
          message: "Checkout drop: chance treatment is worse on checkout >= 0.95. Pausing for human review.",
          consecutiveKillBreaches: 0,
          details: { chanceTreatmentWorseOnCheckout: chanceTreatmentWorse, gateChecklist },
        };
      }
    }
  }

  // Normal operation: reset breach counter
  return {
    type: "NONE",
    message: "Metrics within acceptable boundaries.",
    consecutiveKillBreaches: 0,
    details: {
      controlErrorRate: ctrlErrorRate,
      treatmentErrorRate: trtErrorRate,
      errorRateRatio: ratio,
      chanceControlBeatsTreatmentOnError: chanceControlBeatsTreatment,
      gateChecklist,
      detectorBreaches: nextCounters,
      latencySummary,
    },
  };
}

export interface AcceleratorRulesInput {
  control: VariantMetrics;
  treatment: VariantMetrics;
  holdMinutesElapsed: number;
  brakeDecision: BrakeDecision;
  isSegmentStage?: boolean;
}

export interface AcceleratorDecision {
  readyForApproval: boolean;
  canAdvanceAutomatically: false; // NON-NEGOTIABLE SAFETY: Agent can NEVER advance without human approval
  reason: string;
  details?: {
    pastCollectingData: boolean;
    errorAcceptable: boolean;
    checkoutAcceptable: boolean;
    holdTimeElapsed: number;
    holdTimeRequired: number;
  };
}

/**
 * Pure evaluation function for Accelerator Rules (executed every 5 minutes from official results).
 */
export function evaluateAcceleratorRules(
  input: AcceleratorRulesInput,
  config: RulesConfig = getDefaultRulesConfig()
): AcceleratorDecision {
  const { control, treatment, holdMinutesElapsed, brakeDecision } = input;

  // 1. Must not have any active brake alarm
  if (brakeDecision.type !== "NONE") {
    return {
      readyForApproval: false,
      canAdvanceAutomatically: false,
      reason: `Brake alarm active: ${brakeDecision.type} (${brakeDecision.message})`,
    };
  }

  // 2. Pre-experiment segment stages have 0 general-audience exposures and advance after hold time
  if (input.isSegmentStage) {
    const holdTimeSatisfied = holdMinutesElapsed >= config.HOLD_MINUTES;
    if (!holdTimeSatisfied) {
      return {
        readyForApproval: false,
        canAdvanceAutomatically: false,
        reason: `Segment stage hold time not yet satisfied (${holdMinutesElapsed.toFixed(1)}m < ${config.HOLD_MINUTES}m required).`,
        details: {
          pastCollectingData: true,
          errorAcceptable: true,
          checkoutAcceptable: true,
          holdTimeElapsed: holdMinutesElapsed,
          holdTimeRequired: config.HOLD_MINUTES,
        },
      };
    }
    return {
      readyForApproval: true,
      canAdvanceAutomatically: false,
      reason: `Segment stage hold satisfied (${holdMinutesElapsed.toFixed(1)}m >= ${config.HOLD_MINUTES}m).`,
      details: {
        pastCollectingData: true,
        errorAcceptable: true,
        checkoutAcceptable: true,
        holdTimeElapsed: holdMinutesElapsed,
        holdTimeRequired: config.HOLD_MINUTES,
      },
    };
  }

  // 3. Past "collecting data": >= 50 identities per variant AND >= 5 conversions per variant
  const pastCollectingData =
    control.exposed >= 50 &&
    treatment.exposed >= 50 &&
    control.checkouts >= 5 &&
    treatment.checkouts >= 5;

  if (!pastCollectingData) {
    return {
      readyForApproval: false,
      canAdvanceAutomatically: false,
      reason: `Still collecting data (need >= 50 identities and >= 5 checkouts per variant). Current: control=${control.exposed}/${control.checkouts}, treatment=${treatment.exposed}/${treatment.checkouts}.`,
      details: {
        pastCollectingData: false,
        errorAcceptable: false,
        checkoutAcceptable: false,
        holdTimeElapsed: holdMinutesElapsed,
        holdTimeRequired: config.HOLD_MINUTES,
      },
    };
  }

  // 3. Chance treatment is worse on error < 0.20
  let chanceWorseOnError = 0.0;
  if (treatment.errors > 0 && control.errors > 0) {
    const ctrlErrorStats: VariantStats = {
      n: control.exposed,
      sum: control.errors,
      sum_squares: control.errors,
    };
    const trtErrorStats: VariantStats = {
      n: treatment.exposed,
      sum: treatment.errors,
      sum_squares: treatment.errors,
    };
    const errorInf = compare_to_control(ctrlErrorStats, trtErrorStats);
    chanceWorseOnError = errorInf ? errorInf.chance_to_win : 0;
  } else if (treatment.errors > 0 && control.errors === 0) {
    chanceWorseOnError = 1.0;
  } else {
    // treatment.errors <= control.errors and treatment.errors === 0
    chanceWorseOnError = 0.0;
  }

  const errorAcceptable = chanceWorseOnError < config.ACCEL_MAX_WORSE_CHANCE;

  if (!errorAcceptable) {
    return {
      readyForApproval: false,
      canAdvanceAutomatically: false,
      reason: `Treatment error risk too high: ${(chanceWorseOnError * 100).toFixed(1)}% chance worse (must be < ${(config.ACCEL_MAX_WORSE_CHANCE * 100).toFixed(1)}%).`,
      details: {
        pastCollectingData: true,
        errorAcceptable: false,
        checkoutAcceptable: false,
        holdTimeElapsed: holdMinutesElapsed,
        holdTimeRequired: config.HOLD_MINUTES,
      },
    };
  }

  // 4. Checkout is not significantly worse (chance worse < 0.95)
  const ctrlCheckoutStats: VariantStats = {
    n: control.exposed,
    sum: control.checkouts,
    sum_squares: control.checkouts,
  };
  const trtCheckoutStats: VariantStats = {
    n: treatment.exposed,
    sum: treatment.checkouts,
    sum_squares: treatment.checkouts,
  };
  const checkoutInf = compare_to_control(ctrlCheckoutStats, trtCheckoutStats);
  const chanceWorseOnCheckout = checkoutInf ? 1.0 - checkoutInf.chance_to_win : 0;
  const checkoutAcceptable = chanceWorseOnCheckout < 0.95;

  if (!checkoutAcceptable) {
    return {
      readyForApproval: false,
      canAdvanceAutomatically: false,
      reason: `Checkout performance degraded: ${(chanceWorseOnCheckout * 100).toFixed(1)}% chance worse.`,
      details: {
        pastCollectingData: true,
        errorAcceptable: true,
        checkoutAcceptable: false,
        holdTimeElapsed: holdMinutesElapsed,
        holdTimeRequired: config.HOLD_MINUTES,
      },
    };
  }

  // 5. Hold time at current step
  const holdTimeSatisfied = holdMinutesElapsed >= config.HOLD_MINUTES;
  if (!holdTimeSatisfied) {
    return {
      readyForApproval: false,
      canAdvanceAutomatically: false,
      reason: `Hold time requirement not met: ${holdMinutesElapsed.toFixed(1)}m elapsed < ${config.HOLD_MINUTES}m required.`,
      details: {
        pastCollectingData: true,
        errorAcceptable: true,
        checkoutAcceptable: true,
        holdTimeElapsed: holdMinutesElapsed,
        holdTimeRequired: config.HOLD_MINUTES,
      },
    };
  }

  // All conditions passed: ready for human approval!
  return {
    readyForApproval: true,
    canAdvanceAutomatically: false, // CRITICAL: NEVER advance automatically
    reason: "Step metrics healthy. Ready for human approval to advance.",
    details: {
      pastCollectingData: true,
      errorAcceptable: true,
      checkoutAcceptable: true,
      holdTimeElapsed: holdMinutesElapsed,
      holdTimeRequired: config.HOLD_MINUTES,
    },
  };
}

/**
 * Compute Impact Metrics:
 * - Users protected = distinct checkout_view identities since start that never got the treatment
 *   while it was buggy / all distinct checkout_view identities since start.
 */
export function computeImpactMetrics(
  checkoutViews: number,
  treatmentExposed: number,
  treatmentErrorRate: number = 0
): { usersProtected: number; protectedPercentage: number; estimatedErrorsPrevented: number } {
  if (checkoutViews <= 0) {
    return { usersProtected: 0, protectedPercentage: 100, estimatedErrorsPrevented: 0 };
  }
  const usersProtected = Math.max(0, checkoutViews - treatmentExposed);
  const protectedPercentage = (usersProtected / checkoutViews) * 100;
  const estimatedErrorsPrevented = Math.max(
    0,
    Math.round(usersProtected * Math.max(0, treatmentErrorRate))
  );
  return {
    usersProtected,
    protectedPercentage: Math.round(protectedPercentage * 10) / 10,
    estimatedErrorsPrevented,
  };
}

/**
 * Distinct real (non-synthetic) users who received the new version and hit an error/failed flow.
 */
export function computeUsersHarmed(treatmentErrors: number): number {
  return Math.max(0, Math.round(Number(treatmentErrors) || 0));
}

/**
 * Estimate minutes remaining until both variants clear the MIN_IDENTITIES_PER_VARIANT floor
 * based on measured identities-per-minute traffic rate. Returns 0 when floors are met, or null if zero traffic yet.
 */
export function estimateTimeToDecisionMinutes(
  controlExposed: number,
  treatmentExposed: number,
  elapsedMinutes: number,
  minPerVariant = 50
): number | null {
  const ctrlNeeded = Math.max(0, minPerVariant - controlExposed);
  const trtNeeded = Math.max(0, minPerVariant - treatmentExposed);
  const maxNeeded = Math.max(ctrlNeeded, trtNeeded);
  if (maxNeeded === 0) return 0;

  const minExposed = Math.min(controlExposed, treatmentExposed);
  if (minExposed <= 0 || elapsedMinutes <= 0) return null;

  const perVariantPerMinute = minExposed / elapsedMinutes;
  if (perVariantPerMinute <= 0) return null;

  return Math.max(1, Math.ceil(maxNeeded / perVariantPerMinute));
}
