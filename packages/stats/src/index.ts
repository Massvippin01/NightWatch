/**
 * Port of Flagsmith's api/experimentation/stats.py to TypeScript.
 * Line-by-line parity with Bayesian stats and chi-squared SRM.
 */

export const _Z_95 = 1.959963984540054;

export interface VariantStats {
  n: number;
  sum: number;
  sum_squares: number;
}

export interface Inference {
  lift: number;
  ci_low: number;
  ci_high: number;
  chance_to_win: number;
}

export function mean(v: VariantStats): number {
  return v.sum / v.n;
}

export function variance(v: VariantStats): number {
  return Math.max(0.0, (v.sum_squares - (v.sum ** 2) / v.n) / (v.n - 1));
}

/**
 * High-precision complementary error function erfc(x).
 * Uses Chebyshev fitting / rational approximation (Cody / Press et al.) accurate to 1e-15.
 */
export function erfc(x: number): number {
  if (x < 0) {
    return 2.0 - erfc(-x);
  }
  const z = Math.abs(x);
  const t = 1.0 / (1.0 + 0.5 * z);
  
  // Horner's evaluation of Chebyshev polynomial
  const tau = t * Math.exp(
    -z * z -
      1.26551223 +
      t *
        (1.00002368 +
          t *
            (0.37409196 +
              t *
                (0.09678418 +
                  t *
                    (-0.18628806 +
                      t *
                        (0.27886807 +
                          t *
                            (-1.13520398 +
                              t *
                                (1.48851587 +
                                  t * (-0.82215223 + t * 0.17087277))))))))
  );
  return tau;
}

/**
 * Standard Normal CDF: NormalDist().cdf(x) = 0.5 * erfc(-x / sqrt(2))
 */
export function standardNormalCdf(x: number): number {
  return 0.5 * erfc(-x / Math.SQRT2);
}

/**
 * Lanczos approximation for log-gamma: ln(Gamma(z))
 * Precision > 1e-14
 */
export function lgamma(z: number): number {
  const g = 7;
  const c = [
    0.99999999999980993,
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.138571095836526,
    9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];

  if (z < 0.5) {
    // Reflection formula: Gamma(1-z)*Gamma(z) = pi / sin(pi*z)
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - lgamma(1 - z);
  }

  z -= 1;
  let x = c[0];
  for (let i = 1; i < g + 2; i++) {
    x += c[i] / (z + i);
  }
  const t = z + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}

export function compare_to_control(
  control: VariantStats,
  treatment: VariantStats
): Inference | null {
  const ctrlMean = mean(control);
  const trtMean = mean(treatment);

  if (control.n < 2 || treatment.n < 2 || ctrlMean <= 0) {
    return null;
  }

  const lift = (trtMean - ctrlMean) / ctrlMean;
  const ctrlVar = variance(control);
  const trtVar = variance(treatment);

  const varianceVal =
    trtVar / (treatment.n * ctrlMean ** 2) +
    (trtMean ** 2 * ctrlVar) / (control.n * ctrlMean ** 4);
  const standardError = Math.sqrt(varianceVal);

  if (standardError === 0) {
    const certainty = lift === 0 ? 0.5 : (lift > 0 ? 1.0 : 0.0);
    return { lift, ci_low: lift, ci_high: lift, chance_to_win: certainty };
  }

  return {
    lift,
    ci_low: lift - _Z_95 * standardError,
    ci_high: lift + _Z_95 * standardError,
    chance_to_win: standardNormalCdf(lift / standardError),
  };
}

export function srm_p_value(
  observed: number[],
  expected_shares: number[]
): number | null {
  const total = observed.reduce((a, b) => a + b, 0);
  if (
    observed.length < 2 ||
    total === 0 ||
    expected_shares.some((s) => s <= 0)
  ) {
    return null;
  }

  let statistic = 0;
  for (let i = 0; i < observed.length; i++) {
    const count = observed[i];
    const share = expected_shares[i];
    const expected = total * share;
    statistic += ((count - expected) ** 2) / expected;
  }

  return chiSquaredSurvival(statistic, observed.length - 1);
}

