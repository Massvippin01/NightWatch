import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Automated End-to-End Test Runner (`pnpm e2e`).
 * TEST TOOLING ONLY: Uses `HUMAN_TEST_TOKEN` from `.env` solely to simulate human
 * GitHub collaborator 👍 / /approve / 👎 interactions across all scenarios.
 */

type ScenarioName =
  | "guarded-normal"
  | "guarded-bug"
  | "autopilot-normal"
  | "autopilot-bug"
  | "outage"
  | "python-app"
  | "rare-new-error"
  | "ios-only"
  | "slow"
  | "wrong-price"
  | "browser-crash";

const ALL_SCENARIOS: ScenarioName[] = [
  "guarded-normal",
  "guarded-bug",
  "autopilot-normal",
  "autopilot-bug",
  "outage",
  "python-app",
  "rare-new-error",
  "ios-only",
  "slow",
  "wrong-price",
  "browser-crash",
];

const HOLD_MINUTES = "0.5";
const BRAKE_INTERVAL_SECONDS = "15";
const ACCELERATOR_INTERVAL_SECONDS = "30";

const ENV_PATH = path.resolve(process.cwd(), ".env");
const STATE_PATH = path.resolve(process.cwd(), ".nightwatch-data/state.json");
const RESULTS_PATH = path.resolve(process.cwd(), ".nightwatch-data/e2e-results.json");

interface RunResult {
  scenario: ScenarioName;
  round: number;
  passed: boolean;
  detector: string;
  issueUrl: string;
  timeToDetectSec: string;
  timeToKillSec: string;
  killCutoffSec: string;
  usersProtected: string;
  brakeInterval: string;
  holdTime: string;
  notes: string;
}

function readEnvMap(raw: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) map[m[1]] = m[2].trim();
  }
  return map;
}

function setEnvKeys(updates: Record<string, string>) {
  let content = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, "utf8") : "";
  for (const [key, value] of Object.entries(updates)) {
    const re = new RegExp(`^${key}=.*$`, "m");
    if (re.test(content)) {
      content = content.replace(re, `${key}=${value}`);
    } else {
      content = `${content.trimEnd()}\n${key}=${value}\n`;
    }
  }
  fs.writeFileSync(ENV_PATH, content, "utf8");
}

function runCmd(cmd: string, quiet = false) {
  console.log(`\n$ ${cmd}`);
  execSync(cmd, { stdio: quiet ? "pipe" : "inherit" });
}

function readState(): any | null {
  if (!fs.existsSync(STATE_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
  } catch {
    return null;
  }
}

async function waitFlagsmithHealthy() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch("http://localhost:8000/health");
      if (r.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error("Flagsmith did not become healthy within 80s");
}

async function waitForState(
  label: string,
  predicate: (s: any) => boolean,
  timeoutMs = 150_000
): Promise<any> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const st = readState();
    if (st && predicate(st)) return st;
    await new Promise((r) => setTimeout(r, 1500));
  }
  const last = readState();
  throw new Error(
    `Timed out waiting for [${label}]. Last state: ${JSON.stringify({
      status: last?.status,
      step: last?.currentStep,
      pending: last?.pendingDecision,
      lastBrakeAction: last?.lastBrakeAction,
      lastAcceleratorAction: last?.lastAcceleratorAction,
      pauseReason: last?.pauseReason,
    })}`
  );
}

class HumanTestActor {
  private readonly headers: Record<string, string>;
  private readonly owner: string;
  private readonly repo: string;

  constructor(token: string, repoSlug: string) {
    const [owner, repo] = repoSlug.split("/");
    this.owner = owner;
    this.repo = repo;
    this.headers = {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "Nightwatch-E2E-Harness",
      "Content-Type": "application/json",
    };
  }

