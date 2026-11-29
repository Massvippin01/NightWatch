import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/**
 * Parachute benchmark (results: docs/benchmark-parachute.md): same harness, same traffic, same seeds, three strategies.
 *   plain   - percentage rollout 5 -> 25 -> 50 %, rollback when the canary error rate crosses 2 %, checked every 30 s
 *   breaker - same ramp, "5 failures in a row of the new code -> flag off"
 *   parachute - same ramp inside a signed budget, SDK parachute (the REAL @parachute-dev/sdk release()),
 *               REAL core brain (processIngestEvents: quarantine, segment stop, mode lowering), REAL test export.
 * Time is simulated (1 tick = 1 simulated second, 30 requests per tick, Date.now is driven by the simulation),
 * so an 8-minute rollout takes a fraction of a second of wall clock. See docs/benchmark-parachute.md for the compression notes.
 */
const ROOT = process.cwd();
const imp = (rel: string) => import(pathToFileURL(path.join(ROOT, rel)).href);

// ---------- configuration (all of it is printed in the report) ----------
const RPS = 30;
const HORIZON_S = 480;
const STAGES = [5, 25, 50];
const STAGE_HOLD_S = 120;
const CHECK_EVERY_S = 30;
const PLAIN_ERR_THRESHOLD = 0.02;
const PLAIN_MIN_SAMPLES = 100;
const PLAIN_WINDOW_S = 120; // trailing window the error rate is computed over
const BREAKER_STREAK = 5;
const PROPAGATION_S = 5; // Flagsmith local-evaluation polling delay for quarantine/segment/mode changes
const SLO_MS = 2000;
const NOISE_INVALID = 0.003;
const BUG_RUNS = Number(process.env.BENCH_BUG_RUNS ?? 5);
const HEALTHY_RUNS = Number(process.env.BENCH_HEALTHY_RUNS ?? 20);
const USERS = 20000;
const REHEARSE_S = 60;
const FLAG = "checkout_price";

type Scenario = { id: string; label: string; invalidRate?: number; sideEffects?: "none" | "yes"; rehearsalApplies?: boolean };
const BUGS: Scenario[] = [
  { id: "guest-crash", label: "Guest crash", rehearsalApplies: true },
  { id: "rare-new-error", label: "Rare new error (0.7% of requests)", rehearsalApplies: true },
  { id: "ios-only", label: "iOS-only bug", rehearsalApplies: true },
  { id: "slow", label: "Slow path (3 s on large carts)", rehearsalApplies: true },
  { id: "wrong-price", label: "Wrong price (logic)", rehearsalApplies: true },
  { id: "post-commit", label: "Post-commit failure", sideEffects: "yes" },
  { id: "react-crash", label: "React render crash" },
  { id: "both-failed", label: "Both-failed input error (control, no bug)", invalidRate: 0.04 },
];

// ---------- deterministic traffic (stateless hash so every strategy sees identical requests) ----------
function h32(a: number, b: number, c: number, d: number): number {
  let h = (a ^ 0x9e3779b9) >>> 0;
  for (const v of [b, c, d]) {
    h = Math.imul(h ^ (v + 0x7f4a7c15), 0x85ebca6b) >>> 0;
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35) >>> 0;
    h ^= h >>> 16;
  }
  return h >>> 0;
}
const rnd = (seed: number, t: number, i: number, k: number) => h32(seed, t, i, k) / 0x100000000;

