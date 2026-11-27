import * as fs from "node:fs";
import * as path from "node:path";
import { FEATURE_NAME, METRIC_NAMES } from "@nightwatch/shared";
import { DetectorThresholds, getDefaultDetectorThresholds } from "./detectors.js";

export interface NightwatchConfig {
  configPath: string | null;
  flag: string;
  steps: number[];
  holdMinutes: number;
  mode: "guarded" | "autopilot";
  ship: "ask" | "auto";
  guardrailEvents: string[];
  successEvent: string;
  viewEvent: string;
  detection?: DetectorThresholds;
}

export interface ConfigCliOverrides {
  flag?: string;
  steps?: number[] | string;
  holdMinutes?: number | string;
  mode?: string;
  ship?: string;
  guardrailEvents?: string[] | string;
  successEvent?: string;
  viewEvent?: string;
  configPath?: string;
}

const ALLOWED_KEYS = new Set([
  "flag",
  "steps",
  "hold_minutes",
  "mode",
  "ship",
  "guardrail_events",
  "success_event",
  "view_event",
  "new_error_min_users",
  "new_error_min_consecutive",
  "segment_traits",
  "segment_min_exposed",
  "segment_min_errors",
  "segment_min_ratio",
  "segment_alpha",
  "latency_event",
  "latency_min_samples",
  "latency_p95_min_ratio",
  "latency_p95_min_delta_ms",
  "latency_min_consecutive",
  "dropoff_min_views",
  "dropoff_min_confidence",
  "dropoff_min_rel_drop",
]);

function stripComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === "#" && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseScalar(raw: string): unknown {
  const s = raw.trim();
  if (s === "") return "";
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  if (s === "true") return true;
  if (s === "false") return false;
  if (/^-?\d+(?:\.\d+)?$/.test(s)) return Number(s);
  if (s.startsWith("[") && s.endsWith("]")) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(",").map((part) => parseScalar(part));
  }
  return s;
}

/**
 * Lightweight strict YAML parser for flat & list-valued nightwatch.yml fields.
 */
export function parseNightwatchYaml(raw: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const lines = raw.split(/\r?\n/);
  let currentListKey: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const cleaned = stripComment(lines[i]);
    if (!cleaned.trim()) continue;

    const trimmed = cleaned.trim();
    if (trimmed.startsWith("- ") || trimmed === "-") {
      if (!currentListKey) {
        throw new Error(`nightwatch.yml line ${lineNo}: unexpected list item without a parent key.`);
      }
      const itemText = trimmed.slice(1).trim();
      if (!itemText) {
        throw new Error(`nightwatch.yml line ${lineNo}: empty list item under '${currentListKey}'.`);
      }
      const arr = result[currentListKey] as unknown[];
      arr.push(parseScalar(itemText));
      continue;
    }

    if (/^\s/.test(cleaned)) {
      throw new Error(
        `nightwatch.yml line ${lineNo}: unexpected indentation '${trimmed}'. Expected top-level key or '- item'.`
      );
    }

    const colonIdx = cleaned.indexOf(":");
    if (colonIdx === -1) {
      throw new Error(`nightwatch.yml line ${lineNo}: expected 'key: value', got '${trimmed}'.`);
    }

    const key = cleaned.slice(0, colonIdx).trim();
    const rest = cleaned.slice(colonIdx + 1).trim();
    if (!key) {
      throw new Error(`nightwatch.yml line ${lineNo}: missing key before ':'.`);
    }
    if (!ALLOWED_KEYS.has(key)) {
      throw new Error(
        `nightwatch.yml line ${lineNo}: unknown key '${key}'. Allowed keys: ${Array.from(ALLOWED_KEYS).join(", ")}.`
      );
    }

    if (rest === "") {
      result[key] = [];
      currentListKey = key;
    } else {
      result[key] = parseScalar(rest);
      currentListKey = null;
    }
  }

  return result;
}

