import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Phase 12D Live Benchmark Harness (`pnpm benchmark`).
 *
 * Runs cleanly against live Docker stack (Flagsmith + Postgres + demo-shop + nightwatch-core)
 * with AI_ENABLED=false, ROLLOUT_MODE=autopilot, AUTOPILOT_SHIP=auto, and HUMAN_TEST_TOKEN
 * solely to approve rollout plans and close test issues.
 *
 * Matrix (70 total runs):
 * - 5 bug scenarios x 5 runs x 2 (Preflight ON & Preflight OFF) = 50 bug runs:
 *     guest-crash, rare-new-error, ios-only, slow, wrong-price
 * - Healthy (normal) x 20 runs (measuring false-alarm rate Y/20)
 */

type BugScenario = "guest-crash" | "rare-new-error" | "ios-only" | "slow" | "wrong-price";
type BenchmarkScenario = BugScenario | "healthy";

interface BenchmarkRunRecord {
  id: string;
  scenario: BenchmarkScenario;
  preflightEnabled: boolean;
  runIndex: number;
  seedBase: number;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  outcome: "blocked" | "killed" | "paused" | "partial_rollback_shipped" | "completed" | "error";
  caught: boolean;
  caughtBy: "preflight" | "live_brake" | "live_dropoff_pause" | "partial_rollback" | "none" | "error";
  partialRollback: boolean;
  falseAlarm: boolean;
  detector: string;
  timeToDetectMs: number | null;
  usersHarmed: number;
  usersProtected: number;
  sqlRealExposures: number;
  sqlRealHarmed: number;
  issueNumber?: number;
  issueUrl?: string;
  notes: string;
}

const BUG_SCENARIOS: BugScenario[] = [
  "guest-crash",
  "rare-new-error",
  "ios-only",
  "slow",
  "wrong-price",
];

const SCENARIO_LABELS: Record<BenchmarkScenario, string> = {
  "guest-crash": "Guest crash",
  "rare-new-error": "Rare new error",
  "ios-only": "iOS-only bug",
  slow: "Latency regression (slow)",
  "wrong-price": "Conversion drop (wrong-price)",
  healthy: "Healthy (normal)",
};

const HOLD_MINUTES = "0.35";
const BRAKE_INTERVAL_SECONDS = "5";
const ACCELERATOR_INTERVAL_SECONDS = "12";

const ROOT = process.cwd();
const ENV_PATH = path.resolve(ROOT, ".env");
const DATA_DIR = path.resolve(ROOT, ".nightwatch-data");
const STATE_PATH = path.join(DATA_DIR, "state.json");
const MEMORY_PATH = path.join(DATA_DIR, "release-memory.json");
const BENCH_YAML_PATH = path.join(DATA_DIR, "bench-nightwatch.yml");
const RESULTS_PATH = path.join(DATA_DIR, "benchmark-results.json");
const REPORT_PATH = path.resolve(ROOT, "docs", "benchmark.md");
const CHART_PATH = path.resolve(ROOT, "docs", "benchmark-chart.png");
const CHROMIUM_EXE =
  process.env.CHROMIUM_PATH ||
  "C:\\Users\\massv\\AppData\\Local\\ms-playwright\\chromium-1255\\chrome-win64\\chrome.exe";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function runCmd(cmd: string, quiet = false): string {
  if (!quiet) console.log(`[bench] $ ${cmd}`);
  return execSync(cmd, { stdio: quiet ? "pipe" : "inherit", encoding: "utf8" }) || "";
}

function readEnvMap(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return out;
}

function setEnvKeys(updates: Record<string, string>): void {
  const raw = fs.readFileSync(ENV_PATH, "utf8");
  const lines = raw.split(/\r?\n/);
  const seen = new Set<string>();
  const next = lines.map((line) => {
    const m = line.match(/^([A-Z0-9_]+)=/);
    if (!m) return line;
    const key = m[1];
    if (key in updates) {
      seen.add(key);
      return `${key}=${updates[key]}`;
    }
    return line;
  });
  for (const [k, v] of Object.entries(updates)) {
    if (!seen.has(k)) next.push(`${k}=${v}`);
  }
  fs.writeFileSync(ENV_PATH, next.join("\n"), "utf8");
}

function readState(): any | null {
  try {
    if (!fs.existsSync(STATE_PATH)) return null;
    return JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
  } catch {
    return null;
  }
}

async function waitForState(
  desc: string,
  pred: (s: any) => boolean,
  timeoutMs = 120_000
): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let lastStatus = "missing";
  while (Date.now() < deadline) {
    const st = readState();
    if (st) {
      lastStatus = `${st.status} (step=${st.currentStep ?? 0}, rollout=${st.rolloutPercentage ?? 0}%, pending=${st.pendingDecision ?? "none"})`;
      if (pred(st)) return st;
    }
    await sleep(600);
  }
  throw new Error(`Timeout waiting for ${desc} after ${timeoutMs}ms (last state: ${lastStatus})`);
}

class GitHubBenchClient {
  private readonly token: string;
  private readonly repo: string;

  constructor(token: string, repo: string) {
    this.token = token;
    this.repo = repo;
  }

  private async request<T>(method: string, apiPath: string, body?: unknown): Promise<T> {
    const url = `https://api.github.com/repos/${this.repo}${apiPath}`;
    let lastErr: unknown = null;
    for (let attempt = 1; attempt <= 6; attempt++) {
      let res: Response;
      try {
        res = await fetch(url, {
          method,
          headers: {
            Authorization: `Bearer ${this.token}`,
            Accept: "application/vnd.github+json",
            "User-Agent": "NightWatch-Benchmark",
            ...(body ? { "Content-Type": "application/json" } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
        });
      } catch (netErr) {
        lastErr = netErr;
        if (attempt < 6) {
          await sleep(2500 * attempt);
          continue;
        }
        throw netErr;
      }

      if (res.ok) {
        const text = await res.text();
        return (text ? JSON.parse(text) : {}) as T;
      }

      const text = await res.text().catch(() => "");
      const retryAfterHdr = Number(res.headers.get("retry-after") || "0");
      if ((res.status === 403 || res.status === 429) && attempt < 6) {
        const waitMs = Math.max(retryAfterHdr * 1000, 65_000);
        console.log(`[bench] GitHub rate-limit (${res.status}) on ${method} ${apiPath}; sleeping ${Math.round(waitMs / 1000)}s (attempt ${attempt}/6)`);
        await sleep(waitMs);
        continue;
      }
      if (res.status >= 500 && attempt < 6) {
        await sleep(3000 * attempt);
        continue;
      }
      throw new Error(`GitHub API ${method} ${apiPath} failed (${res.status}): ${text.slice(0, 200)}`);
    }
    throw new Error(`GitHub API exhausted retries on ${method} ${apiPath}: ${String(lastErr || "")}`);
  }

  async reactPlusOne(commentId: number): Promise<void> {
    await this.request("POST", `/issues/comments/${commentId}/reactions`, { content: "+1" });
  }

  async comment(issueNumber: number, body: string): Promise<void> {
    await this.request("POST", `/issues/${issueNumber}/comments`, { body });
  }

  async closeIssue(issueNumber: number): Promise<void> {
    try {
      await this.request("PATCH", `/issues/${issueNumber}`, { state: "closed" });
    } catch (err) {
      console.warn(`[bench] Warning closing issue #${issueNumber}: ${(err as Error).message}`);
    }
  }
}

async function waitFlagsmithHealthy(timeoutMs = 120_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch("http://localhost:8000/health");
      if (res.ok) return;
    } catch {
      // retry
    }
    await sleep(1500);
  }
  throw new Error("Flagsmith did not become healthy in time");
}

async function waitDemoShopHealthy(timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch("http://localhost:3000/checkout");
      if (res.ok) return;
    } catch {
      // retry
    }
    await sleep(1000);
  }
  throw new Error("demo-shop did not become healthy in time");
}

async function waitCoreApiHealthy(timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      execSync(
        `docker compose exec -T nightwatch-core node -e "fetch('http://127.0.0.1:4000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"`,
        { stdio: "pipe" }
      );
      return;
    } catch {
      await sleep(500);
    }
  }
  throw new Error("nightwatch-core API did not become healthy in time");
}

