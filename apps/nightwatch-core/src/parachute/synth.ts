import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import fc from "fast-check";
import { Node, Project, type Type } from "ts-morph";
import { type AiRuntimeDeps, generateWithTier } from "@parachute-dev/ai";
import {
  getLatestProofForFlag,
  listDecryptedCases,
  recordProofRun,
  upsertEncryptedCaseSync,
} from "./case_store.js";
import { getFunctionMapPath, loadFunctionMap } from "./function_map.js";
import { runReplay } from "./replay.js";
import { ensureReleaseRecord } from "./store.js";
import type {
  FunctionMapEntry,
  LearnedInputShape,
  ParachuteCase,
  ParachuteDbState,
  ParachuteSettings,
  ProofRunRecord,
} from "./types.js";

export interface SynthOptions {
  flag: string;
  count?: number;
  seed?: number;
  cwd?: string;
  functionMapPath?: string;
  mockModule?: string;
  timeoutMs?: number;
  memoryMb?: number;
  commitSha?: string;
  db?: ParachuteDbState;
  entryOverride?: FunctionMapEntry;
  settingsOverride?: ParachuteSettings;
  aiDeps?: AiRuntimeDeps;
  skipAi?: boolean;
}

export interface SynthRunOutput {
  flag: string;
  seed: number;
  totalGenerated: number;
  mismatchesFound: number;
  storedSyntheticCases: number;
  passed: boolean;
  summaryText: string;
  durationMs: number;
  breakdown: {
    learnedMutated: number;
    typeDriven: number;
    aiEdgeCases: number;
  };
  firstMismatches: Array<{
    input: unknown;
    reason?: string;
    diffs?: Array<{ path: string; current: unknown; next: unknown }>;
  }>;
  proofRecord?: ProofRunRecord;
}

function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BOUNDARY_VALUES: Record<string, unknown[]> = {
  string: ["", "   ", "null", "0", "🚀 café 日本語", "A".repeat(256), null],
  number: [0, -1, 1, -0.01, 0.001, 999_999_999, Number.MAX_SAFE_INTEGER, -999_999, null],
  boolean: [true, false, null],
  array: [[], [null], [0, -1], null],
  object: [{}, null],
};

function generateBoundaryMutationsFromShape(
  shape: LearnedInputShape | undefined,
  seedInputs: unknown[],
  maxCount: number,
  rand: () => number
): unknown[] {
  const results: unknown[] = [];
  const baseObjects: Record<string, unknown>[] = [];

  for (const raw of seedInputs) {
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      baseObjects.push(raw as Record<string, unknown>);
    }
  }

  if (shape && Object.keys(shape.fields).length > 0) {
    const baseline: Record<string, unknown> = {};
    for (const [k, meta] of Object.entries(shape.fields)) {
      if (meta.examples.length > 0) {
        baseline[k] = meta.examples[0];
      } else if (meta.types.includes("number")) {
        baseline[k] = meta.min ?? 10;
      } else if (meta.types.includes("string")) {
        baseline[k] = "sample";
      } else if (meta.types.includes("boolean")) {
        baseline[k] = false;
      } else if (meta.types.includes("array")) {
        baseline[k] = [];
      } else {
        baseline[k] = {};
      }
    }
    baseObjects.unshift(baseline);
    if (results.length < maxCount) results.push(baseline);
  }

  if (baseObjects.length === 0) {
    return results;
  }

  const fieldNames = new Set<string>(Object.keys(shape?.fields ?? {}));
  for (const obj of baseObjects) {
    for (const k of Object.keys(obj)) fieldNames.add(k);
  }

  // Deterministic boundary sweeps per field
  for (const base of baseObjects) {
    for (const field of Array.from(fieldNames)) {
      if (results.length >= maxCount) return results;
      const meta = shape?.fields[field];
      const types = meta?.types ?? [typeof base[field]];
      const primaryType =
        types.find((t) => t !== "null" && t !== "undefined") || "string";
      const candidates = [
        ...(meta?.examples ?? []),
        ...(BOUNDARY_VALUES[primaryType] ?? BOUNDARY_VALUES.string),
        ...(meta?.min !== undefined ? [meta.min, meta.min - 1] : []),
        ...(meta?.max !== undefined ? [meta.max, meta.max + 1] : []),
      ];
      for (const val of candidates) {
        if (results.length >= maxCount) return results;
        results.push({ ...base, [field]: val });
      }
      // Missing optional field mutation
      const omitted = { ...base };
      delete omitted[field];
      results.push(omitted);
    }
  }

  // Combinatorial multi-field random boundary combos up to maxCount
  const fieldArr = Array.from(fieldNames);
  while (results.length < maxCount && fieldArr.length > 0) {
    const template = { ...baseObjects[Math.floor(rand() * baseObjects.length)] };
    const flips = Math.min(fieldArr.length, 1 + Math.floor(rand() * 3));
    for (let f = 0; f < flips; f++) {
      const key = fieldArr[Math.floor(rand() * fieldArr.length)];
      const meta = shape?.fields[key];
      const primaryType =
        meta?.types.find((t) => t !== "null" && t !== "undefined") ||
        (typeof template[key] === "number"
          ? "number"
          : typeof template[key] === "boolean"
            ? "boolean"
            : Array.isArray(template[key])
              ? "array"
              : "string");
      const pool = BOUNDARY_VALUES[primaryType] ?? BOUNDARY_VALUES.string;
      if (rand() < 0.15) {
        delete template[key];
      } else {
        template[key] = pool[Math.floor(rand() * pool.length)];
      }
    }
    results.push(template);
  }

  return results.slice(0, maxCount);
}

