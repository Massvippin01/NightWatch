// Judge Mode: a guided, rate-limited story on a sandbox flag, driven through the REAL brain, budget signer and exposure gate.
// Traffic is scripted (labelled as such in captions); verdicts, quarantines, signatures and budgets are the real code paths.
// shortcut: one shared sandbox story at a time (module state), reset hourly; give each visitor a flag if traffic grows.
import crypto from "node:crypto";
import { processIngestEvents, buildReleaseApiView } from "./brain.js";
import { getActiveBudgetForFlag, requestExposure, signAutonomyBudget } from "./budget.js";
import { ensureReleaseRecord, appendAuditLog } from "./store.js";
import { computeWhoMovesPreview, recordObservedRealIdentity } from "./who_moves.js";
import { createUserSession } from "./webauthn.js";
import { agentLowerRisk, briefPlan, buildAgentInboxView, getApprovalUrl, runAgentIntake, runAgentWatchAndExplain } from "./agent/core.js";
import { enforceUnifiedExposurePolicy } from "./exposure_policy.js";
import type { FlagsmithSyncAdapter } from "./flagsmith_sync.js";
import type { AutonomyBudgetSpec, IncomingParachuteEvent, ParachuteDbState, UserAccountRecord } from "./types.js";

export const JUDGE_FLAG = "judge_checkout";
export const JUDGE_PREFIX = "judge_";
const RESET_MS = 60 * 60 * 1000;

/** The hosted judge workspace (sample releases, visitor audit) only runs with JUDGE_MODE, never in local DEMO_MODE. */
export function hostedJudgeWorkspace(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.JUDGE_MODE === "true";
}

export function judgeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.JUDGE_MODE === "true" || env.DEMO_MODE === "true";
}

export class RateWindow {
  private hits = new Map<string, number[]>();
  constructor(private readonly max: number, private readonly windowMs: number) {}
  take(key: string, nowMs = Date.now()): boolean {
    const keep = (this.hits.get(key) ?? []).filter((t) => t > nowMs - this.windowMs);
    if (keep.length >= this.max) {
      this.hits.set(key, keep);
      return false;
    }
    keep.push(nowMs);
    this.hits.set(key, keep);
    return true;
  }
}

const storyLimiter = new RateWindow(40, 10 * 60 * 1000); // story calls per IP
const signupLimiter = new RateWindow(5, 60 * 60 * 1000); // sandbox accounts per IP
const globalSignups = new RateWindow(60, 60 * 60 * 1000);

export const STORY_STEPS = [
  { key: "rehearse", stage: "Rehearse", title: "The new code is tested in secret", caption: "A pull request changes how checkout prices are calculated. Before any customer sees it, Parachute runs the new code silently next to the old code on real requests. Customers still get the old price. It catches that guests with a coupon would be charged the wrong price." },
  { key: "fixed", stage: "Rehearse", title: "The fix is tested the same way", caption: "The developer fixes the bug. The same requests now give identical prices, so the release is allowed to ask for real customers." },
  { key: "budget", stage: "Release", title: "A human approves the limits", caption: "The AI agent (Jumpmaster) wants to show the new code to customers. It may only do that inside limits a person approves: at most 25% of customers, never guests. Click Approve as a human." },
  { key: "rescue", stage: "Rescue", title: "A bug slips through, nobody is hurt", caption: "The agent rolls out to 25%. Then guests hit a crash the tests missed. Each of those guests silently gets the old, working code in the same request. After 3 guests, Parachute switches the new code off for guests in Flagsmith, automatically." },
  { key: "done", stage: "Done", title: "Contained, with proof", caption: "Zero customers saw an error. The approval was withdrawn automatically, and a test that reproduces the bug is ready for the fix. Open the release page to see every step." },
] as const;

interface Story { id: string; step: number; startedAt: string; resetAt: number; log: Array<{ at: string; step: number; note: string }> }
let story: Story | null = null;
let nextResetAt = Date.now() + RESET_MS;

