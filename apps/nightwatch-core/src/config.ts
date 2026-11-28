import * as fs from "node:fs";
import * as path from "node:path";
import { FEATURE_NAME, METRIC_NAMES } from "@parachute-dev/shared";
import { DetectorThresholds, getDefaultDetectorThresholds } from "./detectors.js";
import {
  BlockedWindowRule,
  getDefaultRiskPolicy,
  parseWindowEndpoint,
  ReleaseWindowsConfig,
  RiskPolicyConfig,
  validateTimezone,
} from "./policy.js";

export interface SegmentRuleSpec {
  name?: string;
  segment?: string;
  trait?: string;
  operator?: string;
  value?: string;
}

export interface RolloutStageConfig {
  name: string;
  kind: "segment" | "percentage";
  segment?: string;
  trait?: string;
  operator?: string;
  value?: string;
  percentage?: number;
  holdMinutes: number;
  approval: "auto" | "human";
}

export interface PreflightCohortSpec {
  trait: string;
  value: string;
}

export interface PreflightFlowStep {
  name?: string;
  method: string;
  path: string;
  body?: string;
  headers?: Record<string, string>;
  expectStatus?: number;
}

export interface PreflightConfig {
  enabled: boolean;
  identitiesPerCohort: number;
  traits: string[];
  cohorts?: PreflightCohortSpec[];
  appBaseUrl?: string;
  signedHeaderSecret?: string;
  flows: PreflightFlowStep[];
}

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
  stages?: RolloutStageConfig[];
  pinnedIdentities?: string[];
  excludedIdentities?: string[];
  excludedSegments?: SegmentRuleSpec[];
  releaseWindows?: ReleaseWindowsConfig;
  riskPolicy?: RiskPolicyConfig;
  preflight?: PreflightConfig;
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
  prNumber?: number;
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
  "stages",
  "pinned",
  "excluded",
  "release_windows",
  "risk_policy",
  "preflight",
  "cohorts",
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

interface YamlLineToken {
  lineNo: number;
  indent: number;
  trimmed: string;
}

function splitUnquotedColon(text: string): { key: string; rest: string } | null {
  let inSingle = false;
  let inDouble = false;
  let bracketDepth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === "[" || ch === "{") bracketDepth++;
      else if (ch === "]" || ch === "}") bracketDepth = Math.max(0, bracketDepth - 1);
      else if (ch === ":" && bracketDepth === 0 && (i + 1 === text.length || /\s/.test(text[i + 1]))) {
        return {
          key: text.slice(0, i).trim(),
          rest: text.slice(i + 1).trim(),
        };
      }
    }
  }
  return null;
}

function parseYamlSequence(
  tokens: YamlLineToken[],
  startIdx: number,
  seqIndent: number
): { value: unknown[]; nextIdx: number } {
  const items: unknown[] = [];
  let idx = startIdx;

  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (tok.indent < seqIndent) break;
    if (tok.indent > seqIndent) {
      throw new Error(
        `nightwatch.yml line ${tok.lineNo}: unexpected indentation '${tok.trimmed}'.`
      );
    }
    if (!tok.trimmed.startsWith("- ") && tok.trimmed !== "-") {
      break;
    }

    const afterDash = tok.trimmed === "-" ? "" : tok.trimmed.slice(2).trim();
    const afterColon = afterDash ? splitUnquotedColon(afterDash) : null;

    if (afterColon) {
      const obj: Record<string, unknown> = {};
      if (!afterColon.key) {
        throw new Error(`nightwatch.yml line ${tok.lineNo}: missing key before ':'.`);
      }
      idx++;
      if (afterColon.rest !== "") {
        obj[afterColon.key] = parseScalar(afterColon.rest);
      } else {
        const nextTok = tokens[idx];
        if (nextTok && (nextTok.indent > seqIndent || (nextTok.indent === seqIndent && nextTok.trimmed.startsWith("-")))) {
          const child = parseYamlBlock(tokens, idx, false);
          obj[afterColon.key] = child.value;
          idx = child.nextIdx;
        } else {
          obj[afterColon.key] = [];
        }
      }

      if (idx < tokens.length && tokens[idx].indent > seqIndent) {
        const childIndent = tokens[idx].indent;
        if (tokens[idx].trimmed.startsWith("- ") || tokens[idx].trimmed === "-") {
          throw new Error(
            `nightwatch.yml line ${tokens[idx].lineNo}: unexpected list inside mapping item.`
          );
        }
        const restMap = parseYamlMapping(tokens, idx, childIndent, false);
        Object.assign(obj, restMap.value);
        idx = restMap.nextIdx;
      }
      items.push(obj);
      continue;
    }

    idx++;
    if (!afterDash) {
      const nextTok = tokens[idx];
      if (!nextTok || nextTok.indent <= seqIndent) {
        throw new Error(`nightwatch.yml line ${tok.lineNo}: empty list item.`);
      }
      const child = parseYamlBlock(tokens, idx, false);
      items.push(child.value);
      idx = child.nextIdx;
    } else {
      items.push(parseScalar(afterDash));
    }
  }

  return { value: items, nextIdx: idx };
}