  private async githubFetch(url: string, init: RequestInit): Promise<Response> {
    let lastErr: unknown;
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        const res = await fetch(url, init);
        if (res.status < 500 || attempt === 4) return res;
        lastErr = new Error(`HTTP ${res.status}`);
      } catch (err) {
        lastErr = err;
      }
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
    throw lastErr;
  }

  async getLogin(): Promise<string> {
    const res = await this.githubFetch("https://api.github.com/user", { headers: this.headers });
    const data: any = await res.json();
    if (!res.ok || !data.login) {
      throw new Error(`HUMAN_TEST_TOKEN invalid (${res.status}): ${data.message || "unknown"}`);
    }
    return data.login;
  }

  async react(commentId: number, content: "+1" | "-1"): Promise<void> {
    const res = await this.githubFetch(
      `https://api.github.com/repos/${this.owner}/${this.repo}/issues/comments/${commentId}/reactions`,
      {
        method: "POST",
        headers: this.headers,
        body: JSON.stringify({ content }),
      }
    );
    if (!res.ok) {
      throw new Error(`Failed human ${content} reaction on comment ${commentId}: ${res.status}`);
    }
    console.log(`[e2e human] Reacted ${content === "+1" ? "👍" : "👎"} on comment ${commentId}`);
  }

  async comment(issueNumber: number, body: string): Promise<void> {
    const res = await this.githubFetch(
      `https://api.github.com/repos/${this.owner}/${this.repo}/issues/${issueNumber}/comments`,
      {
        method: "POST",
        headers: this.headers,
        body: JSON.stringify({ body }),
      }
    );
    if (!res.ok) {
      throw new Error(`Failed human comment '${body}' on issue #${issueNumber}: ${res.status}`);
    }
    console.log(`[e2e human] Commented '${body}' on issue #${issueNumber}`);
  }

  async closeIssue(issueNumber: number, note: string): Promise<void> {
    await this.comment(issueNumber, note).catch(() => { });
    await this.githubFetch(
      `https://api.github.com/repos/${this.owner}/${this.repo}/issues/${issueNumber}`,
      {
        method: "PATCH",
        headers: this.headers,
        body: JSON.stringify({ state: "closed" }),
      }
    ).catch(() => { });
  }

  async listComments(issueNumber: number): Promise<Array<{ id: number; body: string }>> {
    const res = await this.githubFetch(
      `https://api.github.com/repos/${this.owner}/${this.repo}/issues/${issueNumber}/comments?per_page=100`,
      { headers: this.headers }
    );
    if (!res.ok) {
      throw new Error(`Failed listing comments for issue #${issueNumber}: ${res.status}`);
    }
    const items: any[] = await res.json();
    return items.map((c) => ({ id: c.id, body: String(c.body || "") }));
  }

  async getIssueState(issueNumber: number): Promise<string> {
    const res = await this.githubFetch(
      `https://api.github.com/repos/${this.owner}/${this.repo}/issues/${issueNumber}`,
      { headers: this.headers }
    );
    if (!res.ok) {
      throw new Error(`Failed reading issue #${issueNumber}: ${res.status}`);
    }
    const data: any = await res.json();
    return String(data.state || "");
  }
}

async function readFlagsmithFeatureDescription(): Promise<string> {
  const env = readEnvMap(fs.readFileSync(ENV_PATH, "utf8"));
  const masterKey = env.FLAGSMITH_MASTER_API_KEY || "";
  const projectId = env.FLAGSMITH_PROJECT_ID || "1";
  const featureId = env.FLAGSMITH_FEATURE_ID || "1";
  const res = await fetch(
    `http://localhost:8000/api/v1/projects/${projectId}/features/${featureId}/`,
    {
      headers: {
        Authorization: `Api-Key ${masterKey}`,
        "Content-Type": "application/json",
      },
    }
  );
  if (!res.ok) {
    throw new Error(`Failed reading Flagsmith feature description: ${res.status}`);
  }
  const data: any = await res.json();
  return String(data.description ?? "");
}

async function verifyActiveGuardedDescription(expectedHealth: string, issueUrl: string) {
  const desc = await readFlagsmithFeatureDescription();
  if (
    !desc.startsWith("🌙 Guarded by Nightwatch · step ") ||
    !desc.includes(`· ${expectedHealth} ·`) ||
    !desc.includes(issueUrl)
  ) {
    throw new Error(`Expected Flagsmith guarded description (${expectedHealth}), got: '${desc}'`);
  }
}

async function verifyReleaseReportAndRestore(human: HumanTestActor, issueNum: number) {
  const ended = await waitForState(
    "Release report saved and posted",
    (s) => s.releaseReportPosted === true && Boolean(s.releaseReport) && Boolean(s.releaseReportPath),
    90_000
  );
  const restoredDesc = await readFlagsmithFeatureDescription();
  const expectedOrig = ended.originalFlagDescription ?? "Guarded Rollout Managed by Nightwatch";
  if (restoredDesc !== expectedOrig) {
    throw new Error(`Expected restored Flagsmith description '${expectedOrig}', got '${restoredDesc}'`);
  }
  const hostReportPath = path.resolve(
    process.cwd(),
    "reports",
    path.basename(String(ended.releaseReportPath))
  );
  if (!fs.existsSync(hostReportPath)) {
    throw new Error(`Expected release report file at ${hostReportPath}`);
  }
  const reportText = fs.readFileSync(hostReportPath, "utf8");
  if (!reportText.includes("## 📋 Nightwatch Release Report")) {
    throw new Error(`Invalid release report markdown in ${hostReportPath}`);
  }
  const comments = await human.listComments(issueNum);
  if (!comments.some((c) => c.body.includes("## 📋 Nightwatch Release Report"))) {
    throw new Error(`Release report closing comment missing on issue #${issueNum}`);
  }
  const closeDeadline = Date.now() + 20_000;
  let issueState = await human.getIssueState(issueNum);
  while (issueState !== "closed" && Date.now() < closeDeadline) {
    await new Promise((r) => setTimeout(r, 1500));
    issueState = await human.getIssueState(issueNum);
  }
  if (issueState !== "closed") {
    throw new Error(`Expected issue #${issueNum} to be auto-closed after release report, got '${issueState}'`);
  }
  return ended;
}

