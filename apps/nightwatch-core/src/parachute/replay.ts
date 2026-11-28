import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { getLatestProofForFlag, listDecryptedCases, recordProofRun } from "./case_store.js";
import { getFunctionMapPath, loadFunctionMap } from "./function_map.js";
import { ensureReleaseRecord } from "./store.js";
import type {
  FunctionMapEntry,
  ParachuteCase,
  ParachuteDbState,
  ParachuteSettings,
  ProofCaseResult,
  ProofRunRecord,
} from "./types.js";

export interface ReplayOptions {
  flag: string;
  cwd?: string;
  functionMapPath?: string;
  ref?: string;
  mockModule?: string;
  timeoutMs?: number;
  memoryMb?: number;
  commitSha?: string;
  branch?: string;
  cases?: ParachuteCase[];
  db?: ParachuteDbState;
  entryOverride?: FunctionMapEntry;
  settingsOverride?: ParachuteSettings;
  persistProof?: boolean;
}

export interface ReplayRunOutput {
  flag: string;
  total: number;
  passedCount: number;
  failedCount: number;
  passed: boolean;
  summaryText: string;
  durationMs: number;
  results: ProofCaseResult[];
  proofRecord?: ProofRunRecord;
}

/**
 * Resolve field value at dot-path (e.g. "cart.total" or "$.total").
 */
function getByPath(obj: unknown, rawPath: string): unknown {
  const clean = rawPath.replace(/^\$\.?/, "");
  if (!clean) return obj;
  let cur: any = obj;
  for (const part of clean.split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = cur[part];
  }
  return cur;
}

function matchCompareIgnore(actualPath: string, patterns: string[]): boolean {
  for (const p of patterns) {
    const cleanPattern = p.replace(/^\$\.?/, "");
    if (cleanPattern === actualPath) return true;
    if (cleanPattern.endsWith(".*") && actualPath.startsWith(cleanPattern.slice(0, -1))) return true;
    const escaped = cleanPattern
      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\\\*/g, "[^.]+");
    if (new RegExp(`^${escaped}$`).test(actualPath)) return true;
  }
  return false;
}

/**
 * Compare two values honoring flag compare rules (ignorePaths, numericTolerance, unorderedArrays).
 */
export function compareReplayOutputs(
  currentVal: unknown,
  nextVal: unknown,
  compare: ParachuteSettings["compare"] = {},
  prefix = ""
): Array<{ path: string; current: unknown; next: unknown }> {
  const diffs: Array<{ path: string; current: unknown; next: unknown }> = [];
  const ignorePatterns = compare.ignorePaths ?? [];

  const walk = (a: unknown, b: unknown, curPath: string): void => {
    const cleanPath = curPath.replace(/^\./, "");
    if (cleanPath && matchCompareIgnore(cleanPath, ignorePatterns)) return;

    if (Object.is(a, b)) return;

    if (typeof a === "number" && typeof b === "number") {
      if (Number.isNaN(a) && Number.isNaN(b)) return;
      const tol = compare.numericTolerance ?? 0;
      if (Math.abs(a - b) <= tol) return;
      diffs.push({ path: cleanPath || "$", current: a, next: b });
      return;
    }

    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) {
        diffs.push({ path: cleanPath || "$", current: a, next: b });
        return;
      }
      const unordered =
        compare.unorderedArrays === true ||
        (Array.isArray(compare.unorderedArrays) &&
          matchCompareIgnore(cleanPath || "$", compare.unorderedArrays));
      if (unordered) {
        const sortNorm = (arr: unknown[]) =>
          arr.map((x) => JSON.stringify(x)).sort();
        const sa = sortNorm(a);
        const sb = sortNorm(b);
        for (let i = 0; i < sa.length; i++) {
          if (sa[i] !== sb[i]) {
            diffs.push({ path: `${cleanPath || "$"}[${i}]`, current: a, next: b });
            return;
          }
        }
        return;
      }
      for (let i = 0; i < a.length; i++) {
        walk(a[i], b[i], `${cleanPath}[${i}]`);
      }
      return;
    }

    if (
      a &&
      b &&
      typeof a === "object" &&
      typeof b === "object" &&
      !Array.isArray(a) &&
      !Array.isArray(b)
    ) {
      const aObj = a as Record<string, unknown>;
      const bObj = b as Record<string, unknown>;
      const keys = new Set([...Object.keys(aObj), ...Object.keys(bObj)]);
      for (const k of keys) {
        const sub = cleanPath ? `${cleanPath}.${k}` : k;
        if (matchCompareIgnore(sub, ignorePatterns)) continue;
        walk(aObj[k], bObj[k], sub);
      }
      return;
    }

    diffs.push({ path: cleanPath || "$", current: a, next: b });
  };

  walk(currentVal, nextVal, prefix);
  return diffs;
}

