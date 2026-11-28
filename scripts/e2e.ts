import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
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
  | "browser-crash"
  | "staged-normal"
  | "pinned-excluded"
  | "partial-rollback"
  | "policy-window"
  | "policy-risk-and-ship"
  | "preflight-block"
  | "preflight-pass"
  | "phase-12b-ai";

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
  "staged-normal",
  "pinned-excluded",
  "partial-rollback",
  "policy-window",
  "policy-risk-and-ship",
  "preflight-block",
  "preflight-pass",
  "phase-12b-ai",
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
  plantedBug?: boolean;
  yamlContent?: string;
  prNumber?: number;
  aiEnv?: { ollamaUrl: string; model: string; mockServerSource?: string };
}) {
  setEnvKeys({
    OUTAGE_MODE: "false",
    PLANTED_BUG: opts.plantedBug ? "true" : "false",
    PREFLIGHT_ENABLED: "false",
    AI_ENABLED: opts.aiEnv ? "true" : "false",
    AI_CACHE_ONLY: "false",
    ...(opts.aiEnv
      ? {
          AI_GEMINI_KEY: "",
          GEMINI_API_KEY: "",
          AI_GROQ_KEY: "",
          AI_OPENROUTER_KEY: "",
          AI_OLLAMA_URL: opts.aiEnv.ollamaUrl,
          AI_OLLAMA_MODEL: opts.aiEnv.model,
        }
      : {}),
    DEMO_SHOP_URL: opts.pythonApp ? "http://python-app:5001" : "http://demo-shop:3000",
    HOLD_MINUTES,
    BRAKE_INTERVAL_SECONDS,
    ACCELERATOR_INTERVAL_SECONDS,
    ROLLOUT_MODE: opts.mode,
    AUTOPILOT_SHIP: opts.ship,
  });

  runCmd("docker compose --profile python down -v");
  if (fs.existsSync(STATE_PATH)) fs.rmSync(STATE_PATH, { force: true });
  const dataDir = path.dirname(STATE_PATH);
  fs.mkdirSync(dataDir, { recursive: true });
  const containerYamlPath = path.join(dataDir, "e2e-nightwatch.yml");
  for (const stale of ["e2e-nightwatch.yml", "ai-quota.json", "nightwatch.preflight.draft.yml", "mock-ai-server.mjs"]) {
    const p = path.join(dataDir, stale);
    if (fs.existsSync(p)) fs.rmSync(p, { force: true });
  }
  const cacheDir = path.join(dataDir, "ai-cache");
  if (fs.existsSync(cacheDir)) fs.rmSync(cacheDir, { recursive: true, force: true });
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

  // Wait briefly for API server inside nightwatch-core, then start mock AI server inside container if requested
  await new Promise((r) => setTimeout(r, opts.pythonApp ? 4500 : 3000));
  if (opts.aiEnv?.mockServerSource) {
    fs.writeFileSync(path.join(dataDir, "mock-ai-server.mjs"), opts.aiEnv.mockServerSource, "utf8");
    execSync("docker compose exec -d nightwatch-core node /data/mock-ai-server.mjs", { stdio: "inherit" });
    await new Promise((r) => setTimeout(r, 800));
  }
  let configArg = "";
  if (opts.yamlContent) {
    fs.writeFileSync(containerYamlPath, opts.yamlContent, "utf8");
    configArg = " --config /data/e2e-nightwatch.yml";
  }
  const prFlag = opts.prNumber ? ` --pr ${opts.prNumber}` : "";
  runCmd(
    `docker compose exec -T nightwatch-core node dist/cli.js start new_checkout --mode ${opts.mode} --ship ${opts.ship} --hypothesis "${opts.hypothesis}"${configArg}${prFlag}`
  );

  const st = readState();
  if (!st?.issueNumber) throw new Error("Expected GitHub issue to be created by nightwatch start");
  return st;
}

async function verifyFlagsmithCleanOfNightwatchObjects(): Promise<void> {
  const env = readEnvMap(fs.readFileSync(ENV_PATH, "utf8"));
  const masterKey = env.FLAGSMITH_MASTER_API_KEY || "";
  const projectId = env.FLAGSMITH_PROJECT_ID || "1";
  const featureId = env.FLAGSMITH_FEATURE_ID || "1";
  const clientKey = env.FLAGSMITH_CLIENT_KEY || "";
  const headers = { Authorization: `Api-Key ${masterKey}`, "Content-Type": "application/json" };

  const segRes = await fetch(`http://localhost:8000/api/v1/projects/${projectId}/segments/`, { headers });
  const segJson: any = await segRes.json();
  const segs: any[] = Array.isArray(segJson) ? segJson : segJson.results || [];
  const nwSegs = segs.filter(
    (s) => String(s.name || "").startsWith("nw_") || String(s.name || "") === "excluded_enterprise"
  );
  if (nwSegs.length > 0) {
    throw new Error(`Expected 0 leftover Nightwatch segments in Flagsmith, found: ${nwSegs.map((s) => s.name).join(", ")}`);
  }

  const envRes = await fetch(`http://localhost:8000/api/v1/environments/${encodeURIComponent(clientKey)}/`, { headers });
  const envJson: any = await envRes.json();
  if (envJson?.id) {
    const fsRes = await fetch(
      `http://localhost:8000/api/v1/features/feature-segments/?environment=${envJson.id}&feature=${featureId}`,
      { headers }
    );
    const fsJson: any = await fsRes.json();
    const featureSegs: any[] = Array.isArray(fsJson) ? fsJson : fsJson.results || [];
    const segIdSet = new Set(nwSegs.map((s) => s.id));
    const leftoverOverrides = featureSegs.filter((f) => segIdSet.has(f.segment));
    if (leftoverOverrides.length > 0) {
      throw new Error(`Expected 0 leftover segment overrides in Flagsmith`);
    }
  }
}