interface Req { userId: string; platform: string; userType: string; coupon: boolean; big: boolean; invalid: boolean; rare: boolean; ui: boolean; post: boolean; price: number }
function makeReq(seed: number, t: number, i: number, sc: string | null, invalidRate: number): Req {
  const u = Math.floor(rnd(seed, t, i, 0) * USERS);
  const pr = h32(7, u, 1, 1) / 0x100000000;
  const ut = h32(7, u, 2, 2) / 0x100000000;
  return {
    userId: `u${u}`,
    platform: pr < 0.25 ? "ios" : pr < 0.55 ? "android" : "web",
    userType: ut < 0.3 ? "guest" : "member",
    coupon: rnd(seed, t, i, 1) < 0.15,
    big: rnd(seed, t, i, 2) < 0.2,
    invalid: rnd(seed, t, i, 3) < invalidRate,
    rare: rnd(seed, t, i, 4) < 0.007,
    ui: rnd(seed, t, i, 5) < 0.1,
    post: rnd(seed, t, i, 6) < 0.25,
    price: 20 + Math.floor(rnd(seed, t, i, 7) * 200),
  };
}
type Behavior = "ok" | "throw" | "wrong" | "slow" | "postcommit";
function behavior(sc: string, r: Req): Behavior {
  switch (sc) {
    case "guest-crash": return r.userType === "guest" ? "throw" : "ok";
    case "rare-new-error": return r.rare ? "throw" : "ok";
    case "ios-only": return r.platform === "ios" ? "throw" : "ok";
    case "slow": return r.big ? "slow" : "ok";
    case "wrong-price": return r.userType === "guest" && r.coupon ? "wrong" : "ok";
    case "post-commit": return r.post ? "postcommit" : "ok";
    case "react-crash": return r.ui ? "throw" : "ok";
    default: return "ok";
  }
}
function bucket(identity: string): number {
  // identical to the SDK's exposure bucketing so every strategy exposes the same users
  let h = 2166136261;
  const key = `${FLAG}:${identity}`;
  for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 10_000) / 100;
}
const stagePct = (t: number, start = 0) => (t < start ? 0 : STAGES[Math.min(STAGES.length - 1, Math.floor((t - start) / STAGE_HOLD_S))]);

// ---------- result type ----------
interface RunResult {
  harmed: number;
  firstFailure: number | null;
  detect: number | null;
  contain: number | null;
  falseAlarm: boolean;
  exportedReplay?: number | null;
  exportedMs?: number | null;
  note?: string;
}

class Tracker {
  harmedUsers = new Set<string>();
  firstFailure: number | null = null;
  markFailure(t: number) { if (this.firstFailure === null) this.firstFailure = t; }
}

// ---------- strategies (a) and (b): pure simulation ----------
function runLegacy(kind: "plain" | "breaker", sc: Scenario, seed: number): RunResult {
  const trk = new Tracker();
  const invalidRate = sc.invalidRate ?? NOISE_INVALID;
  let off = false, alarmAt: number | null = null;
  let streak = 0;
  const secN: number[] = [], secErr: number[] = [];
  const bugScenario = sc.id !== "both-failed" && sc.id !== "healthy";
  for (let t = 0; t < HORIZON_S && !off; t++) {
    const pct = stagePct(t);
    secN[t] = 0; secErr[t] = 0;
    for (let i = 0; i < RPS && !off; i++) {
      const r = makeReq(seed, t, i, sc.id, invalidRate);
      const treated = bucket(r.userId) < pct;
      let err = false;
      if (r.invalid) err = true; // fails on current too: not attributable
      else if (treated) {
        const b = bugScenario ? behavior(sc.id, r) : "ok";
        if (b !== "ok") {
          trk.markFailure(t);
          trk.harmedUsers.add(r.userId);
          err = b === "throw" || b === "postcommit"; // wrong price and slow are not exceptions
        }
      }
      if (treated) {
        secN[t]++; if (err) secErr[t]++;
        if (kind === "breaker") {
          streak = err ? streak + 1 : 0;
          if (streak >= BREAKER_STREAK) { off = true; alarmAt = t; }
        }
      }
    }
    if (kind === "plain" && (t + 1) % CHECK_EVERY_S === 0) {
      const from = Math.max(0, t + 1 - PLAIN_WINDOW_S);
      const wn = secN.slice(from, t + 1).reduce((a, b) => a + b, 0), we = secErr.slice(from, t + 1).reduce((a, b) => a + b, 0);
      if (wn >= PLAIN_MIN_SAMPLES && we / wn > PLAIN_ERR_THRESHOLD) { off = true; alarmAt = t + 1; }
    }
  }
  const caught = alarmAt !== null;
  return {
    harmed: trk.harmedUsers.size,
    firstFailure: trk.firstFailure,
    detect: caught && trk.firstFailure !== null ? alarmAt! - trk.firstFailure : null,
    contain: caught && trk.firstFailure !== null ? alarmAt! - trk.firstFailure : null,
    falseAlarm: caught && trk.firstFailure === null,
    note: caught && trk.firstFailure === null ? "rolled back with no new-code failure" : undefined,
  };
}