function querySqlInt(sql: string): number {
  const out = execSync(
    `docker compose exec -T postgres psql -U postgres -d flagsmith -tAc "${sql.replace(/"/g, '\\"')}"`,
    { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }
  ).trim();
  const parsed = parseInt(out || "0", 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

function computeUsersHarmedFromSql(): { exposed: number; harmed: number } {
  const exposed = querySqlInt(
    "SELECT COUNT(DISTINCT identifier)::int FROM experimentation_sdkexperimentationevent WHERE event = '$flag_exposure' AND feature_name = 'new_checkout' AND value = 'treatment' AND identifier NOT LIKE 'nw-synth-%';"
  );
  const harmed = querySqlInt(
    "SELECT COUNT(DISTINCT e.identifier)::int FROM experimentation_sdkexperimentationevent e WHERE e.event = 'error' AND e.identifier NOT LIKE 'nw-synth-%' AND EXISTS (SELECT 1 FROM experimentation_sdkexperimentationevent ex WHERE ex.identifier = e.identifier AND ex.event = '$flag_exposure' AND ex.feature_name = 'new_checkout' AND ex.value = 'treatment');"
  );
  return { exposed, harmed };
}

async function cleanFlagsmithBetweenRuns(envMap: Record<string, string>): Promise<void> {
  const masterKey = envMap.FLAGSMITH_MASTER_API_KEY;
  const projectId = envMap.FLAGSMITH_PROJECT_ID || "1";
  const featureId = envMap.FLAGSMITH_FEATURE_ID || "1";
  const clientKey = envMap.FLAGSMITH_CLIENT_KEY;
  const mvOptionId = envMap.FLAGSMITH_TREATMENT_MV_OPTION_ID;
  const headers = {
    Authorization: `Api-Key ${masterKey}`,
    "Content-Type": "application/json",
  };

  // 1. Delete or purge experiments so the next rollout starts completely fresh
  let apiDeletedAll = true;
  try {
    const expListRes = await fetch(
      `http://localhost:8000/api/v1/environments/${encodeURIComponent(clientKey)}/experiments/`,
      { headers }
    );
    if (expListRes.ok) {
      const expJson: any = await expListRes.json();
      const exps: any[] = Array.isArray(expJson) ? expJson : expJson.results || [];
      for (const exp of exps) {
        const delRes = await fetch(
          `http://localhost:8000/api/v1/environments/${encodeURIComponent(clientKey)}/experiments/${exp.id}/`,
          { method: "DELETE", headers }
        );
        if (!delRes.ok) {
          apiDeletedAll = false;
        }
      }
    }
  } catch {
    apiDeletedAll = false;
  }

  if (!apiDeletedAll) {
    // Fallback for Flagsmith versions that disallow DELETE on started/completed experiments
    execSync(
      `docker compose exec -T postgres psql -U postgres -d flagsmith -c "DELETE FROM experimentation_experimentmetric; DELETE FROM experimentation_experimentexposures; DELETE FROM experimentation_experimentresults; DELETE FROM experimentation_experiment_audience_segments; DELETE FROM experimentation_experiment;"`,
      { stdio: "pipe" }
    );
  }

  // 2. Delete synthetic identities created by preflight if any remained
  try {
    const idRes = await fetch(
      `http://localhost:8000/api/v1/environments/${encodeURIComponent(clientKey)}/identities/?q=nw-synth-`,
      { headers }
    );
    if (idRes.ok) {
      const idJson: any = await idRes.json();
      const ids: any[] = Array.isArray(idJson) ? idJson : idJson.results || [];
      for (const item of ids) {
        if (String(item.identifier || "").startsWith("nw-synth-")) {
          await fetch(
            `http://localhost:8000/api/v1/environments/${encodeURIComponent(clientKey)}/identities/${item.id}/`,
            { method: "DELETE", headers }
          );
        }
      }
    }
  } catch {
    // non-fatal
  }

  // 3. Remove ALL Nightwatch & Flagsmith internal experiment-*-rollout segment overrides and segments
  let baseFeatureStateId: number | null = null;
  let baseMvValues: any[] = [];
  try {
    const fsRes = await fetch(
      `http://localhost:8000/api/v1/environments/${encodeURIComponent(clientKey)}/featurestates/?feature=${featureId}`,
      { headers }
    );
    if (fsRes.ok) {
      const fsJson: any = await fsRes.json();
      const states: any[] = Array.isArray(fsJson) ? fsJson : fsJson.results || [];
      for (const st of states) {
        if (st.feature_segment && !st.identity) {
          await fetch(`http://localhost:8000/api/v1/features/featurestates/${st.id}/`, {
            method: "DELETE",
            headers,
          });
          await fetch(`http://localhost:8000/api/v1/features/feature-segments/${st.feature_segment}/`, {
            method: "DELETE",
            headers,
          });
        } else if (!st.feature_segment && !st.identity) {
          baseFeatureStateId = Number(st.id);
          baseMvValues = (st.multivariate_feature_state_values || []).map((mv: any) => ({
            id: mv.id,
            multivariate_feature_option: mv.multivariate_feature_option,
            percentage_allocation:
              String(mv.multivariate_feature_option) === String(mvOptionId) ? 0 : 0,
          }));
        }
      }
    }

    // Ensure zero orphaned SQL featuresegments / experiment-*-rollout segments remain from past experiments
    execSync(
      `docker compose exec -T postgres psql -U postgres -d flagsmith -c "DELETE FROM features_featurestatevalue WHERE feature_state_id IN (SELECT id FROM features_featurestate WHERE feature_segment_id IS NOT NULL OR identity_id IS NOT NULL); DELETE FROM multivariate_multivariatefeaturestatevalue WHERE feature_state_id IN (SELECT id FROM features_featurestate WHERE feature_segment_id IS NOT NULL OR identity_id IS NOT NULL); DELETE FROM features_featurestate WHERE feature_segment_id IS NOT NULL OR identity_id IS NOT NULL; DELETE FROM features_featuresegment; DELETE FROM segments_whitelistedsegment; DELETE FROM segment_membership_segmentmembershipcount; DELETE FROM segments_condition WHERE rule_id IN (SELECT id FROM segments_segmentrule WHERE segment_id IN (SELECT id FROM segments_segment)); DELETE FROM segments_segmentrule; DELETE FROM segments_segment;"`,
      { stdio: "pipe" }
    );

    const segRes = await fetch(`http://localhost:8000/api/v1/projects/${projectId}/segments/`, { headers });
    if (segRes.ok) {
      const segJson: any = await segRes.json();
      const segs: any[] = Array.isArray(segJson) ? segJson : segJson.results || [];
      for (const s of segs) {
        await fetch(`http://localhost:8000/api/v1/projects/${projectId}/segments/${s.id}/`, {
          method: "DELETE",
          headers,
        });
      }
    }

    // Patch base featurestate LAST via REST API so Flagsmith rebuilds its cached environment document cleanly
    if (baseFeatureStateId !== null) {
      await fetch(
        `http://localhost:8000/api/v1/environments/${encodeURIComponent(clientKey)}/featurestates/${baseFeatureStateId}/`,
        {
          method: "PATCH",
          headers,
          body: JSON.stringify({
            enabled: true,
            feature_state_value: "control",
            ...(baseMvValues.length > 0 ? { multivariate_feature_state_values: baseMvValues } : {}),
          }),
        }
      );
    }
  } catch (err) {
    console.warn(`[bench] Warning cleaning Flagsmith objects: ${(err as Error).message}`);
  }

  // 4. Truncate analytics events & refresh feature health to healthy
  execSync(
    `docker compose exec -T postgres psql -U postgres -d flagsmith -c "TRUNCATE TABLE experimentation_sdkexperimentationevent;"`,
    { stdio: "pipe" }
  );

  // Allow demo-shop's 2s Flagsmith SDK poll to refresh to 0% before traffic starts
  await sleep(2400);
}

function writeBenchYaml(preflightEnabled: boolean): void {
  const lines = [
    "flag: new_checkout",
    "mode: autopilot",
    "ship: auto",
    `hold_minutes: ${HOLD_MINUTES}`,
  ];
  if (preflightEnabled) {
    lines.push(
      "preflight:",
      "  enabled: true",
      "  identities_per_cohort: 3",
      "  traits: [user_type, platform]",
      "  cohorts:",
      "    - trait: user_type",
      "      value: guest",
      "    - trait: user_type",
      "      value: logged_in",
      "    - trait: platform",
      "      value: web",
      "    - trait: platform",
      "      value: mobile_ios",
      "  flows:",
      "    - name: View checkout",
      "      method: GET",
      "      path: /checkout",
      "    - name: Submit checkout",
      "      method: POST",
      "      path: /api/checkout",
      `      body: '{"userId":"{{userId}}","variant":"{{variant}}","userType":"{{user_type}}","platform":"{{platform}}","country":"{{country}}"}'`
    );
  } else {
    lines.push("preflight:", "  enabled: false");
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(BENCH_YAML_PATH, lines.join("\n"), "utf8");
}

function clearLocalDataFiles(): void {
  for (const p of [
    STATE_PATH,
    MEMORY_PATH,
    BENCH_YAML_PATH,
    path.join(DATA_DIR, "ai-quota.json"),
    path.join(DATA_DIR, "nightwatch.preflight.draft.yml"),
  ]) {
    if (fs.existsSync(p)) fs.rmSync(p, { force: true });
  }
  const cacheDir = path.join(DATA_DIR, "ai-cache");
  if (fs.existsSync(cacheDir)) fs.rmSync(cacheDir, { recursive: true, force: true });
}

async function resetBetweenRuns(envMap: Record<string, string>, preflightEnabled: boolean): Promise<void> {
  runCmd("docker compose stop nightwatch-core", true);
  clearLocalDataFiles();
  await cleanFlagsmithBetweenRuns(envMap);
  writeBenchYaml(preflightEnabled);
  runCmd("docker compose start nightwatch-core", true);
  await waitCoreApiHealthy();
}

async function warmupToStep2(id: string, seedBase: number): Promise<any> {
  // Wait for demo-shop's 2s Flagsmith SDK poll interval to pick up Step 1 (10% rollout)
  await sleep(2500);
  runCmd(`pnpm sim -- --users 1700 --rate 100 --scenario normal --seed ${seedBase}`, true);
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      return await waitForState(
        `${id} Step 2 (attempt ${attempt})`,
        (s) => s.currentStep >= 2 || s.status === "killed" || s.status === "paused",
        25_000
      );
    } catch {
      const cur = readState();
      if (cur && cur.status === "running" && (cur.currentStep ?? 1) < 2 && attempt < 5) {
        console.log(`[bench] ${id} Step 1 collecting samples; sending top-up batch #${attempt} (+1000 normal users)...`);
        runCmd(`pnpm sim -- --users 1000 --rate 110 --scenario normal --seed ${seedBase + attempt * 50}`, true);
        continue;
      }
      throw new Error(`Warmup stalled on ${id} after ${attempt} batches`);
    }
  }
  throw new Error(`Warmup exhausted batches on ${id}`);
}

async function runSingleTrial(
  spec: { scenario: BenchmarkScenario; preflightEnabled: boolean; runIndex: number; seedBase: number },
  human: GitHubBenchClient,
  envMap: Record<string, string>
): Promise<BenchmarkRunRecord> {
  const { scenario, preflightEnabled, runIndex, seedBase } = spec;
  const id = `${scenario}__pf-${preflightEnabled ? "on" : "off"}__r${runIndex}`;
  const startedAt = new Date().toISOString();
  const tStart = Date.now();

  console.log(`\n[bench] >>> Starting ${id} (seedBase=${seedBase})`);
  await resetBetweenRuns(envMap, preflightEnabled);

  const hypothesis = `Benchmark ${scenario} (preflight=${preflightEnabled ? "ON" : "OFF"}, run ${runIndex})`;
  runCmd(
    `docker compose exec -T nightwatch-core node dist/cli.js start new_checkout --mode autopilot --ship auto --hypothesis "${hypothesis}" --config /data/bench-nightwatch.yml`,
    true
  );

  const init = readState();
  if (!init?.issueNumber || !init?.decisionCommentId) {
    throw new Error(`Missing issueNumber/decisionCommentId after cli start for ${id}`);
  }
  const issueNumber = Number(init.issueNumber);
  const issueUrl = String(init.issueUrl || "");

  try {
    await sleep(600);
    await human.reactPlusOne(Number(init.decisionCommentId));

    // Wait for either preflight block or Step 1 running
    const afterApproval = await waitForState(
      `${id} approval response`,
      (s) => s.status === "blocked" || (s.status === "running" && s.planApproved === true),
      90_000
    );

    if (afterApproval.status === "blocked") {
      const sql = computeUsersHarmedFromSql();
      const ttd = afterApproval.preflight?.durationMs ?? (Date.now() - tStart);
      const isHealthyFalseAlarm = scenario === "healthy";
      return {
        id,
        scenario,
        preflightEnabled,
        runIndex,
        seedBase,
        startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - tStart,
        outcome: "blocked",
        caught: !isHealthyFalseAlarm,
        caughtBy: "preflight",
        partialRollback: false,
        falseAlarm: isHealthyFalseAlarm,
        detector: afterApproval.triggeredDetector?.name || "Preflight synthetic probe",
        timeToDetectMs: ttd,
        usersHarmed: afterApproval.usersHarmed ?? sql.harmed,
        usersProtected: afterApproval.usersProtected ?? 0,
        sqlRealExposures: sql.exposed,
        sqlRealHarmed: sql.harmed,
        issueNumber,
        issueUrl,
        notes: String(afterApproval.preflight?.summaryLine || "Blocked in preflight"),
      };
    }

    // Rollout reached live Step 1
    if (scenario === "healthy") {
      let st = await warmupToStep2(id, seedBase);

      if (st.status === "running" && (st.partialRollbacks?.length ?? 0) === 0) {
        for (let b = 0; b < 3; b++) {
          runCmd(`pnpm sim -- --users 350 --rate 85 --scenario normal --seed ${seedBase + 300 + b * 25}`, true);
          try {
            st = await waitForState(
              `${id} step 3 or early stop`,
              (s) => s.currentStep >= 3 || s.status === "killed" || s.status === "paused" || (s.partialRollbacks?.length ?? 0) > 0,
              30_000
            );
            break;
          } catch {
            const cur = readState();
            if (!cur || cur.status !== "running" || (cur.currentStep ?? 0) >= 3) break;
          }
        }
      }

      if (st.status === "running" && (st.partialRollbacks?.length ?? 0) === 0) {
        for (let b = 0; b < 3; b++) {
          runCmd(`pnpm sim -- --users 250 --rate 85 --scenario normal --seed ${seedBase + 400 + b * 25}`, true);
          try {
            st = await waitForState(
              `${id} ship or stop`,
              (s) => s.status === "completed" || s.status === "killed" || s.status === "paused" || (s.partialRollbacks?.length ?? 0) > 0,
              35_000
            );
            break;
          } catch {
            const cur = readState();
            if (!cur || cur.status !== "running") break;
          }
        }
      }

      if (st.status === "paused") {
        await human.comment(issueNumber, "/abandon");
        st = await waitForState(`${id} abandon`, (s) => s.status === "completed", 60_000);
      }

      const sql = computeUsersHarmedFromSql();
      const hadPartial = (st.partialRollbacks?.length ?? 0) > 0;
      const falseAlarm = st.status !== "completed" || hadPartial || st.outcome === "abandoned";
      return {
        id,
        scenario,
        preflightEnabled,
        runIndex,
        seedBase,
        startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - tStart,
        outcome: st.status === "killed" ? "killed" : st.pauseReason ? "paused" : hadPartial ? "partial_rollback_shipped" : "completed",
        caught: false,
        caughtBy: "none",
        partialRollback: hadPartial,
        falseAlarm,
        detector: st.triggeredDetector?.name || "none",
        timeToDetectMs: falseAlarm && st.timeToDetectMs !== undefined ? Number(st.timeToDetectMs) : null,
        usersHarmed: st.usersHarmed ?? sql.harmed,
        usersProtected: st.usersProtected ?? 0,
        sqlRealExposures: sql.exposed,
        sqlRealHarmed: sql.harmed,
        issueNumber,
        issueUrl,
        notes: falseAlarm ? `False alarm: ${st.triggeredDetector?.name || st.pauseReason || st.status}` : "Shipped 100% cleanly",
      };
    }

    if (scenario === "guest-crash") {
      // Preflight OFF (or escaped preflight): run bug simulator directly at Step 1
      await sleep(2500);
      const bugStartMs = Date.now();
      runCmd(`pnpm sim -- --users 1400 --rate 75 --scenario bug --guest-share 0.45 --seed ${seedBase}`, true);
      const ended = await waitForState(
        `${id} guest-crash stop or completion`,
        (s) => s.status === "killed" || s.status === "paused" || s.status === "completed",
        120_000
      );
      const sql = computeUsersHarmedFromSql();
      const caught = ended.status === "killed" || ended.status === "paused";
      const detectEndMs = ended.killedAt
        ? Date.parse(ended.killedAt)
        : ended.pausedAt
          ? Date.parse(ended.pausedAt)
          : Date.now();
      return {
        id,
        scenario,
        preflightEnabled,
        runIndex,
        seedBase,
        startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - tStart,
        outcome: ended.status === "killed" ? "killed" : ended.status === "paused" ? "paused" : "completed",
        caught,
        caughtBy: caught ? (ended.status === "paused" ? "live_dropoff_pause" : "live_brake") : "none",
        partialRollback: false,
        falseAlarm: false,
        detector: ended.triggeredDetector?.name || "none",
        timeToDetectMs: caught ? Math.max(0, detectEndMs - bugStartMs) : null,
        usersHarmed: ended.usersHarmed ?? sql.harmed,
        usersProtected: ended.usersProtected ?? 0,
        sqlRealExposures: sql.exposed,
        sqlRealHarmed: sql.harmed,
        issueNumber,
        issueUrl,
        notes: caught ? `Live brake stopped rollout (${ended.triggeredDetector?.name || ended.status})` : "Missed bug and completed rollout",
      };
    }

    // Warmup Step 1 -> Step 2 (25%) for rare-new-error, ios-only, slow, wrong-price
    const atStep2 = await warmupToStep2(id, seedBase);

    if (atStep2.status === "killed" || atStep2.status === "paused") {
      // Unlikely early false trigger during normal warmup; handle honestly
      if (atStep2.status === "paused") {
        await human.comment(issueNumber, "/abandon");
        await waitForState(`${id} abandon early`, (s) => s.status === "completed", 60_000);
      }
      const sql = computeUsersHarmedFromSql();
      return {
        id,
        scenario,
        preflightEnabled,
        runIndex,
        seedBase,
        startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - tStart,
        outcome: atStep2.status,
        caught: false,
        caughtBy: "none",
        partialRollback: false,
        falseAlarm: true,
        detector: atStep2.triggeredDetector?.name || "early",
        timeToDetectMs: null,
        usersHarmed: atStep2.usersHarmed ?? sql.harmed,
        usersProtected: atStep2.usersProtected ?? 0,
        sqlRealExposures: sql.exposed,
        sqlRealHarmed: sql.harmed,
        issueNumber,
        issueUrl,
        notes: "Stopped prematurely during warmup before bug injection",
      };
    }

    const simMap: Record<Exclude<BugScenario, "guest-crash">, { users: number; rate: number; simScenario: string }> = {
      "rare-new-error": { users: 220, rate: 75, simScenario: "rare-new-error" },
      slow: { users: 180, rate: 45, simScenario: "slow" },
      "ios-only": { users: 360, rate: 75, simScenario: "ios-only" },
      "wrong-price": { users: 320, rate: 80, simScenario: "wrong-price" },
    };

    const simCfg = simMap[scenario];
    const bugStartMs = Date.now();
    runCmd(
      `pnpm sim -- --users ${simCfg.users} --rate ${simCfg.rate} --scenario ${simCfg.simScenario} --seed ${seedBase + 100}`,
      true
    );

    if (scenario === "ios-only") {
      const detected = await waitForState(
        `${id} ios-only partial rollback or kill`,
        (s) =>
          (Array.isArray(s.partialRollbacks) && s.partialRollbacks.length > 0) ||
          s.status === "killed" ||
          s.status === "paused" ||
          s.status === "completed",
        120_000
      );

      if (Array.isArray(detected.partialRollbacks) && detected.partialRollbacks.length > 0) {
        const rbAt = Date.parse(detected.partialRollbacks[0].rolledBackAt || "") || Date.now();
        const detectMs = Math.max(0, rbAt - bugStartMs);

        // Continue shipping healthy cohorts cleanly
        runCmd(`pnpm sim -- --users 220 --rate 75 --scenario normal --seed ${seedBase + 200}`, true);
        let st = await waitForState(
          `${id} ios-only Step 3`,
          (s) => s.currentStep >= 3 || s.status === "killed" || s.status === "completed",
          120_000
        );
        if (st.status === "running") {
          runCmd(`pnpm sim -- --users 160 --rate 75 --scenario normal --seed ${seedBase + 300}`, true);
          st = await waitForState(
            `${id} ios-only shipped`,
            (s) => s.status === "completed" || s.status === "killed",
            120_000
          );
        }

        const sql = computeUsersHarmedFromSql();
        return {
          id,
          scenario,
          preflightEnabled,
          runIndex,
          seedBase,
          startedAt,
          finishedAt: new Date().toISOString(),
          durationMs: Date.now() - tStart,
          outcome: st.status === "killed" ? "killed" : "partial_rollback_shipped",
          caught: true,
          caughtBy: "partial_rollback",
          partialRollback: true,
          falseAlarm: false,
          detector: detected.triggeredDetector?.name || "Per-segment scan (partial rollback)",
          timeToDetectMs: detectMs,
          usersHarmed: st.usersHarmed ?? sql.harmed,
          usersProtected: st.usersProtected ?? 0,
          sqlRealExposures: sql.exposed,
          sqlRealHarmed: sql.harmed,
          issueNumber,
          issueUrl,
          notes: `Partial rollback stopped ${detected.partialRollbacks[0].value}; healthy cohorts shipped`,
        };
      }

      const sql = computeUsersHarmedFromSql();
      const caught = detected.status === "killed" || detected.status === "paused";
      const detectEndMs = detected.killedAt ? Date.parse(detected.killedAt) : Date.now();
      return {
        id,
        scenario,
        preflightEnabled,
        runIndex,
        seedBase,
        startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - tStart,
        outcome: detected.status === "killed" ? "killed" : detected.status === "paused" ? "paused" : "completed",
        caught,
        caughtBy: caught ? "live_brake" : "none",
        partialRollback: false,
        falseAlarm: false,
        detector: detected.triggeredDetector?.name || "none",
        timeToDetectMs: caught ? Math.max(0, detectEndMs - bugStartMs) : null,
        usersHarmed: detected.usersHarmed ?? sql.harmed,
        usersProtected: detected.usersProtected ?? 0,
        sqlRealExposures: sql.exposed,
        sqlRealHarmed: sql.harmed,
        issueNumber,
        issueUrl,
        notes: caught ? `Full stop instead of partial rollback (${detected.triggeredDetector?.name})` : "Missed iOS regression",
      };
    }

    // rare-new-error, slow, wrong-price
    const ended = await waitForState(
      `${id} bug outcome`,
      (s) => s.status === "killed" || s.status === "paused" || s.status === "completed",
      120_000
    );

    if (ended.status === "paused") {
      const sqlPaused = computeUsersHarmedFromSql();
      const detectMs = Math.max(0, (ended.pausedAt ? Date.parse(ended.pausedAt) : Date.now()) - bugStartMs);
      const harmed = ended.usersHarmed ?? sqlPaused.harmed;
      const prot = ended.usersProtected ?? 0;
      const det = ended.triggeredDetector?.name || "Checkout completion drop-off (paused)";
      await human.comment(issueNumber, "/abandon");
      await waitForState(`${id} paused abandon`, (s) => s.status === "completed", 60_000);
      return {
        id,
        scenario,
        preflightEnabled,
        runIndex,
        seedBase,
        startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - tStart,
        outcome: "paused",
        caught: true,
        caughtBy: "live_dropoff_pause",
        partialRollback: false,
        falseAlarm: false,
        detector: det,
        timeToDetectMs: detectMs,
        usersHarmed: harmed,
        usersProtected: prot,
        sqlRealExposures: sqlPaused.exposed,
        sqlRealHarmed: sqlPaused.harmed,
        issueNumber,
        issueUrl,
        notes: `Paused on checkout_drop -> /abandon`,
      };
    }

    // If rollout hasn't finished yet when traffic ends, wait once more or ship to check honest miss
    const sql = computeUsersHarmedFromSql();
    const caught = ended.status === "killed";
    const detectMs = caught
      ? Math.max(0, (ended.killedAt ? Date.parse(ended.killedAt) : Date.now()) - bugStartMs)
      : null;

    return {
      id,
      scenario,
      preflightEnabled,
      runIndex,
      seedBase,
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - tStart,
      outcome: ended.status === "killed" ? "killed" : "completed",
      caught,
      caughtBy: caught ? "live_brake" : "none",
      partialRollback: false,
      falseAlarm: false,
      detector: ended.triggeredDetector?.name || "none",
      timeToDetectMs: detectMs,
      usersHarmed: ended.usersHarmed ?? sql.harmed,
      usersProtected: ended.usersProtected ?? 0,
      sqlRealExposures: sql.exposed,
      sqlRealHarmed: sql.harmed,
      issueNumber,
      issueUrl,
      notes: caught ? `Caught by ${ended.triggeredDetector?.name || "brake"}` : "Missed bug and shipped",
    };
  } finally {
    await human.closeIssue(issueNumber);
    await sleep(1000);
  }
}

function median(nums: number[]): number | null {
  if (nums.length === 0) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function fmtSec(ms: number | null): string {
  return ms === null ? "—" : `${(ms / 1000).toFixed(1)}s`;
}

function fmtNum(v: number | null): string {
  if (v === null) return "—";
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

interface ScenarioSummary {
  scenario: BenchmarkScenario;
  preflightEnabled: boolean;
  total: number;
  caughtCount: number;
  preflightCaught: number;
  liveCaught: number;
  partialRollbacks: number;
  falseAlarms: number;
  medianDetectMs: number | null;
  worstDetectMs: number | null;
  medianHarmed: number;
  maxHarmed: number;
  avgHarmed: number;
}

function summarizeGroup(
  records: BenchmarkRunRecord[],
  scenario: BenchmarkScenario,
  preflightEnabled: boolean
): ScenarioSummary {
  const rows = records.filter((r) => r.scenario === scenario && r.preflightEnabled === preflightEnabled);
  const caughtRows = rows.filter((r) => r.caught);
  const detectTimes = caughtRows
    .map((r) => r.timeToDetectMs)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const harmedList = rows.map((r) => r.usersHarmed);
  return {
    scenario,
    preflightEnabled,
    total: rows.length,
    caughtCount: caughtRows.length,
    preflightCaught: rows.filter((r) => r.caughtBy === "preflight").length,
    liveCaught: rows.filter((r) => r.caught && r.caughtBy !== "preflight").length,
    partialRollbacks: rows.filter((r) => r.partialRollback).length,
    falseAlarms: rows.filter((r) => r.falseAlarm).length,
    medianDetectMs: median(detectTimes),
    worstDetectMs: detectTimes.length > 0 ? Math.max(...detectTimes) : null,
    medianHarmed: median(harmedList) ?? 0,
    maxHarmed: harmedList.length > 0 ? Math.max(...harmedList) : 0,
    avgHarmed: harmedList.length > 0 ? harmedList.reduce((a, b) => a + b, 0) / harmedList.length : 0,
  };
}

function generateBenchmarkMarkdown(records: BenchmarkRunRecord[]): string {
  const bugSummariesOn = BUG_SCENARIOS.map((s) => summarizeGroup(records, s, true));
  const bugSummariesOff = BUG_SCENARIOS.map((s) => summarizeGroup(records, s, false));
  const healthyOn = summarizeGroup(records, "healthy", true);
  const healthyOff = summarizeGroup(records, "healthy", false);
  const healthyAllRows = records.filter((r) => r.scenario === "healthy");
  const healthyFalseAlarms = healthyAllRows.filter((r) => r.falseAlarm).length;

  const bugRows = records.filter((r) => r.scenario !== "healthy");
  const totalCaught = bugRows.filter((r) => r.caught).length;
  const totalPartialRollbacks = bugRows.filter((r) => r.partialRollback).length;
  const iosRows = bugRows.filter((r) => r.scenario === "ios-only");
  const iosPartialRollbacks = iosRows.filter((r) => r.partialRollback).length;

  const lines: string[] = [
    "# NightWatch Live Benchmark Report (Phase 12D)",
    "",
    `> **Generated:** ${new Date().toISOString()}  `,
    `> **Config:** \`AI_ENABLED=false\`, \`ROLLOUT_MODE=autopilot\`, \`AUTOPILOT_SHIP=auto\`, \`HOLD_MINUTES=${HOLD_MINUTES}\`, \`BRAKE_INTERVAL_SECONDS=${BRAKE_INTERVAL_SECONDS}\`, \`ACCELERATOR_INTERVAL_SECONDS=${ACCELERATOR_INTERVAL_SECONDS}\`  `,
    `> **Total Live Runs:** ${records.length} (${bugRows.length} bug trials + ${healthyAllRows.length} healthy trials)`,
    "",
    "![NightWatch Benchmark Chart](./benchmark-chart.png)",
    "",
    "## Executive Summary",
    "",
    `- **Overall Bug Catch Rate:** **${totalCaught}/${bugRows.length}** (${bugRows.length ? ((totalCaught / bugRows.length) * 100).toFixed(1) : "0.0"}%) across 5 fault classes`,
    `- **Healthy False-Alarm Rate:** **${healthyFalseAlarms}/${healthyAllRows.length}** (${healthyAllRows.length ? ((healthyFalseAlarms / healthyAllRows.length) * 100).toFixed(1) : "0.0"}%)`,
    `- **Partial-Rollback Share:** **${totalPartialRollbacks}/${bugRows.length}** (${bugRows.length ? ((totalPartialRollbacks / bugRows.length) * 100).toFixed(1) : "0.0"}%) of all bug runs · **${iosPartialRollbacks}/${iosRows.length}** (${iosRows.length ? ((iosPartialRollbacks / iosRows.length) * 100).toFixed(1) : "0.0"}%) of \`ios-only\` runs`,
    "",
    "## Bug Scenarios: Preflight ON vs Preflight OFF",
    "",
    "| Scenario | Mode | Caught | Caught By (Preflight / Live) | Median Detect | Worst Detect | Median Users Harmed | Max Users Harmed | Partial Rollback |",
    "| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
  ];

  for (let i = 0; i < BUG_SCENARIOS.length; i++) {
    const on = bugSummariesOn[i];
    const off = bugSummariesOff[i];
    lines.push(
      `| **${SCENARIO_LABELS[on.scenario]}** | Preflight ON | ${on.caughtCount}/${on.total} | ${on.preflightCaught} pre / ${on.liveCaught} live | ${fmtSec(on.medianDetectMs)} | ${fmtSec(on.worstDetectMs)} | **${fmtNum(on.medianHarmed)}** | **${fmtNum(on.maxHarmed)}** | ${on.partialRollbacks}/${on.total} |`,
      `| ${SCENARIO_LABELS[off.scenario]} | Preflight OFF | ${off.caughtCount}/${off.total} | ${off.preflightCaught} pre / ${off.liveCaught} live | ${fmtSec(off.medianDetectMs)} | ${fmtSec(off.worstDetectMs)} | ${fmtNum(off.medianHarmed)} | ${fmtNum(off.maxHarmed)} | ${off.partialRollbacks}/${off.total} |`
    );
  }

  lines.push(
    "",
    "## Healthy Baseline (False-Alarm Test)",
    "",
    "| Scenario | Runs | False Alarms | Shipped Cleanly | Preflight Status |",
    "| :--- | :---: | :---: | :---: | :---: |",
    `| **${SCENARIO_LABELS.healthy}** | ${healthyAllRows.length} | **${healthyFalseAlarms}/${healthyAllRows.length}** | ${healthyAllRows.length - healthyFalseAlarms}/${healthyAllRows.length} | ${(healthyOn.total > 0 ? "Preflight ON" : "")}${healthyOff.total > 0 && healthyOn.total > 0 ? " + " : ""}${healthyOff.total > 0 ? "Preflight OFF" : ""} |`
  );

  const missedRuns = bugRows.filter((r) => !r.caught);
  const falseAlarmRuns = healthyAllRows.filter((r) => r.falseAlarm);

  const guestOn = bugSummariesOn[0];
  const guestOff = bugSummariesOff[0];
  const nonGuestOnTotal = bugSummariesOn.slice(1).reduce((a, b) => a + b.total, 0);
  const nonGuestOnPreflightCaught = bugSummariesOn.slice(1).reduce((a, b) => a + b.preflightCaught, 0);
  const nonGuestOnLiveCaught = bugSummariesOn.slice(1).reduce((a, b) => a + b.liveCaught, 0);

  lines.push(
    "",
    "## Honest Analysis: Preflight vs Live Detection Boundaries",
    "",
    `- **Deterministic crash (\`guest-crash\`):** Preflight ON caught **${guestOn.preflightCaught}/${guestOn.total}** before Step 1 with **max ${guestOn.maxHarmed} real users harmed**, whereas Preflight OFF caught **${guestOff.liveCaught}/${guestOff.total}** in production with **${fmtNum(guestOff.medianHarmed)} median / ${guestOff.maxHarmed} max real users harmed**.`,
    `- **Behavioral / runtime / statistical faults (\`rare-new-error\`, \`ios-only\`, \`slow\`, \`wrong-price\`):** With synthetic smoke flows, Preflight caught **${nonGuestOnPreflightCaught}/${nonGuestOnTotal}** before Step 1 (passing the generic smoke probe by design on non-crash/statistical regressions); live NightWatch detectors then caught **${nonGuestOnLiveCaught}/${nonGuestOnTotal}** in the Preflight-ON runs.`
  );

  if (missedRuns.length > 0) {
    lines.push("", "### Recorded Bug Misses", "");
    for (const m of missedRuns) {
      lines.push(`- \`${m.id}\`: outcome=\`${m.outcome}\`, harmed=${m.usersHarmed}, notes=${m.notes}`);
    }
  } else {
    lines.push("", "- **Live + Preflight Misses:** `0` missed faults across all bug runs.");
  }

  if (falseAlarmRuns.length > 0) {
    lines.push("", "### Recorded Healthy False Alarms", "");
    for (const f of falseAlarmRuns) {
      lines.push(`- \`${f.id}\`: outcome=\`${f.outcome}\`, detector=\`${f.detector}\`, notes=${f.notes}`);
    }
  }

  lines.push(
    "",
    "## Raw Per-Run Ledger",
    "",
    "<details>",
    `<summary>Click to expand all ${records.length} measured runs</summary>`,
    "",
    "| Run ID | Scenario | Preflight | Outcome | Caught By | Detect Time | Users Harmed | Protected | Notes |",
    "| :--- | :--- | :---: | :--- | :--- | :---: | :---: | :---: | :--- |"
  );
  for (const r of records) {
    lines.push(
      `| \`${r.id}\` | ${r.scenario} | ${r.preflightEnabled ? "ON" : "OFF"} | ${r.outcome} | ${r.caughtBy} | ${fmtSec(r.timeToDetectMs)} | ${r.usersHarmed} | ${r.usersProtected} | ${r.notes.replace(/\|/g, "/")} |`
    );
  }
  lines.push("", "</details>", "");

  return lines.join("\n");
}

async function generateBenchmarkChart(records: BenchmarkRunRecord[]): Promise<void> {
  if (!fs.existsSync(CHROMIUM_EXE)) {
    throw new Error(`Chromium executable not found at ${CHROMIUM_EXE} for chart PNG rendering`);
  }

  const summaries = BUG_SCENARIOS.map((s) => ({
    label: SCENARIO_LABELS[s],
    short:
      s === "guest-crash"
        ? "Guest Crash"
        : s === "rare-new-error"
          ? "Rare Error"
          : s === "ios-only"
            ? "iOS Only"
            : s === "slow"
              ? "Slow p95"
              : "Wrong Price",
    on: summarizeGroup(records, s, true),
    off: summarizeGroup(records, s, false),
  }));

  const healthyRows = records.filter((r) => r.scenario === "healthy");
  const healthyFalseAlarms = healthyRows.filter((r) => r.falseAlarm).length;
  const bugRows = records.filter((r) => r.scenario !== "healthy");
  const totalCaught = bugRows.filter((r) => r.caught).length;
  const iosRows = bugRows.filter((r) => r.scenario === "ios-only");
  const iosPartial = iosRows.filter((r) => r.partialRollback).length;

  const maxHarmed = Math.max(10, ...summaries.flatMap((s) => [s.on.maxHarmed, s.off.maxHarmed]));
  const maxDetectSec = Math.max(
    10,
    ...summaries.flatMap((s) => [
      (s.on.worstDetectMs ?? 0) / 1000,
      (s.off.worstDetectMs ?? 0) / 1000,
    ])
  );

  // Build crisp SVG panels rendered cleanly in headless Chromium
  const harmChartW = 540;
  const harmChartH = 310;
  const padL = 52;
  const padB = 56;
  const padT = 28;
  const padR = 20;
  const innerW = harmChartW - padL - padR;
  const innerH = harmChartH - padT - padB;
  const groupW = innerW / summaries.length;

  const yHarm = (val: number) => padT + innerH - (val / maxHarmed) * innerH;
  const yDet = (sec: number) => padT + innerH - (sec / maxDetectSec) * innerH;

  const harmGrid = [0, 0.25, 0.5, 0.75, 1]
    .map((f) => {
      const val = Math.round(maxHarmed * f);
      const y = yHarm(val);
      return `<line x1="${padL}" y1="${y}" x2="${harmChartW - padR}" y2="${y}" stroke="#e2e8f0" stroke-dasharray="3,3"/>
              <text x="${padL - 8}" y="${y + 4}" text-anchor="end" fill="#64748b" font-size="11">${val}</text>`;
    })
    .join("");

  const harmBars = summaries
    .map((s, idx) => {
      const cx = padL + idx * groupW + groupW / 2;
      const barW = 24;
      const gap = 8;
      const xOn = cx - barW - gap / 2;
      const xOff = cx + gap / 2;
      const yOn = yHarm(s.on.medianHarmed);
      const yOff = yHarm(s.off.medianHarmed);
      const hOn = Math.max(2, padT + innerH - yOn);
      const hOff = Math.max(2, padT + innerH - yOff);
      const yOnMax = yHarm(s.on.maxHarmed);
      const yOffMax = yHarm(s.off.maxHarmed);
      return `
        <rect x="${xOn}" y="${yOn}" width="${barW}" height="${hOn}" rx="4" fill="#0ea5e9"/>
        <line x1="${xOn + barW / 2}" y1="${yOnMax}" x2="${xOn + barW / 2}" y2="${yOn}" stroke="#0369a1" stroke-width="2"/>
        <line x1="${xOn + 6}" y1="${yOnMax}" x2="${xOn + barW - 6}" y2="${yOnMax}" stroke="#0369a1" stroke-width="2"/>
        <text x="${xOn + barW / 2}" y="${Math.min(yOn, yOnMax) - 6}" text-anchor="middle" fill="#0369a1" font-size="11" font-weight="700">${fmtNum(s.on.medianHarmed)}</text>

        <rect x="${xOff}" y="${yOff}" width="${barW}" height="${hOff}" rx="4" fill="#f97316"/>
        <line x1="${xOff + barW / 2}" y1="${yOffMax}" x2="${xOff + barW / 2}" y2="${yOff}" stroke="#c2410c" stroke-width="2"/>
        <line x1="${xOff + 6}" y1="${yOffMax}" x2="${xOff + barW - 6}" y2="${yOffMax}" stroke="#c2410c" stroke-width="2"/>
        <text x="${xOff + barW / 2}" y="${Math.min(yOff, yOffMax) - 6}" text-anchor="middle" fill="#c2410c" font-size="11" font-weight="700">${fmtNum(s.off.medianHarmed)}</text>

        <text x="${cx}" y="${harmChartH - 26}" text-anchor="middle" fill="#0f172a" font-size="11" font-weight="600">${s.short}</text>
        <text x="${cx}" y="${harmChartH - 11}" text-anchor="middle" fill="#64748b" font-size="10">${s.on.caughtCount}/5 | ${s.off.caughtCount}/5</text>
      `;
    })
    .join("");

  const detGrid = [0, 0.25, 0.5, 0.75, 1]
    .map((f) => {
      const val = Math.round(maxDetectSec * f);
      const y = yDet(val);
      return `<line x1="${padL}" y1="${y}" x2="${harmChartW - padR}" y2="${y}" stroke="#e2e8f0" stroke-dasharray="3,3"/>
              <text x="${padL - 8}" y="${y + 4}" text-anchor="end" fill="#64748b" font-size="11">${val}s</text>`;
    })
    .join("");

  const detBars = summaries
    .map((s, idx) => {
      const cx = padL + idx * groupW + groupW / 2;
      const barW = 24;
      const gap = 8;
      const xOn = cx - barW - gap / 2;
      const xOff = cx + gap / 2;
      const secOn = (s.on.medianDetectMs ?? 0) / 1000;
      const secOff = (s.off.medianDetectMs ?? 0) / 1000;
      const maxOn = (s.on.worstDetectMs ?? 0) / 1000;
      const maxOff = (s.off.worstDetectMs ?? 0) / 1000;
      const yOn = yDet(secOn);
      const yOff = yDet(secOff);
      const hOn = Math.max(2, padT + innerH - yOn);
      const hOff = Math.max(2, padT + innerH - yOff);
      return `
        <rect x="${xOn}" y="${yOn}" width="${barW}" height="${hOn}" rx="4" fill="#10b981"/>
        <line x1="${xOn + barW / 2}" y1="${yDet(maxOn)}" x2="${xOn + barW / 2}" y2="${yOn}" stroke="#047857" stroke-width="2"/>
        <line x1="${xOn + 6}" y1="${yDet(maxOn)}" x2="${xOn + barW - 6}" y2="${yDet(maxOn)}" stroke="#047857" stroke-width="2"/>
        <text x="${xOn + barW / 2}" y="${yDet(maxOn) - 6}" text-anchor="middle" fill="#047857" font-size="11" font-weight="700">${secOn.toFixed(1)}s</text>

        <rect x="${xOff}" y="${yOff}" width="${barW}" height="${hOff}" rx="4" fill="#6366f1"/>
        <line x1="${xOff + barW / 2}" y1="${yDet(maxOff)}" x2="${xOff + barW / 2}" y2="${yOff}" stroke="#4338ca" stroke-width="2"/>
        <line x1="${xOff + 6}" y1="${yDet(maxOff)}" x2="${xOff + barW - 6}" y2="${yDet(maxOff)}" stroke="#4338ca" stroke-width="2"/>
        <text x="${xOff + barW / 2}" y="${yDet(maxOff) - 6}" text-anchor="middle" fill="#4338ca" font-size="11" font-weight="700">${secOff.toFixed(1)}s</text>

        <text x="${cx}" y="${harmChartH - 26}" text-anchor="middle" fill="#0f172a" font-size="11" font-weight="600">${s.short}</text>
        <text x="${cx}" y="${harmChartH - 11}" text-anchor="middle" fill="#64748b" font-size="10">max ${maxOn.toFixed(1)}s / ${maxOff.toFixed(1)}s</text>
      `;
    })
    .join("");

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  html, body { margin: 0; padding: 0; overflow: hidden; background: #f8fafc; color: #0f172a; }
  body { padding: 24px; width: 1220px; }
  .header { display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 16px; border-bottom: 2px solid #e2e8f0; padding-bottom: 12px; }
  .title { font-size: 22px; font-weight: 800; letter-spacing: -0.02em; }
  .subtitle { font-size: 13px; color: #475569; margin-top: 4px; }
  .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 18px; }
  .kpi { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px 14px; }
  .kpi-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: #64748b; font-weight: 700; }
  .kpi-val { font-size: 22px; font-weight: 800; margin-top: 4px; color: #0f172a; }
  .kpi-sub { font-size: 11px; color: #475569; margin-top: 2px; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
  .card { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 14px 16px; }
  .card-title { font-size: 14px; font-weight: 700; margin-bottom: 4px; }
  .legend { display: flex; gap: 14px; font-size: 11px; color: #475569; margin-bottom: 8px; }
  .dot { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 5px; vertical-align: middle; }
</style>
</head>
<body>
  <div class="header">
    <div>
      <div class="title">NightWatch Live Benchmark Results (${records.length} Clean Runs)</div>
      <div class="subtitle">Autopilot Rollout Safety · Deterministic Baseline (AI_ENABLED=false) · Preflight ON vs OFF</div>
    </div>
    <div style="font-size: 12px; color: #64748b; font-weight: 600;">Phase 12D · Measured Live in Docker</div>
  </div>
  <div class="kpis">
    <div class="kpi">
      <div class="kpi-label">Bug Catch Rate</div>
      <div class="kpi-val">${totalCaught}/${bugRows.length}</div>
      <div class="kpi-sub">${bugRows.length ? ((totalCaught / bugRows.length) * 100).toFixed(1) : "0.0"}% across 5 fault classes</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Guest Crash w/ Preflight</div>
      <div class="kpi-val">${summaries[0].on.maxHarmed} harmed</div>
      <div class="kpi-sub">vs max ${summaries[0].off.maxHarmed} harmed (Preflight OFF)</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Healthy False Alarms</div>
      <div class="kpi-val">${healthyFalseAlarms}/${healthyRows.length}</div>
      <div class="kpi-sub">${healthyRows.length ? ((healthyFalseAlarms / healthyRows.length) * 100).toFixed(1) : "0.0"}% false-positive stops</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">iOS Partial Rollback Share</div>
      <div class="kpi-val">${iosPartial}/${iosRows.length}</div>
      <div class="kpi-sub">Isolated mobile_ios while web/android shipped</div>
    </div>
  </div>
  <div class="grid">
    <div class="card">
      <div class="card-title">Users Harmed (Median bar + Max whisker)</div>
      <div class="legend">
        <span><i class="dot" style="background:#0ea5e9"></i>Preflight ON</span>
        <span><i class="dot" style="background:#f97316"></i>Preflight OFF</span>
      </div>
      <svg width="${harmChartW}" height="${harmChartH}" viewBox="0 0 ${harmChartW} ${harmChartH}">
        ${harmGrid}
        ${harmBars}
      </svg>
    </div>
    <div class="card">
      <div class="card-title">Detection Time (Median bar + Worst whisker)</div>
      <div class="legend">
        <span><i class="dot" style="background:#10b981"></i>Preflight ON</span>
        <span><i class="dot" style="background:#6366f1"></i>Preflight OFF</span>
      </div>
      <svg width="${harmChartW}" height="${harmChartH}" viewBox="0 0 ${harmChartW} ${harmChartH}">
        ${detGrid}
        ${detBars}
      </svg>
    </div>
  </div>
</body>
</html>`;

  const tmpHtml = path.join(DATA_DIR, "benchmark-chart.html");
  fs.mkdirSync(path.dirname(CHART_PATH), { recursive: true });
  fs.writeFileSync(tmpHtml, html, "utf8");
  execSync(
    `"${CHROMIUM_EXE}" --headless --disable-gpu --hide-scrollbars --window-size=1220,585 --screenshot="${CHART_PATH}" "file:///${tmpHtml.replace(/\\/g, "/")}"`,
    { stdio: "pipe" }
  );
  if (fs.existsSync(tmpHtml)) fs.rmSync(tmpHtml, { force: true });
}

function writeReportAndChart(records: BenchmarkRunRecord[]): Promise<void> {
  const md = generateBenchmarkMarkdown(records);
  fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
  fs.writeFileSync(REPORT_PATH, md, "utf8");
  return generateBenchmarkChart(records);
}

function loadExistingResults(): BenchmarkRunRecord[] {
  if (!fs.existsSync(RESULTS_PATH)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(RESULTS_PATH, "utf8"));
    return Array.isArray(parsed) ? (parsed as BenchmarkRunRecord[]) : [];
  } catch {
    return [];
  }
}

function saveResults(records: BenchmarkRunRecord[]): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(RESULTS_PATH, JSON.stringify(records, null, 2), "utf8");
}

function parseCliArgs() {
  const args = process.argv.slice(2);
  let bugRuns = 5;
  let healthyRuns = 20;
  let resume = false;
  let reportOnly = false;
  let preflightFilter: "all" | "on" | "off" = "all";
  let scenarioFilter: BenchmarkScenario[] | null = null;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--bug-runs" && args[i + 1]) bugRuns = Math.max(1, parseInt(args[++i], 10));
    else if (a === "--healthy-runs" && args[i + 1]) healthyRuns = Math.max(0, parseInt(args[++i], 10));
    else if (a === "--resume") resume = true;
    else if (a === "--report-only") reportOnly = true;
    else if (a === "--preflight" && args[i + 1]) {
      const v = args[++i].toLowerCase();
      if (v === "on" || v === "off" || v === "all") preflightFilter = v;
    } else if (a === "--scenarios" && args[i + 1]) {
      scenarioFilter = args[++i]
        .split(",")
        .map((s) => s.trim() as BenchmarkScenario)
        .filter(Boolean);
    }
  }
  return { bugRuns, healthyRuns, resume, reportOnly, preflightFilter, scenarioFilter };
}

async function main() {
  const opts = parseCliArgs();

  if (opts.reportOnly) {
    const existing = loadExistingResults();
    if (existing.length === 0) {
      throw new Error(`No existing benchmark records at ${RESULTS_PATH}`);
    }
    await writeReportAndChart(existing);
    console.log(`[bench] Regenerated ${REPORT_PATH} and ${CHART_PATH} from ${existing.length} records.`);
    return;
  }

  const originalEnvRaw = fs.readFileSync(ENV_PATH, "utf8");
  const envMap = readEnvMap(originalEnvRaw);
  const humanToken = envMap.HUMAN_TEST_TOKEN;
  const repo = envMap.GITHUB_REPO;
  if (!humanToken || !repo) {
    throw new Error("HUMAN_TEST_TOKEN and GITHUB_REPO must be set in .env");
  }
  const human = new GitHubBenchClient(humanToken, repo);

  const allowed = (s: BenchmarkScenario) => !opts.scenarioFilter || opts.scenarioFilter.includes(s);
  const plan: Array<{ scenario: BenchmarkScenario; preflightEnabled: boolean; runIndex: number; seedBase: number; plantedBug: boolean }> = [];

  let seedCursor = 1000;
  // Batch 1: guest-crash runs (requires PLANTED_BUG=true on demo-shop)
  if (allowed("guest-crash")) {
    for (const pf of [true, false]) {
      if ((pf && opts.preflightFilter === "off") || (!pf && opts.preflightFilter === "on")) continue;
      for (let r = 1; r <= opts.bugRuns; r++) {
        plan.push({ scenario: "guest-crash", preflightEnabled: pf, runIndex: r, seedBase: seedCursor, plantedBug: true });
        seedCursor += 500;
      }
    }
  }

  // Batch 2: remaining bug scenarios (PLANTED_BUG=false)
  for (const sc of ["rare-new-error", "ios-only", "slow", "wrong-price"] as BugScenario[]) {
    if (!allowed(sc)) continue;
    for (const pf of [true, false]) {
      if ((pf && opts.preflightFilter === "off") || (!pf && opts.preflightFilter === "on")) continue;
      for (let r = 1; r <= opts.bugRuns; r++) {
        plan.push({ scenario: sc, preflightEnabled: pf, runIndex: r, seedBase: seedCursor, plantedBug: false });
        seedCursor += 500;
      }
    }
  }

  // Batch 3: healthy baseline (PLANTED_BUG=false, preflight ON matching full production stack)
  if (allowed("healthy") && opts.healthyRuns > 0) {
    const pfHealthy = opts.preflightFilter !== "off";
    for (let r = 1; r <= opts.healthyRuns; r++) {
      plan.push({ scenario: "healthy", preflightEnabled: pfHealthy, runIndex: r, seedBase: seedCursor, plantedBug: false });
      seedCursor += 500;
    }
  }

  let results: BenchmarkRunRecord[] = opts.resume ? loadExistingResults() : [];
  const completedIds = new Set(results.map((r) => r.id));

  try {
    const firstPending = plan.find(
      (p) => !completedIds.has(`${p.scenario}__pf-${p.preflightEnabled ? "on" : "off"}__r${p.runIndex}`)
    );
    const initialPlantedBug = firstPending ? firstPending.plantedBug : false;
    setEnvKeys({
      OUTAGE_MODE: "false",
      PLANTED_BUG: initialPlantedBug ? "true" : "false",
      PREFLIGHT_ENABLED: "false",
      AI_ENABLED: "false",
      AI_CACHE_ONLY: "false",
      DEMO_SHOP_URL: "http://demo-shop:3000",
      HOLD_MINUTES,
      BRAKE_INTERVAL_SECONDS,
      ACCELERATOR_INTERVAL_SECONDS,
      ROLLOUT_MODE: "autopilot",
      AUTOPILOT_SHIP: "auto",
    });

    runCmd("docker compose --profile python down -v");
    clearLocalDataFiles();
    runCmd("docker compose up -d");
    await waitFlagsmithHealthy();
    runCmd("pnpm run setup");
    runCmd("docker compose up -d --force-recreate demo-shop nightwatch-core dashboard");
    await waitDemoShopHealthy();
    await waitCoreApiHealthy();

    // Reload env after setup (setup updates Flagsmith keys in .env)
    let latestEnvMap = readEnvMap(fs.readFileSync(ENV_PATH, "utf8"));
    let activePlantedBug = initialPlantedBug;

    for (let idx = 0; idx < plan.length; idx++) {
      const item = plan[idx];
      const runId = `${item.scenario}__pf-${item.preflightEnabled ? "on" : "off"}__r${item.runIndex}`;
      if (completedIds.has(runId)) {
        console.log(`[bench] (${idx + 1}/${plan.length}) Skipping already-recorded ${runId}`);
        continue;
      }

      if (item.plantedBug !== activePlantedBug) {
        console.log(`[bench] Toggling PLANTED_BUG=${item.plantedBug} and recreating demo-shop...`);
        setEnvKeys({ PLANTED_BUG: item.plantedBug ? "true" : "false" });
        runCmd("docker compose up -d --force-recreate demo-shop");
        await waitDemoShopHealthy();
        activePlantedBug = item.plantedBug;
      }

      console.log(`[bench] === Progress: ${idx + 1}/${plan.length} (${runId}) ===`);
      const rec = await runSingleTrial(item, human, latestEnvMap);
      results.push(rec);
      completedIds.add(runId);
      saveResults(results);

      console.log(
        `[bench] <<< Completed ${runId}: outcome=${rec.outcome} caught=${rec.caught} (${rec.caughtBy}) detect=${fmtSec(rec.timeToDetectMs)} harmed=${rec.usersHarmed} falseAlarm=${rec.falseAlarm}`
      );
      await sleep(1200);
    }

    await writeReportAndChart(results);
    console.log(`\n[bench] DONE! Report: ${REPORT_PATH}`);
    console.log(`[bench] Chart: ${CHART_PATH}`);
  } finally {
    fs.writeFileSync(ENV_PATH, originalEnvRaw, "utf8");
    clearLocalDataFiles();
  }
}

main().catch((err) => {
  console.error("Benchmark failed:", err);
  process.exit(1);
});