function parseYamlMapping(
  tokens: YamlLineToken[],
  startIdx: number,
  mapIndent: number,
  isTopLevel: boolean
): { value: Record<string, unknown>; nextIdx: number } {
  const result: Record<string, unknown> = {};
  let idx = startIdx;

  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (tok.indent < mapIndent) break;
    if (tok.indent > mapIndent) {
      throw new Error(
        `nightwatch.yml line ${tok.lineNo}: unexpected indentation '${tok.trimmed}'. Expected top-level key or '- item'.`
      );
    }
    if (tok.trimmed.startsWith("- ") || tok.trimmed === "-") {
      if (isTopLevel) {
        throw new Error(`nightwatch.yml line ${tok.lineNo}: unexpected list item without a parent key.`);
      }
      break;
    }

    const parsed = splitUnquotedColon(tok.trimmed);
    if (!parsed) {
      throw new Error(`nightwatch.yml line ${tok.lineNo}: expected 'key: value', got '${tok.trimmed}'.`);
    }
    const { key, rest } = parsed;
    if (!key) {
      throw new Error(`nightwatch.yml line ${tok.lineNo}: missing key before ':'.`);
    }
    if (isTopLevel && !ALLOWED_KEYS.has(key)) {
      throw new Error(
        `nightwatch.yml line ${tok.lineNo}: unknown key '${key}'. Allowed keys: ${Array.from(ALLOWED_KEYS).join(", ")}.`
      );
    }

    idx++;
    if (rest !== "") {
      result[key] = parseScalar(rest);
      continue;
    }

    const nextTok = tokens[idx];
    if (
      nextTok &&
      (nextTok.indent > mapIndent ||
        (nextTok.indent === mapIndent && (nextTok.trimmed.startsWith("- ") || nextTok.trimmed === "-")))
    ) {
      const child = parseYamlBlock(tokens, idx, false);
      result[key] = child.value;
      idx = child.nextIdx;
    } else {
      result[key] = [];
    }
  }

  return { value: result, nextIdx: idx };
}

function parseYamlBlock(
  tokens: YamlLineToken[],
  startIdx: number,
  isTopLevel: boolean
): { value: unknown; nextIdx: number } {
  const first = tokens[startIdx];
  if (first.trimmed.startsWith("- ") || first.trimmed === "-") {
    if (isTopLevel) {
      throw new Error(`nightwatch.yml line ${first.lineNo}: unexpected list item without a parent key.`);
    }
    return parseYamlSequence(tokens, startIdx, first.indent);
  }
  return parseYamlMapping(tokens, startIdx, first.indent, isTopLevel);
}

/**
 * Lightweight strict YAML parser supporting flat keys, lists, nested mappings, and stage/targeting objects.
 */
