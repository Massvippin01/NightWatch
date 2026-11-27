import { spawnSync, execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Presenter-driven demo orchestrator (`pnpm demo`) with deterministic seed (--seed 42).
 * Plain `pnpm demo` waits for human GitHub 👍 / 👎 reactions.
 * Passing `--auto-approve` uses test-only `HUMAN_TEST_TOKEN` for unattended runs.
 */

const SEED = 42;
const AUTO_APPROVE = process.argv.includes("--auto-approve");

function resolveStatePath(): string {
  if (process.env.STATE_FILE_PATH) return process.env.STATE_FILE_PATH;
  const envFile = path.resolve(process.cwd(), ".env");
  if (fs.existsSync(envFile)) {
    const m = fs.readFileSync(envFile, "utf8").match(/^STATE_FILE_PATH=(.+)$/m);
    if (m && m[1].trim()) {
      return path.resolve(process.cwd(), m[1].trim());
    }
  }
  return path.resolve(process.cwd(), ".nightwatch-state.json");
}

const STATE_PATH = resolveStatePath();

const ENV_PATH = path.resolve(process.cwd(), ".env");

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

async function waitHttpHealthy(url: string, label: string) {
  for (let i = 0; i < 45; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`${label} did not become healthy at ${url}`);
}

function run(cmd: string) {
  console.log(`\n$ ${cmd}`);
  execSync(cmd, { stdio: "inherit" });
}

function readState(): any | null {
  if (!fs.existsSync(STATE_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
  } catch {
    return null;
  }
}

async function postAutoReaction(
  token: string,
  repo: string,
  commentId: number,
  content: "+1" | "-1"
): Promise<void> {
  const res = await fetch(
    `https://api.github.com/repos/${repo}/issues/comments/${commentId}/reactions`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ content }),
    }
  );
  if (!res.ok) {
    throw new Error(`Failed to post auto reaction ${content} (${res.status}): ${await res.text()}`);
  }
}