function buildFastCheckArbitraryForTsType(
  type: Type,
  depth = 0,
  visited = new Set<string>()
): fc.Arbitrary<unknown> {
  if (depth > 4) return fc.constant(null);

  if (type.isStringLiteral()) return fc.constant(type.getLiteralValue());
  if (type.isNumberLiteral()) return fc.constant(type.getLiteralValue());
  if (type.isBooleanLiteral()) return fc.constant(type.getText() === "true");
  if (type.isNull()) return fc.constant(null);
  if (type.isUndefined()) return fc.constant(undefined);

  if (type.isString()) {
    return fc.oneof(
      fc.string({ maxLength: 32 }),
      fc.constant(""),
      fc.constant("null"),
      fc.constant("café 🚀 日本語")
    );
  }
  if (type.isNumber()) {
    return fc.oneof(
      fc.integer({ min: -1000, max: 100000 }),
      fc.constant(0),
      fc.constant(-1),
      fc.double({ min: -500, max: 5000, noNaN: true, noDefaultInfinity: true })
    );
  }
  if (type.isBoolean()) return fc.boolean();

  if (type.isUnion()) {
    const sub = type
      .getUnionTypes()
      .slice(0, 6)
      .map((u) => buildFastCheckArbitraryForTsType(u, depth + 1, visited));
    return sub.length > 0 ? fc.oneof(...sub) : fc.constant(null);
  }

  if (type.isArray()) {
    const elemType = type.getArrayElementType();
    if (!elemType) return fc.array(fc.anything(), { maxLength: 5 });
    return fc.array(buildFastCheckArbitraryForTsType(elemType, depth + 1, visited), {
      maxLength: 5,
    });
  }

  const typeKey = type.getText();
  if (visited.has(typeKey)) return fc.constant({});
  visited.add(typeKey);

  const props = type.getProperties();
  if (props.length > 0 && type.isObject()) {
    const recordSpec: Record<string, fc.Arbitrary<unknown>> = {};
    const requiredKeys: string[] = [];
    for (const sym of props) {
      const name = sym.getName();
      const decl = sym.getValueDeclaration() ?? sym.getDeclarations()[0];
      const propType = decl ? sym.getTypeAtLocation(decl) : undefined;
      const isOptional = sym.isOptional() || Boolean(propType?.isNullable());
      const arb = propType
        ? buildFastCheckArbitraryForTsType(propType, depth + 1, new Set(visited))
        : fc.oneof(fc.string({ maxLength: 16 }), fc.integer({ min: -100, max: 1000 }), fc.constant(null));
      recordSpec[name] = isOptional ? fc.option(arb, { nil: undefined }) : arb;
      if (!isOptional) requiredKeys.push(name);
    }
    return fc.record(recordSpec, { requiredKeys });
  }

  return fc.record({
    id: fc.string({ maxLength: 16 }),
    value: fc.oneof(fc.integer({ min: -100, max: 1000 }), fc.string({ maxLength: 16 }), fc.constant(null)),
  });
}