export function parseNightwatchYaml(raw: string): Record<string, unknown> {
  const lines = raw.split(/\r?\n/);
  const tokens: YamlLineToken[] = [];

  for (let i = 0; i < lines.length; i++) {
    const cleaned = stripComment(lines[i]);
    const trimmed = cleaned.trim();
    if (!trimmed) continue;
    const indent = cleaned.length - cleaned.trimStart().length;
    tokens.push({ lineNo: i + 1, indent, trimmed });
  }

  if (tokens.length === 0) return {};
  if (tokens[0].indent > 0) {
    throw new Error(
      `nightwatch.yml line ${tokens[0].lineNo}: unexpected indentation '${tokens[0].trimmed}'. Expected top-level key or '- item'.`
    );
  }
  const { value } = parseYamlMapping(tokens, 0, tokens[0].indent, true);
  return value;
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
function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

function resolveStageApproval(
  raw: unknown,
  defaultApproval: "auto" | "human",
  sourceLabel: string
): "auto" | "human" {
  if (raw === undefined) return defaultApproval;
  const s = String(raw || "").trim().toLowerCase();
  if (s !== "auto" && s !== "human") {
    throw new Error(`${sourceLabel} stage 'approval' must be 'auto' or 'human' (got '${raw}').`);
  }
  return s;
}

function resolveStages(
  raw: unknown,
  defaults: { holdMinutes: number; mode: "guarded" | "autopilot" },
  sourceLabel: string
): RolloutStageConfig[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(`${sourceLabel} 'stages' must be a non-empty list of stage definitions.`);
  }
  const defaultApproval: "auto" | "human" = defaults.mode === "autopilot" ? "auto" : "human";
  const resolved: RolloutStageConfig[] = [];
  let sawPercentage = false;
  const allowedStageKeys = new Set([
    "name",
    "segment",
    "trait",
    "operator",
    "value",
    "percentage",
    "percentages",
    "hold_minutes",
    "approval",
  ]);

  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!isPlainObject(item)) {
      throw new Error(`${sourceLabel} 'stages[${i}]' must be an object.`);
    }
    for (const k of Object.keys(item)) {
      if (!allowedStageKeys.has(k)) {
        throw new Error(`${sourceLabel} 'stages[${i}]' contains unknown key '${k}'.`);
      }
    }

    const stageHold =
      item.hold_minutes !== undefined
        ? resolveHoldMinutes(item.hold_minutes, `${sourceLabel} stages[${i}]`)
        : defaults.holdMinutes;
    const approval = resolveStageApproval(item.approval, defaultApproval, `${sourceLabel} stages[${i}]`);

    const hasPct = item.percentage !== undefined || item.percentages !== undefined;
    const hasSeg = item.segment !== undefined || item.trait !== undefined;
    if (hasPct && hasSeg) {
      throw new Error(
        `${sourceLabel} 'stages[${i}]' cannot mix percentage rollout with segment/trait targeting.`
      );
    }
    if (!hasPct && !hasSeg) {
      throw new Error(
        `${sourceLabel} 'stages[${i}]' must define either 'segment'/'trait' or 'percentage'/'percentages'.`
      );
    }

    if (hasPct) {
      sawPercentage = true;
      const baseName = typeof item.name === "string" && item.name.trim() ? item.name.trim() : "rollout";
      if (item.percentages !== undefined) {
        const pcts = resolveSteps(item.percentages, `${sourceLabel} stages[${i}]`);
        for (const p of pcts) {
          resolved.push({
            name: `${baseName}_${p}%`,
            kind: "percentage",
            percentage: p,
            holdMinutes: stageHold,
            approval,
          });
        }
      } else {
        const pct = typeof item.percentage === "number" ? item.percentage : Number(item.percentage);
        if (!Number.isInteger(pct) || pct < 1 || pct > 100) {
          throw new Error(
            `${sourceLabel} 'stages[${i}].percentage' must be an integer between 1 and 100 (got '${item.percentage}').`
          );
        }
        resolved.push({
          name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : `rollout_${pct}%`,
          kind: "percentage",
          percentage: pct,
          holdMinutes: stageHold,
          approval,
        });
      }
    } else {
      const stageName =
        (typeof item.name === "string" && item.name.trim()) ||
        (typeof item.segment === "string" && item.segment.trim()) ||
        (typeof item.trait === "string" && item.trait.trim()) ||
        `segment_${i + 1}`;
      if (sawPercentage) {
        throw new Error(
          `${sourceLabel} segment stage '${stageName}' must appear before percentage rollout stages.`
        );
      }
      const trait = typeof item.trait === "string" && item.trait.trim() ? item.trait.trim() : undefined;
      const segment = typeof item.segment === "string" && item.segment.trim() ? item.segment.trim() : undefined;
      const value = item.value !== undefined && item.value !== "" ? String(item.value) : undefined;
      if (!segment && (!trait || value === undefined)) {
        throw new Error(
          `${sourceLabel} segment stage '${stageName}' must specify 'segment' or both 'trait' and 'value'.`
        );
      }
      const operator =
        typeof item.operator === "string" && item.operator.trim()
          ? item.operator.trim().toUpperCase()
          : "EQUAL";
      resolved.push({
        name: stageName,
        kind: "segment",
        ...(segment ? { segment } : {}),
        ...(trait ? { trait, operator, value } : {}),
        holdMinutes: stageHold,
        approval,
      });
    }
  }

  const pctStages = resolved.filter((s) => s.kind === "percentage").map((s) => s.percentage!);
  for (let j = 1; j < pctStages.length; j++) {
    if (pctStages[j] <= pctStages[j - 1]) {
      throw new Error(
        `${sourceLabel} 'stages' percentage values must be strictly increasing (got [${pctStages.join(", ")}]).`
      );
    }
  }
  return resolved;
}

