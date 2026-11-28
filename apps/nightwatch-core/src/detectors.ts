import { compare_to_control, VariantStats } from "@parachute-dev/stats";

export interface ErrorFingerprintStat {
  fingerprint: string;
  message: string;
  topFrame: string;
  distinctUsers: number;
  count: number;
  browserUsers?: number;
}

export interface SegmentVariantStats {
  trait: string;
  value: string;
  control: { exposed: number; errors: number };
  treatment: { exposed: number; errors: number };
}

export interface DetectorThresholds {
  newErrorMinUsers: number;
  newErrorMinConsecutive: number;
  segmentTraits: string[];
  segmentMinExposed: number;
  segmentMinErrors: number;
  segmentMinRatio: number;
  segmentAlpha: number;
  latencyEvent: string;
  latencyMinSamples: number;
  latencyP95MinRatio: number;
  latencyP95MinDeltaMs: number;
  latencyMinConsecutive: number;
  dropoffMinViews: number;
  dropoffMinConfidence: number;
  dropoffMinRelDrop: number;
}

export function getDefaultDetectorThresholds(): DetectorThresholds {
  return {
    newErrorMinUsers: parseInt(process.env.NEW_ERROR_MIN_USERS || "3", 10),
    newErrorMinConsecutive: parseInt(process.env.NEW_ERROR_MIN_CONSECUTIVE || "2", 10),
    segmentTraits: (process.env.SEGMENT_TRAITS || "user_type,platform,country")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    segmentMinExposed: parseInt(process.env.SEGMENT_MIN_EXPOSED || "15", 10),
    segmentMinErrors: parseInt(process.env.SEGMENT_MIN_ERRORS || "3", 10),
    segmentMinRatio: parseFloat(process.env.SEGMENT_MIN_RATIO || "2.0"),
    segmentAlpha: parseFloat(process.env.SEGMENT_ALPHA || "0.05"),
    latencyEvent: process.env.LATENCY_EVENT || "latency_ms",
    latencyMinSamples: parseInt(process.env.LATENCY_MIN_SAMPLES || "20", 10),
    latencyP95MinRatio: parseFloat(process.env.LATENCY_P95_MIN_RATIO || "1.5"),
    latencyP95MinDeltaMs: parseFloat(process.env.LATENCY_P95_MIN_DELTA_MS || "200"),
    latencyMinConsecutive: parseInt(process.env.LATENCY_MIN_CONSECUTIVE || "2", 10),
    dropoffMinViews: parseInt(process.env.DROPOFF_MIN_VIEWS || "50", 10),
    dropoffMinConfidence: parseFloat(process.env.DROPOFF_MIN_CONFIDENCE || "0.99"),
    dropoffMinRelDrop: parseFloat(process.env.DROPOFF_MIN_REL_DROP || "0.40"),
  };
}

/**
 * Normalize error message (strip volatile IDs/numbers) and extract top non-internal stack frame.
 */