function generateFromTsTypes(params: {
  sourcePath: string;
  symbolNames: string[];
  count: number;
  seed: number;
}): { inputs: unknown[]; schemaKeys: string[] } {
  if (params.count <= 0 || !fs.existsSync(params.sourcePath)) {
    return { inputs: [], schemaKeys: [] };
  }
  const project = new Project({
    skipAddingFilesFromTsConfig: true,
    compilerOptions: { strictNullChecks: true },
  });
  const sf = project.addSourceFileAtPath(params.sourcePath);

  let targetParamType: Type | undefined;
  let schemaKeys: string[] = [];

  for (const symName of params.symbolNames) {
    const fnDecl = sf.getFunction(symName);
    const varInit = sf.getVariableDeclaration(symName)?.getInitializer();
    const firstParam =
      fnDecl?.getParameters()[0] ??
      (varInit && (Node.isArrowFunction(varInit) || Node.isFunctionExpression(varInit))
        ? varInit.getParameters()[0]
        : undefined);
    if (firstParam) {
      const pType = firstParam.getType();
      targetParamType = pType;
      schemaKeys = pType.getProperties().map((p) => p.getName());
      break;
    }
  }

  if (!targetParamType) {
    return { inputs: [], schemaKeys: [] };
  }

  const arb = buildFastCheckArbitraryForTsType(targetParamType);
  const samples = fc.sample(arb, { seed: params.seed, numRuns: params.count });
  return { inputs: samples, schemaKeys };
}