async function waitForStep(
  targetStep: number,
  label: string,
  autoCfg?: { token: string; repo: string; reacted: Set<number> }
) {
  console.log(`\n=============================================================`);
  console.log(
    autoCfg
      ? `🤖 AUTO-APPROVE: posting 👍 via HUMAN_TEST_TOKEN (${label})...`
      : `👉 PRESENTER CUE: 👍 now in the GitHub issue (${label})!`
  );
  console.log(`Waiting for approval via GitHub...`);
  console.log(`=============================================================\n`);

  while (true) {
    const s = readState();
    if (
      autoCfg &&
      s?.decisionCommentId &&
      !autoCfg.reacted.has(s.decisionCommentId) &&
      (s.pendingDecision === "approve_step" || s.pendingDecision === "approve_plan") &&
      (s.status === "waiting" || s.status === "running")
    ) {
      await postAutoReaction(autoCfg.token, autoCfg.repo, s.decisionCommentId, "+1");
      autoCfg.reacted.add(s.decisionCommentId);
      console.log(`  -> Posted 👍 on comment #${s.decisionCommentId} (${label})`);
    }
    if (s && s.status === "running" && s.currentStep >= targetStep) {
      console.log(`✅ Step ${s.currentStep} active (${s.rolloutPercentage}% enrolled)!`);
      return;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

async function waitForField(
  predicate: (s: any) => boolean,
  cue: string,
  onPoll?: (s: any) => Promise<void>
) {
  console.log(`\n=============================================================`);
  console.log(`👉 ${cue}`);
  console.log(`=============================================================\n`);

  while (true) {
    const s = readState();
    if (s && onPoll) {
      await onPoll(s);
    }
    if (s && predicate(s)) {
      return s;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

async function main() {
  const t0 = Date.now();
  console.log(
    `=== NIGHTWATCH PRESENTER DEMO DRIVER (Seed: 42${AUTO_APPROVE ? ", --auto-approve" : ""}) ===`
  );
  const origEnv = fs.existsSync(ENV_PATH) ? readEnvMap(fs.readFileSync(ENV_PATH, "utf8")) : {};

  let autoCfg: { token: string; repo: string; reacted: Set<number> } | undefined;
  if (AUTO_APPROVE) {
    const token = (origEnv.HUMAN_TEST_TOKEN || process.env.HUMAN_TEST_TOKEN || "").trim();
    const repo = (origEnv.GITHUB_REPO || process.env.GITHUB_REPO || "").trim();
    if (!token || !repo) {
      throw new Error("--auto-approve requires HUMAN_TEST_TOKEN and GITHUB_REPO in .env.");
    }
    autoCfg = { token, repo, reacted: new Set<number>() };
  }

  try {
    setEnvKeys({
      OUTAGE_MODE: "false",
      ROLLOUT_MODE: "guarded",
      HOLD_MINUTES: "0.5",
      BRAKE_INTERVAL_SECONDS: "15",
      ACCELERATOR_INTERVAL_SECONDS: "30",
    });

    run("docker compose --profile python down -v");
    if (fs.existsSync(STATE_PATH)) {
      fs.rmSync(STATE_PATH, { force: true });
    }
    run("docker compose up -d");
    await waitHttpHealthy("http://localhost:8000/health", "Flagsmith");
    run("pnpm run setup");
    run("docker compose up -d --force-recreate demo-shop nightwatch-core dashboard");
    await waitHttpHealthy("http://localhost:3000/", "Demo Shop");
    run('node apps/nightwatch-core/dist/cli.js start new_checkout --hypothesis "New checkout increases conversion cleanly"');

    const initState = readState();
    if (initState?.issueUrl) {
      console.log(`\n🔗 Open GitHub Issue: ${initState.issueUrl}`);
    }

    // Step 1: 5% treatment (10% enrolled -> 1200 users ensures >= 50 exposed per variant)
    await waitForStep(1, "Step 1 — 5% treatment", autoCfg);
    run(`pnpm sim -- --users 1200 --rate 60 --scenario normal --seed ${SEED}`);

    // Step 2: 25% treatment (50% enrolled -> 400 users ensures >= 50 exposed per variant)
    await waitForStep(2, "Step 2 — 25% treatment", autoCfg);
    run(`pnpm sim -- --users 400 --rate 50 --scenario normal --seed ${SEED + 1}`);

    // Step 3: 50% treatment -> switch to bug traffic
    await waitForStep(3, "Step 3 — 50% treatment", autoCfg);
    const bugStart = Date.now();
    run(`pnpm sim -- --users 300 --rate 40 --scenario bug --guest-share 0.45 --seed ${SEED + 2}`);

    await waitForField(
      (s) => s.lastBrakeAction === "KILL_PROPOSED" || s.status === "killed",
      "Waiting for Nightwatch Brake (15s poll) to propose kill..."
    );
    const proposeElapsed = ((Date.now() - bugStart) / 1000).toFixed(1);
    console.log(`🛑 Kill proposed ${proposeElapsed}s after bug traffic started!`);

    const killedState = await waitForField(
      (s) => s.status === "killed",
      autoCfg
        ? "🤖 AUTO-APPROVE: posting 👎 via HUMAN_TEST_TOKEN to pull kill switch..."
        : "👉 PRESENTER CUE: React 👎 now in GitHub to pull the kill switch!",
      async (s) => {
        if (
          autoCfg &&
          s.pendingDecision === "kill_proposed" &&
          s.decisionCommentId &&
          !autoCfg.reacted.has(s.decisionCommentId)
        ) {
          await postAutoReaction(autoCfg.token, autoCfg.repo, s.decisionCommentId, "-1");
          autoCfg.reacted.add(s.decisionCommentId);
          console.log(`  -> Posted 👎 on comment #${s.decisionCommentId} (kill)`);
        }
      }
    );

    const totalSec = ((Date.now() - t0) / 1000).toFixed(1);
    console.log("\n=== DEMO TIMING & IMPACT SUMMARY ===");
    console.log(`Total demo runtime: ${totalSec}s`);
    console.log(`Time to detect:     ${killedState.timeToDetectMs ? `${(killedState.timeToDetectMs / 1000).toFixed(1)}s` : "N/A"}`);
    console.log(`Time to kill:       ${killedState.timeToKillMs ? `${(killedState.timeToKillMs / 1000).toFixed(1)}s` : "N/A"}`);
    console.log(`Users protected:    ${killedState.usersProtected ?? 0} (${killedState.protectedPercentage ?? 100}%)`);
    console.log(`Errors prevented:   ~${killedState.estimatedErrorsPrevented ?? 0}`);
    console.log("====================================");
  } finally {
    if (Object.keys(origEnv).length > 0) {
      setEnvKeys({
        OUTAGE_MODE: origEnv.OUTAGE_MODE || "false",
        ROLLOUT_MODE: origEnv.ROLLOUT_MODE || "guarded",
        HOLD_MINUTES: origEnv.HOLD_MINUTES || "3",
        BRAKE_INTERVAL_SECONDS: origEnv.BRAKE_INTERVAL_SECONDS || "30",
        ACCELERATOR_INTERVAL_SECONDS: origEnv.ACCELERATOR_INTERVAL_SECONDS || "300",
      });
    }
  }
}

main().catch((err) => {
  console.error("Demo driver error:", err);
  process.exit(1);
});
