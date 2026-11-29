import fs from "node:fs";
import path from "node:path";
import {
  alwaysValidRateTest,
  runSequentialRateSimulation,
} from "../packages/stats/dist/index.js";

const sim01 = runSequentialRateSimulation({
  runs: 1000,
  maxN: 500,
  checkEvery: 1,
  nullRate: 0.05,
  trueRate: 0.05,
  alpha: 0.01,
  seed: 20261129,
});

const sim05 = runSequentialRateSimulation({
  runs: 1000,
  maxN: 500,
  checkEvery: 1,
  nullRate: 0.05,
  trueRate: 0.05,
  alpha: 0.05,
  seed: 20261130,
});

const simBelowNull = runSequentialRateSimulation({
  runs: 1000,
  maxN: 500,
  checkEvery: 1,
  nullRate: 0.05,
  trueRate: 0.03,
  alpha: 0.01,
  seed: 20261131,
});

// True regression power check (20% true failure rate vs 5% threshold, alpha=0.01)
let s = 987654321;
const rand = () => {
  s ^= s << 13;
  s ^= s >>> 17;
  s ^= s << 5;
  return (s >>> 0) / 4294967296;
};
let detectedCount = 0;
let stopSum = 0;
for (let r = 0; r < 200; r++) {
  let k = 0;
  for (let n = 1; n <= 500; n++) {
    if (rand() < 0.20) k++;
    const res = alwaysValidRateTest({ trials: n, failures: k, nullRate: 0.05, alpha: 0.01 });
    if (res.rejected) {
      detectedCount++;
      stopSum += n;
      break;
    }
  }
}

const out = [
  "# Always-Valid Sequential Rate Monitoring (`docs/statistics.md`)",
  "",
  "Parachute replaces fixed-threshold rate checks (`ratePct > regressionRatePct`) in `apps/nightwatch-core/src/parachute/brain.ts` with an **Anytime-Valid Mixture SPRT supermartingale** (`alwaysValidRateTest` in `packages/stats/src/index.ts`).",
  "",
  "Because `brain.ts` inspects live error rates on every ingest batch, naive fixed-horizon z-tests or unadjusted percentage rules suffer severe alpha inflation under continuous peeking. Under $H_0: p \\le p_0$, the mixture likelihood ratio $E_n$ over $(p_0, 1]$ is a nonnegative supermartingale with $\\mathbb{E}[E_\\tau] \\le 1$ at arbitrary stopping times $\\tau$, guaranteeing $\\mathbb{P}(\\exists n \\ge 1 : E_n \\ge 1/\\alpha) \\le \\alpha$ by Ville's inequality.",
  "",
  "## Simulation Results (1,000 Healthy Runs, Checked Every Event $n=1\\dots 500$)",
  "",
  "| Scenario | True Rate | Null Cap $p_0$ | Target $\\alpha$ | SPRT False Alarms ($/1000$) | Observed False-Alarm Rate | Naive Fixed-Z False Alarms ($/1000$) |",
  "|---|---:|---:|---:|---:|---:|---:|",
  `| Boundary healthy | ${(sim01.trueRate * 100).toFixed(1)}% | ${(sim01.nullRate * 100).toFixed(1)}% | ${sim01.alpha} | ${sim01.falseAlarms} | **${(sim01.falseAlarmRate * 100).toFixed(2)}%** (<= ${(sim01.alpha * 100).toFixed(1)}%) | ${sim01.naiveFixedAlphaAlarms} (${(sim01.naiveFalseAlarmRate * 100).toFixed(2)}%) |`,
  `| Boundary healthy ($\\alpha=0.05$) | ${(sim05.trueRate * 100).toFixed(1)}% | ${(sim05.nullRate * 100).toFixed(1)}% | ${sim05.alpha} | ${sim05.falseAlarms} | **${(sim05.falseAlarmRate * 100).toFixed(2)}%** (<= ${(sim05.alpha * 100).toFixed(1)}%) | ${sim05.naiveFixedAlphaAlarms} (${(sim05.naiveFalseAlarmRate * 100).toFixed(2)}%) |`,
  `| Strict healthy ($p=3\\% < 5\\%$) | ${(simBelowNull.trueRate * 100).toFixed(1)}% | ${(simBelowNull.nullRate * 100).toFixed(1)}% | ${simBelowNull.alpha} | ${simBelowNull.falseAlarms} | **${(simBelowNull.falseAlarmRate * 100).toFixed(2)}%** (<= ${(simBelowNull.alpha * 100).toFixed(1)}%) | ${simBelowNull.naiveFixedAlphaAlarms} (${(simBelowNull.naiveFalseAlarmRate * 100).toFixed(2)}%) |`,
  "",
  "## True Regression Detection Power ($p = 20\\%$ vs $p_0 = 5\\%$, $\\alpha = 0.01$, 200 Runs)",
  "",
  `- Detected: **${detectedCount}/200** (${((detectedCount / 200) * 100).toFixed(1)}%)`,
  `- Mean events to alarm: **${detectedCount > 0 ? (stopSum / detectedCount).toFixed(1) : "n/a"}** events`,
  "",
  `Generated from \`scripts/generate_w3_statistics.mjs\` using \`@parachute-dev/stats\`.`,
  "",
].join("\n");

fs.writeFileSync(path.resolve("docs/statistics.md"), out, "utf8");
console.log(JSON.stringify({ sim01, sim05, simBelowNull, detectedCount, meanStop: stopSum / detectedCount }, null, 2));