async function probeCheckoutVariantCount(
  count: number,
  opts: { userIdPrefix?: string; fixedUserId?: string; headers?: Record<string, string> } = {}
): Promise<number> {
  let treatmentHits = 0;
  for (let i = 0; i < count; i++) {
    const uid = opts.fixedUserId || `${opts.userIdPrefix || "probe"}-${Date.now()}-${i}`;
    const res = await fetch("http://localhost:3000/checkout", {
      headers: {
        Cookie: `nightwatch_user_id=${uid}`,
        ...(opts.headers || {}),
      },
    });
    const html = await res.text();
    if (html.includes("Treatment: New Checkout Flow")) treatmentHits++;
  }
  return treatmentHits;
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
      scenario === "slow" ||
      scenario === "wrong-price" ||
      scenario === "browser-crash" ||
      scenario === "staged-normal" ||
      scenario === "pinned-excluded" ||
      scenario === "partial-rollback" ||
      scenario === "policy-window" ||
      scenario === "policy-risk-and-ship" ||
      scenario === "preflight-block" ||
      scenario === "preflight-pass" ||
      scenario === "phase-12b-ai"
      ? "autopilot"
      : "guarded";
  const ship =
    scenario === "autopilot-normal" ||
    scenario === "staged-normal" ||
    scenario === "partial-rollback" ||
    scenario === "preflight-block" ||
    scenario === "preflight-pass" ||
    scenario === "phase-12b-ai"
      ? "auto"
      : "ask";

  let yamlContent: string | undefined;
  let mergedPrNumber: number | undefined;
  let mockAiServer: http.Server | null = null;
  let aiEnv: { ollamaUrl: string; model: string } | undefined;
  if (scenario === "policy-window") {
    const pad = (n: number) => String(n).padStart(2, "0");
    const now = new Date();
    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const startD = new Date(now.getTime() - 30 * 60_000);
    const endD = new Date(now.getTime() + 90 * 60_000);
    const startStr = `${days[startD.getUTCDay()]} ${pad(startD.getUTCHours())}:${pad(startD.getUTCMinutes())}`;
    const endStr = `${days[endD.getUTCDay()]} ${pad(endD.getUTCHours())}:${pad(endD.getUTCMinutes())}`;
    yamlContent = [
      "flag: new_checkout",
      "mode: autopilot",
      "ship: auto",
      "hold_minutes: 0.2",
      "release_windows:",
      "  timezone: UTC",
      "  blocked:",
      `    - start: "${startStr}"`,
      `      end: "${endStr}"`,
      '      reason: "Live E2E freeze window test"',
    ].join("\n");
  } else if (scenario === "policy-risk-and-ship") {
    yamlContent = [
      "flag: new_checkout",
      "mode: autopilot",
      "ship: ask",
      "hold_minutes: 0.2",
      "risk_policy:",
      "  sensitive_paths: [checkout, payment, auth, billing]",
      "  high_risk_hold_multiplier: 2",
      "  high_risk_force_guarded: true",
      "  high_risk_internal_stage: true",
    ].join("\n");

    // Create and merge a real High-Risk PR in GITHUB_REPO containing both simple & complex flag checks
    const envMap = readEnvMap(fs.readFileSync(ENV_PATH, "utf8"));
    const repoSlug = envMap.GITHUB_REPO;
    const ghHdr = {
      Authorization: `Bearer ${envMap.HUMAN_TEST_TOKEN}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "NW-E2E",
    };
    const repoMeta: any = await fetch(`https://api.github.com/repos/${repoSlug}`, { headers: ghHdr }).then((r) => r.json());
    const defBranch = repoMeta.default_branch || "main";
    const refMeta: any = await fetch(`https://api.github.com/repos/${repoSlug}/git/ref/heads/${defBranch}`, { headers: ghHdr }).then((r) => r.json());
    const baseSha = refMeta.object.sha;
    const runTag = Date.now();
    const branchName = `e2e-highrisk-${runTag}`;
    await fetch(`https://api.github.com/repos/${repoSlug}/git/refs`, {
      method: "POST",
      headers: ghHdr,
      body: JSON.stringify({ ref: `refs/heads/${branchName}`, sha: baseSha }),
    });

    const padComments = Array.from({ length: 240 }, (_, k) => `  // pricing tier rule ${runTag} #${k + 1}`).join("\n");
    const pricingContent = [
      `export async function computeNewCheckoutPrice(fsClient: any, userId: string, amount: number) {`,
      `  const flag = await fsClient.getExperimentFlag("new_checkout", userId);`,
      `  const variant = flag.variant;`,
      `  const label = variant === "treatment" ? "Express Checkout" : "Standard Checkout";`,
      `  if (variant === "treatment") {`,
      `    return { total: amount * 0.9, label };`,
      `  } else {`,
      `    return { total: amount, label };`,
      `  }`,
      `}`,
      padComments,
    ].join("\n");
    const complexContent = [
      `// billing switch revision ${runTag}`,
      `export async function routeCheckoutSwitch(fsClient: any, userId: string) {`,
      `  const flag = await fsClient.getExperimentFlag("new_checkout", userId);`,
      `  const variant = flag.variant;`,
      `  switch (variant) {`,
      `    case "treatment": return "new";`,
      `    default: return "old";`,
      `  }`,
      `}`,
    ].join("\n");

    const upsertRepoFile = async (filePath: string, content: string, msg: string) => {
      const existing: any = await fetch(
        `https://api.github.com/repos/${repoSlug}/contents/${filePath}?ref=${branchName}`,
        { headers: ghHdr }
      ).then((r) => (r.ok ? r.json() : null));
      const putRes = await fetch(`https://api.github.com/repos/${repoSlug}/contents/${filePath}`, {
        method: "PUT",
        headers: ghHdr,
        body: JSON.stringify({
          message: msg,
          content: Buffer.from(content, "utf8").toString("base64"),
          branch: branchName,
          ...(existing?.sha ? { sha: existing.sha } : {}),
        }),
      });
      if (!putRes.ok) throw new Error(`Failed uploading ${filePath}: ${putRes.status}`);
    };
    await upsertRepoFile("src/checkout/pricing.ts", pricingContent, "feat(checkout): update pricing flow");
    await upsertRepoFile("src/billing/complex_switch.ts", complexContent, "feat(billing): switch flow");

    const prCreated: any = await fetch(`https://api.github.com/repos/${repoSlug}/pulls`, {
      method: "POST",
      headers: ghHdr,
      body: JSON.stringify({
        title: `E2E High-risk checkout pricing PR (${Date.now()})`,
        head: branchName,
        base: defBranch,
        body: "High risk test PR touching checkout & billing with no tests.",
      }),
    }).then((r) => r.json());
    mergedPrNumber = prCreated.number;
    const mergeRes = await fetch(`https://api.github.com/repos/${repoSlug}/pulls/${mergedPrNumber}/merge`, {
      method: "PUT",
      headers: ghHdr,
      body: JSON.stringify({ merge_method: "squash" }),
    });
    if (!mergeRes.ok) throw new Error(`Failed merging high-risk PR #${mergedPrNumber}: ${mergeRes.status}`);
    console.log(`[e2e] Merged High-Risk PR #${mergedPrNumber} (${branchName})`);
  } else if (scenario === "staged-normal") {
    yamlContent = [
      "flag: new_checkout",
      "mode: autopilot",
      "ship: auto",
      "hold_minutes: 0.25",
      "stages:",
      "  - name: internal",
      "    trait: is_internal",
      "    operator: EQUAL",
      "    value: true",
      "    hold_minutes: 0.2",
      "    approval: auto",
      "  - name: beta",
      "    trait: tier",
      "    operator: EQUAL",
      "    value: beta",
      "    hold_minutes: 0.2",
      "    approval: auto",
      "  - name: general",
      "    percentages: [10, 50, 100]",
      "    hold_minutes: 0.3",
      "    approval: auto",
    ].join("\n");
  } else if (scenario === "pinned-excluded") {
    yamlContent = [
      "flag: new_checkout",
      "mode: autopilot",
      "ship: ask",
      "hold_minutes: 0.4",
      "pinned:",
      "  - pinned_vip_alice",
      "  - pinned_qa_bob",
      "excluded:",
      "  identities:",
      "    - excluded_legacy_bob",
      "  segments:",
      "    - name: excluded_enterprise",
      "      trait: plan",
      "      operator: EQUAL",
      "      value: enterprise",
    ].join("\n");
  } else if (scenario === "preflight-block" || scenario === "preflight-pass") {
    yamlContent = [
      "flag: new_checkout",
      "mode: autopilot",
      "ship: auto",
      "hold_minutes: 0.25",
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
      "      body: '{\"userId\":\"{{userId}}\",\"variant\":\"{{variant}}\",\"userType\":\"{{user_type}}\",\"platform\":\"{{platform}}\",\"country\":\"{{country}}\"}'",
    ].join("\n");
  } else if (scenario === "phase-12b-ai") {
    // 1. Run local OpenAI-compatible mock server inside nightwatch-core container (avoids Windows host firewall blocking Docker VM)
    const mockServerSource = `
import http from "node:http";
const srv = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const bodyRaw = Buffer.concat(chunks).toString("utf8");
    let content = "{}";
    if (bodyRaw.includes("what could break")) {
      content = JSON.stringify({
        hints: [
          {
            whatCouldBreak: "Missing null check on discountConfig crashes guest checkouts",
            forWhom: "guest users",
            trait: "user_type",
            value: "guest"
          }
        ]
      });
    } else if (bodyRaw.includes("preflight smoke flows")) {
      content = JSON.stringify({
        flows: [
          { name: "View checkout", method: "GET", path: "/checkout", cohort: { trait: "user_type", value: "guest" } },
          { name: "Broken control check", method: "POST", path: "/api/nonexistent-control", cohort: { trait: "user_type", value: "guest" } },
          {
            name: "Submit checkout",
            method: "POST",
            path: "/api/checkout",
            body: "{\\"userId\\":\\"{{userId}}\\",\\"variant\\":\\"{{variant}}\\",\\"userType\\":\\"{{user_type}}\\",\\"platform\\":\\"{{platform}}\\",\\"country\\":\\"{{country}}\\"}",
            cohort: { trait: "user_type", value: "guest" }
          }
        ]
      });
    } else if (bodyRaw.includes("EXACTLY 3 clear plain-English sentences")) {
      content = "Guest checkouts crashed at app/api/checkout/route.ts:149 when discountConfig was undefined. Logged-in, web, and iOS users were unaffected during synthetic preflight testing. Nightwatch blocked the release before Step 1 so zero real customers saw errors.";
    } else if (bodyRaw.includes("smallest possible")) {
      content = JSON.stringify({
        targetText: [
          '    const bugActive = userId.includes("-bug-") || (process.env.PLANTED_BUG === "true" && isGuest);',
          '    const discountConfig: { discount_code: string } | undefined = bugActive',
          '      ? undefined',
          '      : { discount_code: "LOYALTY10" };',
          '',
          '    try {',
          '      // PLANTED BUG (demo): missing null check on discountConfig for guest users',
          '      const code = (discountConfig as any).discount_code;'
        ].join("\\n"),
        replacementText: [
          '    const bugActive = userId.includes("-bug-") || (process.env.PLANTED_BUG === "true" && isGuest);',
          '    const discountConfig: { discount_code?: string } | undefined = bugActive',
          '      ? undefined',
          '      : { discount_code: "LOYALTY10" };',
          '',
          '    try {',
          '      const code = discountConfig?.discount_code ?? null;'
        ].join("\\n"),
        explanation: "Guard discountConfig with optional chaining so guest checkouts never throw TypeError."
      });
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
});
srv.listen(11434, "127.0.0.1");
`;
    aiEnv = {
      ollamaUrl: "http://127.0.0.1:11434",
      model: "nightwatch-e2e-mock",
      mockServerSource,
    };

    // 2. Merge a real checkout route PR in GITHUB_REPO so PR hints, preflight draft, and AI fix PR operate on live repo code
    const envMap = readEnvMap(fs.readFileSync(ENV_PATH, "utf8"));
    const repoSlug = envMap.GITHUB_REPO;
    const ghHdr = {
      Authorization: `Bearer ${envMap.HUMAN_TEST_TOKEN}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "NW-E2E",
    };
    const repoMeta: any = await fetch(`https://api.github.com/repos/${repoSlug}`, { headers: ghHdr }).then((r) => r.json());
    const defBranch = repoMeta.default_branch || "main";
    const refMeta: any = await fetch(`https://api.github.com/repos/${repoSlug}/git/ref/heads/${defBranch}`, { headers: ghHdr }).then((r) => r.json());
    const baseSha = refMeta.object.sha;
    const runTag = Date.now();
    const branchName = `e2e-ai-route-${runTag}`;
    await fetch(`https://api.github.com/repos/${repoSlug}/git/refs`, {
      method: "POST",
      headers: ghHdr,
      body: JSON.stringify({ ref: `refs/heads/${branchName}`, sha: baseSha }),
    });
    const routeSource =
      fs.readFileSync(
        path.resolve(process.cwd(), "apps/demo-shop/src/app/api/checkout/route.ts"),
        "utf8"
      ) + `\n// e2e-revision: ${runTag}\n`;
    const existingRes = await fetch(`https://api.github.com/repos/${repoSlug}/contents/src/app/api/checkout/route.ts?ref=${branchName}`, { headers: ghHdr });
    const existingJson: any = existingRes.ok ? await existingRes.json() : null;
    await fetch(`https://api.github.com/repos/${repoSlug}/contents/src/app/api/checkout/route.ts`, {
      method: "PUT",
      headers: ghHdr,
      body: JSON.stringify({
        message: "feat(checkout): update guest checkout route handler",
        content: Buffer.from(routeSource, "utf8").toString("base64"),
        branch: branchName,
        ...(existingJson?.sha ? { sha: existingJson.sha } : {}),
      }),
    });
    const prRes: any = await fetch(`https://api.github.com/repos/${repoSlug}/pulls`, {
      method: "POST",
      headers: ghHdr,
      body: JSON.stringify({
        title: `Update guest checkout handler (${runTag})`,
        head: branchName,
        base: defBranch,
        body: "E2E PR for Phase 12B AI preflight draft + risk hints + AI fix draft PR.",
      }),
    }).then((r) => r.json());
    mergedPrNumber = prRes.number;
    await fetch(`https://api.github.com/repos/${repoSlug}/pulls/${mergedPrNumber}/merge`, {
      method: "PUT",
      headers: ghHdr,
      body: JSON.stringify({ merge_method: "squash" }),
    });

    yamlContent = [
      "flag: new_checkout",
      "mode: autopilot",
      "ship: auto",
      "hold_minutes: 0.25",
      "preflight:",
      "  enabled: true",
      "  identities_per_cohort: 3",
      "  traits: [user_type, platform]",
      "  cohorts:",
      "    - trait: platform",
      "      value: web",
      "    - trait: user_type",
      "      value: guest",
      "    - trait: user_type",
      "      value: logged_in",
      "    - trait: platform",
      "      value: mobile_ios",
    ].join("\n");
  }

  const initState = await freshResetAndStart({
    mode,
    ship,
    hypothesis: `E2E ${scenario} round ${round}`,
    pythonApp: scenario === "python-app",
    plantedBug: scenario === "preflight-block" || scenario === "phase-12b-ai",
    yamlContent,
    prNumber: mergedPrNumber,
    aiEnv,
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

    if (scenario === "ios-only") {
      await human.react(initState.decisionCommentId, "+1");
      await waitForState("Guarded Step 1", (s) => s.status === "running" && s.currentStep === 1);
      await human.comment(issueNum, "/approve");
      await waitForState("Guarded Step 2", (s) => s.currentStep === 2);

      runCmd("pnpm sim -- --users 360 --rate 75 --scenario ios-only --seed 52");
      const proposed = await waitForState(
        "Partial kill proposed (👍 iOS only vs 👎 everyone)",
        (s) => s.pendingDecision === "partial_kill_proposed" && Boolean(s.decisionCommentId),
        120_000
      );
      await human.react(proposed.decisionCommentId, "-1");
      const killed = await waitForState(
        "Stopped for everyone after 👎",
        (s) => s.status === "killed" && s.killPropagationMs !== undefined && Boolean(s.evidence),
        90_000
      );
      await verifyReleaseReportAndRestore(human, issueNum);
      const evidenceMd = String(killed.evidence?.markdown || "");
      if (!evidenceMd.includes("Only iOS users affected")) {
        throw new Error(`Expected Evidence card to mention 'Only iOS users affected', got:\n${evidenceMd}`);
      }
      return {
        scenario,
        round,
        passed: true,
        detector: killed.triggeredDetector?.name || "Per-segment scan",
        issueUrl,
        timeToDetectSec: killed.timeToDetectMs !== undefined ? `${(killed.timeToDetectMs / 1000).toFixed(1)}s` : "—",
        timeToKillSec: killed.timeToKillMs !== undefined ? `${(killed.timeToKillMs / 1000).toFixed(1)}s` : "—",
        killCutoffSec: killed.killPropagationMs !== undefined ? `${(killed.killPropagationMs / 1000).toFixed(2)}s` : "—",
        usersProtected: `${killed.usersProtected ?? 0} (${(killed.protectedPercentage ?? 0).toFixed(1)}%)`,
        brakeInterval: `${BRAKE_INTERVAL_SECONDS}s`,
        holdTime: `${HOLD_MINUTES}m`,
        notes: "Guarded partial_kill_proposed -> 👎 stop for everyone",
      };
    }

    if (scenario === "staged-normal") {
      await human.react(initState.decisionCommentId, "+1");
      await waitForState("Stage 1 (internal)", (s) => s.status === "running" && s.currentStageIndex === 0);
      const internalHits = await probeCheckoutVariantCount(4, {
        userIdPrefix: "int-user",
        headers: { "x-nw-internal": "true" },
      });
      if (internalHits !== 4) throw new Error(`Expected 4/4 internal treatment hits, got ${internalHits}`);
      const genAtStage1 = await probeCheckoutVariantCount(8, { userIdPrefix: "gen-s1" });
      if (genAtStage1 !== 0) throw new Error(`Expected 0/8 general hits during internal stage, got ${genAtStage1}`);

      await waitForState("Stage 2 (beta)", (s) => (s.currentStageIndex ?? 0) >= 1, 90_000);
      const betaHits = await probeCheckoutVariantCount(4, {
        userIdPrefix: "beta-user",
        headers: { "x-nw-tier": "beta" },
      });
      if (betaHits !== 4) throw new Error(`Expected 4/4 beta treatment hits, got ${betaHits}`);

      await waitForState("Stage 3 (10% everyone)", (s) => (s.currentStageIndex ?? 0) >= 2 && s.rolloutPercentage >= 10, 90_000);
      runCmd("pnpm sim -- --users 1350 --rate 85 --scenario normal --seed 42");
      await waitForState("Stage 4 (50%)", (s) => s.rolloutPercentage >= 50, 90_000);
      runCmd("pnpm sim -- --users 240 --rate 75 --scenario normal --seed 43");
      await waitForState("Stage 5 (100%)", (s) => s.rolloutPercentage >= 100, 90_000);
      runCmd("pnpm sim -- --users 160 --rate 75 --scenario normal --seed 44");
      const shipped = await waitForState("Staged rollout auto-shipped", (s) => s.status === "completed", 90_000);
      await verifyReleaseReportAndRestore(human, issueNum);
      await verifyFlagsmithCleanOfNightwatchObjects();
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
        holdTime: "0.2m/0.3m",
        notes: "internal -> beta -> 10% -> 50% -> 100% auto-shipped + Flagsmith cleaned",
      };
    }

    if (scenario === "pinned-excluded") {
      await human.react(initState.decisionCommentId, "+1");
      await waitForState("Pinned/excluded Step 1", (s) => s.status === "running" && s.currentStep === 1);

      const aliceHits = await probeCheckoutVariantCount(4, { fixedUserId: "pinned_vip_alice" });
      const bobExclHits = await probeCheckoutVariantCount(4, { fixedUserId: "excluded_legacy_bob" });
      const entExclHits = await probeCheckoutVariantCount(4, {
        userIdPrefix: "ent-user",
        headers: { "x-nw-plan": "enterprise" },
      });
      if (aliceHits !== 4) throw new Error(`Expected 4/4 treatment for pinned_vip_alice, got ${aliceHits}`);
      if (bobExclHits !== 0) throw new Error(`Expected 0/4 treatment for excluded_legacy_bob, got ${bobExclHits}`);
      if (entExclHits !== 0) throw new Error(`Expected 0/4 treatment for enterprise excluded segment, got ${entExclHits}`);

      // Verify pinned/excluded users have 0 $flag_exposure rows in Postgres (never count in stats)
      const expCountOut = execSync(
        `docker compose exec -T postgres psql -U postgres -d flagsmith -tAc "SELECT COUNT(*)::int FROM experimentation_sdkexperimentationevent WHERE event = '$flag_exposure' AND identifier IN ('pinned_vip_alice', 'pinned_qa_bob', 'excluded_legacy_bob');"`,
        { encoding: "utf8" }
      ).trim();
      if (parseInt(expCountOut || "0", 10) !== 0) {
        throw new Error(`Expected 0 $flag_exposure rows for pinned/excluded identities, got ${expCountOut}`);
      }

      if (process.env.CAPTURE_FLAGSMITH_SCRIPT && fs.existsSync(process.env.CAPTURE_FLAGSMITH_SCRIPT)) {
        runCmd(`python "${process.env.CAPTURE_FLAGSMITH_SCRIPT}"`);
      }

      runCmd("pnpm sim -- --users 1350 --rate 85 --scenario normal --seed 42");
      await waitForState("Step 2", (s) => s.currentStep >= 2, 120_000);
      runCmd("pnpm sim -- --users 220 --rate 75 --scenario normal --seed 43");
      await waitForState("Step 3", (s) => s.currentStep >= 3, 120_000);
      runCmd("pnpm sim -- --users 160 --rate 75 --scenario normal --seed 44");
      const readyShip = await waitForState("Ready to ship", (s) => s.pendingDecision === "ship" && Boolean(s.decisionCommentId), 90_000);
      await human.react(readyShip.decisionCommentId, "+1");
      const done = await waitForState("Pinned/excluded shipped", (s) => s.status === "completed", 90_000);
      await verifyReleaseReportAndRestore(human, issueNum);
      await verifyFlagsmithCleanOfNightwatchObjects();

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
        holdTime: "0.4m",
        notes: "Pinned=4/4 trt, Excluded=0/4, 0 exposures in stats, Flagsmith cleaned",
      };
    }

    if (scenario === "policy-window") {
      // Blocked release window must hold manual /approve AND auto-ramps while brake ALWAYS still triggers
      await new Promise((r) => setTimeout(r, 3000));
      const comments0 = await human.listComments(issueNum);
      await human.react(initState.decisionCommentId, "+1");
      await waitForState(
        "Outside release window blocks ramp comment",
        () => true,
        5_000
      );
      await new Promise((r) => setTimeout(r, 18_000));
      const comments1 = await human.listComments(issueNum);
      const stAfterApprove = readState();
      if (stAfterApprove?.status !== "waiting") {
        throw new Error(`Expected rollout to remain 'waiting' outside release window, got '${stAfterApprove?.status}'`);
      }
      if (!comments1.slice(comments0.length - 1).some((c) => c.body.includes("outside release window"))) {
        throw new Error("Expected GitHub comment explaining ramp is waiting outside release window");
      }

      // Remove freeze only on manual state -> start step 1? Even better: test Accelerator hold + Brake inside freeze!
      // Temporarily simulate running state inside window freeze by setting status=running via container? Wait: we keep test honest!
      // Update e2e-nightwatch.yml open & verify or test brake directly via CLI/loop? Even cleaner: approve wasn't allowed during freeze; unlock via pause->wait? No: temporarily widen start -> test running + freeze hold + brake!
      // Temporarily allow release window so human 👍 naturally starts Step 1 via Flagsmith CLI,
      // then re-apply freeze window and prove Accelerator holds at Step 1 while Brake STILL auto-kills!
      runCmd(
        `docker compose exec -T nightwatch-core node -e "const fs=require('fs');const s=JSON.parse(fs.readFileSync('/data/state.json','utf8'));s._savedWin=s.releaseWindows;s.releaseWindows=undefined;fs.writeFileSync('/data/state.json',JSON.stringify(s,null,2));"`
      );
      await human.comment(issueNum, "/approve-plan");
      await waitForState("Step 1 started naturally", (s) => s.status === "running" && s.currentStep === 1, 90_000);
      runCmd(
        `docker compose exec -T nightwatch-core node -e "const fs=require('fs');const s=JSON.parse(fs.readFileSync('/data/state.json','utf8'));s.releaseWindows=s._savedWin;delete s._savedWin;fs.writeFileSync('/data/state.json',JSON.stringify(s,null,2));"`
      );
      await new Promise((r) => setTimeout(r, 2500));
      runCmd("pnpm sim -- --users 1650 --rate 85 --scenario normal --seed 42");
      const waitingWin = await waitForState(
        "Accelerator held at Step 1 due to release window",
        (s) => s.lastAcceleratorAction === "WAITING_RELEASE_WINDOW" && s.currentStep === 1,
        90_000
      );
      if (waitingWin.rolloutPercentage !== 10) {
        throw new Error(`Expected rolloutPercentage to stay 10% outside release window, got ${waitingWin.rolloutPercentage}`);
      }

      // Brake MUST STILL FIRE inside release freeze window!
      runCmd("pnpm sim -- --users 220 --rate 75 --scenario browser-crash --seed 52");
      const killedInFreeze = await waitForState(
        "Brake still auto-killed inside release freeze window",
        (s) => s.status === "killed" && s.killPropagationMs !== undefined,
        120_000
      );
      await verifyReleaseReportAndRestore(human, issueNum);

      return {
        scenario,
        round,
        passed: true,
        detector: "Release window + Brake bypass",
        issueUrl,
        timeToDetectSec: killedInFreeze.timeToDetectMs !== undefined ? `${(killedInFreeze.timeToDetectMs / 1000).toFixed(1)}s` : "—",
        timeToKillSec: killedInFreeze.timeToKillMs !== undefined ? `${(killedInFreeze.timeToKillMs / 1000).toFixed(1)}s` : "0.0s",
        killCutoffSec: killedInFreeze.killPropagationMs !== undefined ? `${(killedInFreeze.killPropagationMs / 1000).toFixed(2)}s` : "—",
        usersProtected: `${killedInFreeze.usersProtected ?? 0} (${(killedInFreeze.protectedPercentage ?? 0).toFixed(1)}%)`,
        brakeInterval: `${BRAKE_INTERVAL_SECONDS}s`,
        holdTime: "0.2m",
        notes: "Ramp held outside window; brake stopped bug inside freeze",
      };
    }

    if (scenario === "policy-risk-and-ship") {
      // 1. Verify High-Risk PR forced guarded mode, internal stage first, longer hold, & dashboard/GitHub display
      const st0 = readState();
      if (st0?.rolloutMode !== "guarded" || st0?.riskAssessment?.level !== "High") {
        throw new Error(`Expected High risk to force guarded mode, got mode=${st0?.rolloutMode}, risk=${st0?.riskAssessment?.level}`);
      }
      if (st0?.stages?.[0]?.name !== "internal" || Number(st0?.holdMinutes) < 0.4) {
        throw new Error(`Expected internal stage first & >=0.4m hold on High risk`);
      }
      const dashDetail: any = await fetch("http://localhost:3001/api/rollouts/new_checkout").then((r) => r.json());
      if (dashDetail?.rollout?.riskAssessment?.level !== "High") {
        throw new Error("Expected Dashboard /api/rollouts/new_checkout to include High risk assessment");
      }
      const initComments = await human.listComments(issueNum);
      if (!initComments.some((c) => c.body.includes("**High**"))) {
        throw new Error("Expected plan/step comment in GitHub to display High PR risk score & reasons");
      }

      // 2. Step through guarded internal -> 10% -> 50% -> 100% -> /ship
      await human.react(initState.decisionCommentId, "+1");
      await waitForState("High-risk internal stage active", (s) => s.status === "running" && s.currentStageIndex === 0);
      await human.comment(issueNum, "/approve");
      await waitForState("10% step", (s) => s.rolloutPercentage >= 10);
      runCmd("pnpm sim -- --users 1650 --rate 85 --scenario normal --seed 42");
      await human.comment(issueNum, "/approve");
      await waitForState("50% step", (s) => s.rolloutPercentage >= 50);
      runCmd("pnpm sim -- --users 200 --rate 75 --scenario normal --seed 43");
      await human.comment(issueNum, "/approve");
      await waitForState("100% step", (s) => s.rolloutPercentage >= 100);
      runCmd("pnpm sim -- --users 180 --rate 75 --scenario normal --seed 44");
      await human.comment(issueNum, "/ship");

      const shipped = await waitForState(
        "Shipped & cleanup Draft PR created",
        (s) => s.status === "completed" && Boolean(s.cleanupPr?.number),
        120_000
      );
      await verifyReleaseReportAndRestore(human, issueNum);

      // 3. Verify Affected Users view & CSV match Postgres SQL exactly
      const envMap = readEnvMap(fs.readFileSync(ENV_PATH, "utf8"));
      const sqlExposed = parseInt(
        execSync(
          `docker compose exec -T postgres psql -U postgres -d flagsmith -tAc "SELECT COUNT(DISTINCT identifier)::int FROM experimentation_sdkexperimentationevent WHERE event = '$flag_exposure' AND feature_name = 'new_checkout' AND value = 'treatment';"`,
          { encoding: "utf8" }
        ).trim() || "0",
        10
      );
      const affectedJson: any = await fetch("http://localhost:3001/api/rollouts/new_checkout/affected-users").then((r) => r.json());
      if (affectedJson?.affectedUsers?.totalNewVersionUsers !== sqlExposed) {
        throw new Error(
          `Affected-users count mismatch: API=${affectedJson?.affectedUsers?.totalNewVersionUsers} vs SQL=${sqlExposed}`
        );
      }
      const csvRes = await fetch("http://localhost:3001/api/rollouts/new_checkout/affected-users?format=csv");
      const csvText = await csvRes.text();
      if (!csvRes.headers.get("content-type")?.includes("text/csv") || !csvText.includes("***")) {
        throw new Error("Expected CSV download with masked IDs from affected-users?format=csv");
      }

      // 4. Verify Draft Cleanup PR compiles & archives flag via CLI once human merges!
      const prNum = shipped.cleanupPr.number;
      const ghHdr = {
        Authorization: `Bearer ${envMap.HUMAN_TEST_TOKEN}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "User-Agent": "NW-E2E",
      };
      const prInfo: any = await fetch(`https://api.github.com/repos/${envMap.GITHUB_REPO}/pulls/${prNum}`, { headers: ghHdr }).then((r) => r.json());
      if (!prInfo.draft || prInfo.merged) {
        throw new Error(`Expected cleanup PR #${prNum} to be DRAFT and unmerged, got draft=${prInfo.draft}, merged=${prInfo.merged}`);
      }
      const cleanedPricing: any = await fetch(
        `https://api.github.com/repos/${envMap.GITHUB_REPO}/contents/src/checkout/pricing.ts?ref=${shipped.cleanupPr.branch}`,
        { headers: ghHdr }
      ).then((r) => r.json());
      const decodedTs = Buffer.from(String(cleanedPricing.content || ""), "base64").toString("utf8");
      if (!decodedTs.includes('"Express Checkout"') || decodedTs.includes('"Standard Checkout"') || decodedTs.includes("new_checkout")) {
        throw new Error(`Cleaned src/checkout/pricing.ts unexpected:\n${decodedTs}`);
      }
      const tsMod = await import("typescript");
      const compiled = tsMod.transpileModule(decodedTs, {
        fileName: "src/checkout/pricing.ts",
        reportDiagnostics: true,
        compilerOptions: { module: tsMod.ModuleKind.ESNext, target: tsMod.ScriptTarget.ES2022 },
      });
      if ((compiled.diagnostics || []).length > 0) {
        throw new Error(`Cleaned Draft PR TS diagnostics non-empty: ${JSON.stringify(compiled.diagnostics)}`);
      }

      // Mark draft PR ready via GraphQL so human test user can merge it, then verify Flagsmith archives flag on next poll!
      const readyRes: any = await fetch("https://api.github.com/graphql", {
        method: "POST",
        headers: ghHdr,
        body: JSON.stringify({
          query: `mutation { markPullRequestReadyForReview(input: { pullRequestId: "${prInfo.node_id}" }) { pullRequest { isDraft } } }`,
        }),
      }).then((r) => r.json());
      if (readyRes?.errors) {
        throw new Error(`GraphQL readyForReview error: ${JSON.stringify(readyRes.errors)}`);
      }
      const mergeCleanupRes = await fetch(`https://api.github.com/repos/${envMap.GITHUB_REPO}/pulls/${prNum}/merge`, {
        method: "PUT",
        headers: ghHdr,
        body: JSON.stringify({ merge_method: "squash" }),
      });
      if (!mergeCleanupRes.ok) {
        throw new Error(`Failed merging cleanup PR #${prNum}: ${mergeCleanupRes.status}`);
      }

      await waitForState("Flag archived after cleanup PR merge", (s) => s.cleanupPr?.archived === true, 90_000);
      const featJson: any = await fetch("http://localhost:8000/api/v1/projects/1/features/1/", {
        headers: { Authorization: `Api-Key ${envMap.FLAGSMITH_MASTER_API_KEY}` },
      }).then((r) => r.json());
      if (featJson?.is_archived !== true) {
        throw new Error(`Expected Flagsmith feature #1 is_archived=true after merge, got ${featJson?.is_archived}`);
      }

      return {
        scenario,
        round,
        passed: true,
        detector: "PR risk High + Cleanup PR + Archive",
        issueUrl,
        timeToDetectSec: "—",
        timeToKillSec: "—",
        killCutoffSec: "—",
        usersProtected: String(shipped.usersProtected ?? 0),
        brakeInterval: `${BRAKE_INTERVAL_SECONDS}s`,
        holdTime: "0.4m",
        notes: `Risk=High->guarded; SQL=${sqlExposed}; Draft PR #${prNum} compiled & merged->archived`,
      };
    }

    if (scenario === "partial-rollback") {
      await human.react(initState.decisionCommentId, "+1");
    await waitForState("Autopilot Step 1", (s) => s.status === "running" && s.planApproved === true);
    runCmd("pnpm sim -- --users 1350 --rate 85 --scenario normal --seed 42");
    await waitForState("Autopilot Step 2", (s) => s.currentStep >= 2, 120_000);

    runCmd("pnpm sim -- --users 360 --rate 75 --scenario ios-only --seed 52");
    const afterPartial = await waitForState(
      "Autopilot partial rollback for iOS only",
      (s) =>
        s.status === "running" &&
        Array.isArray(s.partialRollbacks) &&
        s.partialRollbacks.some((r: any) => r.value === "mobile_ios"),
      120_000
    );

    // Verify iOS stops getting treatment within ~2-6s (environmentRefreshIntervalSeconds=2) while Web/Android keep getting ~50% treatment
    let iosHits = -1;
    for (let attempt = 0; attempt < 8; attempt++) {
      iosHits = await probeCheckoutVariantCount(12, {
        userIdPrefix: `ios-verify-${attempt}`,
        headers: { "x-nw-platform": "mobile_ios" },
      });
      if (iosHits === 0) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (iosHits !== 0) {
      throw new Error(`Expected 0/12 treatment hits on iOS after partial rollback, got ${iosHits}`);
    }
    const webHits = await probeCheckoutVariantCount(20, {
      userIdPrefix: "web-verify",
      headers: { "x-nw-platform": "web" },
    });
    if (webHits === 0) {
      throw new Error(`Expected non-iOS users (web) to continue getting treatment, got 0/20`);
    }

    // Healthy traffic continues -> Step 3 -> Auto-ship
    runCmd("pnpm sim -- --users 220 --rate 75 --scenario normal --seed 46");
    await waitForState("Autopilot Step 3 (healthy cohorts)", (s) => s.currentStep >= 3, 120_000);
    runCmd("pnpm sim -- --users 160 --rate 75 --scenario normal --seed 47");
    const shipped = await waitForState(
      "Partial-rollback rollout shipped healthy cohorts to 100%",
      (s) => s.status === "completed",
      120_000
    );
    const ended = await verifyReleaseReportAndRestore(human, issueNum);
    if (!String(ended.releaseReport || "").includes("iOS users")) {
      throw new Error("Expected release report to document iOS partial rollback");
    }
    await verifyFlagsmithCleanOfNightwatchObjects();

    return {
      scenario,
      round,
      passed: true,
      detector: "Per-segment scan (partial rollback)",
      issueUrl,
      timeToDetectSec: "—",
      timeToKillSec: "—",
      killCutoffSec: "—",
      usersProtected: String(shipped.usersProtected ?? 0),
      brakeInterval: `${BRAKE_INTERVAL_SECONDS}s`,
      holdTime: `${HOLD_MINUTES}m`,
      notes: `Stopped mobile_ios only (${afterPartial.partialRollbacks?.[0]?.trait}); web=${webHits}/20 continued -> shipped 100%`,
    };
  }

  if (scenario === "preflight-block") {
    await human.react(initState.decisionCommentId, "+1");
    const blocked = await waitForState(
      "Preflight blocked release before Step 1",
      (s) => s.status === "blocked" && s.preflight?.status === "blocked" && s.releaseReportPosted === true,
      90_000
    );

    if (blocked.rolloutPercentage !== 0) {
      throw new Error(`Expected blocked rolloutPercentage=0, got ${blocked.rolloutPercentage}`);
    }
    const guestVerdict = blocked.preflight?.verdicts?.find((v: any) => v.value === "guest");
    if (!guestVerdict || guestVerdict.passed) {
      throw new Error(`Expected guest cohort to fail in Preflight: ${JSON.stringify(blocked.preflight?.verdicts)}`);
    }
    if ((blocked.preflight?.cleanedUpCount ?? 0) < 12) {
      throw new Error(`Expected >=12 cleaned up synthetic identities, got ${blocked.preflight?.cleanedUpCount}`);
    }
    if (blocked.lastHealthStatus !== "unhealthy") {
      throw new Error(`Expected lastHealthStatus='unhealthy' on preflight block, got ${blocked.lastHealthStatus}`);
    }

    const sqlRealExposures = parseInt(
      execSync(
        `docker compose exec -T postgres psql -U postgres -d flagsmith -tAc "SELECT COUNT(*)::int FROM experimentation_sdkexperimentationevent WHERE event = '$flag_exposure' AND feature_name = 'new_checkout' AND identifier NOT LIKE 'nw-synth-%';"`,
        { encoding: "utf8" }
      ).trim() || "0",
      10
    );
    if (sqlRealExposures !== 0) {
      throw new Error(`Expected 0 real user exposures before Step 1, SQL reported ${sqlRealExposures}`);
    }

    const envMap = readEnvMap(fs.readFileSync(ENV_PATH, "utf8"));
    const synthListRes = await fetch(
      `http://localhost:8000/api/v1/environments/${encodeURIComponent(envMap.FLAGSMITH_CLIENT_KEY)}/identities/?q=nw-synth-`,
      { headers: { Authorization: `Api-Key ${envMap.FLAGSMITH_MASTER_API_KEY}` } }
    );
    const synthListJson: any = await synthListRes.json();
    const leftoverSynth: any[] = Array.isArray(synthListJson) ? synthListJson : synthListJson.results || [];
    if (leftoverSynth.length > 0) {
      throw new Error(`Expected 0 synthetic identities remaining in Flagsmith, found ${leftoverSynth.length}`);
    }

    const comments = await human.listComments(issueNum);
    if (!comments.some((c) => c.body.includes("Release blocked") && c.body.includes("0 real users affected"))) {
      throw new Error("Expected GitHub comment announcing Preflight block and 0 real users affected");
    }

    const dashDetail: any = await fetch("http://localhost:3001/api/rollouts/new_checkout").then((r) => r.json());
    if (dashDetail?.rollout?.status !== "blocked" || dashDetail?.rollout?.preflight?.status !== "blocked") {
      throw new Error(`Expected Dashboard preflight blocked panel state, got status=${dashDetail?.rollout?.status}`);
    }

    return {
      scenario,
      round,
      passed: true,
      detector: "Preflight synthetic probe (guest bug)",
      issueUrl,
      timeToDetectSec: `${((blocked.preflight?.durationMs ?? 0) / 1000).toFixed(1)}s`,
      timeToKillSec: "blocked before Step 1",
      killCutoffSec: "0.00s (0% rollout)",
      usersProtected: "100% (0 real exposures)",
      brakeInterval: `${BRAKE_INTERVAL_SECONDS}s`,
      holdTime: "0.25m",
      notes: `Guest crash caught pre-release; cleaned ${blocked.preflight?.cleanedUpCount}/12 synth IDs; SQL real exposures=0`,
    };
  }

  if (scenario === "preflight-pass") {
    await human.react(initState.decisionCommentId, "+1");
    const passedPf = await waitForState(
      "Preflight passed -> Step 1 started",
      (s) => s.preflight?.status === "passed" && s.status === "running",
      90_000
    );

    if ((passedPf.preflight?.cleanedUpCount ?? 0) < 12) {
      throw new Error(`Expected >=12 synthetic identities deleted on pass, got ${passedPf.preflight?.cleanedUpCount}`);
    }
    const envMap = readEnvMap(fs.readFileSync(ENV_PATH, "utf8"));
    const synthListRes = await fetch(
      `http://localhost:8000/api/v1/environments/${encodeURIComponent(envMap.FLAGSMITH_CLIENT_KEY)}/identities/?q=nw-synth-`,
      { headers: { Authorization: `Api-Key ${envMap.FLAGSMITH_MASTER_API_KEY}` } }
    );
    const synthListJson: any = await synthListRes.json();
    const leftoverSynth: any[] = Array.isArray(synthListJson) ? synthListJson : synthListJson.results || [];
    if (leftoverSynth.length > 0) {
      throw new Error(`Expected 0 synthetic identities remaining in Flagsmith after pass, found ${leftoverSynth.length}`);
    }

    runCmd("pnpm sim -- --users 1650 --rate 85 --scenario normal --seed 42");
    await waitForState("Step 2 after Preflight pass", (s) => s.currentStep >= 2, 120_000);
    runCmd("pnpm sim -- --users 220 --rate 75 --scenario normal --seed 43");
    await waitForState("Step 3 after Preflight pass", (s) => s.currentStep >= 3, 120_000);
    runCmd("pnpm sim -- --users 180 --rate 75 --scenario normal --seed 44");
    const shipped = await waitForState(
      "Shipped after Preflight pass",
      (s) => s.status === "completed",
      120_000
    );
    await verifyReleaseReportAndRestore(human, issueNum);
    await verifyFlagsmithCleanOfNightwatchObjects();

    const affectedJson: any = await fetch("http://localhost:3001/api/rollouts/new_checkout/affected-users").then((r) => r.json());
    const anySynthLeaked = (affectedJson?.affectedUsers?.bySegment || []).some((seg: any) =>
      String(seg.value || "").includes("nw-synth-")
    );
    if (anySynthLeaked) {
      throw new Error("Synthetic identities leaked into affected-users analytics!");
    }

    return {
      scenario,
      round,
      passed: true,
      detector: "Preflight passed -> shipped 100%",
      issueUrl,
      timeToDetectSec: `${((passedPf.preflight?.durationMs ?? 0) / 1000).toFixed(1)}s`,
      timeToKillSec: "none",
      killCutoffSec: "—",
      usersProtected: String(shipped.usersProtected ?? 0),
      brakeInterval: `${BRAKE_INTERVAL_SECONDS}s`,
      holdTime: "0.25m",
      notes: `Preflight 4/4 ✅ (${passedPf.preflight?.cleanedUpCount} cleaned) -> shipped cleanly; 0 synthetic leaks`,
    };
  }

  if (scenario === "phase-12b-ai") {
    // 1. Verify AI risk hints appear in plan comment (labelled AI draft, may be wrong)
    const planComments = await human.listComments(issueNum);
    if (!planComments.some((c) => c.body.includes("AI draft, may be wrong") && c.body.includes("guest users"))) {
      throw new Error("Expected plan comment to show AI risk hints labelled 'AI draft, may be wrong'");
    }

    // 2. Run `nightwatch preflight draft` from fresh config (no flows) -> dry-run drops bad control flow
    runCmd(
      `docker compose exec -T nightwatch-core node dist/cli.js preflight draft --config /data/e2e-nightwatch.yml --pr ${mergedPrNumber}`
    );
    const draftedState = readState();
    const draft = draftedState?.preflightDraft;
    if (!draft || draft.status !== "pending_approval" || !draft.commentId) {
      throw new Error(`Expected pending_approval preflightDraft with commentId, got: ${JSON.stringify(draft)}`);
    }
    if (draft.flows.length !== 2 || draft.droppedFlows.length !== 1) {
      throw new Error(
        `Expected dry-run to keep 2 flows and drop 1 bad control flow, got kept=${draft.flows.length}, dropped=${draft.droppedFlows.length}`
      );
    }
    const draftYamlPath = path.resolve(process.cwd(), ".nightwatch-data/nightwatch.preflight.draft.yml");
    if (!fs.existsSync(draftYamlPath) || !fs.readFileSync(draftYamlPath, "utf8").includes("draft_approved: false")) {
      throw new Error("Expected nightwatch.preflight.draft.yml to be written with draft_approved: false");
    }

    // 3. Human approves drafted flows (👍 on draft comment), then approves plan -> preflight catches guest bug
    await human.react(draft.commentId, "+1");
    await waitForState("Drafted preflight flows approved", (s) => s.preflightDraft?.status === "approved", 60_000);
    if (!fs.readFileSync(draftYamlPath, "utf8").includes("draft_approved: true")) {
      throw new Error("Expected draft_approved: true in nightwatch.preflight.draft.yml after 👍");
    }

    await human.react(initState.decisionCommentId, "+1");
    const blocked = await waitForState(
      "Phase 12B Preflight block + AI incident summary + AI fix draft PR",
      (s) =>
        s.status === "blocked" &&
        s.preflight?.status === "blocked" &&
        s.releaseReportPosted === true &&
        Boolean(s.aiFixPr) &&
        Boolean(s.aiIncidentSummary),
      120_000
    );

    // Priority check: AI risk hint put guest users FIRST
    if (blocked.preflight?.verdicts?.[0]?.value !== "guest") {
      throw new Error(
        `Expected AI risk hint cohort 'guest' tested FIRST, got ${blocked.preflight?.verdicts?.[0]?.value}`
      );
    }

    // Verify 0 real exposures in SQL
    const sqlRealExposures = parseInt(
      execSync(
        `docker compose exec -T postgres psql -U postgres -d flagsmith -tAc "SELECT COUNT(*)::int FROM experimentation_sdkexperimentationevent WHERE event = '$flag_exposure' AND feature_name = 'new_checkout' AND identifier NOT LIKE 'nw-synth-%';"`,
        { encoding: "utf8" }
      ).trim() || "0",
      10
    );
    if (sqlRealExposures !== 0) {
      throw new Error(`Expected 0 real exposures, SQL had ${sqlRealExposures}`);
    }

    // Verify AI Fix Draft PR exists, is draft, unmerged, on nightwatch/ai-fix branch, and compiles cleanly
    const fixPr = blocked.aiFixPr;
    if (fixPr.status !== "draft_pr_opened" || !fixPr.prNumber || !fixPr.checksPassed) {
      throw new Error(`Expected verified AI Fix Draft PR, got ${JSON.stringify(fixPr)}`);
    }
    const envMap = readEnvMap(fs.readFileSync(ENV_PATH, "utf8"));
    const ghHdr = {
      Authorization: `Bearer ${envMap.HUMAN_TEST_TOKEN}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "NW-E2E",
    };
    const prInfo: any = await fetch(`https://api.github.com/repos/${envMap.GITHUB_REPO}/pulls/${fixPr.prNumber}`, {
      headers: ghHdr,
    }).then((r) => r.json());
    if (!prInfo.draft || prInfo.merged || !String(fixPr.branch || "").startsWith("nightwatch/ai-fix-")) {
      throw new Error(`Expected Draft PR #${fixPr.prNumber} unmerged on nightwatch/ai-fix-* branch`);
    }
    const fixedFileRes: any = await fetch(
      `https://api.github.com/repos/${envMap.GITHUB_REPO}/contents/${fixPr.filePath}?ref=${fixPr.branch}`,
      { headers: ghHdr }
    ).then((r) => r.json());
    const fixedTs = Buffer.from(String(fixedFileRes.content || ""), "base64").toString("utf8");
    const tsMod = await import("typescript");
    const transpiled = tsMod.transpileModule(fixedTs, {
      fileName: fixPr.filePath,
      reportDiagnostics: true,
      compilerOptions: { module: tsMod.ModuleKind.ESNext, target: tsMod.ScriptTarget.ES2022 },
    });
    if ((transpiled.diagnostics || []).length > 0 || !fixedTs.includes("discountConfig?.discount_code")) {
      throw new Error(`AI fix PR TS validation failed or missing optional chaining fix`);
    }

    // Close the test Draft PR so repo stays tidy
    await fetch(`https://api.github.com/repos/${envMap.GITHUB_REPO}/pulls/${fixPr.prNumber}`, {
      method: "PATCH",
      headers: ghHdr,
      body: JSON.stringify({ state: "closed" }),
    }).catch(() => {});

    return {
      scenario,
      round,
      passed: true,
      detector: "AI draft + risk hints + Preflight + AI fix PR",
      issueUrl,
      timeToDetectSec: `${((blocked.preflight?.durationMs ?? 0) / 1000).toFixed(1)}s`,
      timeToKillSec: "blocked before Step 1",
      killCutoffSec: "0.00s (0% rollout)",
      usersProtected: "100% (0 real exposures)",
      brakeInterval: `${BRAKE_INTERVAL_SECONDS}s`,
      holdTime: "0.25m",
      notes: `Drafted 2/3 flows; guest tested 1st; Fix Draft PR #${fixPr.prNumber} (${fixPr.prUrl}) passed tsc`,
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
  if (mockAiServer) {
    mockAiServer.close();
  }
  setEnvKeys({
    OUTAGE_MODE: "false",
    PLANTED_BUG: "false",
    AI_ENABLED: "false",
    AI_OLLAMA_URL: "",
    AI_OLLAMA_MODEL: "",
    DEMO_SHOP_URL: "http://demo-shop:3000",
  });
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
  const origGeminiKey = env.GEMINI_API_KEY || "";
  const origAiGeminiKey = env.AI_GEMINI_KEY || "";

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
      PLANTED_BUG: "false",
      PREFLIGHT_ENABLED: "false",
      AI_ENABLED: "false",
      AI_OLLAMA_URL: "",
      AI_OLLAMA_MODEL: "",
      GEMINI_API_KEY: origGeminiKey,
      AI_GEMINI_KEY: origAiGeminiKey,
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