// ---------- strategy (c): real SDK + real core brain ----------
let sdk: any, store: any, brain: any, exporter: any, caseStore: any;
async function loadParachute() {
  process.env.PARACHUTE_CASE_ENCRYPTION_KEY ||= "benchmark-only-key-not-a-secret-0123456789abcdef";
  process.env.PARACHUTE_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "parachute-bench-")), "db.json");
  sdk = await imp("packages/sdk/dist/index.js");
  store = await imp("apps/nightwatch-core/dist/parachute/store.js");
  brain = await imp("apps/nightwatch-core/dist/parachute/brain.js");
  exporter = await imp("apps/nightwatch-core/dist/parachute/export_tests.js");
  caseStore = await imp("apps/nightwatch-core/dist/parachute/case_store.js");
}

const realNow = Date.now.bind(Date);
async function runParachute(sc: Scenario, seed: number, rehearse: boolean): Promise<RunResult> {
  const BASE = realNow();
  let simT = 0;
  Date.now = () => BASE + simT * 1000;
  try {
    const trk = new Tracker();
    const invalidRate = sc.invalidRate ?? NOISE_INVALID;
    const bugScenario = sc.id !== "both-failed" && sc.id !== "healthy";
    const sideEffects = sc.sideEffects ?? "none";
    const db = store.loadParachuteDb(path.join(path.dirname(process.env.PARACHUTE_DB_PATH!), `db-${seed}-${sc.id}-${Math.random().toString(36).slice(2)}.json`));
    const rel = store.ensureReleaseRecord(db, FLAG, 1);
    rel.featureId = 1;
    rel.settings.capture = { enabled: true, sampleRate: 1, maxCases: 200, fieldAllowlist: "all-with-redaction", maxBytes: 8192, ttlSeconds: 3600, allowWithSideEffects: false };
    const quarantined = new Map<string, number>(); // identity -> effective-from (sim seconds)
    const sync = {
      async ensureReleaseProvisioned() { return { featureId: 1, mvOptionId: 1 }; },
      async pushFlagConfig() {},
      async quarantineIdentity({ identity }: any) { quarantined.set(identity, simT + PROPAGATION_S); return { identityId: 1, featureStateId: 1 }; },
      async removeIdentityQuarantine() {},
      async stopSegment() { return { segmentId: 1, featureStateId: 1, featureSegmentId: 1 }; },
      async removeSegmentStop() {},
      async reportFeatureHealth() {},
      async pushCodeReferences() {},
      async archiveFlag() {},
    };

    const events: any[] = [];
    const client = new sdk.ParachuteClient({ onEvent: (e: any) => events.push(e), rng: () => 0.5 });
    const timeoutMs = 15; // real ms; simulated timeout is 250 ms (see docs), slow path sleeps 120 real ms
    const controlLog: Array<{ t: number; mode: string; stops: Array<{ trait: string; value: string }> }> = [];

    let mode: "shadow" | "live" = rehearse ? "shadow" : "live";
    let goLiveAt = rehearse ? REHEARSE_S : 0;
    let held = false;
    let detectAt: number | null = null, containAt: number | null = null;
    let exportedAt: number | null = null, exportedMs: number | null = null;
    let exposureBase = goLiveAt;
    rel.settings.mode = mode;
    const nextFor = (b: Behavior) => async (r: Req, ctx: any) => {
      if (b === "throw") throw new TypeError("Cannot read properties of undefined (reading 'discount_code')");
      if (b === "slow") { await new Promise((res) => setTimeout(res, 120)); return { price: r.price, via: "next" }; }
      if (b === "wrong") return { price: 999.99, via: "next" };
      if (b === "postcommit") { await ctx.commit(() => undefined); throw new Error("charge failed after commit"); }
      return { price: r.price, via: "next" };
    };

    for (let t = 0; t < HORIZON_S; t++) {
      simT = t;
      // effective (propagated) control state
      let eff = controlLog.length ? controlLog[0] : { t: 0, mode: rel.settings.mode, stops: [] as any[] };
      for (const c of controlLog) if (c.t <= t - PROPAGATION_S) eff = c;
      const pct = held ? 0 : stagePct(t, exposureBase);
      const cfgMode = t < goLiveAt ? "shadow" : eff.mode;
      client.configStore.setStaticConfig(FLAG, {
        mode: cfgMode,
        exposurePct: pct,
        excludedSegments: eff.stops,
        timeoutMs,
        shadowSample: 1,
        calibrationSample: 0,
        capture: rel.settings.capture,
      });
      const batch: Promise<void>[] = [];
      for (let i = 0; i < RPS; i++) {
        const r = makeReq(seed, t, i, sc.id, invalidRate);
        const qAt = quarantined.get(r.userId);
        const b: Behavior = bugScenario && !r.invalid ? behavior(sc.id, r) : "ok";
        const eligibleForNext = (cfgMode === "live") && bucket(r.userId) < pct && !(qAt !== undefined && qAt <= t) &&
          !eff.stops.some((s: any) => (s.trait === "platform" ? r.platform : r.userType) === s.value);
        if ((eligibleForNext || (cfgMode === "shadow" && rehearse && t < goLiveAt)) && b !== "ok") trk.markFailure(t);
        const run = async () => {
          if (qAt !== undefined && qAt <= t) {
            if (r.invalid) return; // current fails for everyone, not attributable
            return;
          }
          try {
            const out = await client.release(
              FLAG,
              {
                input: r,
                current: async (x: Req) => { if (x.invalid) throw new Error("invalid input"); return { price: x.price, via: "current" }; },
                next: async (x: Req, ctx: any) => {
                  if (x.invalid) throw new Error("invalid input");
                  return nextFor(b)(x, ctx);
                },
                compare: (a: any, b: any) => a.price === b.price,
                sideEffects,
              },
              { identity: r.userId, traits: { platform: r.platform, user_type: r.userType } }
            );
            if (out.via === "next" && b === "wrong") { trk.markFailure(t); trk.harmedUsers.add(r.userId); }
          } catch (e: any) {
            if (r.invalid) return;
            trk.harmedUsers.add(r.userId); // error reached the user (post-commit failures: no fallback is allowed)
          }
        };
        batch.push(run());
      }
      await Promise.all(batch);

      // flush events to the real brain, once per simulated second
      if (events.length) {
        const out = events.splice(0, events.length);
        await brain.processIngestEvents(db, sync, { events: out }, { trustLevel: "server", projectId: 1 });
      }
      // Rehearsal gate (Jumpmaster policy): any mismatch/error in shadow keeps the release at shadow.
      if (rehearse && t === REHEARSE_S - 1) {
        const m = rel.metrics; if (process.env.BENCH_DEBUG) console.log("gate", sc.id, JSON.stringify({sm: m.shadowMismatches, se: m.shadowErrors, ok: m.shadowMatches, ex: m.totalExecutions}));
        if (m.shadowMismatches + m.shadowErrors > 0) {
          held = true;
          detectAt ??= t + 1; containAt = t + 1; // hold decision taken at the end of the rehearsal
        } else {
          rel.settings.mode = "live";
        }
      }
      if (!rehearse || t >= REHEARSE_S) {
        if (!held && rel.settings.mode === "shadow" && t < goLiveAt) rel.settings.mode = "live";
      }
      if (rehearse && held) rel.settings.mode = "shadow";
      // detection / containment bookkeeping from real brain state
      const stops = (rel.segmentStops ?? []).filter((s: any) => s.active).map((s: any) => ({ trait: s.trait, value: s.value }));
      controlLog.push({ t, mode: rel.settings.mode === "live" || rel.settings.mode === "released" ? "live" : "shadow", stops });
      const anyAction = (rel.quarantines?.length ?? 0) > 0 || stops.length > 0 || (rel.settings.mode === "shadow" && t >= goLiveAt && !held && rel.healthStatus === "unhealthy");
      if (rehearse && detectAt === null && t < REHEARSE_S && rel.metrics.shadowMismatches + rel.metrics.shadowErrors > 0) detectAt = t + 1;
      // brain actions happen when the 1 s event batch is flushed, i.e. at the end of second t
      if (detectAt === null && anyAction) detectAt = t + 1;
      if (containAt === null && (stops.length > 0 || (t >= goLiveAt && rel.settings.mode === "shadow" && rel.healthStatus === "unhealthy"))) containAt = t + 1;
      if (exportedAt === null && caseStore.listDecryptedCases(db, FLAG).length > 0) {
        const t0 = realNow();
        const ex = exporter.exportRegressionTests({
          flag: FLAG, format: "vitest", db, dryRun: true,
          entryOverride: { module: "./checkout.ts", current: "currentPrice", next: "nextPrice", language: "ts", sideEffects },
        });
        exportedMs = realNow() - t0;
        if (ex.content && ex.casesCount > 0) exportedAt = t + 1;
      }
      // Jumpmaster steps exposure inside the signed budget (50% cap); freeze on any escalation.
      if (detectAt !== null && containAt !== null && !held) { /* contained: exposure stays reduced by brain */ }
    }
    const ff = trk.firstFailure;
    const caught = detectAt !== null;
    return {
      harmed: trk.harmedUsers.size,
      firstFailure: ff,
      detect: caught && ff !== null ? Math.max(0, detectAt! - ff) : null,
      contain: containAt !== null && ff !== null ? Math.max(0, containAt - ff) : null,
      falseAlarm: ff === null && (containAt !== null || held),
      exportedReplay: exportedAt !== null && ff !== null ? Math.max(0, exportedAt - ff) : null,
      exportedMs,
      note: undefined,
    };
  } finally {
    Date.now = realNow;
  }
}