async function verifyNoTreatmentServed(
  count = 20,
  checkoutUrl = "http://localhost:3000/checkout"
): Promise<number> {
  const checks = await Promise.all(
    Array.from({ length: count }, (_, i) =>
      fetch(checkoutUrl, {
        headers: { Cookie: `nightwatch_user_id=e2e-verify-${Date.now()}-${i}` },
      })
        .then((r) => r.text())
        .then((html) => html.includes("Treatment: New Checkout Flow"))
    )
  );
  return checks.filter(Boolean).length;
}

async function freshResetAndStart(opts: {
  mode: "guarded" | "autopilot";
  ship: "auto" | "ask";
  hypothesis: string;
  pythonApp?: boolean;
}) {
  setEnvKeys({
    OUTAGE_MODE: "false",
    DEMO_SHOP_URL: opts.pythonApp ? "http://python-app:5001" : "http://demo-shop:3000",
    HOLD_MINUTES,
    BRAKE_INTERVAL_SECONDS,
    ACCELERATOR_INTERVAL_SECONDS,
    ROLLOUT_MODE: opts.mode,
    AUTOPILOT_SHIP: opts.ship,
  });

  runCmd("docker compose --profile python down -v");
  if (fs.existsSync(STATE_PATH)) fs.rmSync(STATE_PATH, { force: true });
  const rootState = path.resolve(process.cwd(), ".nightwatch-state.json");
  if (fs.existsSync(rootState)) fs.rmSync(rootState, { force: true });

  runCmd("docker compose up -d");
  await waitFlagsmithHealthy();
  runCmd("pnpm run setup");
  if (opts.pythonApp) {
    runCmd("docker compose --profile python up -d --force-recreate --build nightwatch-core dashboard python-app");
  } else {
    runCmd("docker compose up -d --force-recreate demo-shop nightwatch-core dashboard");
  }

  // Wait briefly for API server inside nightwatch-core, then start rollout inside nightwatch-core container (/data/state.json)
  await new Promise((r) => setTimeout(r, opts.pythonApp ? 4500 : 3000));
  runCmd(
    `docker compose exec -T nightwatch-core node dist/cli.js start new_checkout --mode ${opts.mode} --ship ${opts.ship} --hypothesis "${opts.hypothesis}"`
  );

  const st = readState();
  if (!st?.issueNumber) throw new Error("Expected GitHub issue to be created by nightwatch start");
  return st;
}