const ev = (kind: string, identity: string, extra: Partial<IncomingParachuteEvent> = {}): IncomingParachuteEvent => ({
  flag: JUDGE_FLAG, kind, identity, mode: "shadow", latencyMs: 12, ...extra,
});
const guest = (i: number) => ({ user_type: "guest", platform: "web", coupon: "LOYALTY10" });
const member = (i: number) => ({ user_type: "logged_in", platform: "web", plan: i % 2 ? "pro" : "standard" });

export function isJudgeFlag(flag: string): boolean {
  return flag.startsWith(JUDGE_PREFIX);
}

/** Wipe all sandbox state (flag release, budgets, runs, sandbox accounts) and reseed a clean shadow-mode release. */
export function resetJudgeSandbox(db: ParachuteDbState): void {
  for (const flag of Object.keys(db.releases)) if (isJudgeFlag(flag)) delete db.releases[flag];
  for (const m of [db.budgets, db.cases, db.proofs, db.recentIdentities] as Array<Record<string, unknown> | undefined>) {
    for (const k of Object.keys(m ?? {})) if (isJudgeFlag(k)) delete (m as Record<string, unknown>)[k];
  }
  db.budgetHistory = (db.budgetHistory ?? []).filter((b) => !isJudgeFlag(b.spec.flag));
  if (db.agent?.runs) db.agent.runs = db.agent.runs.filter((r) => !isJudgeFlag(r.flag));
  const gone = new Set((db.users ?? []).filter((u) => u.sandbox).map((u) => u.id));
  db.users = (db.users ?? []).filter((u) => !u.sandbox);
  db.sessions = (db.sessions ?? []).filter((s) => !gone.has(s.userId));
  const rel = ensureReleaseRecord(db, JUDGE_FLAG, 1);
  rel.settings.mode = "shadow";
  rel.settings.exposurePct = 0;
  rel.settings.shadowSample = 1;
  rel.settings.timeoutMs = 250;
  rel.settings.autoActions.confirmedUsers = 3;
  rel.lastFlagsmithPushAt = new Date().toISOString();
  rel.sdkPickedUpAt = new Date().toISOString();
  for (let i = 0; i < 32; i++) recordObservedRealIdentity(db, JUDGE_FLAG, `member-${i + 1}`, member(i));
  for (let i = 0; i < 16; i++) recordObservedRealIdentity(db, JUDGE_FLAG, `guest-${i + 1}`, guest(i));
  story = null;
  nextResetAt = Date.now() + RESET_MS;
}

export function maybeAutoReset(db: ParachuteDbState, nowMs = Date.now()): boolean {
  if (nowMs < nextResetAt && db.releases[JUDGE_FLAG]) return false;
  resetJudgeSandbox(db);
  return true;
}

function budgetSpec(): AutonomyBudgetSpec {
  const now = Date.now();
  return {
    id: `judge-budget-${now.toString(36)}`,
    flag: JUDGE_FLAG,
    maxExposurePct: 25,
    allowedSegments: [],
    excludedSegments: [{ trait: "user_type", value: "guest" }],
    startsAt: new Date(now - 60_000).toISOString(),
    expiresAt: new Date(now + RESET_MS).toISOString(),
    stepPolicy: { stepSizes: [5, 25], minHoldMinutes: 0 },
    requiredProof: { proofGatePass: true, shadowMinRuns: 20, zeroConfirmedRegressions: true },
    autoStop: { confirmedUsers: 3, regressionRatePct: 5, revokeOnConfirmedRegression: true },
  };
}

export async function storyView(db: ParachuteDbState) {
  const rel = db.releases[JUDGE_FLAG];
  const spec = budgetSpec();
  return {
    enabled: true,
    flag: JUDGE_FLAG,
    steps: STORY_STEPS,
    story: story && { id: story.id, step: story.step, startedAt: story.startedAt, log: story.log },
    resetsAt: new Date(nextResetAt).toISOString(),
    release: rel ? buildReleaseApiView(rel, db) : null,
    budgetSpec: story && story.step === 2 ? spec : null,
    whoMoves: story && story.step === 2 ? await computeWhoMovesPreview({ flag: JUDGE_FLAG, db, proposed: { mode: "live", exposurePct: spec.maxExposurePct, excludedSegments: spec.excludedSegments }, queryPg: false }) : null,
  };
}

