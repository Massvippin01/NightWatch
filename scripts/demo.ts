import { spawnSync, execSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Presenter-driven demo orchestrator (`pnpm demo`) with deterministic seed (--seed 42).
 * Never self-approves or self-kills: drives traffic and waits for human GitHub reactions.
 */

const SEED = 42;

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

async function waitForStep(targetStep: number, label: string) {
  console.log(`\n=============================================================`);
  console.log(`👉 PRESENTER CUE: 👍 now in the GitHub issue (${label})!`);
  console.log(`Waiting for human approval via GitHub...`);
  console.log(`=============================================================\n`);

  while (true) {
    const s = readState();
    if (s && s.status === "running" && s.currentStep >= targetStep) {
      console.log(`✅ Step ${s.currentStep} active (${s.rolloutPercentage}% enrolled)!`);
      return;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

async function waitForField(predicate: (s: any) => boolean, cue: string) {
  console.log(`\n=============================================================`);
  console.log(`👉 ${cue}`);
  console.log(`=============================================================\n`);

  while (true) {
    const s = readState();
    if (s && predicate(s)) {
      return s;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

async function main() {
  const t0 = Date.now();
  console.log("=== NIGHTWATCH PRESENTER DEMO DRIVER (Seed: 42) ===");

  run("docker compose down -v");
  if (fs.existsSync(STATE_PATH)) {
    fs.rmSync(STATE_PATH, { force: true });
  }
  run("docker compose up -d");
  run("pnpm run setup");
  run("docker compose up -d --force-recreate demo-shop nightwatch-core");
  run('node apps/nightwatch-core/dist/cli.js start new_checkout --hypothesis "New checkout increases conversion cleanly"');

  const initState = readState();
  if (initState?.issueUrl) {
    console.log(`\n🔗 Open GitHub Issue: ${initState.issueUrl}`);
  }

  // Step 1: 5%
  await waitForStep(1, "Step 1 — 5% treatment");
  run(`pnpm sim -- --users 150 --rate 25 --scenario normal --seed ${SEED}`);

  // Step 2: 25%
  await waitForStep(2, "Step 2 — 25% treatment");
  run(`pnpm sim -- --users 150 --rate 25 --scenario normal --seed ${SEED + 1}`);

  // Step 3: 50% -> switch to bug traffic
  await waitForStep(3, "Step 3 — 50% treatment");
  const bugStart = Date.now();
  run(`pnpm sim -- --users 200 --rate 25 --scenario bug --guest-share 0.4 --seed ${SEED + 2}`);

  await waitForField(
    (s) => s.lastBrakeAction === "KILL_PROPOSED" || s.status === "killed",
    "Waiting for Nightwatch 30s Brake to propose kill..."
  );
  const proposeElapsed = ((Date.now() - bugStart) / 1000).toFixed(1);
  console.log(`🛑 Kill proposed ${proposeElapsed}s after bug traffic started!`);

  const killedState = await waitForField(
    (s) => s.status === "killed",
    "👉 PRESENTER CUE: React 👎 now in GitHub to pull the kill switch!"
  );

  const totalSec = ((Date.now() - t0) / 1000).toFixed(1);
  console.log("\n=== DEMO TIMING & IMPACT SUMMARY ===");
  console.log(`Total demo runtime: ${totalSec}s`);
  console.log(`Time to detect:     ${killedState.timeToDetectMs ? `${(killedState.timeToDetectMs / 1000).toFixed(1)}s` : "N/A"}`);
  console.log(`Time to kill:       ${killedState.timeToKillMs ? `${(killedState.timeToKillMs / 1000).toFixed(1)}s` : "N/A"}`);
  console.log(`Users protected:    ${killedState.usersProtected ?? 0} (${killedState.protectedPercentage ?? 100}%)`);
  console.log(`Errors prevented:   ~${killedState.estimatedErrorsPrevented ?? 0}`);
  console.log("====================================");
}

main().catch((err) => {
  console.error("Demo driver error:", err);
  process.exit(1);
});