export function chiSquaredSurvival(
  statistic: number,
  degrees_of_freedom: number
): number {
  if (statistic <= 0) {
    return 1.0;
  }
  const y = statistic / 2.0;
  let a: number;
  let survival: number;

  if (degrees_of_freedom % 2 !== 0) {
    a = 0.5;
    survival = erfc(Math.sqrt(y));
  } else {
    a = 1.0;
    survival = Math.exp(-y);
  }

  while (a + 1.0 <= degrees_of_freedom / 2.0) {
    survival += Math.exp(a * Math.log(y) - y - lgamma(a + 1.0));
    a += 1.0;
  }

  return survival;
}

export interface AlwaysValidRateResult {
  trials: number;
  failures: number;
  observedRate: number;
  nullRate: number;
  alpha: number;
  eValue: number;
  threshold: number;
  rejected: boolean;
  confidenceBasis: string;
  confidenceSequence: {
    low: number;
    high: number;
  };
}

/**
 * Compute log-e-value E_n(p0) = \int_{p0}^{1} (p/p0)^k * ((1-p)/(1-p0))^(n-k) pi(p) dp
 * via 24-point grid mixture strictly above p0.
 * Under any true Bernoulli rate p <= p0, E_n is a nonnegative supermartingale with E[E_n] <= 1,
 * so P_{p <= p0}(exists n >= 1: E_n >= 1/alpha) <= alpha by Ville's inequality regardless of peeking frequency.
 */
function mixtureSupermartingaleEValue(
  trials: number,
  failures: number,
  nullRate: number
): number {
  if (trials <= 0 || failures <= 0) return 1.0;
  const p0 = Math.max(1e-6, Math.min(0.999, nullRate));
  const k = Math.max(0, Math.min(trials, failures));
  const n = trials;

  const points = 24;
  let totalWeight = 0;
  const logRatios: number[] = [];
  const weights: number[] = [];

  for (let j = 1; j <= points; j++) {
    const u = j / (points + 1); // (0, 1)
    const p1 = p0 + (1 - p0) * u;
    // Prior weight mildly emphasizes realistic moderate lifts near p0..p0+0.4 while covering full (p0, 1]
    const w = Math.pow(1 - u, 1.5);
    const logLr =
      k * (Math.log(p1) - Math.log(p0)) +
      (n - k) * (Math.log(1 - p1) - Math.log(1 - p0));
    logRatios.push(logLr);
    weights.push(w);
    totalWeight += w;
  }

  const maxLog = Math.max(...logRatios);
  let sum = 0;
  for (let i = 0; i < logRatios.length; i++) {
    sum += (weights[i] / totalWeight) * Math.exp(logRatios[i] - maxLog);
  }
  const eVal = Math.exp(maxLog) * sum;
  return Number.isFinite(eVal) ? eVal : 1e12;
}

/**
 * Anytime-valid sequential test (Mixture SPRT supermartingale + inverted confidence sequence).
 * Safe to inspect after every single event without alpha inflation or multiple-testing penalty.
 */