export function fingerprintError(
  rawMessage: string,
  rawStack?: string
): { fingerprint: string; message: string; topFrame: string } {
  const firstLine = String(rawMessage || "")
    .split(/\r?\n/)[0]
    .trim()
    .replace(/\s+/g, " ");
  const normalizedMsg = (firstLine || "Unknown error")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
    .replace(/\b\d{4,}\b/g, "<num>");

  const stackLines = String(rawStack || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let topFrame = "";
  for (const line of stackLines) {
    if (line.includes("node:internal/") || line.includes("node_modules")) continue;
    const jsMatch = line.match(
      /(?:at\s+(?:.+?\s+)?\(?|^)(?:https?:\/\/[^/]+\/)?([^\s()<>]+?\.(?:tsx?|jsx?|mjs|cjs)):(\d+)(?::\d+)?\)?/
    );
    if (jsMatch) {
      const cleaned = jsMatch[1]
        .replace(/^webpack-internal:\/\/\/(?:\([^)]+\)\/)?(?:\.\/)?/, "")
        .replace(/^\([^)]+\)\/\.\//, "")
        .replace(/^\/app\/apps\/[^/]+\//, "")
        .replace(/^\/app\//, "");
      topFrame = `${cleaned}:${jsMatch[2]}`;
      break;
    }
    const pyMatch = line.match(/File\s+"([^"]+?\.py)",\s+line\s+(\d+)/);
    if (pyMatch) {
      topFrame = `${pyMatch[1].replace(/^\/app\//, "")}:${pyMatch[2]}`;
      break;
    }
  }

  const fingerprint = topFrame ? `${normalizedMsg} @ ${topFrame}` : normalizedMsg;
  return { fingerprint, message: normalizedMsg, topFrame };
}

export interface NewErrorTypeDetectionResult {
  triggered: boolean;
  conditionMet: boolean;
  consecutiveChecks: number;
  signal?: "new error type";
  headline?: string;
  suspect?: ErrorFingerprintStat;
}

/**
 * Pure detector: triggers "new error type" when an error fingerprint appears ONLY in the
 * new version across >= minUsers distinct users for >= minConsecutive checks in a row.
 */
export function detectNewErrorType(
  params: {
    controlFingerprints: ErrorFingerprintStat[];
    treatmentFingerprints: ErrorFingerprintStat[];
    consecutiveBreaches: number;
  },
  thresholds: Pick<DetectorThresholds, "newErrorMinUsers" | "newErrorMinConsecutive"> = getDefaultDetectorThresholds()
): NewErrorTypeDetectionResult {
  const controlSet = new Set(
    params.controlFingerprints.filter((f) => f.distinctUsers > 0).map((f) => f.fingerprint)
  );
  const novelCandidates = params.treatmentFingerprints
    .filter((f) => !controlSet.has(f.fingerprint) && f.distinctUsers >= thresholds.newErrorMinUsers)
    .sort((a, b) => b.distinctUsers - a.distinctUsers || b.count - a.count);

  if (novelCandidates.length === 0) {
    return { triggered: false, conditionMet: false, consecutiveChecks: 0 };
  }

  const top = novelCandidates[0];
  const nextConsecutive = params.consecutiveBreaches + 1;
  const triggered = nextConsecutive >= thresholds.newErrorMinConsecutive;
  const sourceNote = top.browserUsers && top.browserUsers > 0 ? " (browser JS)" : "";

  return {
    triggered,
    conditionMet: true,
    consecutiveChecks: nextConsecutive,
    signal: "new error type",
    headline: `New error type${sourceNote} seen only in new version (${top.distinctUsers} users): ${top.fingerprint}`,
    suspect: top,
  };
}

export function formatSegmentHumanLabel(trait: string, value: string): string {
  const t = trait.trim().toLowerCase();
  const v = value.trim().toLowerCase();
  if (t === "platform") {
    if (v === "mobile_ios" || v === "ios") return "iOS users";
    if (v === "mobile_android" || v === "android") return "Android users";
    if (v === "web" || v === "desktop") return "Web users";
  }
  if (t === "user_type" || t === "cohort") {
    if (v === "guest") return "guest users";
    if (v === "logged_in" || v === "authenticated") return "logged-in users";
  }
  if (t === "country") {
    return `${value.toUpperCase()} users`;
  }
  return `${trait}=${value} users`;
}

export interface FailingSegmentDetail {
  trait: string;
  value: string;
  humanLabel: string;
  controlExposed: number;
  controlErrors: number;
  controlErrorRatePct: number;
  treatmentExposed: number;
  treatmentErrors: number;
  treatmentErrorRatePct: number;
  confidence: number;
  bonferroniThreshold: number;
  testedSegments: number;
  ratio: number;
}

export interface SegmentDetectionResult {
  triggered: boolean;
  conditionMet: boolean;
  consecutiveChecks: number;
  signal?: string;
  headline?: string;
  failingSegment?: FailingSegmentDetail;
}

function capitalizeFirst(s: string): string {
  if (!s) return s;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Pure Bonferroni-adjusted per-segment error-rate scan across configurable trait values.
 */
export function detectFailingSegment(
  params: {
    segments: SegmentVariantStats[];
    consecutiveBreaches: number;
    zeroControlPosteriorFn: (ctrlN: number, trtN: number, trtErr: number) => number;
  },
  thresholds: Pick<
    DetectorThresholds,
    "segmentMinExposed" | "segmentMinErrors" | "segmentMinRatio" | "segmentAlpha"
  > = getDefaultDetectorThresholds()
): SegmentDetectionResult {
  const eligible = params.segments.filter(
    (s) =>
      s.control.exposed >= thresholds.segmentMinExposed &&
      s.treatment.exposed >= thresholds.segmentMinExposed
  );

  if (eligible.length === 0) {
    return { triggered: false, conditionMet: false, consecutiveChecks: 0 };
  }

  const testedSegments = eligible.length;
  const bonferroniThreshold = 1 - thresholds.segmentAlpha / testedSegments;
  const failing: FailingSegmentDetail[] = [];

  for (const seg of eligible) {
    if (seg.treatment.errors < thresholds.segmentMinErrors) continue;
    const ctrlRate = seg.control.exposed > 0 ? seg.control.errors / seg.control.exposed : 0;
    const trtRate = seg.treatment.exposed > 0 ? seg.treatment.errors / seg.treatment.exposed : 0;
    const ratio = ctrlRate > 0 ? trtRate / ctrlRate : trtRate > 0 ? Infinity : 0;
    if (ratio < thresholds.segmentMinRatio) continue;

    let confidence = 0;
    if (ctrlRate > 0) {
      const ctrlStats: VariantStats = {
        n: seg.control.exposed,
        sum: seg.control.errors,
        sum_squares: seg.control.errors,
      };
      const trtStats: VariantStats = {
        n: seg.treatment.exposed,
        sum: seg.treatment.errors,
        sum_squares: seg.treatment.errors,
      };
      const inf = compare_to_control(ctrlStats, trtStats);
      confidence = inf ? inf.chance_to_win : 0;
    } else {
      confidence = params.zeroControlPosteriorFn(
        seg.control.exposed,
        seg.treatment.exposed,
        seg.treatment.errors
      );
    }

    if (confidence >= bonferroniThreshold) {
      failing.push({
        trait: seg.trait,
        value: seg.value,
        humanLabel: formatSegmentHumanLabel(seg.trait, seg.value),
        controlExposed: seg.control.exposed,
        controlErrors: seg.control.errors,
        controlErrorRatePct: Math.round(ctrlRate * 1000) / 10,
        treatmentExposed: seg.treatment.exposed,
        treatmentErrors: seg.treatment.errors,
        treatmentErrorRatePct: Math.round(trtRate * 1000) / 10,
        confidence,
        bonferroniThreshold,
        testedSegments,
        ratio,
      });
    }
  }

  if (failing.length === 0) {
    return { triggered: false, conditionMet: false, consecutiveChecks: 0 };
  }

  failing.sort(
    (a, b) =>
      b.treatmentErrorRatePct - a.treatmentErrorRatePct || b.confidence - a.confidence
  );
  const top = failing[0];
  const nextConsecutive = params.consecutiveBreaches + 1;
  const triggered = nextConsecutive >= 2;
  const ctrlFmt = top.controlErrorRatePct.toFixed(1).replace(/\.0$/, "");
  const trtFmt = top.treatmentErrorRatePct.toFixed(1).replace(/\.0$/, "");

  return {
    triggered,
    conditionMet: true,
    consecutiveChecks: nextConsecutive,
    signal: `problem only in ${top.trait}=${top.value}`,
    headline: `Only ${top.humanLabel} affected: ${trtFmt}% vs ${ctrlFmt}% (${capitalizeFirst(top.trait)}=${top.value})`,
    failingSegment: top,
  };
}

export function computePercentile(values: number[], percentile: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((percentile / 100) * sorted.length) - 1)
  );
  return sorted[idx];
}