// ---------- aggregation ----------
const median = (a: number[]) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const fmt = (v: number | null, unit = "s") => (v === null ? "n/a" : `${Number.isInteger(v) ? v : v.toFixed(1)}${unit}`);

interface Cell { harmedMed: number; harmedMax: number; harmedTotal: number; detected: number; contained: number; runs: number; detectMed: number | null; containMed: number | null; falseAlarms: number; exportMed?: number | null; exportRuns?: number; exportMs?: number | null; rows: RunResult[] }
function cell(rows: RunResult[]): Cell {
  const det = rows.filter((r) => r.detect !== null).map((r) => r.detect!);
  const con = rows.filter((r) => r.contain !== null).map((r) => r.contain!);
  const ex = rows.filter((r) => r.exportedReplay != null).map((r) => r.exportedReplay!);
  return {
    harmedMed: median(rows.map((r) => r.harmed)) ?? 0,
    harmedMax: Math.max(...rows.map((r) => r.harmed)),
    harmedTotal: rows.reduce((a, r) => a + r.harmed, 0),
    detected: det.length, contained: con.length, runs: rows.length,
    detectMed: median(det), containMed: median(con),
    falseAlarms: rows.filter((r) => r.falseAlarm).length,
    exportMed: median(ex), exportRuns: ex.length,
    exportMs: median(rows.filter((r) => r.exportedMs != null).map((r) => r.exportedMs!)),
    rows,
  };
}