function resolveSteps(raw: unknown, sourceLabel: string): number[] {
  let parts: unknown[];
  if (Array.isArray(raw)) {
    parts = raw;
  } else if (typeof raw === "string") {
    parts = raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => Number(s));
  } else {
    throw new Error(`${sourceLabel} 'steps' must be a list of numbers (e.g. [10, 50, 100]).`);
  }

  if (parts.length === 0) {
    throw new Error(`${sourceLabel} 'steps' cannot be empty (e.g. [10, 50, 100]).`);
  }

  const nums: number[] = [];
  for (const p of parts) {
    const n = typeof p === "number" ? p : Number(p);
    if (!Number.isInteger(n) || n < 1 || n > 100) {
      throw new Error(
        `${sourceLabel} 'steps' contains invalid percentage '${p}'. Every step must be an integer between 1 and 100.`
      );
    }
    if (nums.length > 0 && n <= nums[nums.length - 1]) {
      throw new Error(
        `${sourceLabel} 'steps' must be strictly increasing (got [${parts.join(", ")}]).`
      );
    }
    nums.push(n);
  }
  return nums;
}

function resolveHoldMinutes(raw: unknown, sourceLabel: string): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(
      `${sourceLabel} 'hold_minutes' must be a positive number > 0 (got '${raw}').`
    );
  }
  return n;
}

function resolveMode(raw: unknown, sourceLabel: string): "guarded" | "autopilot" {
  const s = String(raw || "").trim().toLowerCase();
  if (s !== "guarded" && s !== "autopilot") {
    throw new Error(
      `${sourceLabel} 'mode' must be 'guarded' or 'autopilot' (got '${raw}').`
    );
  }
  return s;
}

function resolveShip(raw: unknown, sourceLabel: string): "ask" | "auto" {
  const s = String(raw || "").trim().toLowerCase();
  if (s !== "ask" && s !== "auto") {
    throw new Error(`${sourceLabel} 'ship' must be 'ask' or 'auto' (got '${raw}').`);
  }
  return s;
}

function resolveNonEmptyEvent(raw: unknown, field: string, sourceLabel: string): string {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error(`${sourceLabel} '${field}' must be a non-empty event name string.`);
  }
  return raw.trim();
}

function resolveGuardrailEvents(raw: unknown, sourceLabel: string): string[] {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
    ? raw.split(",").map((s) => s.trim())
    : null;
  if (!list || list.length === 0) {
    throw new Error(
      `${sourceLabel} 'guardrail_events' must be a non-empty list of event names (default ["error"]).`
    );
  }
  const clean = list.map((item) => {
    if (typeof item !== "string" || !item.trim()) {
      throw new Error(
        `${sourceLabel} 'guardrail_events' contains invalid event name '${String(item)}'.`
      );
    }
    return item.trim();
  });
  return Array.from(new Set(clean));
}

function resolvePositiveInt(raw: unknown, field: string, sourceLabel: string, min = 1): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(n) || n < min) {
    throw new Error(`${sourceLabel} '${field}' must be an integer >= ${min} (got '${raw}').`);
  }
  return n;
}

function resolveFloatRange(
  raw: unknown,
  field: string,
  sourceLabel: string,
  min: number,
  max: number,
  inclusiveMin = false
): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  const okMin = inclusiveMin ? n >= min : n > min;
  if (!Number.isFinite(n) || !okMin || n >= max) {
    throw new Error(
      `${sourceLabel} '${field}' must be a finite number ${inclusiveMin ? ">=" : ">"} ${min} and < ${max} (got '${raw}').`
    );
  }
  return n;
}

function resolveStringList(raw: unknown, field: string, sourceLabel: string): string[] {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
    ? raw.split(",").map((s) => s.trim())
    : null;
  if (!list || list.length === 0) {
    throw new Error(`${sourceLabel} '${field}' must be a non-empty list of strings.`);
  }
  const clean = list.map((item) => {
    if (typeof item !== "string" || !item.trim()) {
      throw new Error(`${sourceLabel} '${field}' contains invalid entry '${String(item)}'.`);
    }
    return item.trim();
  });
  return Array.from(new Set(clean));
}

export function findNightwatchConfigPath(cwd = process.cwd(), explicitPath?: string): string | null {
  const envPath = explicitPath ?? process.env.NIGHTWATCH_CONFIG?.trim();
  if (envPath) {
    const resolved = path.resolve(cwd, envPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`NIGHTWATCH_CONFIG file not found at '${resolved}'.`);
    }
    return resolved;
  }

  let dir = path.resolve(cwd);
  while (true) {
    const candidate = path.join(dir, "nightwatch.yml");
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    const yamlCandidate = path.join(dir, "nightwatch.yaml");
    if (fs.existsSync(yamlCandidate)) {
      return yamlCandidate;
    }
    // Stop walking at workspace root or filesystem root
    if (fs.existsSync(path.join(dir, "pnpm-workspace.yaml")) || path.dirname(dir) === dir) {
      return null;
    }
    dir = path.dirname(dir);
  }
}