export function validateReplayInvariants(
  value: unknown,
  validators: ParachuteSettings["validators"] = {}
): string | null {
  for (const field of validators.requiredFields ?? []) {
    const v = getByPath(value, field);
    if (v === undefined || v === null) {
      return `Missing required field '${field}'`;
    }
  }
  for (const field of validators.nonNegativeFields ?? []) {
    const v = getByPath(value, field);
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) {
      return `Field '${field}' must be >= 0 (got ${JSON.stringify(v)})`;
    }
  }
  for (const [field, maxVal] of Object.entries(validators.maxFields ?? {})) {
    const v = getByPath(value, field);
    if (typeof v !== "number" || !Number.isFinite(v) || v > maxVal) {
      return `Field '${field}' exceeded max ${maxVal} (got ${JSON.stringify(v)})`;
    }
  }
  return null;
}

/**
 * Checkout optional `--ref <git ref>` into an isolated temp directory when evaluating historical code.
 */
function prepareRefCheckout(cwd: string, ref?: string): { rootDir: string; cleanup: () => void } {
  if (!ref) {
    return { rootDir: cwd, cleanup: () => {} };
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "parachute-ref-"));
  const archive = spawnSync("git", ["archive", ref], {
    cwd,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (archive.status === 0 && archive.stdout) {
    const untar = spawnSync("tar", ["-x", "-C", tmpDir], {
      input: archive.stdout,
    });
    if (untar.status === 0) {
      return {
        rootDir: tmpDir,
        cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
      };
    }
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
  throw new Error(`Unable to extract git ref '${ref}' from repository at ${cwd}`);
}

/**
 * Compile TypeScript modules into isolated CJS bundle directory so worker subprocesses require zero loaders.
 */
function compileModuleForSubprocess(
  moduleAbsPath: string,
  mockAbsPath?: string
): { workDir: string; compiledModulePath: string; compiledMockPath?: string; cleanup: () => void } {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "parachute-replay-"));
  const transpileFile = (srcPath: string, outName: string): string => {
    const ext = path.extname(srcPath).toLowerCase();
    const code = fs.readFileSync(srcPath, "utf8");
    const js =
      ext === ".ts" || ext === ".tsx" || ext === ".mts"
        ? ts.transpileModule(code, {
            fileName: srcPath,
            compilerOptions: {
              target: ts.ScriptTarget.ES2022,
              module: ts.ModuleKind.CommonJS,
              esModuleInterop: true,
              allowJs: true,
              jsx: ts.JsxEmit.ReactJSX,
            },
          }).outputText
        : code;
    const outPath = path.join(workDir, outName);
    fs.writeFileSync(outPath, js, "utf8");
    return outPath;
  };

  // Write local package.json with commonjs so Node treats .cjs/.js consistently even if repo is type:module
  fs.writeFileSync(path.join(workDir, "package.json"), JSON.stringify({ type: "commonjs" }), "utf8");
  const compiledModulePath = transpileFile(moduleAbsPath, "target_module.cjs");
  const compiledMockPath = mockAbsPath ? transpileFile(mockAbsPath, "mock_module.cjs") : undefined;

  return {
    workDir,
    compiledModulePath,
    compiledMockPath,
    cleanup: () => {
      try {
        fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
      } catch {
        // best-effort temp cleanup on Windows
      }
    },
  };
}

interface SubprocessExecOutcome {
  ok: boolean;
  currentResult?: unknown;
  nextResult?: unknown;
  error?: string;
  durationMs: number;
}

interface IsolatedWorkerSession {
  runCase(input: unknown): Promise<SubprocessExecOutcome>;
  close(): Promise<void>;
}