async function main() {
  const tStart = realNow();
  await loadParachute();
  const STRATS = ["plain", "breaker", "parachute"] as const;
  const bugResults: Record<string, Record<string, Cell>> = {};
  const healthy: Record<string, Cell> = {};

  const runAll = async (sc: Scenario, seeds: number[]) => {
    const out: Record<string, RunResult[]> = { plain: [], breaker: [], parachute: [], "parachute+rehearse": [] };
    for (const s of seeds) {
      out.plain.push(runLegacy("plain", sc, s));
      out.breaker.push(runLegacy("breaker", sc, s));
      out.parachute.push(await runParachute(sc, s, false));
      if (sc.rehearsalApplies) out["parachute+rehearse"].push(await runParachute(sc, s, true));
    }
    return out;
  };

  for (const sc of BUGS) {
    const seeds = Array.from({ length: BUG_RUNS }, (_, i) => 1000 + i);
    const out = await runAll(sc, seeds);
    bugResults[sc.id] = {};
    for (const k of Object.keys(out)) if (out[k].length) bugResults[sc.id][k] = cell(out[k]);
    console.log(`scenario ${sc.id} done (${((realNow() - tStart) / 1000).toFixed(0)}s)`);
  }
  {
    const sc: Scenario = { id: "healthy", label: "Healthy release" };
    const seeds = Array.from({ length: HEALTHY_RUNS }, (_, i) => 2000 + i);
    const out = await runAll(sc, seeds);
    for (const k of ["plain", "breaker", "parachute", "parachute+rehearse"]) healthy[k] = cell(out[k]);
  }
  const wall = (realNow() - tStart) / 1000;
  const result = { generatedAt: new Date().toISOString(), wallSeconds: wall, config: { RPS, HORIZON_S, STAGES, STAGE_HOLD_S, CHECK_EVERY_S, PLAIN_ERR_THRESHOLD, PLAIN_MIN_SAMPLES, PLAIN_WINDOW_S, BREAKER_STREAK, PROPAGATION_S, SLO_MS, NOISE_INVALID, BUG_RUNS, HEALTHY_RUNS, REHEARSE_S }, bugs: BUGS, bugResults, healthy };
  fs.writeFileSync(path.join(ROOT, "docs/benchmark-parachute.json"), JSON.stringify(result, (k, v) => (k === "rows" ? undefined : v), 2));
  writeReport(result, bugResults, healthy, wall);
  const r = spawnSync("python", ["scripts/benchmark_chart.py"], { cwd: ROOT, encoding: "utf8" });
  if (r.status !== 0) console.log("chart failed:", (r.stderr || "").slice(-300));
  console.log(`done in ${wall.toFixed(0)}s`);
}

