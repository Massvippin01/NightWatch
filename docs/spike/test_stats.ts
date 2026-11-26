import fs from "fs";
import path from "path";
import { compare_to_control, srm_p_value } from "./stats.ts";

const fixturesPath = path.join(import.meta.dirname, "stats_fixtures.json");
const data = JSON.parse(fs.readFileSync(fixturesPath, "utf-8"));

let failures = 0;
let passed = 0;

console.log("=== Testing compare_to_control ===");
for (const tc of data.compare_to_control) {
  const result = compare_to_control(tc.control, tc.treatment);
  if (tc.inference === null) {
    if (result === null) {
      console.log(`✅ [${tc.name}]: returned null as expected`);
      passed++;
    } else {
      console.error(`❌ [${tc.name}]: expected null, got`, result);
      failures++;
    }
  } else {
    if (result === null) {
      console.error(`❌ [${tc.name}]: expected inference, got null`);
      failures++;
    } else {
      const liftDiff = Math.abs(result.lift - tc.inference.lift);
      const ciLowDiff = Math.abs(result.ci_low - tc.inference.ci_low);
      const ciHighDiff = Math.abs(result.ci_high - tc.inference.ci_high);
      const ctwDiff = Math.abs(result.chance_to_win - tc.inference.chance_to_win);

      // Max allowed difference 1e-4
      const maxDiff = Math.max(liftDiff, ciLowDiff, ciHighDiff, ctwDiff);
      if (maxDiff < 1e-4) {
        console.log(`✅ [${tc.name}]: matches Python (max diff = ${maxDiff.toExponential(2)})`);
        passed++;
      } else {
        console.error(`❌ [${tc.name}]: diff exceeded tolerance (${maxDiff})`);
        console.error("  Expected:", tc.inference);
        console.error("  Got:     ", result);
        failures++;
      }
    }
  }
}

console.log("\n=== Testing srm_p_value ===");
for (const sc of data.srm_p_value) {
  const result = srm_p_value(sc.observed, sc.expected);
  if (sc.srm_p_value === null) {
    if (result === null) {
      console.log(`✅ [${sc.name}]: returned null as expected`);
      passed++;
    } else {
      console.error(`❌ [${sc.name}]: expected null, got`, result);
      failures++;
    }
  } else {
    if (result === null) {
      console.error(`❌ [${sc.name}]: expected number, got null`);
      failures++;
    } else {
      const diff = Math.abs(result - sc.srm_p_value);
      if (diff < 1e-4) {
        console.log(`✅ [${sc.name}]: p-value matches (${result.toFixed(6)} vs ${sc.srm_p_value.toFixed(6)})`);
        passed++;
      } else {
        console.error(`❌ [${sc.name}]: diff ${diff} exceeded tolerance`);
        console.error("  Expected:", sc.srm_p_value);
        console.error("  Got:     ", result);
        failures++;
      }
    }
  }
}

console.log(`\nResults: ${passed} passed, ${failures} failed.`);
if (failures > 0) {
  process.exit(1);
}