export class JudgeError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** Advance the story one step. Throws JudgeError when a gate (like the human signature) is not satisfied. */
export async function advanceStory(db: ParachuteDbState, sync: FlagsmithSyncAdapter): Promise<void> {
  if (!story) {
    story = { id: crypto.randomUUID(), step: 0, startedAt: new Date().toISOString(), resetAt: nextResetAt, log: [] };
  } else if (story.step >= STORY_STEPS.length - 1) {
    throw new JudgeError(409, "The story is finished. Reset it to play again.");
  } else {
    story.step += 1;
  }
  const note = (n: string) => story!.log.push({ at: new Date().toISOString(), step: story!.step, note: n });
  const rel = ensureReleaseRecord(db, JUDGE_FLAG, 1);
  const ingest = (events: IncomingParachuteEvent[]) => processIngestEvents(db, sync, { events }, { trustLevel: "server", projectId: 1 });
  try {
    if (story.step === 0) {
      const events: IncomingParachuteEvent[] = [];
      for (let i = 0; i < 40; i++) events.push(ev("shadow_match", `member-${(i % 32) + 1}`, { traits: member(i) }));
      for (let i = 0; i < 4; i++) {
        events.push(ev("shadow_mismatch", `guest-${i + 1}`, {
          traits: guest(i),
          diffs: [{ path: "$.total", kind: "value_mismatch", current: 116.99, next: 999.99 }],
          capturedCase: { input: { cart: [{ sku: "A1", qty: 2 }], coupon: "LOYALTY10" }, currentResult: { total: 116.99 }, nextResult: { total: 999.99 } },
        }));
      }
      await ingest(events);
      note("secret test: 40 prices matched, 4 guests would get a wrong price");
    } else if (story.step === 1) {
      const events: IncomingParachuteEvent[] = [];
      for (let i = 0; i < 40; i++) events.push(ev("shadow_match", i % 3 ? `member-${(i % 32) + 1}` : `guest-${(i % 16) + 1}`, { traits: i % 3 ? member(i) : guest(i) }));
      await ingest(events);
      db.proofs ??= {};
      (db.proofs[JUDGE_FLAG] ??= []).push({
        id: `judge-proof-${Date.now().toString(36)}`, flag: JUDGE_FLAG, totalReal: 40, realPassed: 40, totalSynthetic: 200, syntheticMismatches: 0, passed: true,
        summaryText: "40/40 sandbox cases passed, 0/200 generated mismatches (scripted sandbox traffic)", runnerDurationMs: 180, createdAt: new Date().toISOString(),
      } as any);
      note("fix tested: 40 of 40 prices match, the proof gate passes");
    } else if (story.step === 2) {
      note("waiting for a human to approve the limits");
    } else if (story.step === 3) {
      const budget = getActiveBudgetForFlag(db, JUDGE_FLAG);
      if (!budget) {
        story.step -= 1;
        throw new JudgeError(409, "A human has to approve the limits first. The agent is not allowed to roll out without it.");
      }
      const res = await requestExposure({ db, sync, flag: JUDGE_FLAG, targetPct: 25, actor: "jumpmaster", source: "agent" });
      note(`the agent rolled out to ${res.toPct}% of customers, inside the approved limits`);
      const live: IncomingParachuteEvent[] = [];
      for (let i = 0; i < 20; i++) live.push(ev("execution", `member-${(i % 32) + 1}`, { mode: "live", traits: member(i) }));
      for (let i = 0; i < 3; i++) {
        live.push(ev("regression_recovered", `guest-${i + 1}`, {
          mode: "live", traits: guest(i), location: "api/checkout/route.ts:108",
          errorMessage: "Cannot read properties of undefined (reading 'discount_code')",
          capturedCase: { input: { cart: [{ sku: `B${i}`, qty: 1 }], coupon: "LOYALTY10" }, currentResult: { total: 10 }, nextError: "Cannot read properties of undefined (reading 'discount_code')" },
        }));
      }
      await ingest(live);
      note("3 guests hit a crash and silently got the old code; new code switched off for guests in Flagsmith");
    } else {
      note("finished");
    }
  } catch (e) {
    if (!(e instanceof JudgeError)) story.step = Math.max(0, story.step - 1);
    throw e;
  }
  appendAuditLog(db, { flag: JUDGE_FLAG, category: "agent", action: `judge_story_${STORY_STEPS[story.step].key}`, actor: "judge-mode", detail: STORY_STEPS[story.step].title });
}