function createPersistentSubprocessSession(params: {
  language: "ts" | "js" | "python";
  modulePath: string;
  mockPath?: string;
  currentSymbol: string;
  nextSymbol: string;
  timeoutMs: number;
  memoryMb: number;
  workDir: string;
  cwd: string;
}): IsolatedWorkerSession {
  const runnerFile =
    params.language === "python"
      ? path.join(params.workDir, "py_stream_worker.py")
      : path.join(params.workDir, "node_stream_worker.cjs");

  if (!fs.existsSync(runnerFile)) {
    if (params.language === "python") {
      const pyScript = `
import importlib.util, json, sys, tracemalloc
tracemalloc.start()
cfg = json.loads(sys.argv[1])
def load_mod(p, name):
    spec = importlib.util.spec_from_file_location(name, p)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m
mod = load_mod(cfg["modulePath"], "parachute_target_mod")
mock_mod = load_mod(cfg["mockPath"], "parachute_mock_mod") if cfg.get("mockPath") else None
cur_fn = getattr(mod, cfg["currentSymbol"])
nxt_fn = getattr(mod, cfg["nextSymbol"])
mem_limit = cfg["memoryMb"] * 1024 * 1024
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    req = json.loads(line)
    try:
        if mock_mod and hasattr(mock_mod, "setup"):
            mock_mod.setup(req.get("input"))
        cur_res = cur_fn(req.get("input"))
        nxt_res = nxt_fn(req.get("input"))
        cur_mem, _ = tracemalloc.get_traced_memory()
        if cur_mem > mem_limit:
            print(json.dumps({"ok": False, "error": f"Memory limit exceeded ({cur_mem} bytes)"}), flush=True)
        else:
            print(json.dumps({"ok": True, "currentResult": cur_res, "nextResult": nxt_res}), flush=True)
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}), flush=True)
`;
      fs.writeFileSync(runnerFile, pyScript, "utf8");
    } else {
      const nodeScript = `
const readline = require("node:readline");
const cfg = JSON.parse(process.argv[2]);
const mod = require(cfg.modulePath);
const mockMod = cfg.mockPath ? require(cfg.mockPath) : null;
const curFn = mod[cfg.currentSymbol];
const nxtFn = mod[cfg.nextSymbol];
async function invoke(fn, inp) {
  if (typeof fn !== "function") throw new Error("Exported symbol is not a function");
  if (mockMod && typeof mockMod.setup === "function") await mockMod.setup(inp);
  return await fn(inp);
}
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  try {
    const req = JSON.parse(line);
    const currentResult = await invoke(curFn, req.input);
    const nextResult = await invoke(nxtFn, req.input);
    process.stdout.write(JSON.stringify({ ok: true, currentResult, nextResult }) + "\\n");
  } catch (err) {
    process.stdout.write(JSON.stringify({ ok: false, error: err && err.message ? String(err.message) : String(err) }) + "\\n");
  }
});
`;
      fs.writeFileSync(runnerFile, nodeScript, "utf8");
    }
  }

  let child: ReturnType<typeof spawn> | null = null;
  let lineBuffer = "";
  let stderrBuffer = "";
  let activeResolve: ((out: SubprocessExecOutcome) => void) | null = null;
  let activeTimer: ReturnType<typeof setTimeout> | null = null;
  let activeStartedAt = 0;

  const cfgArg = JSON.stringify({
    modulePath: params.modulePath,
    mockPath: params.mockPath,
    currentSymbol: params.currentSymbol,
    nextSymbol: params.nextSymbol,
    memoryMb: params.memoryMb,
  });

  const killChild = () => {
    if (child) {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      child = null;
    }
  };

  const ensureChild = () => {
    if (child) return;
    lineBuffer = "";
    stderrBuffer = "";
    const cmd = params.language === "python" ? (process.env.PYTHON || "python") : process.execPath;
    const args =
      params.language === "python"
        ? [runnerFile, cfgArg]
        : [`--max-old-space-size=${params.memoryMb}`, runnerFile, cfgArg];

    child = spawn(cmd, args, {
      cwd: params.cwd,
      stdio: ["pipe", "pipe", "pipe"],
    });

    child.stdout?.on("data", (d) => {
      lineBuffer += d.toString("utf8");
      const nl = lineBuffer.indexOf("\n");
      if (nl !== -1 && activeResolve) {
        const line = lineBuffer.slice(0, nl).trim();
        lineBuffer = lineBuffer.slice(nl + 1);
        const resolve = activeResolve;
        activeResolve = null;
        if (activeTimer) clearTimeout(activeTimer);
        activeTimer = null;
        const durationMs = Date.now() - activeStartedAt;
        try {
          const parsed = JSON.parse(line) as {
            ok: boolean;
            currentResult?: unknown;
            nextResult?: unknown;
            error?: string;
          };
          resolve({
            ok: parsed.ok,
            currentResult: parsed.currentResult,
            nextResult: parsed.nextResult,
            error: parsed.error,
            durationMs,
          });
        } catch {
          resolve({ ok: false, error: `Invalid worker output: ${line.slice(0, 200)}`, durationMs });
        }
      }
    });

    child.stderr?.on("data", (d) => {
      stderrBuffer = (stderrBuffer + d.toString("utf8")).slice(-1000);
    });

    child.on("close", (code, signal) => {
      child = null;
      if (activeResolve) {
        const resolve = activeResolve;
        activeResolve = null;
        if (activeTimer) clearTimeout(activeTimer);
        activeTimer = null;
        resolve({
          ok: false,
          error: `Isolated child process exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "none"})${stderrBuffer ? `: ${stderrBuffer.trim().slice(0, 250)}` : ""}`,
          durationMs: Date.now() - activeStartedAt,
        });
      }
    });
  };

  return {
    runCase(input: unknown): Promise<SubprocessExecOutcome> {
      return new Promise<SubprocessExecOutcome>((resolve) => {
        ensureChild();
        activeStartedAt = Date.now();
        activeResolve = resolve;
        activeTimer = setTimeout(() => {
          if (!activeResolve) return;
          const res = activeResolve;
          activeResolve = null;
          activeTimer = null;
          killChild();
          res({
            ok: false,
            error: `Case timed out after ${params.timeoutMs} ms`,
            durationMs: Date.now() - activeStartedAt,
          });
        }, params.timeoutMs);

        try {
          child!.stdin!.write(JSON.stringify({ input }) + "\n");
        } catch (err: any) {
          if (activeTimer) clearTimeout(activeTimer);
          activeTimer = null;
          activeResolve = null;
          killChild();
          resolve({
            ok: false,
            error: err?.message || "Worker stdin write failed",
            durationMs: Date.now() - activeStartedAt,
          });
        }
      });
    },
    async close() {
      if (activeTimer) clearTimeout(activeTimer);
      if (!child) return;
      const closingChild = child;
      await new Promise<void>((resolve) => {
        const done = () => resolve();
        closingChild.once("close", done);
        killChild();
        setTimeout(done, 150);
      });
    },
  };
}