function resolveIdentityList(raw: unknown, field: string, sourceLabel: string): string[] {
  const arr =
    Array.isArray(raw)
      ? raw
      : isPlainObject(raw) && Array.isArray(raw.identities)
        ? raw.identities
        : typeof raw === "string"
          ? raw.split(",").map((s) => s.trim()).filter(Boolean)
          : null;
  if (!arr) {
    throw new Error(`${sourceLabel} '${field}' must be a list of identity strings.`);
  }
  const out: string[] = [];
  for (const item of arr) {
    const id = String(item ?? "").trim();
    if (!id) throw new Error(`${sourceLabel} '${field}' contains an empty identity.`);
    out.push(id);
  }
  return Array.from(new Set(out));
}

function parseSegmentRuleEntry(entry: unknown, idxLabel: string): SegmentRuleSpec {
  if (typeof entry === "string" && entry.trim()) {
    return { segment: entry.trim(), name: entry.trim() };
  }
  if (isPlainObject(entry)) {
    const segment = typeof entry.segment === "string" && entry.segment.trim() ? entry.segment.trim() : undefined;
    const name = typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : undefined;
    const trait = typeof entry.trait === "string" && entry.trait.trim() ? entry.trait.trim() : undefined;
    const value = entry.value !== undefined && entry.value !== "" ? String(entry.value) : undefined;
    const operator =
      typeof entry.operator === "string" && entry.operator.trim()
        ? entry.operator.trim().toUpperCase()
        : "EQUAL";
    if (!segment && (!trait || value === undefined)) {
      throw new Error(`${idxLabel} must define 'segment' or both 'trait' and 'value'.`);
    }
    return {
      ...(name ? { name } : {}),
      ...(segment ? { segment } : {}),
      ...(trait ? { trait, operator, value } : {}),
    };
  }
  throw new Error(`${idxLabel} must be a segment name or { trait, value } object.`);
}

function resolveExcluded(
  raw: unknown,
  sourceLabel: string
): { identities: string[]; segments: SegmentRuleSpec[] } {
  const identities: string[] = [];
  const segments: SegmentRuleSpec[] = [];

  if (Array.isArray(raw)) {
    raw.forEach((entry, i) => {
      if (typeof entry === "string" && entry.trim()) {
        identities.push(entry.trim());
      } else {
        segments.push(parseSegmentRuleEntry(entry, `${sourceLabel} 'excluded[${i}]'`));
      }
    });
  } else if (isPlainObject(raw)) {
    for (const k of Object.keys(raw)) {
      if (k !== "identities" && k !== "segments") {
        throw new Error(`${sourceLabel} 'excluded' contains unknown key '${k}' (allowed: identities, segments).`);
      }
    }
    if (raw.identities !== undefined) {
      identities.push(...resolveIdentityList(raw.identities, "excluded.identities", sourceLabel));
    }
    if (raw.segments !== undefined) {
      if (!Array.isArray(raw.segments)) {
        throw new Error(`${sourceLabel} 'excluded.segments' must be a list.`);
      }
      raw.segments.forEach((entry, i) => {
        segments.push(parseSegmentRuleEntry(entry, `${sourceLabel} 'excluded.segments[${i}]'`));
      });
    }
  } else {
    throw new Error(`${sourceLabel} 'excluded' must be a list or { identities, segments } mapping.`);
  }

  return {
    identities: Array.from(new Set(identities)),
    segments,
  };
}

