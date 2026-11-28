import fs from "node:fs";
import path from "node:path";
import type { FunctionMapEntry, ParachuteFunctionMap } from "./types.js";

export const DEFAULT_FUNCTION_MAP_FILENAME = "parachute.functions.json";

export function getFunctionMapPath(cwd = process.cwd(), overridePath?: string): string {
  const raw = overridePath || process.env.PARACHUTE_FUNCTIONS_PATH;
  if (raw && raw.trim()) {
    return path.resolve(cwd, raw.trim());
  }
  return path.resolve(cwd, DEFAULT_FUNCTION_MAP_FILENAME);
}

export function loadFunctionMap(filePath = getFunctionMapPath()): ParachuteFunctionMap {
  if (!fs.existsSync(filePath)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return raw as ParachuteFunctionMap;
  } catch {
    return {};
  }
}

export function saveFunctionMap(
  map: ParachuteFunctionMap,
  filePath = getFunctionMapPath()
): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(map, null, 2) + "\n", "utf8");
  fs.renameSync(tmpPath, filePath);
}

export function upsertFunctionMapEntry(
  flag: string,
  entry: FunctionMapEntry,
  filePath = getFunctionMapPath()
): ParachuteFunctionMap {
  const existing = loadFunctionMap(filePath);
  existing[flag] = entry;
  saveFunctionMap(existing, filePath);
  return existing;
}

export interface FunctionMapValidationIssue {
  flag: string;
  message: string;
}

export function validateFunctionMap(
  filePath = getFunctionMapPath(),
  cwd = path.dirname(filePath)
): {
  exists: boolean;
  entriesCount: number;
  issues: FunctionMapValidationIssue[];
} {
  if (!fs.existsSync(filePath)) {
    return { exists: false, entriesCount: 0, issues: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (err: any) {
    return {
      exists: true,
      entriesCount: 0,
      issues: [{ flag: "*", message: `Invalid JSON: ${err?.message || err}` }],
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      exists: true,
      entriesCount: 0,
      issues: [{ flag: "*", message: "Root must be a JSON object mapping flag -> function spec." }],
    };
  }

  const map = parsed as Record<string, Partial<FunctionMapEntry>>;
  const issues: FunctionMapValidationIssue[] = [];
  const entries = Object.entries(map);
  for (const [flag, entry] of entries) {
    if (!entry || typeof entry !== "object") {
      issues.push({ flag, message: "Entry must be an object." });
      continue;
    }
    if (!entry.module || typeof entry.module !== "string") {
      issues.push({ flag, message: "Missing 'module' path." });
    } else {
      const resolved = path.resolve(cwd, entry.module);
      if (!fs.existsSync(resolved)) {
        issues.push({ flag, message: `Module file not found: ${entry.module}` });
      }
    }
    if (!entry.current || typeof entry.current !== "string") {
      issues.push({ flag, message: "Missing 'current' symbol name." });
    }
    if (!entry.next || typeof entry.next !== "string") {
      issues.push({ flag, message: "Missing 'next' symbol name." });
    }
    if (!entry.language || !["ts", "js", "python"].includes(entry.language)) {
      issues.push({
        flag,
        message: `Unsupported language '${String(entry.language)}'; expected ts | js | python.`,
      });
    }
    if (entry.typesFile) {
      const resolvedTypes = path.resolve(cwd, entry.typesFile);
      if (!fs.existsSync(resolvedTypes)) {
        issues.push({ flag, message: `typesFile not found: ${entry.typesFile}` });
      }
    }
  }

  return {
    exists: true,
    entriesCount: entries.length,
    issues,
  };
}