export interface LatencyDetectionResult {
  triggered: boolean;
  conditionMet: boolean;
  consecutiveChecks: number;
  controlCount: number;
  treatmentCount: number;
  controlMeanMs: number;
  treatmentMeanMs: number;
  controlP95Ms: number;
  treatmentP95Ms: number;
  p95Ratio: number;
  p95DeltaMs: number;
  headline?: string;
}

/**
 * Pure detector: compares mean and p95 latency per version; signals when p95 is
 * >= latencyP95MinRatio (1.5x) AND >= latencyP95MinDeltaMs (200ms) worse with enough samples.
 */
export function detectLatencyRegression(
  params: {
    controlLatencies: number[];
    treatmentLatencies: number[];
    consecutiveBreaches: number;
  },
  thresholds: Pick<
    DetectorThresholds,
    "latencyMinSamples" | "latencyP95MinRatio" | "latencyP95MinDeltaMs" | "latencyMinConsecutive"
  > = getDefaultDetectorThresholds()
): LatencyDetectionResult {
  const c = params.controlLatencies.filter((x) => Number.isFinite(x) && x >= 0);
  const t = params.treatmentLatencies.filter((x) => Number.isFinite(x) && x >= 0);

  const cMean = c.length > 0 ? c.reduce((s, v) => s + v, 0) / c.length : 0;
  const tMean = t.length > 0 ? t.reduce((s, v) => s + v, 0) / t.length : 0;
  const cP95 = computePercentile(c, 95);
  const tP95 = computePercentile(t, 95);
  const delta = tP95 - cP95;
  const ratio = cP95 > 0 ? tP95 / cP95 : tP95 > 0 ? Infinity : 1;

  const enoughSamples =
    c.length >= thresholds.latencyMinSamples && t.length >= thresholds.latencyMinSamples;
  const conditionMet =
    enoughSamples &&
    ratio >= thresholds.latencyP95MinRatio &&
    delta >= thresholds.latencyP95MinDeltaMs;

  const nextConsecutive = conditionMet ? params.consecutiveBreaches + 1 : 0;
  const triggered = conditionMet && nextConsecutive >= thresholds.latencyMinConsecutive;

  return {
    triggered,
    conditionMet,
    consecutiveChecks: nextConsecutive,
    controlCount: c.length,
    treatmentCount: t.length,
    controlMeanMs: Math.round(cMean * 10) / 10,
    treatmentMeanMs: Math.round(tMean * 10) / 10,
    controlP95Ms: Math.round(cP95),
    treatmentP95Ms: Math.round(tP95),
    p95Ratio: Math.round(ratio * 100) / 100,
    p95DeltaMs: Math.round(delta),
    ...(conditionMet
      ? {
          headline: `Checkout latency p95 spiked: ${Math.round(tP95)} ms vs ${Math.round(cP95)} ms (${ratio.toFixed(1)}×, mean ${Math.round(tMean)} ms vs ${Math.round(cMean)} ms)`,
        }
      : {}),
  };
}