export function checkStoryRate(ip: string): boolean {
  return storyLimiter.take(ip || "anonymous");
}

/** Create a sandbox approver (scoped to judge_* flags only) and a session for it. */
export function createSandboxAccount(db: ParachuteDbState, ip: string): { user: UserAccountRecord; rawToken: string; csrfToken: string } {
  if (!signupLimiter.take(ip || "anonymous") || !globalSignups.take("all")) {
    throw new JudgeError(429, "Too many sandbox accounts right now. Try again later.");
  }
  const handle = `visitor-${crypto.randomBytes(3).toString("hex")}`;
  const user: UserAccountRecord = {
    id: `user-${handle}`, username: handle, displayName: "Demo visitor", email: `${handle}@sandbox.invalid`,
    role: "approver", passkeys: [], createdAt: new Date().toISOString(), sandbox: true,
  };
  db.users = [...(db.users ?? []), user];
  const s = createUserSession(db, user.id);
  appendAuditLog(db, { category: "security", action: "sandbox_account_created", actor: handle, actorRole: "approver", detail: "Sandbox account limited to judge_* flags" });
  return { user, rawToken: s.rawToken, csrfToken: s.csrfToken };
}

/** Sandbox accounts may only act on judge_* releases and never see keys, project settings or the audit log. */
export function sandboxMayAccess(urlPath: string): boolean {
  if (/^\/api\/parachute\/(keys|project-settings)(\/|$)/.test(urlPath)) return false; // audit is allowed, filtered to judge_* by the route
  if (/^\/api\/parachute\/(sweep|ingest|connect|proofs)/.test(urlPath)) return false;
  const m = urlPath.match(/^\/api\/parachute\/releases\/([^/]+)\/.+/);
  if (m) return isJudgeFlag(decodeURIComponent(m[1]));
  return true;
}

// ---------------------------------------------------------------------------------------------
// Demo workspace: sample history on extra sandbox releases, a sandbox "connect a flag", and
// visitor-driven traffic. Everything stays on judge_* flags and runs through the real brain.
// ---------------------------------------------------------------------------------------------

/** Sample history skips Flagsmith writes (fast, survives the hourly reset); visitor actions use the real adapter. */
const offlineSync: FlagsmithSyncAdapter = {
  async ensureReleaseProvisioned() { return { featureId: 0 }; },
  async pushFlagConfig() {},
  async quarantineIdentity() { return {}; },
  async removeIdentityQuarantine() {},
  async stopSegment() { return {}; },
  async reportFeatureHealth() {},
};

export const SEED_FLAGS = ["judge_pricing", "judge_search", "judge_recommendations"] as const;
const AI_OFF = { aiDeps: { env: { AI_ENABLED: "false" } as NodeJS.ProcessEnv }, functionMapPath: false as const };

const PRICING_DIFF = [
  "export async function priceCart(user: User, cart: Cart) {",
  "  const subtotal = cart.items.reduce((s, i) => s + i.price * i.qty, 0);",
  "  const discount = cart.coupon === \"LOYALTY10\" ? subtotal * 0.1 : 0;",
  "  const total = Math.round((subtotal - discount) * (1 + taxRate(user.country)) * 100) / 100;",
  "  await db.orders.insert({ userId: user.id, total });",
  "  return { subtotal, discount, total };",
  "}",
].join("\n");
const SEARCH_DIFF = [
  "export function rankResults(query: string, items: Item[]) {",
  "  const q = query.trim().toLowerCase();",
  "  return items",
  "    .map((it) => ({ it, score: (it.title.toLowerCase().includes(q) ? 2 : 0) + it.popularity / 100 }))",
  "    .sort((a, b) => b.score - a.score)",
  "    .map((x) => x.it);",
  "}",
].join("\n");

let trafficSeq = 0;
const evFor = (flag: string, kind: string, identity: string, extra: Partial<IncomingParachuteEvent> = {}): IncomingParachuteEvent => ({
  flag, kind, identity, mode: "shadow", latencyMs: 8 + (identity.length % 9), ...extra,
});