export async function runReplay(options: ReplayOptions): Promise<ReplayRunOutput> {
  const startedAt = Date.now();
  const cwd = options.cwd ?? process.cwd();
  const mapPath = getFunctionMapPath(cwd, options.functionMapPath);
  const fnMap = loadFunctionMap(mapPath);
  const entry = options.entryOverride ?? fnMap[options.flag];
  if (!entry) {
    throw new Error(
      `Flag '${options.flag}' not found in function map (${mapPath}). Add an entry { module, current, next, language } or let Jumpmaster generate it.`
    );
  }

  const effectiveMock = options.mockModule ?? entry.mockModule;
  if (entry.sideEffects === "yes" && !effectiveMock) {
    throw new Error(
      `Replay refused for '${options.flag}': mapped function declares sideEffects="yes" without a mock module. Re-run with --mock <module> to replay safely.`
    );
  }

  const rel = options.db ? ensureReleaseRecord(options.db, options.flag) : null;
  const settings: ParachuteSettings | undefined =
    options.settingsOverride ?? rel?.settings;
  const shadowKind = settings?.shadowKind ?? "refactor";
  const compareRules = settings?.compare ?? {};
  const validators = settings?.validators ?? {};
  const timeoutMs = options.timeoutMs ?? settings?.timeoutMs ?? 2000;
  const memoryMb = options.memoryMb ?? 128;

  const cases: ParachuteCase[] =
    options.cases ??
    (options.db ? listDecryptedCases(options.db, options.flag) : []);

  const refCheckout = prepareRefCheckout(cwd, options.ref);
  let pyWorkDir: string | null = null;
  let compiledNode:
    | { workDir: string; compiledModulePath: string; compiledMockPath?: string; cleanup: () => void }
    | null = null;

  try {
    const moduleAbsPath = path.resolve(refCheckout.rootDir, entry.module);
    if (!fs.existsSync(moduleAbsPath)) {
      throw new Error(`Mapped module not found: ${moduleAbsPath}`);
    }
    const mockAbsPath = effectiveMock ? path.resolve(cwd, effectiveMock) : undefined;
    if (mockAbsPath && !fs.existsSync(mockAbsPath)) {
      throw new Error(`Mock module not found: ${mockAbsPath}`);
    }

    if (entry.language === "python") {
      pyWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), "parachute-py-replay-"));
    } else {
      compiledNode = compileModuleForSubprocess(moduleAbsPath, mockAbsPath);
    }

    const worker = createPersistentSubprocessSession({
      language: entry.language,
      modulePath: entry.language === "python" ? moduleAbsPath : compiledNode!.compiledModulePath,
      mockPath: entry.language === "python" ? mockAbsPath : compiledNode!.compiledMockPath,
      currentSymbol: entry.current,
      nextSymbol: entry.next,
      timeoutMs,
      memoryMb,
      workDir: entry.language === "python" ? pyWorkDir! : compiledNode!.workDir,
      cwd: path.dirname(moduleAbsPath),
    });

    const results: ProofCaseResult[] = [];
    try {
      for (const c of cases) {
        const execOut = await worker.runCase(c.input);

        if (!execOut.ok) {
          results.push({
            caseId: c.id,
            kind: c.kind,
            passed: false,
            reason: execOut.error || "Execution failed",
            durationMs: execOut.durationMs,
          });
          continue;
        }

        const invError = validateReplayInvariants(execOut.nextResult, validators);
        if (invError) {
          results.push({
            caseId: c.id,
            kind: c.kind,
            passed: false,
            reason: `Validator failed: ${invError}`,
            durationMs: execOut.durationMs,
          });
          continue;
        }

        if (shadowKind === "refactor") {
          const diffs = compareReplayOutputs(
            execOut.currentResult,
            execOut.nextResult,
            compareRules
          );
          if (diffs.length > 0) {
            results.push({
              caseId: c.id,
              kind: c.kind,
              passed: false,
              reason: `Output mismatch at ${diffs[0].path}`,
              diffs,
              durationMs: execOut.durationMs,
            });
            continue;
          }
        }

        results.push({
          caseId: c.id,
          kind: c.kind,
          passed: true,
          durationMs: execOut.durationMs,
        });
      }
    } finally {
      await worker.close();
    }

    const total = results.length;
    const passedCount = results.filter((r) => r.passed).length;
    const failedCount = total - passedCount;
    const passed = failedCount === 0;
    const durationMs = Date.now() - startedAt;

    const existingLatest = options.db ? getLatestProofForFlag(options.db, options.flag) : null;
    const synthTotal = existingLatest?.totalSynthetic ?? 0;
    const synthMismatches = existingLatest?.syntheticMismatches ?? 0;
    const summaryText = `Proof: ${passedCount}/${total} real cases${synthTotal > 0 ? ` · ${synthTotal} synthetic` : ""} · ${failedCount + synthMismatches} mismatches`;

    let proofRecord: ProofRunRecord | undefined;
    if (options.db && options.persistProof !== false) {
      proofRecord = recordProofRun(options.db, {
        id: crypto.randomUUID(),
        flag: options.flag,
        ...(options.commitSha ? { commitSha: options.commitSha } : {}),
        ...(options.branch ? { branch: options.branch } : {}),
        ...(options.ref ? { ref: options.ref } : {}),
        totalReal: total,
        realPassed: passedCount,
        totalSynthetic: synthTotal,
        syntheticMismatches: synthMismatches,
        passed: passed && synthMismatches === 0,
        summaryText,
        runnerDurationMs: durationMs,
        createdAt: new Date().toISOString(),
        caseResults: results.slice(0, 50),
      });
    }

    return {
      flag: options.flag,
      total,
      passedCount,
      failedCount,
      passed,
      summaryText,
      durationMs,
      results,
      ...(proofRecord ? { proofRecord } : {}),
    };
  } finally {
    compiledNode?.cleanup();
    if (pyWorkDir) {
      try {
        fs.rmSync(pyWorkDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
      } catch {
        // best-effort temp cleanup on Windows
      }
    }
    refCheckout.cleanup();
  }
}

export function formatReplayReport(out: ReplayRunOutput): string {
  const lines = [
    `Parachute Replay [${out.flag}]: ${out.passedCount}/${out.total} pass (${out.durationMs} ms)`,
  ];
  for (const r of out.results) {
    if (!r.passed) {
      lines.push(`  FAIL ${r.caseId} (${r.kind}): ${r.reason}`);
      if (r.diffs && r.diffs.length > 0) {
        for (const d of r.diffs.slice(0, 3)) {
          lines.push(
            `    diff ${d.path}: current=${JSON.stringify(d.current)} next=${JSON.stringify(d.next)}`
          );
        }
      }
    }
  }
  return lines.join("\n");
}
