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

    // Invalid segment_alpha
    fs.writeFileSync(badPath, "segment_alpha: 1.5\n", "utf8");
    expect(() => loadNightwatchConfig({}, tmpDir)).toThrow(/segment_alpha/);
  });

  it("loads and validates custom Phase 10A detection thresholds from nightwatch.yml", () => {
    const customPath = path.join(tmpDir, "nightwatch.yml");
    fs.writeFileSync(
      customPath,
      [
        "new_error_min_users: 4",
        "new_error_min_consecutive: 3",
        "segment_traits: [platform, country]",
        "segment_min_exposed: 25",
        "segment_min_errors: 4",
        "segment_min_ratio: 2.5",
        "segment_alpha: 0.01",
        "latency_event: checkout_latency",
        "latency_min_samples: 30",
        "latency_p95_min_ratio: 1.8",
        "latency_p95_min_delta_ms: 250",
        "latency_min_consecutive: 2",
        "dropoff_min_views: 60",
        "dropoff_min_confidence: 0.98",
        "dropoff_min_rel_drop: 0.3",
      ].join("\n"),
      "utf8"
    );
    const cfg = loadNightwatchConfig({}, tmpDir);
    expect(cfg.detection?.newErrorMinUsers).toBe(4);
    expect(cfg.detection?.newErrorMinConsecutive).toBe(3);
    expect(cfg.detection?.segmentTraits).toEqual(["platform", "country"]);
    expect(cfg.detection?.segmentMinExposed).toBe(25);
    expect(cfg.detection?.segmentMinErrors).toBe(4);
    expect(cfg.detection?.segmentMinRatio).toBe(2.5);
    expect(cfg.detection?.segmentAlpha).toBe(0.01);
    expect(cfg.detection?.latencyEvent).toBe("checkout_latency");
    expect(cfg.detection?.latencyMinSamples).toBe(30);
    expect(cfg.detection?.latencyP95MinRatio).toBe(1.8);
    expect(cfg.detection?.latencyP95MinDeltaMs).toBe(250);
    expect(cfg.detection?.dropoffMinViews).toBe(60);
    expect(cfg.detection?.dropoffMinConfidence).toBe(0.98);
    expect(cfg.detection?.dropoffMinRelDrop).toBe(0.3);
  });

  it("loads and validates staged audiences, pinned identities, and excluded rules from nightwatch.yml", () => {
    const cfgPath = path.join(tmpDir, "nightwatch.yml");
    fs.writeFileSync(
      cfgPath,
      [
        "flag: staged_checkout",
        "mode: autopilot",
        "hold_minutes: 0.25",
        "stages:",
        "  - name: internal",
        "    trait: is_internal",
        "    value: true",
        "    hold_minutes: 0.2",
        "    approval: human",
        "  - name: beta",
        "    trait: tier",
        "    operator: EQUAL",
        "    value: beta",
        "    approval: auto",
        "  - name: general",
        "    percentages: [10, 50, 100]",
        "    hold_minutes: 0.3",
        "    approval: auto",
        "pinned:",
        "  - alice@company.com",
        "  - qa_bot_1",
        "excluded:",
        "  identities:",
        "    - legacy_partner_01",
        "  segments:",
        "    - name: enterprise_vip",
        "      trait: plan",
        "      value: enterprise",
      ].join("\n"),
      "utf8"
    );

    const cfg = loadNightwatchConfig({}, tmpDir);
    expect(cfg.steps).toEqual([10, 50, 100]);
    expect(cfg.stages).toHaveLength(5);
    expect(cfg.stages?.[0]).toEqual({
      name: "internal",
      kind: "segment",
      trait: "is_internal",
      operator: "EQUAL",
      value: "true",
      holdMinutes: 0.2,
      approval: "human",
    });
    expect(cfg.stages?.[1]).toEqual({
      name: "beta",
      kind: "segment",
      trait: "tier",
      operator: "EQUAL",
      value: "beta",
      holdMinutes: 0.25,
      approval: "auto",
    });
    expect(cfg.stages?.[2]).toMatchObject({
      name: "general_10%",
      kind: "percentage",
      percentage: 10,
      holdMinutes: 0.3,
      approval: "auto",
    });
    expect(cfg.pinnedIdentities).toEqual(["alice@company.com", "qa_bot_1"]);
    expect(cfg.excludedIdentities).toEqual(["legacy_partner_01"]);
    expect(cfg.excludedSegments).toEqual([
      { name: "enterprise_vip", trait: "plan", operator: "EQUAL", value: "enterprise" },
    ]);

    // Segment stage after percentage stage is rejected
    fs.writeFileSync(
      cfgPath,
      [
        "stages:",
        "  - name: rollout",
        "    percentage: 10",
        "  - name: internal",
        "    trait: is_internal",
        "    value: true",
      ].join("\n"),
      "utf8"
    );
    expect(() => loadNightwatchConfig({}, tmpDir)).toThrow(/must appear before percentage/);
  });

  it("loads and validates preflight configuration (traits, cohorts, flows, signed_header_secret)", () => {
    const cfgPath = path.join(tmpDir, "nightwatch.yml");
    fs.writeFileSync(
      cfgPath,
      [
        "flag: new_checkout",
        "preflight:",
        "  enabled: true",
        "  identities_per_cohort: 2",
        "  traits: [user_type, platform]",
        "  signed_header_secret: dev-secret",
        "  cohorts:",
        "    - trait: user_type",
        "      value: guest",
        "    - trait: platform",
        "      value: mobile_ios",
        "  flows:",
        "    - name: Checkout GET",
        "      method: GET",
        "      path: /checkout",
        "    - name: Checkout POST",
        "      method: POST",
        "      path: /api/checkout",
        '      body: \'{"userId":"{{userId}}","variant":"{{variant}}"}\'',
      ].join("\n"),
      "utf8"
    );

    const cfg = loadNightwatchConfig({}, tmpDir);
    expect(cfg.preflight?.enabled).toBe(true);
    expect(cfg.preflight?.identitiesPerCohort).toBe(2);
    expect(cfg.preflight?.traits).toEqual(["user_type", "platform"]);
    expect(cfg.preflight?.signedHeaderSecret).toBe("dev-secret");
    expect(cfg.preflight?.cohorts).toEqual([
      { trait: "user_type", value: "guest" },
      { trait: "platform", value: "mobile_ios" },
    ]);
    expect(cfg.preflight?.flows).toHaveLength(2);
    expect(cfg.preflight?.flows[1].method).toBe("POST");

    fs.writeFileSync(cfgPath, "preflight:\n  identities_per_cohort: 0\n", "utf8");
    expect(() => loadNightwatchConfig({}, tmpDir)).toThrow(/identities_per_cohort/);

    fs.writeFileSync(cfgPath, "preflight:\n  bad_key: true\n", "utf8");
    expect(() => loadNightwatchConfig({}, tmpDir)).toThrow(/unknown key 'bad_key'/);
  });
});