async function runScenario(
  scenario: ScenarioName,
  round: number,
  human: HumanTestActor
): Promise<RunResult> {
  console.log(`\n=================================================================`);
  console.log(`E2E SCENARIO: ${scenario} (Round ${round}/2)`);
  console.log(`=================================================================`);

  const mode =
    scenario.startsWith("autopilot") ||
    scenario === "python-app" ||
    scenario === "rare-new-error" ||
    scenario === "ios-only" ||
    scenario === "slow" ||
    scenario === "wrong-price" ||
    scenario === "browser-crash"
      ? "autopilot"
      : "guarded";
  const ship = scenario === "autopilot-normal" ? "auto" : "ask";

  const initState = await freshResetAndStart({
    mode,
    ship,
    hypothesis: `E2E ${scenario} round ${round}`,
    pythonApp: scenario === "python-app",
  });
  const issueNum: number = initState.issueNumber;
  const issueUrl: string = initState.issueUrl;

  try {
    if (scenario === "guarded-normal") {
      // Step 1: 👍
      await human.react(initState.decisionCommentId, "+1");
      await waitForState("Step 1 running", (s) => s.status === "running" && s.currentStep === 1);
      await verifyActiveGuardedDescription("healthy", issueUrl);

      runCmd("pnpm sim -- --users 1350 --rate 75 --scenario normal --seed 42");
      const s2Prompt = await waitForState(
        "Step 2 prompt",
        (s) => s.pendingDecision === "approve_step" && s.decisionCommentId && s.currentStep === 1
      );
      await human.react(s2Prompt.decisionCommentId, "+1");
      await waitForState("Step 2 running", (s) => s.currentStep === 2);

      runCmd("pnpm sim -- --users 250 --rate 65 --scenario normal --seed 43");
      const s3Prompt = await waitForState(
        "Step 3 prompt",
        (s) => s.pendingDecision === "approve_step" && s.decisionCommentId && s.currentStep === 2
      );
      await human.react(s3Prompt.decisionCommentId, "+1");
      await waitForState("Step 3 running", (s) => s.currentStep === 3);

      runCmd("pnpm sim -- --users 140 --rate 65 --scenario normal --seed 45");
      const shipPrompt = await waitForState(
        "Ship prompt",
        (s) => s.pendingDecision === "ship" && s.decisionCommentId
      );
      await human.react(shipPrompt.decisionCommentId, "+1");
      const done = await waitForState("Completed", (s) => s.status === "completed");
      await verifyReleaseReportAndRestore(human, issueNum);

      return {
        scenario,
        round,
        passed: true,
        detector: "none",
        issueUrl,
        timeToDetectSec: "—",
        timeToKillSec: "—",
        killCutoffSec: "—",
        usersProtected: String(done.usersProtected ?? 0),
        brakeInterval: `${BRAKE_INTERVAL_SECONDS}s`,
        holdTime: `${HOLD_MINUTES}m`,
        notes: "5% -> 25% -> 50% -> shipped via 👍",
      };
    }

    if (scenario === "guarded-bug") {
      await human.react(initState.decisionCommentId, "+1");
      await waitForState("Step 1 running", (s) => s.status === "running" && s.currentStep === 1);
      await verifyActiveGuardedDescription("healthy", issueUrl);

      // Advance cleanly via /approve comments to Step 3 (50% treatment) matching Runbook Scenario 2
      await human.comment(issueNum, "/approve");
      await waitForState("Step 2 active", (s) => s.currentStep === 2);
      await human.comment(issueNum, "/approve");
      await waitForState("Step 3 active", (s) => s.currentStep === 3);

      runCmd("pnpm sim -- --users 260 --rate 40 --scenario bug --guest-share 0.45 --seed 44");
      const killProp = await waitForState(
        "Kill proposed",
        (s) => s.pendingDecision === "kill_proposed" && s.decisionCommentId
      );
      await human.react(killProp.decisionCommentId, "-1");
      const killed = await waitForState(
        "Killed with propagation measurement",
        (s) => s.status === "killed" && s.killPropagationMs !== undefined,
        90_000
      );
      await verifyReleaseReportAndRestore(human, issueNum);
      const trtRemaining = await verifyNoTreatmentServed(20);
      if (trtRemaining !== 0) {
        throw new Error(`Expected 0/20 post-kill treatment responses, saw ${trtRemaining}`);
      }

      return {
        scenario,
        round,
        passed: true,
        detector: killed.triggeredDetector?.name || "Overall error rate",
        issueUrl,
        timeToDetectSec: killed.timeToDetectMs !== undefined ? `${(killed.timeToDetectMs / 1000).toFixed(1)}s` : "—",
        timeToKillSec: killed.timeToKillMs !== undefined ? `${(killed.timeToKillMs / 1000).toFixed(1)}s` : "—",
        killCutoffSec: killed.killPropagationMs !== undefined ? `${(killed.killPropagationMs / 1000).toFixed(2)}s` : "—",
        usersProtected: `${killed.usersProtected ?? 0} (${(killed.protectedPercentage ?? 0).toFixed(1)}%)`,
        brakeInterval: `${BRAKE_INTERVAL_SECONDS}s`,
        holdTime: `${HOLD_MINUTES}m`,
        notes: `Proposed kill -> 👎 -> 0/20 live trt (est. ~${killed.estimatedErrorsPrevented ?? 0} err saved)`,
      };
    }

    if (scenario === "autopilot-normal") {
      // ONE human 👍 on the plan
      await human.react(initState.decisionCommentId, "+1");
      await waitForState("Autopilot Step 1", (s) => s.status === "running" && s.planApproved === true && s.currentStep === 1);
      await verifyActiveGuardedDescription("healthy", issueUrl);

      runCmd("pnpm sim -- --users 1350 --rate 75 --scenario normal --seed 42");
      await waitForState("Autopilot Step 2", (s) => s.currentStep >= 2);

      runCmd("pnpm sim -- --users 250 --rate 65 --scenario normal --seed 43");
      await waitForState("Autopilot Step 3", (s) => s.currentStep >= 3);

      runCmd("pnpm sim -- --users 140 --rate 65 --scenario normal --seed 45");
      const shipped = await waitForState("Autopilot Shipped", (s) => s.status === "completed");
      await verifyReleaseReportAndRestore(human, issueNum);

      return {
        scenario,
        round,
        passed: true,
        detector: "none",
        issueUrl,
        timeToDetectSec: "—",
        timeToKillSec: "—",
        killCutoffSec: "—",
        usersProtected: String(shipped.usersProtected ?? 0),
        brakeInterval: `${BRAKE_INTERVAL_SECONDS}s`,
        holdTime: `${HOLD_MINUTES}m`,
        notes: "1 👍 plan approval -> 5->25->50%->auto-ship (zero extra clicks)",
      };
    }

    if (
      scenario === "rare-new-error" ||
      scenario === "ios-only" ||
      scenario === "slow" ||
      scenario === "browser-crash"
    ) {
      await human.react(initState.decisionCommentId, "+1");
      await waitForState("Autopilot Step 1", (s) => s.status === "running" && s.planApproved === true);
      await verifyActiveGuardedDescription("healthy", issueUrl);

      // Warm up cleanly to Step 2 (25% new version) so all cohorts and p95 samples gather rapidly
      runCmd("pnpm sim -- --users 1350 --rate 85 --scenario normal --seed 42");
      await waitForState("Autopilot Step 2", (s) => s.currentStep >= 2, 120_000);

      const userCounts: Record<string, number> = {
        "rare-new-error": 220,
        "ios-only": 360,
        slow: 180,
        "browser-crash": 220,
      };
      const rate = scenario === "slow" ? 45 : 75;
      runCmd(`pnpm sim -- --users ${userCounts[scenario]} --rate ${rate} --scenario ${scenario} --seed 52`);

      const killed = await waitForState(
        `Phase 10A detector stop (${scenario})`,
        (s) =>
          s.status === "killed" &&
          s.killPropagationMs !== undefined &&
          s.evidencePosted === true &&
          Boolean(s.evidence),
        120_000
      );
      await verifyReleaseReportAndRestore(human, issueNum);
      const trtRemaining = await verifyNoTreatmentServed(20);
      if (trtRemaining !== 0) {
        throw new Error(`Expected 0/20 post-kill treatment responses in ${scenario}, saw ${trtRemaining}`);
      }

      const detId = killed.triggeredDetector?.id || "";
      const detName = killed.triggeredDetector?.name || "";
      const evidenceMd = String(killed.evidence?.markdown || "");
      const expectedDetectorSubstr: Record<string, string> = {
        "rare-new-error": "New error type",
        "ios-only": "Only iOS users affected",
        slow: "Latency regression",
        "browser-crash": "Browser JS errors",
      };
      if (!evidenceMd.includes(expectedDetectorSubstr[scenario])) {
        throw new Error(
          `Expected Evidence card for ${scenario} to mention '${expectedDetectorSubstr[scenario]}' (detector=${detId}/${detName}), got:\n${evidenceMd}`
        );
      }

      return {
        scenario,
        round,
        passed: true,
        detector: detName || expectedDetectorSubstr[scenario],
        issueUrl,
        timeToDetectSec:
          killed.timeToDetectMs !== undefined ? `${(killed.timeToDetectMs / 1000).toFixed(1)}s` : "—",
        timeToKillSec:
          killed.timeToKillMs !== undefined ? `${(killed.timeToKillMs / 1000).toFixed(1)}s` : "0.0s",
        killCutoffSec:
          killed.killPropagationMs !== undefined ? `${(killed.killPropagationMs / 1000).toFixed(2)}s` : "—",
        usersProtected: `${killed.usersProtected ?? 0} (${(killed.protectedPercentage ?? 0).toFixed(1)}%)`,
        brakeInterval: `${BRAKE_INTERVAL_SECONDS}s`,
        holdTime: `${HOLD_MINUTES}m`,
        notes: `${detName}: ${killed.triggeredDetector?.headline || ""}`.slice(0, 80),
      };
    }

    if (scenario === "wrong-price") {
      await human.react(initState.decisionCommentId, "+1");
      await waitForState("Autopilot Step 1", (s) => s.status === "running" && s.planApproved === true);
      await verifyActiveGuardedDescription("healthy", issueUrl);

      runCmd("pnpm sim -- --users 1350 --rate 85 --scenario normal --seed 42");
      await waitForState("Autopilot Step 2", (s) => s.currentStep >= 2, 120_000);

      runCmd("pnpm sim -- --users 320 --rate 80 --scenario wrong-price --seed 55");
      const paused = await waitForState(
        "Drop-off pause (never auto-kill)",
        (s) => s.status === "paused" && s.pauseReason === "checkout_drop",
        120_000
      );
      if (paused.status === "killed") {
        throw new Error("wrong-price triggered auto-kill instead of pausing for human review!");
      }
      await verifyActiveGuardedDescription("paused", issueUrl);
      await human.comment(issueNum, "/abandon");
      await waitForState("wrong-price abandoned cleanly", (s) => s.status === "completed");
      await verifyReleaseReportAndRestore(human, issueNum);

      return {
        scenario,
        round,
        passed: true,
        detector: "Checkout completion drop-off (paused)",
        issueUrl,
        timeToDetectSec: "—",
        timeToKillSec: "paused (never auto-kill)",
        killCutoffSec: "—",
        usersProtected: `${paused.usersProtected ?? 0}`,
        brakeInterval: `${BRAKE_INTERVAL_SECONDS}s`,
        holdTime: `${HOLD_MINUTES}m`,
        notes: "checkout_view -> checkout drop-off paused rollout cleanly -> /abandon",
      };
    }

    if (scenario === "autopilot-bug") {
      await human.react(initState.decisionCommentId, "+1");
      await waitForState("Autopilot Step 1", (s) => s.status === "running" && s.planApproved === true);
      await verifyActiveGuardedDescription("healthy", issueUrl);

      runCmd("pnpm sim -- --users 1400 --rate 75 --scenario bug --guest-share 0.45 --seed 44");
      const killed = await waitForState(
        "Autopilot Auto-Killed with propagation and Evidence card",
        (s) =>
          s.status === "killed" &&
          s.killPropagationMs !== undefined &&
          s.evidencePosted === true &&
          Boolean(s.evidence),
        120_000
      );
      await verifyReleaseReportAndRestore(human, issueNum);
      const trtRemaining = await verifyNoTreatmentServed(20);
      if (trtRemaining !== 0) {
        throw new Error(`Expected 0/20 post-kill treatment responses, saw ${trtRemaining}`);
      }
      const evidenceMd = String(killed.evidence?.markdown || "");
      if (
        !evidenceMd.includes("🔎 Evidence") ||
        !evidenceMd.includes("discount_code") ||
        !evidenceMd.includes("route.ts") ||
        !evidenceMd.toLowerCase().includes("guest users")
      ) {
        throw new Error(`Evidence card missing expected fields:\n${evidenceMd}`);
      }
      const comments = await human.listComments(issueNum);
      const evidenceComments = comments.filter(
        (c) => c.body.includes("### 🔎 Evidence") && !c.body.includes("## 📋 Nightwatch Release Report")
      );
      if (evidenceComments.length !== 1) {
        throw new Error(
          `Expected exactly 1 standalone '🔎 Evidence' comment on issue #${issueNum}, found ${evidenceComments.length}`
        );
      }

      return {
        scenario,
        round,
        passed: true,
        detector: killed.triggeredDetector?.name || "Overall error rate",
        issueUrl,
        timeToDetectSec: killed.timeToDetectMs !== undefined ? `${(killed.timeToDetectMs / 1000).toFixed(1)}s` : "—",
        timeToKillSec: killed.timeToKillMs !== undefined ? `${(killed.timeToKillMs / 1000).toFixed(1)}s` : "0.0s",
        killCutoffSec: killed.killPropagationMs !== undefined ? `${(killed.killPropagationMs / 1000).toFixed(2)}s` : "—",
        usersProtected: `${killed.usersProtected ?? 0} (${(killed.protectedPercentage ?? 0).toFixed(1)}%)`,
        brakeInterval: `${BRAKE_INTERVAL_SECONDS}s`,
        holdTime: `${HOLD_MINUTES}m`,
        notes: `1 👍 -> auto-kill (0 clicks), 0/20 live trt (est. ~${killed.estimatedErrorsPrevented ?? 0} err saved)`,
      };
    }

    if (scenario === "python-app") {
      await human.react(initState.decisionCommentId, "+1");
      await waitForState("Python App Step 1", (s) => s.status === "running" && s.planApproved === true);
      await verifyActiveGuardedDescription("healthy", issueUrl);

      // Healthy Step 1 traffic -> autopilot ramps Step 1 (5%) -> Step 2 (25%)
      runCmd("pnpm sim -- --baseUrl http://localhost:5001 --users 1350 --rate 85 --scenario normal --seed 42");
      await waitForState("Python App Ramped to Step 2", (s) => s.currentStep >= 2);

      // Hit Python app discount bug -> auto-kill + Evidence card
      runCmd("pnpm sim -- --baseUrl http://localhost:5001 --users 400 --rate 75 --scenario bug --guest-share 0.45 --seed 44");
      const killed = await waitForState(
        "Python App Auto-Killed with Evidence",
        (s) =>
          s.status === "killed" &&
          s.killPropagationMs !== undefined &&
          s.evidencePosted === true &&
          Boolean(s.evidence),
        120_000
      );
      await verifyReleaseReportAndRestore(human, issueNum);
      const trtRemaining = await verifyNoTreatmentServed(20, "http://localhost:5001/checkout");
      if (trtRemaining !== 0) {
        throw new Error(`Expected 0/20 post-kill treatment responses on python-app, saw ${trtRemaining}`);
      }
      const evidenceMd = String(killed.evidence?.markdown || "");
      if (
        !evidenceMd.includes("🔎 Evidence") ||
        !evidenceMd.includes("app.py") ||
        !evidenceMd.toLowerCase().includes("guest users")
      ) {
        throw new Error(`Python Evidence card missing expected app.py/guest fields:\n${evidenceMd}`);
      }

      return {
        scenario,
        round,
        passed: true,
        detector: killed.triggeredDetector?.name || "Overall error rate",
        issueUrl,
        timeToDetectSec: killed.timeToDetectMs !== undefined ? `${(killed.timeToDetectMs / 1000).toFixed(1)}s` : "—",
        timeToKillSec: killed.timeToKillMs !== undefined ? `${(killed.timeToKillMs / 1000).toFixed(1)}s` : "0.0s",
        killCutoffSec: killed.killPropagationMs !== undefined ? `${(killed.killPropagationMs / 1000).toFixed(2)}s` : "—",
        usersProtected: `${killed.usersProtected ?? 0} (${(killed.protectedPercentage ?? 0).toFixed(1)}%)`,
        brakeInterval: `${BRAKE_INTERVAL_SECONDS}s`,
        holdTime: `${HOLD_MINUTES}m`,
        notes: "Python SDK app ramped 5%->25%, auto-killed, 0/20 live trt",
      };
    }

    // outage scenario: pause, no kill
    await human.react(initState.decisionCommentId, "+1");
    await waitForState("Step 1 running", (s) => s.status === "running" && s.currentStep === 1);

    // Advance to Step 3 (50% control / 50% treatment) so traffic reaches >=50 control users fast and outage hits hard
    await human.comment(issueNum, "/approve");
    await waitForState("Step 2 active", (s) => s.currentStep === 2);
    await human.comment(issueNum, "/approve");
    await waitForState("Step 3 active", (s) => s.currentStep === 3);

    // Establish clean baseline first so overallControlRate ~ 0%, then trigger >= 3x platform spike
    runCmd("pnpm sim -- --users 250 --rate 70 --scenario normal --seed 42");
    await waitForState("Baseline brake recorded", (s) => (s.controlExposed ?? 0) >= 50);

    setEnvKeys({ OUTAGE_MODE: "true" });
    runCmd("docker compose up -d --force-recreate demo-shop");
    await new Promise((r) => setTimeout(r, 2000));

    runCmd("pnpm sim -- --users 250 --rate 45 --scenario outage --seed 50");
    const paused = await waitForState(
      "Not-Your-Fault pause (no kill)",
      (s) => s.status === "paused" && s.pauseReason === "not_your_fault",
      90_000
    );

    if (paused.status === "killed") {
      throw new Error("Outage triggered kill instead of not_your_fault pause!");
    }
    await verifyActiveGuardedDescription("paused", issueUrl);
    await human.comment(issueNum, "/abandon");
    await waitForState("Outage abandoned after pause", (s) => s.status === "completed");
    await verifyReleaseReportAndRestore(human, issueNum);

    return {
      scenario,
      round,
      passed: true,
      detector: "Not-Your-Fault shield (paused)",
      issueUrl,
      timeToDetectSec: "—",
      timeToKillSec: "paused (no kill)",
      killCutoffSec: "—",
      usersProtected: `${paused.usersProtected ?? 0}`,
      brakeInterval: `${BRAKE_INTERVAL_SECONDS}s`,
      holdTime: `${HOLD_MINUTES}m`,
      notes: "OUTAGE_MODE=true -> paused (not_your_fault) -> /abandon -> report saved",
    };
  } finally {
    setEnvKeys({ OUTAGE_MODE: "false", DEMO_SHOP_URL: "http://demo-shop:3000" });
    const issueState = await human.getIssueState(issueNum).catch(() => "open");
    if (issueState !== "closed") {
      await human.closeIssue(issueNum, "E2E scenario finished.");
    }
  }
}