function resolveReleaseWindows(raw: unknown, sourceLabel: string): ReleaseWindowsConfig {
  if (!isPlainObject(raw)) {
    throw new Error(`${sourceLabel} 'release_windows' must be a mapping with 'timezone' and 'blocked'.`);
  }
  for (const k of Object.keys(raw)) {
    if (k !== "timezone" && k !== "blocked" && k !== "freeze_windows") {
      throw new Error(`${sourceLabel} 'release_windows' contains unknown key '${k}'.`);
    }
  }
  const tzRaw = typeof raw.timezone === "string" && raw.timezone.trim() ? raw.timezone.trim() : "UTC";
  let timezone = "UTC";
  try {
    timezone = validateTimezone(tzRaw);
  } catch {
    throw new Error(`${sourceLabel} 'release_windows.timezone' is invalid IANA timezone '${tzRaw}'.`);
  }
  const listRaw = raw.blocked ?? raw.freeze_windows;
  if (!Array.isArray(listRaw) || listRaw.length === 0) {
    throw new Error(`${sourceLabel} 'release_windows.blocked' must be a non-empty list of { start, end } rules.`);
  }
  const blocked: BlockedWindowRule[] = [];
  for (let i = 0; i < listRaw.length; i++) {
    const entry = listRaw[i];
    if (!isPlainObject(entry) || typeof entry.start !== "string" || typeof entry.end !== "string") {
      throw new Error(`${sourceLabel} 'release_windows.blocked[${i}]' must define string 'start' and 'end'.`);
    }
    parseWindowEndpoint(entry.start);
    parseWindowEndpoint(entry.end);
    blocked.push({
      start: entry.start.trim(),
      end: entry.end.trim(),
      ...(typeof entry.reason === "string" && entry.reason.trim() ? { reason: entry.reason.trim() } : {}),
    });
  }
  return { timezone, blocked };
}

function resolveRiskPolicy(raw: unknown, sourceLabel: string): RiskPolicyConfig {
  if (!isPlainObject(raw)) {
    throw new Error(`${sourceLabel} 'risk_policy' must be a mapping.`);
  }
  const base = getDefaultRiskPolicy();
  const allowed = new Set([
    "sensitive_paths",
    "high_risk_force_guarded",
    "high_risk_internal_stage",
    "high_risk_hold_multiplier",
    "high_risk_hold_minutes",
  ]);
  for (const k of Object.keys(raw)) {
    if (!allowed.has(k)) {
      throw new Error(`${sourceLabel} 'risk_policy' contains unknown key '${k}'.`);
    }
  }
  const out: RiskPolicyConfig = { ...base };
  if (raw.sensitive_paths !== undefined) {
    out.sensitivePaths = resolveGuardrailEvents(raw.sensitive_paths, `${sourceLabel} risk_policy.sensitive_paths`);
  }
  if (raw.high_risk_force_guarded !== undefined) {
    if (typeof raw.high_risk_force_guarded !== "boolean") {
      throw new Error(`${sourceLabel} 'risk_policy.high_risk_force_guarded' must be true or false.`);
    }
    out.highRiskForceGuarded = raw.high_risk_force_guarded;
  }
  if (raw.high_risk_internal_stage !== undefined) {
    if (typeof raw.high_risk_internal_stage !== "boolean") {
      throw new Error(`${sourceLabel} 'risk_policy.high_risk_internal_stage' must be true or false.`);
    }
    out.highRiskInternalStageFirst = raw.high_risk_internal_stage;
  }
  if (raw.high_risk_hold_multiplier !== undefined) {
    out.highRiskHoldMultiplier = resolveHoldMinutes(
      raw.high_risk_hold_multiplier,
      `${sourceLabel} risk_policy.high_risk_hold_multiplier`
    );
  }
  if (raw.high_risk_hold_minutes !== undefined) {
    out.highRiskHoldMinutes = resolveHoldMinutes(
      raw.high_risk_hold_minutes,
      `${sourceLabel} risk_policy.high_risk_hold_minutes`
    );
  }
  return out;
}