function sandboxRelease(db: ParachuteDbState, flag: string, mode: "off" | "shadow" | "live" | "released", pct: number) {
  const rel = ensureReleaseRecord(db, flag, 1);
  rel.settings.mode = mode;
  rel.settings.exposurePct = pct;
  rel.settings.shadowSample = 1;
  rel.settings.timeoutMs = 250;
  rel.settings.autoActions.confirmedUsers = 3;
  rel.lastFlagsmithPushAt = new Date().toISOString();
  rel.sdkPickedUpAt = new Date().toISOString();
  return rel;
}

/** Seed the sample releases if they are missing (after a reset or a fresh deploy). Returns true when it changed the db. */
export async function ensureJudgeWorkspace(db: ParachuteDbState): Promise<boolean> {
  const reset = maybeAutoReset(db);
  if (!reset && SEED_FLAGS.every((f) => db.releases[f])) return false;
  const ingest = (events: IncomingParachuteEvent[]) => processIngestEvents(db, offlineSync, { events }, { trustLevel: "server", projectId: 1 });
  const seedNote = (flag: string, action: string, detail: string) =>
    appendAuditLog(db, { flag, category: "agent", action, actor: "sandbox-sample", detail: `${detail} (sample sandbox history)` });

  // 1. Rehearse: new pricing in shadow, guests with a coupon get a different price.
  sandboxRelease(db, "judge_pricing", "shadow", 0);
  {
    const events: IncomingParachuteEvent[] = [];
    for (let i = 0; i < 120; i++) events.push(evFor("judge_pricing", "shadow_match", `member-${(i % 32) + 1}`, { traits: member(i) }));
    for (let i = 0; i < 9; i++) {
      events.push(evFor("judge_pricing", "shadow_mismatch", `guest-${(i % 16) + 1}`, {
        traits: guest(i),
        diffs: [{ path: "$.total", kind: "value_mismatch", current: 89.1, next: 99.0 }],
        capturedCase: { input: { cart: [{ sku: `P${i}`, qty: 1 }], coupon: "LOYALTY10" }, currentResult: { total: 89.1 }, nextResult: { total: 99.0 } },
      }));
    }
    await ingest(events);
    for (let i = 0; i < 32; i++) recordObservedRealIdentity(db, "judge_pricing", `member-${i + 1}`, member(i));
    for (let i = 0; i < 16; i++) recordObservedRealIdentity(db, "judge_pricing", `guest-${i + 1}`, guest(i));
    seedNote("judge_pricing", "shadow_rehearsal", "120 matching answers, 9 guest prices differ with LOYALTY10");
    db.proofs ??= {};
    (db.proofs["judge_pricing"] ??= []).push({
      id: `judge-proof-pricing-${Date.now().toString(36)}`, flag: "judge_pricing", totalReal: 9, realPassed: 0, totalSynthetic: 200, syntheticMismatches: 14, passed: false,
      summaryText: "Blocked: 0/9 captured real cases pass on the new pricing, 14/200 generated carts differ (sample sandbox history)", runnerDurationMs: 240, createdAt: new Date().toISOString(),
    } as any);
  }

  // 2. Released: a search refactor that reached 100% with zero harm.
  sandboxRelease(db, "judge_search", "released", 100);
  {
    const events: IncomingParachuteEvent[] = [];
    for (let i = 0; i < 240; i++) {
      const isMember = i % 4 !== 0;
      events.push(evFor("judge_search", "execution", isMember ? `member-${(i % 32) + 1}` : `guest-${(i % 16) + 1}`, { mode: "live", traits: isMember ? member(i) : guest(i) }));
    }
    await ingest(events);
    seedNote("judge_search", "released", "rehearsed clean, raised 5% -> 25% -> 100% inside a signed budget, 0 users harmed");
  }

  // 3. Live with rescues: new recommendations crash on iOS; each user gets the old code, then iOS is stopped.
  sandboxRelease(db, "judge_recommendations", "live", 20);
  {
    const ios = { user_type: "logged_in", platform: "ios", plan: "standard" };
    const err = "TypeError: Cannot read properties of null (reading 'embedding')";
    const events: IncomingParachuteEvent[] = [];
    for (let i = 0; i < 150; i++) events.push(evFor("judge_recommendations", "execution", `member-${(i % 32) + 1}`, { mode: "live", traits: member(i) }));
    for (let i = 0; i < 4; i++) {
      events.push(evFor("judge_recommendations", "regression_recovered", `ios-user-${i + 1}`, {
        mode: "live", traits: ios, location: "lib/recommendations.ts:42", errorMessage: err,
        capturedCase: { input: { userId: `ios-user-${i + 1}`, limit: 8 }, currentResult: { items: 8 }, nextError: err },
      }));
    }
    await ingest(events);
    seedNote("judge_recommendations", "rescue", "4 iOS users hit a crash and were served the old code; iOS segment stopped");
  }

  // Jumpmaster plans for two pull requests (deterministic, no AI): runs page and an Inbox decision.
  await runAgentIntake(db, { source: "pr", prNumber: 412, title: "Loyalty pricing v2", flagName: "judge_pricing", files: [{ path: "src/lib/pricing.ts", newContent: PRICING_DIFF }] }, AI_OFF);
  await runAgentIntake(db, { source: "pr", prNumber: 418, title: "Faster onboarding ranking", flagName: "judge_onboarding", files: [{ path: "src/lib/onboarding.ts", newContent: SEARCH_DIFF }] }, AI_OFF);
  return true;
}