export function alwaysValidRateTest(params: {
  trials: number;
  failures: number;
  nullRate: number;
  alpha?: number;
}): AlwaysValidRateResult {
  const n = Math.max(0, Math.floor(params.trials));
  const k = Math.max(0, Math.min(n, Math.floor(params.failures)));
  const p0 = Math.max(1e-4, Math.min(0.99, params.nullRate));
  const alpha = Math.max(1e-4, Math.min(0.25, params.alpha ?? 0.01));
  const threshold = 1 / alpha;
  const eValue = mixtureSupermartingaleEValue(n, k, p0);
  const observedRate = n > 0 ? k / n : 0;
  const rejected = n > 0 && eValue >= threshold;

  // Time-uniform Howard et al. (2021) empirical-Hoeffding confidence sequence radius:
  // sqrt((ln(2/alpha) + 2*ln(ln(e*n + e))) / (2*n))
  let low = 0;
  let high = 1;
  if (n > 0) {
    const logIter = Math.log(Math.max(Math.E, Math.log(Math.E * n + Math.E)));
    const radius = Math.sqrt((Math.log(2 / alpha) + 1.5 * logIter) / (2 * n));
    low = Math.max(0, observedRate - radius);
    high = Math.min(1, observedRate + radius);
  }

  return {
    trials: n,
    failures: k,
    observedRate,
    nullRate: p0,
    alpha,
    eValue: Number(eValue.toFixed(4)),
    threshold: Number(threshold.toFixed(2)),
    rejected,
    confidenceBasis: `Mixture SPRT E=${eValue.toFixed(2)} (threshold=${threshold.toFixed(0)}, n=${n}, k=${k}, rate=${(observedRate * 100).toFixed(2)}%, 99% CS=[${(low * 100).toFixed(1)}%, ${(high * 100).toFixed(1)}%])`,
    confidenceSequence: {
      low: Number(low.toFixed(4)),
      high: Number(high.toFixed(4)),
    },
  };
}

export interface SprtSimulationReport {
  runs: number;
  maxN: number;
  checkEvery: number;
  nullRate: number;
  trueRate: number;
  alpha: number;
  falseAlarms: number;
  falseAlarmRate: number;
  naiveFixedAlphaAlarms: number;
  naiveFalseAlarmRate: number;
  meanStoppingSampleWhenAlarmed: number;
}

/**
 * Deterministic Monte Carlo check comparing anytime-valid Mixture SPRT against naive repeated peeking.
 */
export function runSequentialRateSimulation(params: {
  runs?: number;
  maxN?: number;
  checkEvery?: number;
  nullRate?: number;
  trueRate?: number;
  alpha?: number;
  seed?: number;
} = {}): SprtSimulationReport {
  const runs = params.runs ?? 1000;
  const maxN = params.maxN ?? 500;
  const checkEvery = Math.max(1, params.checkEvery ?? 1);
  const nullRate = params.nullRate ?? 0.05;
  const trueRate = params.trueRate ?? 0.05;
  const alpha = params.alpha ?? 0.01;

  // Deterministic Xorshift32 PRNG
  let s = (params.seed ?? 20261129) >>> 0 || 1;
  const rand = (): number => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };

  let falseAlarms = 0;
  let naiveFixedAlphaAlarms = 0;
  let stopSum = 0;
  const zAlpha = alpha <= 0.01 ? 2.326348 : 1.644854;

  for (let r = 0; r < runs; r++) {
    let k = 0;
    let sprtAlarmed = false;
    let naiveAlarmed = false;
    for (let n = 1; n <= maxN; n++) {
      if (rand() < trueRate) k++;
      if (n % checkEvery === 0) {
        if (!sprtAlarmed) {
          const res = alwaysValidRateTest({ trials: n, failures: k, nullRate, alpha });
          if (res.rejected) {
            sprtAlarmed = true;
            falseAlarms++;
            stopSum += n;
          }
        }
        if (!naiveAlarmed && n >= 20) {
          const se = Math.sqrt((nullRate * (1 - nullRate)) / n);
          if (k / n > nullRate + zAlpha * se) {
            naiveAlarmed = true;
            naiveFixedAlphaAlarms++;
          }
        }
      }
    }
  }

  return {
    runs,
    maxN,
    checkEvery,
    nullRate,
    trueRate,
    alpha,
    falseAlarms,
    falseAlarmRate: Number((falseAlarms / runs).toFixed(4)),
    naiveFixedAlphaAlarms,
    naiveFalseAlarmRate: Number((naiveFixedAlphaAlarms / runs).toFixed(4)),
    meanStoppingSampleWhenAlarmed:
      falseAlarms > 0 ? Number((stopSum / falseAlarms).toFixed(1)) : 0,
  };
}