function resolvePreflightCohorts(raw: unknown, sourceLabel: string): PreflightCohortSpec[] {
  const out: PreflightCohortSpec[] = [];
  if (Array.isArray(raw)) {
    raw.forEach((item, i) => {
      if (isPlainObject(item) && typeof item.trait === "string" && item.value !== undefined) {
        out.push({ trait: item.trait.trim(), value: String(item.value).trim() });
      } else {
        throw new Error(`${sourceLabel} cohort entry [${i}] must have 'trait' and 'value'.`);
      }
    });
    return out;
  }
  if (isPlainObject(raw)) {
    for (const [trait, vals] of Object.entries(raw)) {
      const list = Array.isArray(vals) ? vals : [vals];
      for (const v of list) {
        if (v !== undefined && String(v).trim()) {
          out.push({ trait: trait.trim(), value: String(v).trim() });
        }
      }
    }
    return out;
  }
  throw new Error(`${sourceLabel} 'cohorts' must be a list of {trait, value} or a trait mapping.`);
}

function resolvePreflightFlows(raw: unknown, sourceLabel: string): PreflightFlowStep[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(`${sourceLabel} 'preflight.flows' must be a non-empty list of HTTP steps.`);
  }
  return raw.map((item, idx) => {
    if (!isPlainObject(item)) {
      throw new Error(`${sourceLabel} 'preflight.flows[${idx}]' must be a mapping.`);
    }
    const method = typeof item.method === "string" ? item.method.trim().toUpperCase() : "GET";
    if (!["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].includes(method)) {
      throw new Error(`${sourceLabel} 'preflight.flows[${idx}].method' invalid: '${method}'.`);
    }
    const stepPath = typeof item.path === "string" ? item.path.trim() : "";
    if (!stepPath) {
      throw new Error(`${sourceLabel} 'preflight.flows[${idx}].path' must be a non-empty path.`);
    }
    let bodyStr: string | undefined;
    if (item.body !== undefined && item.body !== "") {
      bodyStr = typeof item.body === "string" ? item.body : JSON.stringify(item.body);
    }
    let headers: Record<string, string> | undefined;
    if (item.headers !== undefined) {
      if (!isPlainObject(item.headers)) {
        throw new Error(`${sourceLabel} 'preflight.flows[${idx}].headers' must be a mapping.`);
      }
      headers = {};
      for (const [hk, hv] of Object.entries(item.headers)) {
        headers[hk] = String(hv);
      }
    }
    const expectStatus =
      item.expect_status !== undefined
        ? resolvePositiveInt(item.expect_status, `preflight.flows[${idx}].expect_status`, sourceLabel, 100)
        : undefined;
    return {
      ...(typeof item.name === "string" && item.name.trim() ? { name: item.name.trim() } : {}),
      method,
      path: stepPath,
      ...(bodyStr !== undefined ? { body: bodyStr } : {}),
      ...(headers ? { headers } : {}),
      ...(expectStatus !== undefined ? { expectStatus } : {}),
    };
  });
}

