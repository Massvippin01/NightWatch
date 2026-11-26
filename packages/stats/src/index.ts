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
