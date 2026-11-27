import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { loadNightwatchConfig, buildStepConfig } from "./config.js";

describe("nightwatch.yml Config Loading & Validation", () => {
  let tmpDir = "";
  const origEnv = { ...process.env };

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-cfg-"));
    delete process.env.NIGHTWATCH_CONFIG;
    delete process.env.HOLD_MINUTES;
    delete process.env.ROLLOUT_MODE;
    delete process.env.AUTOPILOT_SHIP;
  });

  afterEach(() => {
    process.env = { ...origEnv };
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("returns sensible defaults when no nightwatch.yml exists", () => {
    const cfg = loadNightwatchConfig({}, tmpDir);
    expect(cfg.configPath).toBeNull();
    expect(cfg.flag).toBe("new_checkout");
    expect(cfg.steps).toEqual([10, 50, 100]);
    expect(cfg.holdMinutes).toBe(3);
    expect(cfg.mode).toBe("guarded");
    expect(cfg.ship).toBe("ask");
    expect(cfg.guardrailEvents).toEqual(["error"]);
    expect(cfg.successEvent).toBe("checkout");
    expect(cfg.viewEvent).toBe("checkout_view");
  });

  it("loads nightwatch.yml, respects NIGHTWATCH_CONFIG, and applies CLI overrides", () => {
    const customPath = path.join(tmpDir, "custom.yml");
    fs.writeFileSync(
      customPath,
      [
        "# Service config",
        "flag: py_discount",
        "steps:",
        "  - 10",
        "  - 40",
        "  - 100",
        "hold_minutes: 0.5",
        "mode: autopilot",
        "ship: auto",
        "guardrail_events: [error, checkout_500]",
        "success_event: order_paid",
        "view_event: checkout_started",
      ].join("\n"),
      "utf8"
    );
    process.env.NIGHTWATCH_CONFIG = customPath;

    const loaded = loadNightwatchConfig({}, tmpDir);
    expect(loaded.configPath).toBe(customPath);
    expect(loaded.flag).toBe("py_discount");
    expect(loaded.steps).toEqual([10, 40, 100]);
    expect(loaded.holdMinutes).toBe(0.5);
    expect(loaded.mode).toBe("autopilot");
    expect(loaded.ship).toBe("auto");
    expect(loaded.guardrailEvents).toEqual(["error", "checkout_500"]);
    expect(loaded.successEvent).toBe("order_paid");
    expect(loaded.viewEvent).toBe("checkout_started");

    // CLI flags override file & env values
    process.env.HOLD_MINUTES = "5";
    const overridden = loadNightwatchConfig(
      {
        flag: "cli_flag",
        steps: "20,60,100",
        holdMinutes: "1.5",
        mode: "guarded",
        ship: "ask",
      },
      tmpDir
    );
    expect(overridden.flag).toBe("cli_flag");
    expect(overridden.steps).toEqual([20, 60, 100]);
    expect(overridden.holdMinutes).toBe(1.5);
    expect(overridden.mode).toBe("guarded");
    expect(overridden.ship).toBe("ask");
    expect(buildStepConfig(overridden.steps, 2).expectedTreatmentShare).toBe(30);
  });

  it("fails with clear validation messages on invalid config values", () => {
    const badPath = path.join(tmpDir, "nightwatch.yml");

    // Non-existent NIGHTWATCH_CONFIG
    process.env.NIGHTWATCH_CONFIG = path.join(tmpDir, "missing.yml");
    expect(() => loadNightwatchConfig({}, tmpDir)).toThrow(/NIGHTWATCH_CONFIG file not found/);
    delete process.env.NIGHTWATCH_CONFIG;

    // Unknown key
    fs.writeFileSync(badPath, "unknown_option: 123\n", "utf8");
    expect(() => loadNightwatchConfig({}, tmpDir)).toThrow(/unknown key 'unknown_option'/);

    // Non-increasing steps
    fs.writeFileSync(badPath, "steps: [50, 20, 100]\n", "utf8");
    expect(() => loadNightwatchConfig({}, tmpDir)).toThrow(/strictly increasing/);

    // Invalid mode
    fs.writeFileSync(badPath, "mode: yolo\n", "utf8");
    expect(() => loadNightwatchConfig({}, tmpDir)).toThrow(/must be 'guarded' or 'autopilot'/);

    // Invalid hold_minutes
    fs.writeFileSync(badPath, "hold_minutes: 0\n", "utf8");
    expect(() => loadNightwatchConfig({}, tmpDir)).toThrow(/positive number > 0/);
  });
});