function generateFromPythonHypothesis(params: {
  moduleAbsPath: string;
  symbolNames: string[];
  count: number;
  seed: number;
  learnedShape?: LearnedInputShape;
}): { inputs: unknown[]; schemaKeys: string[] } {
  if (params.count <= 0 || !fs.existsSync(params.moduleAbsPath)) {
    return { inputs: [], schemaKeys: [] };
  }
  const pyExe = process.env.PYTHON || "python";
  const script = `
import importlib.util, inspect, json, random, sys
from typing import get_type_hints, get_origin, get_args, Any
from hypothesis import given, seed as hyp_seed, settings, HealthCheck, strategies as st

payload = json.loads(sys.argv[1])
random.seed(payload["seed"])

spec = importlib.util.spec_from_file_location("parachute_synth_mod", payload["modulePath"])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

target_fn = None
for name in payload["symbols"]:
    if hasattr(mod, name):
        target_fn = getattr(mod, name)
        break

if target_fn is None:
    print(json.dumps({"inputs": [], "schemaKeys": []}))
    sys.exit(0)

hints = {}
try:
    hints = get_type_hints(target_fn)
except Exception:
    pass

sig = inspect.signature(target_fn)
p_list = list(sig.parameters.values())
param_type = hints.get(p_list[0].name) if p_list else Any
learned = payload.get("learnedFields") or {}

def build_strategy(tp):
    if tp in (int,):
        return st.one_of(st.integers(-500, 10000), st.sampled_from([0, -1, 999999]))
    if tp in (float,):
        return st.one_of(st.floats(-500.0, 5000.0, allow_nan=False, allow_infinity=False), st.sampled_from([0.0, -1.0]))
    if tp in (str,):
        return st.one_of(st.text(max_size=24), st.sampled_from(["", "null", "café 🚀"]))
    if tp in (bool,):
        return st.booleans()
    if hasattr(tp, "__annotations__") and getattr(tp, "__annotations__", None):
        fields = {k: build_strategy(v) for k, v in tp.__annotations__.items()}
        return st.fixed_dictionaries(fields)
    if tp not in (Any, dict, None) and get_origin(tp) is not dict:
        try:
            return st.from_type(tp)
        except Exception:
            pass
    if learned:
        fields = {}
        for k, meta in learned.items():
            tps = meta.get("types") or []
            exs = meta.get("examples") or []
            if "number" in tps:
                opts = [st.floats(-100.0, 5000.0, allow_nan=False, allow_infinity=False), st.sampled_from([0, -1])]
                if exs:
                    opts.append(st.sampled_from(exs))
                fields[k] = st.one_of(*opts)
            elif "boolean" in tps:
                fields[k] = st.booleans()
            else:
                opts = [st.sampled_from(["", "sample"])]
                if exs:
                    opts.append(st.sampled_from(exs))
                fields[k] = st.one_of(*opts)
        return st.fixed_dictionaries(fields)
    return st.fixed_dictionaries({
        "subtotal": st.one_of(st.floats(1, 500, allow_nan=False, allow_infinity=False), st.sampled_from([0, -1])),
        "coupon": st.one_of(st.none(), st.sampled_from(["", "SAVE20", "VIP10"])),
        "user_type": st.sampled_from(["guest", "member", "pro"]),
    })

strat = build_strategy(param_type)
collected = []

@hyp_seed(payload["seed"])
@given(item=strat)
@settings(max_examples=payload["count"], database=None, suppress_health_check=list(HealthCheck))
def collect(item):
    if len(collected) < payload["count"]:
        collected.append(item)

try:
    collect()
except Exception:
    pass

keys = list(getattr(param_type, "__annotations__", {}).keys())
print(json.dumps({"inputs": collected[:payload["count"]], "schemaKeys": keys}, default=str))
`;
  const res = spawnSync(
    pyExe,
    [
      "-c",
      script,
      JSON.stringify({
        modulePath: params.moduleAbsPath,
        symbols: params.symbolNames,
        count: params.count,
        seed: params.seed,
        learnedFields: params.learnedShape?.fields ?? {},
      }),
    ],
    { encoding: "utf8", timeout: 15_000 }
  );
  if (res.status !== 0 || !res.stdout) {
    return { inputs: [], schemaKeys: [] };
  }
  try {
    const lines = res.stdout.trim().split(/\r?\n/);
    const parsed = JSON.parse(lines[lines.length - 1]) as {
      inputs: unknown[];
      schemaKeys: string[];
    };
    return {
      inputs: Array.isArray(parsed.inputs) ? parsed.inputs : [],
      schemaKeys: Array.isArray(parsed.schemaKeys) ? parsed.schemaKeys : [],
    };
  } catch {
    return { inputs: [], schemaKeys: [] };
  }
}

async function generateAiEdgeCases(params: {
  flag: string;
  schemaKeys: string[];
  shape?: LearnedInputShape;
  aiDeps?: AiRuntimeDeps;
}): Promise<unknown[]> {
  const knownFields = Array.from(
    new Set([...params.schemaKeys, ...Object.keys(params.shape?.fields ?? {})])
  );
  if (knownFields.length === 0) return [];
  const prompt = `Return a strict JSON array (max 10 items, no markdown) of tricky adversarial input objects for testing function '${params.flag}'. Known fields: ${knownFields.join(", ")}. Include boundary cases like empty strings, zero, negative numbers, missing optional keys, null values, or unicode.`;
  const res = await generateWithTier(
    {
      tier: "fast",
      prompt,
      systemPrompt: "Output ONLY a valid JSON array of input objects.",
      maxOutputTokens: 500,
      releaseId: params.flag,
    },
    params.aiDeps
  );
  if (!res.text) return [];
  try {
    const cleaned = res.text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
    const parsed = JSON.parse(cleaned) as unknown;
    if (!Array.isArray(parsed)) return [];
    // Schema validate: accept only plain objects sharing at least one known field (or compatible shape)
    const allowed = new Set(knownFields);
    return parsed
      .filter((item): item is Record<string, unknown> => {
        if (!item || typeof item !== "object" || Array.isArray(item)) return false;
        const keys = Object.keys(item);
        return keys.length > 0 && keys.some((k) => allowed.has(k));
      })
      .slice(0, 10);
  } catch {
    return [];
  }
}