const connectLimiter = new RateWindow(6, 60 * 60 * 1000);
const trafficLimiter = new RateWindow(30, 10 * 60 * 1000);
const MAX_VISITOR_FLAGS = 25;

/** Visitor "connect a flag": creates judge_<name> and provisions pc_judge_<name> in the real Flagsmith project. */
export async function connectSandboxFlag(db: ParachuteDbState, sync: FlagsmithSyncAdapter, rawName: string, ip: string) {
  const slug = String(rawName || "").toLowerCase().replace(/^judge_/, "").replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 24);
  if (!slug) throw new JudgeError(400, "Give the flag a name, like new_checkout.");
  const flag = `${JUDGE_PREFIX}${slug}`;
  const exists = Boolean(db.releases[flag]);
  if (!exists) {
    if (!connectLimiter.take(ip || "anonymous")) throw new JudgeError(429, "You connected several flags already. Try one of them, or wait a little.");
    const visitorFlags = Object.keys(db.releases).filter((f) => isJudgeFlag(f) && f !== JUDGE_FLAG && !(SEED_FLAGS as readonly string[]).includes(f));
    if (visitorFlags.length >= MAX_VISITOR_FLAGS) throw new JudgeError(429, "The sandbox is full right now. It resets every hour.");
  }
  const rel = exists ? db.releases[flag] : sandboxRelease(db, flag, "shadow", 0);
  let flagsmith: { ok: boolean; featureId?: number; error?: string };
  try {
    const p = await sync.ensureReleaseProvisioned(flag);
    flagsmith = { ok: true, featureId: p.featureId };
    rel.lastFlagsmithPushAt = new Date().toISOString();
  } catch (e) {
    flagsmith = { ok: false, error: String((e as Error)?.message ?? e).slice(0, 240) };
  }
  appendAuditLog(db, {
    flag, category: "connect", action: "flag_connected", actor: "sandbox-visitor",
    detail: flagsmith.ok ? `pc_${flag} ready in Flagsmith (feature ${flagsmith.featureId})` : `Flagsmith provisioning failed: ${flagsmith.error}`,
  });
  return { flag, companionFlag: `pc_${flag}`, created: !exists, mode: rel.settings.mode, flagsmith };
}

export const TRAFFIC_SCENARIOS = ["healthy", "wrong_price", "crash_for_guests"] as const;
export type TrafficScenario = (typeof TRAFFIC_SCENARIOS)[number];