export interface DropoffDetectionResult {
  triggered: boolean;
  controlViews: number;
  controlCheckouts: number;
  treatmentViews: number;
  treatmentCheckouts: number;
  controlRate: number;
  treatmentRate: number;
  relativeDrop: number;
  chanceTreatmentWorse: number;
  headline?: string;
}

/**
 * Pure detector: compares checkout_view -> checkout completion per version.
 * Triggers pause-and-ask (never auto-kill) on statistically significant completion drop.
 */
export function detectDropoff(
  params: {
    controlViews: number;
    controlCheckouts: number;
    treatmentViews: number;
    treatmentCheckouts: number;
  },
  thresholds: Pick<
    DetectorThresholds,
    "dropoffMinViews" | "dropoffMinConfidence" | "dropoffMinRelDrop"
  > = getDefaultDetectorThresholds()
): DropoffDetectionResult {
  const cViews = Math.max(0, params.controlViews);
  const tViews = Math.max(0, params.treatmentViews);
  const cChk = Math.min(cViews, Math.max(0, params.controlCheckouts));
  const tChk = Math.min(tViews, Math.max(0, params.treatmentCheckouts));

  const cRate = cViews > 0 ? cChk / cViews : 0;
  const tRate = tViews > 0 ? tChk / tViews : 0;
  const relDrop = cRate > 0 ? Math.max(0, (cRate - tRate) / cRate) : 0;

  let chanceTreatmentWorse = 0;
  if (cViews >= thresholds.dropoffMinViews && tViews >= thresholds.dropoffMinViews && cChk > 0) {
    const inf = compare_to_control(
      { n: cViews, sum: cChk, sum_squares: cChk },
      { n: tViews, sum: tChk, sum_squares: tChk }
    );
    if (inf !== null) {
      chanceTreatmentWorse = 1.0 - inf.chance_to_win;
    }
  }

  const triggered =
    cViews >= thresholds.dropoffMinViews &&
    tViews >= thresholds.dropoffMinViews &&
    cChk > 0 &&
    chanceTreatmentWorse >= thresholds.dropoffMinConfidence &&
    relDrop >= thresholds.dropoffMinRelDrop;

  return {
    triggered,
    controlViews: cViews,
    controlCheckouts: cChk,
    treatmentViews: tViews,
    treatmentCheckouts: tChk,
    controlRate: cRate,
    treatmentRate: tRate,
    relativeDrop: relDrop,
    chanceTreatmentWorse,
    ...(triggered
      ? {
          headline: `Checkout completion dropped: ${(tRate * 100).toFixed(1)}% vs ${(cRate * 100).toFixed(1)}% (${Math.round(chanceTreatmentWorse * 100)}% sure)`,
        }
      : {}),
  };
}