export async function runSynthesize(options: SynthOptions): Promise<SynthRunOutput> {
  const startedAt = Date.now();
  const cwd = options.cwd ?? process.cwd();
  const count = Math.max(1, options.count ?? 500);
  const seed = options.seed ?? 42;
  const rand = createMulberry32(seed);

  const mapPath = getFunctionMapPath(cwd, options.functionMapPath);
  const fnMap = loadFunctionMap(mapPath);
  const entry = options.entryOverride ?? fnMap[options.flag];
  if (!entry) {
    throw new Error(
      `Flag '${options.flag}' not found in function map (${mapPath}). Add it to parachute.functions.json first.`
    );
  }

  const effectiveMock = options.mockModule ?? entry.mockModule;
  if (entry.sideEffects === "yes" && !effectiveMock) {
    throw new Error(
      `Synthesize refused for '${options.flag}': mapped function declares sideEffects="yes" without a mock module. Re-run with --mock <module>.`
    );
  }

  const rel = options.db ? ensureReleaseRecord(options.db, options.flag) : null;
  const existingCases = options.db ? listDecryptedCases(options.db, options.flag) : [];
  const seedInputs = existingCases.slice(0, 20).map((c) => c.input);

  // Split budget cleanly across (a) shape boundary mutator, (b) static types, (c) optional AI edge cases
  const aiCases =
    options.skipAi === true
      ? []
      : await generateAiEdgeCases({
          flag: options.flag,
          schemaKeys: [],
          shape: rel?.learnedInputShape,
          aiDeps: options.aiDeps,
        });

  const typeTargetPath = path.resolve(cwd, entry.typesFile || entry.module);
  const typeBudget = Math.max(1, Math.floor((count - aiCases.length) * 0.6));
  const typeGen =
    entry.language === "python"
      ? generateFromPythonHypothesis({
          moduleAbsPath: typeTargetPath,
          symbolNames: [entry.next, entry.current],
          count: typeBudget,
          seed,
          learnedShape: rel?.learnedInputShape,
        })
      : generateFromTsTypes({
          sourcePath: typeTargetPath,
          symbolNames: [entry.next, entry.current],
          count: typeBudget,
          seed,
        });

  const remainingForMutations = Math.max(
    0,
    count - typeGen.inputs.length - aiCases.length
  );

  // If neither learned shape nor seedInputs existed, seed the mutator from typeGen samples so boundaries still get hammered!
  const mutationSeeds = seedInputs.length > 0 ? seedInputs : typeGen.inputs.slice(0, 10);
  const mutatedInputs = generateBoundaryMutationsFromShape(
    rel?.learnedInputShape,
    mutationSeeds,
    remainingForMutations,
    rand
  );

  // Top up deterministically if type generator yielded fewer than requested
  let combined: unknown[] = [...typeGen.inputs, ...mutatedInputs, ...aiCases];
  if (combined.length < count && typeGen.inputs.length > 0) {
    const extraMutated = generateBoundaryMutationsFromShape(
      rel?.learnedInputShape,
      typeGen.inputs.slice(0, 15),
      count - combined.length,
      rand
    );
    combined.push(...extraMutated);
  }
  combined = combined.slice(0, count);

  const syntheticCases: ParachuteCase[] = combined.map((input, idx) => ({
    id: `synth-${seed}-${idx}`,
    flag: options.flag,
    kind: "synthetic",
    fingerprint: `synth:${idx}`,
    inputHash: crypto.createHash("sha256").update(JSON.stringify(input) ?? "null").digest("hex").slice(0, 16),
    traits: { source: "synth", seed },
    timestamp: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 7 * 86_400 * 1000).toISOString(),
    input,
  }));

  const replayOut = await runReplay({
    flag: options.flag,
    cwd,
    functionMapPath: options.functionMapPath,
    mockModule: options.mockModule,
    timeoutMs: options.timeoutMs,
    memoryMb: options.memoryMb,
    db: options.db,
    entryOverride: entry,
    settingsOverride: options.settingsOverride,
    cases: syntheticCases,
    persistProof: false,
  });

  const failed = replayOut.results.filter((r) => !r.passed);
  let storedSyntheticCases = 0;

  if (options.db) {
    for (const failRes of failed) {
      const idx = Number(failRes.caseId.split("-").pop() ?? "-1");
      const caseObj = syntheticCases[idx];
      if (!caseObj) continue;
      upsertEncryptedCaseSync(options.db, {
        flag: options.flag,
        kind: "synthetic",
        fingerprint: `synth:${failRes.reason || "mismatch"}`,
        traits: { source: "synth", seed },
        payload: {
          input: caseObj.input,
          ...(failRes.diffs?.[0]
            ? {
                currentResult: failRes.diffs[0].current,
                nextResult: failRes.diffs[0].next,
              }
            : { nextError: failRes.reason }),
        },
        ttlSeconds: rel?.settings.capture?.ttlSeconds,
      });
      storedSyntheticCases += 1;
    }

    const prevLatest = getLatestProofForFlag(options.db, options.flag);
    const totalReal = prevLatest?.totalReal ?? existingCases.length;
    const realPassed = prevLatest?.realPassed ?? existingCases.length;
    const realFailed = totalReal - realPassed;
    const passed = realFailed === 0 && failed.length === 0;
    const summaryText = `Proof: ${realPassed}/${totalReal} real cases · ${syntheticCases.length} synthetic · ${realFailed + failed.length} mismatches`;

    const proofRecord = recordProofRun(options.db, {
      id: crypto.randomUUID(),
      flag: options.flag,
      ...(options.commitSha ? { commitSha: options.commitSha } : {}),
      totalReal,
      realPassed,
      totalSynthetic: syntheticCases.length,
      syntheticMismatches: failed.length,
      passed,
      summaryText,
      runnerDurationMs: Date.now() - startedAt,
      createdAt: new Date().toISOString(),
      caseResults: failed.slice(0, 50),
    });

    return {
      flag: options.flag,
      seed,
      totalGenerated: syntheticCases.length,
      mismatchesFound: failed.length,
      storedSyntheticCases,
      passed,
      summaryText,
      durationMs: Date.now() - startedAt,
      breakdown: {
        learnedMutated: mutatedInputs.length,
        typeDriven: typeGen.inputs.length,
        aiEdgeCases: aiCases.length,
      },
      firstMismatches: failed.slice(0, 5).map((r) => {
        const idx = Number(r.caseId.split("-").pop() ?? "-1");
        return {
          input: syntheticCases[idx]?.input,
          reason: r.reason,
          diffs: r.diffs,
        };
      }),
      proofRecord,
    };
  }

  return {
    flag: options.flag,
    seed,
    totalGenerated: syntheticCases.length,
    mismatchesFound: failed.length,
    storedSyntheticCases,
    passed: failed.length === 0,
    summaryText: `Proof: 0/0 real cases · ${syntheticCases.length} synthetic · ${failed.length} mismatches`,
    durationMs: Date.now() - startedAt,
    breakdown: {
      learnedMutated: mutatedInputs.length,
      typeDriven: typeGen.inputs.length,
      aiEdgeCases: aiCases.length,
    },
    firstMismatches: failed.slice(0, 5).map((r) => {
      const idx = Number(r.caseId.split("-").pop() ?? "-1");
      return {
        input: syntheticCases[idx]?.input,
        reason: r.reason,
        diffs: r.diffs,
      };
    }),
  };
}

export function formatSynthReport(out: SynthRunOutput): string {
  const lines = [
    `Parachute Synth [${out.flag}] (seed=${out.seed}): ${out.totalGenerated} synthetic inputs · ${out.mismatchesFound} mismatches (${out.durationMs} ms)`,
    `  Sources: types=${out.breakdown.typeDriven}, boundary-mutations=${out.breakdown.learnedMutated}, ai=${out.breakdown.aiEdgeCases}`,
    `  ${out.summaryText}`,
  ];
  for (const m of out.firstMismatches) {
    lines.push(
      `  MISMATCH input=${JSON.stringify(m.input)} reason=${m.reason || "mismatch"}`
    );
  }
  return lines.join("\n");
}