/** Visitor-driven traffic on a sandbox release, through the real brain and the real Flagsmith adapter. */
export async function sendSandboxTraffic(db: ParachuteDbState, sync: FlagsmithSyncAdapter, flag: string, scenario: string, ip: string) {
  if (!isJudgeFlag(flag) || !db.releases[flag]) throw new JudgeError(404, "Unknown sandbox release. Connect a flag first.");
  if (!(TRAFFIC_SCENARIOS as readonly string[]).includes(scenario)) throw new JudgeError(400, `scenario must be one of ${TRAFFIC_SCENARIOS.join(", ")}`);
  if (!trafficLimiter.take(ip || "anonymous")) throw new JudgeError(429, "Rate limit: please slow down (sandbox traffic).");
  const rel = db.releases[flag];
  const live = rel.settings.mode === "live" || rel.settings.mode === "released";
  const mode = live ? "live" : "shadow";
  const run = ++trafficSeq;
  const events: IncomingParachuteEvent[] = [];
  const healthy = (n: number) => {
    for (let i = 0; i < n; i++) {
      const isMember = i % 3 !== 0;
      const id = isMember ? `member-${((i + run) % 32) + 1}` : `guest-${((i + run) % 16) + 1}`;
      events.push(evFor(flag, live ? "execution" : "shadow_match", id, { mode, traits: isMember ? member(i) : guest(i) }));
    }
  };
  const err = "TypeError: Cannot read properties of undefined (reading 'discount_code')";
  if (scenario === "healthy") healthy(40);
  if (scenario === "wrong_price") {
    healthy(24);
    for (let i = 0; i < 6; i++) {
      events.push(evFor(flag, "shadow_mismatch", `guest-${((i + run * 3) % 16) + 1}`, {
        mode: "shadow", traits: guest(i),
        diffs: [{ path: "$.total", kind: "value_mismatch", current: 54.0, next: 60.0 }],
        capturedCase: { input: { cart: [{ sku: `W${run}-${i}`, qty: 1 }], coupon: "LOYALTY10" }, currentResult: { total: 54.0 }, nextResult: { total: 60.0 } },
      }));
    }
  }
  if (scenario === "crash_for_guests") {
    healthy(18);
    for (let i = 0; i < 4; i++) {
      const id = `guest-r${run}-${i + 1}`;
      const capturedCase = { input: { coupon: "LOYALTY10" }, currentResult: { total: 10 }, nextError: err };
      events.push(live
        ? evFor(flag, "regression_recovered", id, { mode: "live", traits: guest(i), location: "api/checkout/route.ts:108", errorMessage: err, capturedCase })
        : evFor(flag, "shadow_error", id, { mode: "shadow", traits: guest(i), errorMessage: err, capturedCase }));
    }
  }
  await processIngestEvents(db, sync, { events }, { trustLevel: "server", projectId: 1 });
  appendAuditLog(db, { flag, category: "agent", action: `sandbox_traffic_${scenario}`, actor: "sandbox-visitor", detail: `${events.length} simulated requests (${mode})` });
  const m = rel.metrics;
  return {
    flag, scenario, mode, sent: events.length,
    metrics: { usersSaved: m.usersSaved, usersHarmed: m.usersHarmed, shadowMatches: m.shadowMatches, shadowMismatches: m.shadowMismatches, shadowErrors: m.shadowErrors, totalExecutions: m.totalExecutions },
    quarantines: rel.quarantines.length, segmentStops: rel.segmentStops.length,
  };
}

// ---------------------------------------------------------------------------------------------
// Agent console: visitors run Jumpmaster commands on sandbox releases from the browser.
// Each command calls the same core functions as `parachute agent ...` and returns the same JSON.
// ---------------------------------------------------------------------------------------------

export const AGENT_COMMANDS = ["plan", "apply", "status", "explain", "lower_risk", "raise_50"] as const;
const agentLimiter = new RateWindow(40, 10 * 60 * 1000);