/**
 * Load optional nightwatch.yml (or NIGHTWATCH_CONFIG), validate strictly, apply env & CLI overrides.
 * Precedence: defaults < nightwatch.yml < env vars < CLI overrides.
 */
export function loadNightwatchConfig(
  cliOverrides: ConfigCliOverrides = {},
  cwd = process.cwd()
): NightwatchConfig {
  const configPath = findNightwatchConfigPath(cwd, cliOverrides.configPath);
  const yamlData = configPath
    ? parseNightwatchYaml(fs.readFileSync(configPath, "utf8"))
    : {};

  let flag: string = FEATURE_NAME;
  let steps: number[] = [10, 50, 100];
  let holdMinutes = 3;
  let mode: "guarded" | "autopilot" = "guarded";
  let ship: "ask" | "auto" = "ask";
  let guardrailEvents: string[] = [METRIC_NAMES.ERROR];
  let successEvent: string = METRIC_NAMES.CHECKOUT;
  let viewEvent: string = METRIC_NAMES.CHECKOUT_VIEW;
  const detection = getDefaultDetectorThresholds();

  // 1. YAML overrides
  const yamlLabel = configPath ? path.basename(configPath) : "nightwatch.yml";
  if (yamlData.flag !== undefined) {
    flag = resolveNonEmptyEvent(yamlData.flag, "flag", yamlLabel);
  }
  if (yamlData.steps !== undefined) {
    steps = resolveSteps(yamlData.steps, yamlLabel);
  }
  if (yamlData.hold_minutes !== undefined) {
    holdMinutes = resolveHoldMinutes(yamlData.hold_minutes, yamlLabel);
  }
  if (yamlData.mode !== undefined) {
    mode = resolveMode(yamlData.mode, yamlLabel);
  }
  if (yamlData.ship !== undefined) {
    ship = resolveShip(yamlData.ship, yamlLabel);
  }
  if (yamlData.guardrail_events !== undefined) {
    guardrailEvents = resolveGuardrailEvents(yamlData.guardrail_events, yamlLabel);
  }
  if (yamlData.success_event !== undefined) {
    successEvent = resolveNonEmptyEvent(yamlData.success_event, "success_event", yamlLabel);
  }
  if (yamlData.view_event !== undefined) {
    viewEvent = resolveNonEmptyEvent(yamlData.view_event, "view_event", yamlLabel);
  }
  if (yamlData.new_error_min_users !== undefined) {
    detection.newErrorMinUsers = resolvePositiveInt(yamlData.new_error_min_users, "new_error_min_users", yamlLabel, 1);
  }
  if (yamlData.new_error_min_consecutive !== undefined) {
    detection.newErrorMinConsecutive = resolvePositiveInt(
      yamlData.new_error_min_consecutive,
      "new_error_min_consecutive",
      yamlLabel,
      1
    );
  }
  if (yamlData.segment_traits !== undefined) {
    detection.segmentTraits = resolveStringList(yamlData.segment_traits, "segment_traits", yamlLabel);
  }
  if (yamlData.segment_min_exposed !== undefined) {
    detection.segmentMinExposed = resolvePositiveInt(
      yamlData.segment_min_exposed,
      "segment_min_exposed",
      yamlLabel,
      5
    );
  }
  if (yamlData.segment_min_errors !== undefined) {
    detection.segmentMinErrors = resolvePositiveInt(
      yamlData.segment_min_errors,
      "segment_min_errors",
      yamlLabel,
      1
    );
  }
  if (yamlData.segment_min_ratio !== undefined) {
    detection.segmentMinRatio = resolveFloatRange(yamlData.segment_min_ratio, "segment_min_ratio", yamlLabel, 1, 1000);
  }
  if (yamlData.segment_alpha !== undefined) {
    detection.segmentAlpha = resolveFloatRange(yamlData.segment_alpha, "segment_alpha", yamlLabel, 0, 1);
  }
  if (yamlData.latency_event !== undefined) {
    detection.latencyEvent = resolveNonEmptyEvent(yamlData.latency_event, "latency_event", yamlLabel);
  }
  if (yamlData.latency_min_samples !== undefined) {
    detection.latencyMinSamples = resolvePositiveInt(
      yamlData.latency_min_samples,
      "latency_min_samples",
      yamlLabel,
      5
    );
  }
  if (yamlData.latency_p95_min_ratio !== undefined) {
    detection.latencyP95MinRatio = resolveFloatRange(
      yamlData.latency_p95_min_ratio,
      "latency_p95_min_ratio",
      yamlLabel,
      1,
      1000
    );
  }
  if (yamlData.latency_p95_min_delta_ms !== undefined) {
    detection.latencyP95MinDeltaMs = resolveFloatRange(
      yamlData.latency_p95_min_delta_ms,
      "latency_p95_min_delta_ms",
      yamlLabel,
      0,
      600000,
      true
    );
  }
  if (yamlData.latency_min_consecutive !== undefined) {
    detection.latencyMinConsecutive = resolvePositiveInt(
      yamlData.latency_min_consecutive,
      "latency_min_consecutive",
      yamlLabel,
      1
    );
  }
  if (yamlData.dropoff_min_views !== undefined) {
    detection.dropoffMinViews = resolvePositiveInt(yamlData.dropoff_min_views, "dropoff_min_views", yamlLabel, 5);
  }
  if (yamlData.dropoff_min_confidence !== undefined) {
    detection.dropoffMinConfidence = resolveFloatRange(
      yamlData.dropoff_min_confidence,
      "dropoff_min_confidence",
      yamlLabel,
      0.5,
      1
    );
  }
  if (yamlData.dropoff_min_rel_drop !== undefined) {
    detection.dropoffMinRelDrop = resolveFloatRange(
      yamlData.dropoff_min_rel_drop,
      "dropoff_min_rel_drop",
      yamlLabel,
      0,
      1
    );
  }

  // 2. Environment variable overrides
  if (process.env.HOLD_MINUTES && process.env.HOLD_MINUTES.trim()) {
    holdMinutes = resolveHoldMinutes(process.env.HOLD_MINUTES.trim(), "env HOLD_MINUTES");
  }
  if (process.env.ROLLOUT_MODE && process.env.ROLLOUT_MODE.trim()) {
    mode = resolveMode(process.env.ROLLOUT_MODE.trim(), "env ROLLOUT_MODE");
  }
  if (process.env.AUTOPILOT_SHIP && process.env.AUTOPILOT_SHIP.trim()) {
    ship = resolveShip(process.env.AUTOPILOT_SHIP.trim(), "env AUTOPILOT_SHIP");
  }

  // 3. CLI flag overrides (highest precedence)
  if (cliOverrides.flag !== undefined) {
    flag = resolveNonEmptyEvent(cliOverrides.flag, "flag", "CLI");
  }
  if (cliOverrides.steps !== undefined) {
    steps = resolveSteps(cliOverrides.steps, "CLI");
  }
  if (cliOverrides.holdMinutes !== undefined) {
    holdMinutes = resolveHoldMinutes(cliOverrides.holdMinutes, "CLI");
  }
  if (cliOverrides.mode !== undefined) {
    mode = resolveMode(cliOverrides.mode, "CLI");
  }
  if (cliOverrides.ship !== undefined) {
    ship = resolveShip(cliOverrides.ship, "CLI");
  }
  if (cliOverrides.guardrailEvents !== undefined) {
    guardrailEvents = resolveGuardrailEvents(cliOverrides.guardrailEvents, "CLI");
  }
  if (cliOverrides.successEvent !== undefined) {
    successEvent = resolveNonEmptyEvent(cliOverrides.successEvent, "success_event", "CLI");
  }
  if (cliOverrides.viewEvent !== undefined) {
    viewEvent = resolveNonEmptyEvent(cliOverrides.viewEvent, "view_event", "CLI");
  }

  return {
    configPath,
    flag,
    steps,
    holdMinutes,
    mode,
    ship,
    guardrailEvents,
    successEvent,
    viewEvent,
    detection,
  };
}

export function buildStepConfig(steps: number[], stepNum: number): {
  step: number;
  rolloutPercentage: number;
  expectedTreatmentShare: number;
  name: string;
} {
  if (stepNum <= 0) {
    return { step: 0, rolloutPercentage: 0, expectedTreatmentShare: 0, name: "Off (0%)" };
  }
  const idx = Math.min(stepNum, steps.length) - 1;
  const pct = steps[idx] ?? 100;
  return {
    step: stepNum,
    rolloutPercentage: pct,
    expectedTreatmentShare: Math.round(pct / 2),
    name: `Step ${stepNum} (${pct}% enrolled -> ${Math.round(pct / 2)}% treatment)`,
  };
}