function resolvePreflightConfig(
  raw: unknown,
  topLevelCohortsRaw: unknown,
  sourceLabel: string
): PreflightConfig {
  if (!isPlainObject(raw)) {
    throw new Error(`${sourceLabel} 'preflight' must be a mapping.`);
  }
  const allowed = new Set([
    "enabled",
    "identities_per_cohort",
    "traits",
    "cohorts",
    "app_base_url",
    "signed_header_secret",
    "flows",
  ]);
  for (const k of Object.keys(raw)) {
    if (!allowed.has(k)) {
      throw new Error(`${sourceLabel} 'preflight' contains unknown key '${k}'.`);
    }
  }
  const enabled = raw.enabled === undefined ? true : Boolean(raw.enabled);
  const identitiesPerCohort =
    raw.identities_per_cohort !== undefined
      ? resolvePositiveInt(raw.identities_per_cohort, "preflight.identities_per_cohort", sourceLabel, 1)
      : 3;
  const traits =
    raw.traits !== undefined
      ? resolveStringList(raw.traits, "preflight.traits", sourceLabel)
      : ["user_type", "platform"];
  const cohortsRaw = raw.cohorts !== undefined ? raw.cohorts : topLevelCohortsRaw;
  const cohorts = cohortsRaw !== undefined ? resolvePreflightCohorts(cohortsRaw, sourceLabel) : undefined;
  const flows = raw.flows !== undefined ? resolvePreflightFlows(raw.flows, sourceLabel) : [];
  return {
    enabled,
    identitiesPerCohort,
    traits,
    ...(cohorts ? { cohorts } : {}),
    ...(typeof raw.app_base_url === "string" && raw.app_base_url.trim()
      ? { appBaseUrl: raw.app_base_url.trim() }
      : {}),
    ...(typeof raw.signed_header_secret === "string" && raw.signed_header_secret.trim()
      ? { signedHeaderSecret: raw.signed_header_secret.trim() }
      : {}),
    flows,
  };
}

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

  let stages: RolloutStageConfig[] | undefined;
  let pinnedIdentities: string[] | undefined;
  let excludedIdentities: string[] | undefined;
  let excludedSegments: SegmentRuleSpec[] | undefined;
  let releaseWindows: ReleaseWindowsConfig | undefined;
  let riskPolicy: RiskPolicyConfig | undefined;
  let preflight: PreflightConfig | undefined;

  if (yamlData.pinned !== undefined) {
    pinnedIdentities = resolveIdentityList(yamlData.pinned, "pinned", yamlLabel);
  }
  if (yamlData.excluded !== undefined) {
    const excl = resolveExcluded(yamlData.excluded, yamlLabel);
    if (excl.identities.length > 0) excludedIdentities = excl.identities;
    if (excl.segments.length > 0) excludedSegments = excl.segments;
  }
  if (yamlData.release_windows !== undefined) {
    releaseWindows = resolveReleaseWindows(yamlData.release_windows, yamlLabel);
  }
  if (yamlData.risk_policy !== undefined) {
    riskPolicy = resolveRiskPolicy(yamlData.risk_policy, yamlLabel);
  }
  if (yamlData.preflight !== undefined) {
    preflight = resolvePreflightConfig(yamlData.preflight, yamlData.cohorts, yamlLabel);
  } else if (yamlData.cohorts !== undefined) {
    preflight = {
      enabled: true,
      identitiesPerCohort: 3,
      traits: ["user_type", "platform"],
      cohorts: resolvePreflightCohorts(yamlData.cohorts, yamlLabel),
      flows: [],
    };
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

  if (yamlData.stages !== undefined) {
    stages = resolveStages(yamlData.stages, { holdMinutes, mode }, yamlLabel);
    const stagePcts = stages.filter((s) => s.kind === "percentage").map((s) => s.percentage!);
    if (stagePcts.length > 0 && cliOverrides.steps === undefined) {
      steps = stagePcts;
    } else if (stagePcts.length === 0) {
      // Append percentage stages from steps after segment stages so rollout finishes on everyone.
      const defaultApproval: "auto" | "human" = mode === "autopilot" ? "auto" : "human";
      for (const pct of steps) {
        stages.push({
          name: `rollout_${pct}%`,
          kind: "percentage",
          percentage: pct,
          holdMinutes,
          approval: defaultApproval,
        });
      }
    }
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
    ...(stages ? { stages } : {}),
    ...(pinnedIdentities ? { pinnedIdentities } : {}),
    ...(excludedIdentities ? { excludedIdentities } : {}),
    ...(excludedSegments ? { excludedSegments } : {}),
    ...(releaseWindows ? { releaseWindows } : {}),
    ...(riskPolicy ? { riskPolicy } : {}),
    ...(preflight ? { preflight } : {}),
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