export async function runSandboxAgent(db: ParachuteDbState, sync: FlagsmithSyncAdapter, command: string, flag: string, ip: string) {
  if (!(AGENT_COMMANDS as readonly string[]).includes(command)) throw new JudgeError(400, `command must be one of ${AGENT_COMMANDS.join(", ")}`);
  if (!isJudgeFlag(flag)) throw new JudgeError(400, "The agent console only works on sandbox releases (judge_*).");
  if (!agentLimiter.take(ip || "anonymous")) throw new JudgeError(429, "Rate limit: please slow down (agent console).");
  const keyRecord = { id: "sandbox-agent", name: "sandbox agent console", scope: "agent", projectId: 1, keyHash: "", prefix: "sbx", createdAt: new Date().toISOString() } as any;
  let cli = "";
  let output: unknown;
  let outcome: "ok" | "refused" = "ok";
  if (command === "plan") {
    cli = `parachute agent plan --file src/lib/pricing.ts --flag ${flag} --json --brief`;
    const res = await runAgentIntake(db, { source: "coding_agent", title: "Loyalty pricing v2", flagName: flag, files: [{ path: "src/lib/pricing.ts", newContent: PRICING_DIFF }] }, AI_OFF);
    output = briefPlan(res);
  } else if (command === "apply") {
    cli = `parachute agent apply --flag ${flag} --json`;
    outcome = "refused";
    output = { ok: false, error: "G5: CLI cannot raise risk or enable shadow. Open the Dashboard and approve with a passkey.", approvalUrl: getApprovalUrl(flag) };
  } else if (command === "status") {
    cli = `parachute agent status --flag ${flag} --json`;
    ensureReleaseRecord(db, flag, 1);
    const inbox = buildAgentInboxView(db, flag);
    const r = buildReleaseApiView(db.releases[flag]);
    output = {
      releases: [{ flag: r.flag, mode: r.settings.mode, exposurePct: r.settings.exposurePct ?? 0, health: r.healthStatus, usersSaved: r.metrics.usersSaved, usersHarmed: r.metrics.usersHarmed, quarantined: r.metrics.quarantined, mismatchRate: r.metrics.mismatchRate }],
      pendingProposals: inbox.proposals.filter((p) => p.status === "pending").length,
      timeSaved: inbox.timeSaved,
    };
  } else if (command === "explain") {
    cli = `parachute agent explain --flag ${flag} --json`;
    const res = await runAgentWatchAndExplain(db, sync, flag);
    output = { explanation: res.explanation, investigationBoard: (res as any).investigationBoard ?? null, proposals: (res as any).proposals ?? [] };
  } else if (command === "lower_risk") {
    cli = `parachute agent lower-risk --flag ${flag} --action stop_segment --trait user_type --value guest --reason "guests hit a crash" --json`;
    const rel = await agentLowerRisk(db, sync, { flag, action: "stop_segment", reason: "Agent console: guests hit a crash", trait: "user_type", value: "guest", keyRecord });
    output = { ok: true, mode: rel.settings.mode, health: rel.healthStatus, segmentStops: rel.segmentStops.map((s: any) => `${s.trait}=${s.value}`) };
  } else {
    cli = `parachute agent request-exposure --flag ${flag} --pct 50 --json`;
    const res = await enforceUnifiedExposurePolicy({ interfaceName: "cli", db, sync, flag, targetPct: 50, actor: "sandbox-agent-console" });
    if (!res.applied) outcome = "refused";
    output = res;
  }
  appendAuditLog(db, { flag, category: "agent", action: `agent_console_${command}`, actor: "sandbox-agent-console", detail: `${cli} -> ${outcome}` });
  // In the sandbox a human approves with a click, so say "human approval" where production says "passkey".
  const worded = JSON.parse(JSON.stringify(output).replace(/a passkey-signed autonomy budget/g, "a human-approved budget").replace(/approve with a passkey/g, "approve as a human").replace(/Sign a fresh passkey/g, "Ask a human"));
  return { command, flag, cli, outcome, output: worded };
}

/** Story step 3 on the hosted demo: a signed-in human (or a fresh demo account) approves the budget with a click. */
export async function approveStoryBudget(db: ParachuteDbState, sync: FlagsmithSyncAdapter, user: UserAccountRecord, flag?: string, spec?: AutonomyBudgetSpec) {
  const target = flag && isJudgeFlag(flag) ? flag : JUDGE_FLAG;
  if (flag && !isJudgeFlag(flag)) throw new JudgeError(400, "Click approval only works on sandbox releases.");
  const s = target === JUDGE_FLAG && !spec ? budgetSpec() : ({ ...(spec as AutonomyBudgetSpec), flag: target } as AutonomyBudgetSpec);
  return signAutonomyBudget({ db, sync, flag: target, spec: s, sessionUser: user, passkeyAssertion: undefined, sandboxHumanClick: true });
}
