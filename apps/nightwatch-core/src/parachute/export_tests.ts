import fs from "node:fs";
import path from "node:path";
import { listDecryptedCases } from "./case_store.js";
import { getFunctionMapPath, loadFunctionMap } from "./function_map.js";
import type {
  FunctionMapEntry,
  ParachuteCase,
  ParachuteDbState,
  ParachuteSettings,
} from "./types.js";

export type ExportFormat = "vitest" | "pytest";

export interface ExportTestsOptions {
  flag: string;
  format: ExportFormat;
  cwd?: string;
  outPath?: string;
  fixturesOutPath?: string;
  functionMapPath?: string;
  db?: ParachuteDbState;
  cases?: ParachuteCase[];
  entryOverride?: FunctionMapEntry;
  settingsOverride?: ParachuteSettings;
  /** Render only: return file contents instead of writing them. */
  dryRun?: boolean;
}

export interface ExportTestsResult {
  flag: string;
  format: ExportFormat;
  testFilePath: string;
  fixturesFilePath: string;
  casesCount: number;
  content?: string;
  fixturesContent?: string;
}

export function exportRegressionTests(options: ExportTestsOptions): ExportTestsResult {
  const cwd = options.cwd ?? process.cwd();
  const mapPath = getFunctionMapPath(cwd, options.functionMapPath);
  const fnMap = loadFunctionMap(mapPath);
  const entry = options.entryOverride ?? fnMap[options.flag];
  if (!entry) {
    throw new Error(
      `Flag '${options.flag}' not found in function map (${mapPath}). Add an entry first.`
    );
  }

  const cases =
    options.cases ??
    (options.db ? listDecryptedCases(options.db, options.flag) : []);

  const settings = options.settingsOverride ?? options.db?.releases?.[options.flag]?.settings;
  const shadowKind = settings?.shadowKind ?? "refactor";
  const validators = settings?.validators ?? {};
  const compare = settings?.compare ?? {};
  const safeFlag = options.flag.replace(/[^a-zA-Z0-9_]/g, "_");

  const defaultDir = path.resolve(cwd, "parachute-regressions");
  const testFilePath = path.resolve(
    cwd,
    options.outPath ||
      path.join(
        defaultDir,
        options.format === "vitest" ? `${safeFlag}.regression.test.ts` : `test_${safeFlag}_regression.py`
      )
  );
  const fixturesFilePath = path.resolve(
    cwd,
    options.fixturesOutPath ||
      path.join(path.dirname(testFilePath), `${safeFlag}.fixtures.json`)
  );

  if (!options.dryRun) {
    fs.mkdirSync(path.dirname(testFilePath), { recursive: true });
    fs.mkdirSync(path.dirname(fixturesFilePath), { recursive: true });
  }

  const fixturePayload = cases.map((c) => ({
    id: c.id,
    kind: c.kind,
    fingerprint: c.fingerprint,
    traits: c.traits,
    input: c.input,
  }));
  const fixturesContent = JSON.stringify(fixturePayload, null, 2) + "\n";
  if (!options.dryRun) fs.writeFileSync(fixturesFilePath, fixturesContent, "utf8");
  let content = "";

  const relModule = path
    .relative(path.dirname(testFilePath), path.resolve(cwd, entry.module))
    .replace(/\\/g, "/");
  const importModulePath = relModule.startsWith(".") ? relModule : `./${relModule}`;
  const relFixtures = path
    .relative(path.dirname(testFilePath), fixturesFilePath)
    .replace(/\\/g, "/");
  const importFixturesPath = relFixtures.startsWith(".") ? relFixtures : `./${relFixtures}`;

  if (options.format === "vitest") {
    const vitestCode = `import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ${entry.current} as currentFn, ${entry.next} as nextFn } from ${JSON.stringify(importModulePath.replace(/\.tsx?$/, ".js"))};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixtures = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, ${JSON.stringify(importFixturesPath)}), "utf8")
) as Array<{ id: string; kind: string; input: any }>;

const SHADOW_KIND = ${JSON.stringify(shadowKind)};
const COMPARE_TOLERANCE = ${JSON.stringify(compare.numericTolerance ?? 0)};
const REQUIRED_FIELDS = ${JSON.stringify(validators.requiredFields ?? [])} as string[];
const NON_NEGATIVE_FIELDS = ${JSON.stringify(validators.nonNegativeFields ?? [])} as string[];

function readPath(obj: any, p: string): any {
  const clean = p.replace(/^\\$\\.?/, "");
  return clean.split(".").reduce((acc, k) => (acc == null ? undefined : acc[k]), obj);
}

describe("Parachute exported regression suite: ${options.flag}", () => {
  it("loads captured cases", () => {
    expect(fixtures.length).toBeGreaterThan(0);
  });

  for (const fx of fixtures) {
    it(\`passes case \${fx.id} (\${fx.kind})\`, async () => {
      const nextOut = await Promise.resolve(nextFn(fx.input));
      for (const field of REQUIRED_FIELDS) {
        expect(readPath(nextOut, field)).toBeDefined();
      }
      for (const field of NON_NEGATIVE_FIELDS) {
        expect(Number(readPath(nextOut, field))).toBeGreaterThanOrEqual(0);
      }
      if (SHADOW_KIND === "refactor") {
        const curOut = await Promise.resolve(currentFn(fx.input));
        if (typeof curOut === "number" && typeof nextOut === "number" && COMPARE_TOLERANCE > 0) {
          expect(Math.abs(curOut - nextOut)).toBeLessThanOrEqual(COMPARE_TOLERANCE);
        } else {
          expect(nextOut).toEqual(curOut);
        }
      }
    });
  }
});
`;
    content = vitestCode;
    if (!options.dryRun) fs.writeFileSync(testFilePath, vitestCode, "utf8");
  } else {
    const absModDir = path.resolve(cwd, path.dirname(entry.module));
    const modName = path.basename(entry.module, path.extname(entry.module));
    const pytestCode = `import importlib.util
import json
import pathlib
import pytest

FIXTURES_PATH = pathlib.Path(__file__).parent / ${JSON.stringify(importFixturesPath)}
FIXTURES = json.loads(FIXTURES_PATH.read_text(encoding="utf-8"))

MODULE_PATH = (pathlib.Path(__file__).parent / ${JSON.stringify(importModulePath)}).resolve()
_spec = importlib.util.spec_from_file_location(${JSON.stringify(modName)}, str(MODULE_PATH))
_mod = importlib.util.module_from_spec(_spec)
assert _spec and _spec.loader
_spec.loader.exec_module(_mod)

current_fn = getattr(_mod, ${JSON.stringify(entry.current)})
next_fn = getattr(_mod, ${JSON.stringify(entry.next)})

SHADOW_KIND = ${JSON.stringify(shadowKind)}
COMPARE_TOLERANCE = ${compare.numericTolerance ?? 0}
REQUIRED_FIELDS = ${JSON.stringify(validators.requiredFields ?? [])}
NON_NEGATIVE_FIELDS = ${JSON.stringify(validators.nonNegativeFields ?? [])}


def _read_path(obj, p):
    cur = obj
    for part in p.lstrip("$.").split("."):
        if not part:
            continue
        if isinstance(cur, dict):
            cur = cur.get(part)
        else:
            cur = getattr(cur, part, None)
    return cur


@pytest.mark.parametrize("fixture", FIXTURES, ids=[f["id"] for f in FIXTURES])
def test_parachute_${safeFlag}_regression(fixture):
    inp = fixture["input"]
    next_out = next_fn(inp)
    for field in REQUIRED_FIELDS:
        assert _read_path(next_out, field) is not None, f"Missing {field}"
    for field in NON_NEGATIVE_FIELDS:
        val = _read_path(next_out, field)
        assert isinstance(val, (int, float)) and val >= 0, f"{field} must be >= 0"
    if SHADOW_KIND == "refactor":
        cur_out = current_fn(inp)
        if isinstance(cur_out, (int, float)) and isinstance(next_out, (int, float)) and COMPARE_TOLERANCE > 0:
            assert abs(cur_out - next_out) <= COMPARE_TOLERANCE
        else:
            assert next_out == cur_out
`;
    void absModDir;
    content = pytestCode;
    if (!options.dryRun) fs.writeFileSync(testFilePath, pytestCode, "utf8");
  }

  return {
    flag: options.flag,
    format: options.format,
    testFilePath,
    fixturesFilePath,
    casesCount: cases.length,
    content,
    fixturesContent,
  };
}