async function main() {
  if (!fs.existsSync(ENV_PATH)) {
    throw new Error(".env missing in repo root.");
  }
  const origEnvRaw = fs.readFileSync(ENV_PATH, "utf8");
  const env = readEnvMap(origEnvRaw);

  const humanToken = env.HUMAN_TEST_TOKEN;
  const botToken = env.GITHUB_TOKEN;
  const repoSlug = env.GITHUB_REPO;

  if (!humanToken || !botToken || !repoSlug) {
    throw new Error("HUMAN_TEST_TOKEN, GITHUB_TOKEN, and GITHUB_REPO must all be set in .env for pnpm e2e.");
  }

  const botRes = await fetch("https://api.github.com/user", {
    headers: { Authorization: `Bearer ${botToken}`, "User-Agent": "NW-E2E" },
  });
  const botData: any = await botRes.json();
  const human = new HumanTestActor(humanToken, repoSlug);
  const humanLogin = await human.getLogin();

  if (botData.login && humanLogin.toLowerCase() === String(botData.login).toLowerCase()) {
    throw new Error(
      `HUMAN_TEST_TOKEN user (${humanLogin}) must differ from GITHUB_TOKEN bot user (${botData.login}).`
    );
  }
  console.log(`[e2e] Verified identities: bot=@${botData.login}, human_test=@${humanLogin}, repo=${repoSlug}`);

  // Parse optional filter args: pnpm e2e autopilot-bug OR pnpm e2e --scenarios guarded-bug --rounds 1
  const args = process.argv.slice(2).filter((a) => a !== "--");
  const scIdx = args.indexOf("--scenarios");
  const positionalScenarios = args.filter((a, idx) => {
    if (a.startsWith("--")) return false;
    const prev = args[idx - 1];
    if (prev === "--scenarios" || prev === "--rounds") return false;
    return ALL_SCENARIOS.includes(a as ScenarioName);
  }) as ScenarioName[];
  const scenarios: ScenarioName[] =
    scIdx !== -1 && args[scIdx + 1]
      ? (args[scIdx + 1].split(",").map((s) => s.trim()) as ScenarioName[])
      : positionalScenarios.length > 0
        ? positionalScenarios
        : ALL_SCENARIOS;
  const rIdx = args.indexOf("--rounds");
  const rounds =
    rIdx !== -1 && args[rIdx + 1]
      ? parseInt(args[rIdx + 1], 10)
      : positionalScenarios.length > 0
        ? 1
        : 2;

  const origDemoUrl = env.DEMO_SHOP_URL || "http://demo-shop:3000";
  const origHold = env.HOLD_MINUTES || "3";
  const origBrake = env.BRAKE_INTERVAL_SECONDS || "30";
  const origAccel = env.ACCELERATOR_INTERVAL_SECONDS || "300";
  const origMode = env.ROLLOUT_MODE || "guarded";
  const origShip = env.AUTOPILOT_SHIP || "ask";

  const results: RunResult[] = [];
  try {
    for (const scenario of scenarios) {
      for (let round = 1; round <= rounds; round++) {
        const res = await runScenario(scenario, round, human);
        results.push(res);
        fs.mkdirSync(path.dirname(RESULTS_PATH), { recursive: true });
        fs.writeFileSync(RESULTS_PATH, JSON.stringify(results, null, 2), "utf8");
      }
    }
  } finally {
    setEnvKeys({
      OUTAGE_MODE: "false",
      DEMO_SHOP_URL: origDemoUrl,
      HOLD_MINUTES: origHold,
      BRAKE_INTERVAL_SECONDS: origBrake,
      ACCELERATOR_INTERVAL_SECONDS: origAccel,
      ROLLOUT_MODE: origMode,
      AUTOPILOT_SHIP: origShip,
    });
  }

  console.log("\n=== NIGHTWATCH E2E SUMMARY ===");
  console.table(
    results.map((r) => ({
      Scenario: `${r.scenario} #${r.round}`,
      Pass: r.passed ? "PASS" : "FAIL",
      Detector: r.detector,
      Detect: r.timeToDetectSec,
      Kill: r.timeToKillSec,
      Cutoff: r.killCutoffSec,
      Protected: r.usersProtected,
      Brake: r.brakeInterval,
      Hold: r.holdTime,
      Issue: r.issueUrl,
    }))
  );
}

main().catch((err) => {
  console.error("[e2e FATAL]", err);
  process.exit(1);
});
