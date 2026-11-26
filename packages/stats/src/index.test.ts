import { describe, it, expect } from "vitest";
import { compare_to_control, srm_p_value } from "./index.js";
import fixtures from "./stats_fixtures.json" with { type: "json" };

describe("Stats Engine Parity with Flagsmith stats.py", () => {
  it("passes all compare_to_control fixtures to < 1e-6 error", () => {
    for (const item of fixtures.compare_to_control) {
      const result = compare_to_control(item.control, item.treatment);
      if (item.inference === null) {
        expect(result).toBeNull();
      } else {
        expect(result).not.toBeNull();
        expect(Math.abs(result!.lift - item.inference.lift)).toBeLessThan(1e-6);
        expect(Math.abs(result!.ci_low - item.inference.ci_low)).toBeLessThan(1e-6);
        expect(Math.abs(result!.ci_high - item.inference.ci_high)).toBeLessThan(1e-6);
        expect(Math.abs(result!.chance_to_win - item.inference.chance_to_win)).toBeLessThan(1e-6);
      }
    }
  });

  it("passes all srm_p_value fixtures to < 1e-6 error", () => {
    for (const item of fixtures.srm_p_value) {
      const result = srm_p_value(item.observed, item.expected);
      if (item.srm_p_value === null) {
        expect(result).toBeNull();
      } else {
        expect(result).not.toBeNull();
        expect(Math.abs(result! - item.srm_p_value)).toBeLessThan(1e-6);
      }
    }
  });
});
