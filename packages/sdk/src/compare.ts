import { redactValue } from "./redact.js";
import type {
  LearnedContract,
  ParachuteCompareRules,
  ParachuteValidators,
  ShadowDiffItem,
} from "./types.js";

function matchPathPattern(actualPath: string, pattern: string): boolean {
  if (pattern === actualPath) return true;
  if (pattern.endsWith(".*") && actualPath.startsWith(pattern.slice(0, -1))) return true;
  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\\\*/g, "[^.]+");
  return new RegExp(`^${escaped}$`).test(actualPath);
}

export function isPathIgnored(actualPath: string, ignorePatterns: string[]): boolean {
  for (const p of ignorePatterns) {
    if (matchPathPattern(actualPath, p)) return true;
  }
  return false;
}

function stableSortValue(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableSortValue).sort().join(",")}]`;
  const obj = v as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableSortValue(obj[k])}`).join(",")}}`;
}

function isUnorderedArrayPath(pathStr: string, rule?: boolean | string[]): boolean {
  if (rule === true) return true;
  if (Array.isArray(rule)) return rule.some((p) => matchPathPattern(pathStr, p));
  return false;
}

export function diffValues(
  currentVal: unknown,
  nextVal: unknown,
  rules: ParachuteCompareRules & { noisyPaths?: string[] } = {},
  basePath = "",
  out: ShadowDiffItem[] = []
): ShadowDiffItem[] {
  const ignores = [...(rules.ignorePaths ?? []), ...(rules.noisyPaths ?? [])];
  if (basePath && isPathIgnored(basePath, ignores)) {
    return out;
  }

  if (Object.is(currentVal, nextVal)) return out;

  if (typeof currentVal === "number" && typeof nextVal === "number") {
    const tol = rules.numericTolerance ?? 0;
    if (Number.isFinite(currentVal) && Number.isFinite(nextVal) && Math.abs(currentVal - nextVal) <= tol) {
      return out;
    }
    out.push({
      path: basePath || "$",
      kind: "value_mismatch",
      current: currentVal,
      next: nextVal,
    });
    return out;
  }

  if (
    currentVal === null ||
    nextVal === null ||
    typeof currentVal !== typeof nextVal ||
    typeof currentVal !== "object"
  ) {
    out.push({
      path: basePath || "$",
      kind: typeof currentVal !== typeof nextVal ? "type_mismatch" : "value_mismatch",
      current: redactValue(currentVal),
      next: redactValue(nextVal),
    });
    return out;
  }

  if (Array.isArray(currentVal) || Array.isArray(nextVal)) {
    if (!Array.isArray(currentVal) || !Array.isArray(nextVal)) {
      out.push({
        path: basePath || "$",
        kind: "type_mismatch",
        current: redactValue(currentVal),
        next: redactValue(nextVal),
      });
      return out;
    }
    if (currentVal.length !== nextVal.length) {
      out.push({
        path: basePath || "$",
        kind: "array_length",
        current: currentVal.length,
        next: nextVal.length,
      });
      return out;
    }
    if (isUnorderedArrayPath(basePath || "$", rules.unorderedArrays)) {
      const aSorted = [...currentVal].sort((x, y) => stableSortValue(x).localeCompare(stableSortValue(y)));
      const bSorted = [...nextVal].sort((x, y) => stableSortValue(x).localeCompare(stableSortValue(y)));
      for (let i = 0; i < aSorted.length; i++) {
        diffValues(aSorted[i], bSorted[i], rules, basePath ? `${basePath}[${i}]` : `[${i}]`, out);
      }
      return out;
    }
    for (let i = 0; i < currentVal.length; i++) {
      diffValues(currentVal[i], nextVal[i], rules, basePath ? `${basePath}[${i}]` : `[${i}]`, out);
    }
    return out;
  }

  const cObj = currentVal as Record<string, unknown>;
  const nObj = nextVal as Record<string, unknown>;
  const allKeys = new Set([...Object.keys(cObj), ...Object.keys(nObj)]);

  for (const key of allKeys) {
    const childPath = basePath ? `${basePath}.${key}` : key;
    if (isPathIgnored(childPath, ignores)) continue;

    const inCur = Object.prototype.hasOwnProperty.call(cObj, key);
    const inNext = Object.prototype.hasOwnProperty.call(nObj, key);
    if (!inNext) {
      out.push({ path: childPath, kind: "missing_key", current: redactValue(cObj[key]), next: undefined });
      continue;
    }
    if (!inCur) {
      out.push({ path: childPath, kind: "extra_key", current: undefined, next: redactValue(nObj[key]) });
      continue;
    }
    diffValues(cObj[key], nObj[key], rules, childPath, out);
  }
  return out;
}

/**
 * Calibration tracker: compares current()-vs-current() runs to auto-discover
 * naturally nondeterministic fields (timestamps, request IDs, etc.).
 */
export class NoiseCalibrator {
  private readonly noisyByFlag = new Map<string, Set<string>>();

  recordCalibrationPair(flag: string, a: unknown, b: unknown, rules: ParachuteCompareRules = {}): string[] {
    const diffs = diffValues(a, b, rules);
    if (diffs.length === 0) return [];
    let set = this.noisyByFlag.get(flag);
    if (!set) {
      set = new Set<string>();
      this.noisyByFlag.set(flag, set);
    }
    const added: string[] = [];
    for (const d of diffs) {
      const normalized = d.path.replace(/\[\d+\]/g, "[*]");
      if (!set.has(normalized) && !set.has(d.path)) {
        added.push(d.path);
      }
      set.add(d.path);
    }
    return added;
  }

  getNoisyPaths(flag: string): string[] {
    return Array.from(this.noisyByFlag.get(flag) ?? []);
  }
}

function runtimeTypeOf(v: unknown): string {
  if (v === null) return "null";
  if (v === undefined) return "undefined";
  if (Array.isArray(v)) return "array";
  return typeof v;
}

function collectFields(val: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (val === null || val === undefined || typeof val !== "object" || Array.isArray(val)) {
    if (prefix) out[prefix] = runtimeTypeOf(val);
    return out;
  }
  for (const [k, v] of Object.entries(val as Record<string, unknown>).slice(0, 40)) {
    const p = prefix ? `${prefix}.${k}` : k;
    out[p] = runtimeTypeOf(v);
    if (v && typeof v === "object" && !Array.isArray(v)) {
      collectFields(v, p, out);
    }
  }
  return out;
}

/**
 * Learns field names, runtime types, and null rates from healthy current() outputs.
 */
export class SchemaContractLearner {
  private readonly contracts = new Map<
    string,
    { sampleCount: number; fields: Record<string, { types: Set<string>; nulls: number }> }
  >();

  observe(flag: string, value: unknown): LearnedContract {
    let entry = this.contracts.get(flag);
    if (!entry) {
      entry = { sampleCount: 0, fields: {} };
      this.contracts.set(flag, entry);
    }
    entry.sampleCount += 1;
    const observed = collectFields(value);

    // Track fields seen previously that are missing in this sample as undefined/null
    for (const key of Object.keys(entry.fields)) {
      if (!(key in observed)) {
        entry.fields[key].nulls += 1;
      }
    }
    for (const [k, t] of Object.entries(observed)) {
      if (!entry.fields[k]) {
        entry.fields[k] = { types: new Set<string>(), nulls: entry.sampleCount - 1 };
      }
      if (t === "null" || t === "undefined") {
        entry.fields[k].nulls += 1;
      } else {
        entry.fields[k].types.add(t);
      }
    }
    return this.getContract(flag)!;
  }

  getContract(flag: string): LearnedContract | undefined {
    const entry = this.contracts.get(flag);
    if (!entry) return undefined;
    const fields: LearnedContract["fields"] = {};
    for (const [k, meta] of Object.entries(entry.fields)) {
      fields[k] = {
        types: Array.from(meta.types),
        nullRate: entry.sampleCount > 0 ? meta.nulls / entry.sampleCount : 0,
      };
    }
    return { sampleCount: entry.sampleCount, fields };
  }
}

export interface VerifyContractOptions {
  minSamples?: number;
  minNullRateSamples?: number;
  shadowKind?: "refactor" | "behaviour_change";
  enforceInBehaviourChange?: boolean;
}

export function verifyLearnedContract(
  value: unknown,
  contract?: LearnedContract,
  opts: number | VerifyContractOptions = {}
): { valid: boolean; reason?: string } {
  const resolved: VerifyContractOptions = typeof opts === "number" ? { minSamples: opts } : opts;
  const minSamples = resolved.minSamples ?? 200;
  const minNullRateSamples = resolved.minNullRateSamples ?? 1000;

  if (resolved.shadowKind === "behaviour_change" && !resolved.enforceInBehaviourChange) {
    return { valid: true };
  }
  if (!contract || contract.sampleCount < minSamples) return { valid: true };
  if (value === null || value === undefined) {
    return { valid: false, reason: "Result was null/undefined against learned object contract" };
  }
  const actual = collectFields(value);
  for (const [field, spec] of Object.entries(contract.fields)) {
    // Only enforce fields present in 100% of samples (nullRate === 0) with a single type
    if (spec.nullRate > 0 || spec.types.length !== 1) continue;

    const actualType = actual[field] ?? "undefined";
    const isNullOrMissing = actualType === "null" || actualType === "undefined";
    if (isNullOrMissing) {
      if (contract.sampleCount >= minNullRateSamples) {
        return { valid: false, reason: `Learned contract violated: field '${field}' is required (nullRate=0)` };
      }
      continue;
    }
    if (actualType !== spec.types[0]) {
      return {
        valid: false,
        reason: `Learned contract violated: field '${field}' expected ${spec.types[0]}, got ${actualType}`,
      };
    }
  }
  return { valid: true };
}

function getByDotPath(obj: unknown, pathStr: string): unknown {
  let cur: unknown = obj;
  for (const part of pathStr.split(".")) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

export function runDeclarativeValidators(
  value: unknown,
  validators?: ParachuteValidators
): { valid: boolean; reason?: string } {
  if (!validators) return { valid: true };
  for (const field of validators.requiredFields ?? []) {
    const v = getByDotPath(value, field);
    if (v === undefined || v === null || v === "") {
      return { valid: false, reason: `Validator failed: required field '${field}' missing` };
    }
  }
  for (const field of validators.nonNegativeFields ?? []) {
    const v = getByDotPath(value, field);
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) {
      return { valid: false, reason: `Validator failed: '${field}' must be >= 0 (got ${String(v)})` };
    }
  }
  for (const [field, maxVal] of Object.entries(validators.maxFields ?? {})) {
    const v = getByDotPath(value, field);
    if (typeof v !== "number" || !Number.isFinite(v) || v > maxVal) {
      return { valid: false, reason: `Validator failed: '${field}' must be <= ${maxVal} (got ${String(v)})` };
    }
  }
  return { valid: true };
}