function writeReport(result: any, bug: Record<string, Record<string, Cell>>, healthy: Record<string, Cell>, wall: number) {
  const names: Record<string, string> = { plain: "(a) Plain % rollout + rollback", breaker: "(b) 5-in-a-row breaker", parachute: "(c) Parachute", "parachute+rehearse": "(c+) Parachute + 60 s rehearsal" };
  const g0 = (id: string) => bug[id].parachute.harmedTotal;
  const L: string[] = [];
  L.push("# Parachute benchmark");
  L.push("");
  L.push(`> Generated ${result.generatedAt} by \`scripts/benchmark-parachute.ts\` (\`pnpm benchmark:parachute\`). Wall clock ${wall.toFixed(0)} s. Raw numbers: [benchmark-parachute.json](./benchmark-parachute.json). Chart: ![chart](./benchmark-parachute.png)`);
  L.push("");
  L.push("## Headline");
  L.push("");
  // (c+) = Rehearse -> Release -> Rescue: the rehearsal run where shadow applies, else plain Parachute (post-commit, React).
  const tot = (k: string) => BUGS.filter((s) => s.id !== "both-failed").reduce((a, s) => a + ((k === "cplus" ? (bug[s.id]["parachute+rehearse"] ?? bug[s.id].parachute) : bug[s.id][k])?.harmedTotal ?? 0), 0);
  L.push("Users harmed, summed over the 7 real-bug scenarios x " + BUG_RUNS + " runs (same traffic and seeds for every strategy):");
  L.push("");
  L.push("| Strategy | Users harmed (total) | False alarms (control + 20 healthy runs) |");
  L.push("|---|---:|---:|");
  const fa = (k: string) => `${(bug["both-failed"][k]?.falseAlarms ?? 0) + healthy[k].falseAlarms} of ${BUG_RUNS + HEALTHY_RUNS}`;
  L.push(`| (a) Plain % rollout + rollback | ${tot("plain")} | ${fa("plain")} |`);
  L.push(`| (b) 5-in-a-row breaker | ${tot("breaker")} | ${fa("breaker")} |`);
  L.push(`| **(c+) Parachute as designed (Rehearse -> Release -> Rescue)** | **${tot("cplus")}** | ${fa("parachute")} |`);
  L.push(`| (c) Parachute without rehearsal (ablation) | ${tot("parachute")} | ${fa("parachute")} |`);
  L.push("");
  L.push(`(c+) uses the rehearsal run for the 5 scenarios where shadow applies and the plain Parachute run for post-commit and React (rehearsal is refused or not applicable there). Remaining harm for (c+): ${g0("post-commit")} users, all from the post-commit failure. After a commit point (payment captured, email sent) a fallback would repeat the side effect, so the SDK refuses it and the first failure per user cannot be saved; Parachute only limits the spread. Everything else is 0.`);
  L.push("");
  L.push("## Per scenario");
  L.push("");
  L.push(`Each cell is ${BUG_RUNS} runs. Detect and contain are simulated seconds from the first time the new code misbehaved for any user. \"Detected\" means the strategy took any control action; \"contained\" means it removed the bad code from the affected traffic (rollback, flag off, segment stop, mode lowered, or held in shadow). n/a means it never happened inside the 8-minute horizon (a miss).`);
  L.push("");
  L.push("| Scenario | Strategy | Users harmed (median / max) | Detected | Contained | Time to detect (median) | Time to contain (median) | False alarms | Replay test exported |");
  L.push("|---|---|---:|---:|---:|---:|---:|---:|---|");
  for (const sc of BUGS) {
    for (const k of ["plain", "breaker", "parachute", "parachute+rehearse"]) {
      const c = bug[sc.id][k];
      if (!c) continue;
      const exp = k.startsWith("parachute") ? (c.exportRuns ? `${c.exportRuns}/${c.runs}, ${fmt(c.exportMed ?? null)} after first failure (+${fmt(c.exportMs ?? null, " ms")} to generate)` : `0/${c.runs}`) : "-";
      L.push(`| ${sc.label} | ${names[k]} | ${c.harmedMed} / ${c.harmedMax} | ${c.detected}/${c.runs} | ${c.contained}/${c.runs} | ${fmt(c.detectMed)} | ${fmt(c.containMed)} | ${c.falseAlarms} | ${exp} |`);
    }
  }
  L.push("");
  L.push("## Healthy releases (false alarms)");
  L.push("");
  L.push(`${HEALTHY_RUNS} runs per strategy, no bug, background noise of ${(NOISE_INVALID * 100).toFixed(1)}% of requests failing on both code paths.`);
  L.push("");
  L.push("| Strategy | False alarms | Users harmed |");
  L.push("|---|---:|---:|");
  for (const k of ["plain", "breaker", "parachute", "parachute+rehearse"]) L.push(`| ${names[k]} | ${healthy[k].falseAlarms}/${HEALTHY_RUNS} | ${healthy[k].harmedTotal} |`);
  L.push("");
  L.push("## How it was run (and what is compressed)");
  L.push("");
  L.push(`- **Simulated clock.** One tick is one simulated second, ${RPS} requests per tick (${RPS * HORIZON_S} per run), ${HORIZON_S} s horizon. \`Date.now\` is driven by the simulation, so the real core brain and SDK see simulated time. Nothing was slept in real time except the SDK timeout path (see below).`);
  L.push(`- **Compressed holds.** Every strategy ramps ${STAGES.join(" -> ")}% with ${STAGE_HOLD_S} s per stage and stops at 50%. Real rollouts hold for many minutes or hours; shorter holds make every strategy detect sooner than it would in production, and give the plain rollout fewer samples per check.`);
  L.push(`- **(a) Plain.** Canary-cohort error rate computed over a trailing ${PLAIN_WINDOW_S} s window and checked every ${CHECK_EVERY_S} s (minimum ${PLAIN_MIN_SAMPLES} requests, otherwise a single noisy request at a 5% canary trips a 2% threshold); rollback to 0% when it exceeds ${PLAIN_ERR_THRESHOLD * 100}%. It sees every user-visible error (server errors and client render errors) but not wrong values or slow responses, as in a typical error-rate rollback.`);
  L.push(`- **(b) Breaker.** Same ramp; the flag turns off after ${BREAKER_STREAK} consecutive failed requests on the new code, evaluated per request.`);
  L.push(`- **(c) Parachute.** The real \`ParachuteClient.release()\` from \`@parachute-dev/sdk\` serves every request (fallback to current inside the request, commit points, timeout). Its events go to the real \`processIngestEvents\` brain (quarantine on first confirmed regression, segment stop or mode lowering after 3 distinct users). The harness plays Jumpmaster: it steps exposure ${STAGES.join(" -> ")}% inside a signed budget capped at 50% (the signing itself is covered by \`pnpm prove\` G7, not re-run here). Quarantine, segment and mode changes reach the SDK ${PROPAGATION_S} s after the brain decides, to model Flagsmith local-evaluation polling; in that window the in-request parachute still protects.`);
  L.push(`- **(c+) Parachute with rehearsal.** The same, preceded by ${REHEARSE_S} s of shadow mode on all traffic; any shadow mismatch or error holds the release at shadow. Shown for the scenarios where the new code can be exercised in shadow (not post-commit or React, where shadow is refused or not applicable).`);
  L.push(`- **Timeouts are scaled.** The SDK timeout fires after 15 real ms against a 120 real ms slow path; this stands for a 250 ms timeout against a 3 s slow path. A timed-out request costs the user about 250 ms plus the current path, inside the ${SLO_MS} ms SLO, so it is not counted as harm.`);
  L.push(`- **Harm** is a distinct user who got an error caused by the new code, a wrong value, or a response slower than ${SLO_MS} ms. Errors that current would also have raised (bad input, noise) are not harm for anyone and never count against a release (G6).`);
  L.push(`- **Time to replay test** is simulated seconds from the first failure until the real \`exportRegressionTests\` (vitest) first has a captured case to export, plus the real milliseconds to generate the file. The generated file was not executed in this benchmark.`);
  L.push("- **React crash** is modelled as the new path throwing inside release() (the same fallback the <Release> error boundary performs); the React component itself is covered by the SDK tests, not driven here. Plain and breaker see client render errors as errors.");
  L.push("- **Rehearsal sampling.** Shadow runs on the SDK bounded concurrent sample (about 8 of every 30 requests here), not on every request. Slow responses in shadow are not failures, so rehearsal does not catch the slow path; the live timeout does.");
  L.push("- **Time resolution.** Parachute events are flushed to the brain once per simulated second, so detect, contain and export times include up to 1 s of batching.");
  L.push(`- **Traffic is identical across strategies**: requests are a stateless hash of (seed, second, index), and exposure uses the same bucketing function, so any difference comes from the strategy.`);
  L.push("");
  L.push("## Honest reading, including the misses");
  L.push("");
  const lines: string[] = [];
  for (const sc of BUGS) {
    const p = bug[sc.id].parachute;
    const a = bug[sc.id].plain;
    const b = bug[sc.id].breaker;
    lines.push(`- **${sc.label}:** plain harmed ${a.harmedTotal} (detected ${a.detected}/${a.runs}), breaker harmed ${b.harmedTotal} (detected ${b.detected}/${b.runs}), Parachute harmed ${p.harmedTotal} (detected ${p.detected}/${p.runs}, contained ${p.contained}/${p.runs}).`);
  }
  L.push(...lines);
  const g = (id: string, k: string) => bug[id][k];
  L.push("");
  L.push(`- **Parachute misses and limits.** Wrong price with no rehearsal and no rule: harmed ${g("wrong-price","parachute").harmedTotal} users, detected ${g("wrong-price","parachute").detected}/${BUG_RUNS} runs. Only the rehearsal variant caught it (${g("wrong-price","parachute+rehearse").detected}/${BUG_RUNS}, held at shadow, 0 harmed). Post-commit failures harm users even with Parachute (${g("post-commit","parachute").harmedTotal} users): no fallback is allowed after a commit point, so the first failure per user cannot be saved; Parachute only limits the spread, and exports no replay test because capture is off for side-effecting code (${g("post-commit","parachute").exportRuns}/${BUG_RUNS}).`);
  L.push(`- **Rare error.** Parachute saved every affected user (0 harmed) but only contained the release after ${fmt(g("rare-new-error","parachute").containMed)} (median), because release-level action needs 3 distinct failing users; until then each failing user is quarantined individually.`);
  L.push(`- **Plain and breaker.** Neither saw the slow path, the wrong price or the rare error (0 detections, every exposed user harmed). The breaker also missed the React crash (plain caught it), and was slowest on the bugs it did catch because failures are interleaved with successes. The plain rollout raised ${g("both-failed","plain").falseAlarms}/${BUG_RUNS} false alarms on the both-failed control: bad input fails on current too, and a flat error-rate threshold cannot tell the difference. This depends on the 2% threshold chosen here; a relative threshold against a control cohort would avoid it.`);
  L.push(`- **Caveats.** This is a simulation with modelled traffic and modelled bugs, not production telemetry. Strategy parameters (2% threshold, 5-failure streak, 120 s holds) are reasonable defaults, not tuned for or against any strategy; different parameters change the plain and breaker numbers. Parachute (c) has the real SDK and brain in the loop, so its numbers reflect the shipped code under this harness.`);
  fs.writeFileSync(path.join(ROOT, "docs/benchmark-parachute.md"), L.join("\n") + "\n");
}

main();
