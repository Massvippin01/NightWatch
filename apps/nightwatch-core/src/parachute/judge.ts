// Judge Mode: a guided, rate-limited story on a sandbox flag, driven through the REAL brain, budget signer and exposure gate.
// Traffic is scripted (labelled as such in captions); verdicts, quarantines, signatures and budgets are the real code paths.
// shortcut: one shared sandbox story at a time (module state), reset hourly; give each visitor a flag if traffic grows.
import crypto from "node:crypto";
import { processIngestEvents, buildReleaseApiView } from "./brain.js";
import { getActiveBudgetForFlag, requestExposure } from "./budget.js";
import { ensureReleaseRecord, appendAuditLog } from "./store.js";
import { computeWhoMovesPreview, recordObservedRealIdentity } from "./who_moves.js";
import { createUserSession } from "./webauthn.js";
import type { FlagsmithSyncAdapter } from "./flagsmith_sync.js";
import type { AutonomyBudgetSpec, IncomingParachuteEvent, ParachuteDbState, UserAccountRecord } from "./types.js";

export const JUDGE_FLAG = "judge_checkout";
export const JUDGE_PREFIX = "judge_";
const RESET_MS = 60 * 60 * 1000;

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
  { key: "rehearse", stage: "Rehearse", title: "Rehearse the new pricing code on real traffic", caption: "A pull request changes the checkout price. Before any user sees it, Parachute runs it in the shadows next to the current code on scripted sandbox traffic. It finds guests with a coupon getting a different price." },
  { key: "fixed", stage: "Rehearse", title: "Jumpmaster proposes a fix and rehearses again", caption: "After the fix the same traffic produces identical answers. The release now has enough clean rehearsals to be allowed to ask for exposure." },
  { key: "budget", stage: "Release", title: "A human signs the budget with a passkey", caption: "Jumpmaster may only move the release inside a budget a person signed: up to 25%, never to guests. Sign it with a sandbox passkey (it only works on this sandbox)." },
  { key: "rescue", stage: "Rescue", title: "A bug slips through. The users are rescued.", caption: "Inside the budget Jumpmaster raised exposure to 25%. Then guests start hitting a crash the rehearsal missed. Each user gets the old, working code instantly, and after 3 distinct users the whole guest segment is stopped." },
  { key: "done", stage: "Done", title: "Contained, with proof", caption: "Users were saved before any human noticed, the budget was revoked, and a replay test is ready for the fix. Everything above is on the release page." },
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
      note("shadow rehearsal: 40 matches, 4 guest price mismatches");
    } else if (story.step === 1) {
      const events: IncomingParachuteEvent[] = [];
      for (let i = 0; i < 40; i++) events.push(ev("shadow_match", i % 3 ? `member-${(i % 32) + 1}` : `guest-${(i % 16) + 1}`, { traits: i % 3 ? member(i) : guest(i) }));
      await ingest(events);
      db.proofs ??= {};
      (db.proofs[JUDGE_FLAG] ??= []).push({
        id: `judge-proof-${Date.now().toString(36)}`, flag: JUDGE_FLAG, totalReal: 40, realPassed: 40, totalSynthetic: 200, syntheticMismatches: 0, passed: true,
        summaryText: "40/40 sandbox cases passed, 0/200 generated mismatches (scripted sandbox traffic)", runnerDurationMs: 180, createdAt: new Date().toISOString(),
      } as any);
      note("fix rehearsed: 40 matches, 0 mismatches, proof gate passes");
    } else if (story.step === 2) {
      note("waiting for a human passkey signature on the budget");
    } else if (story.step === 3) {
      const budget = getActiveBudgetForFlag(db, JUDGE_FLAG);
      if (!budget) {
        story.step -= 1;
        throw new JudgeError(409, "Sign the budget with your passkey first. Jumpmaster is not allowed to move without it.");
      }
      const res = await requestExposure({ db, sync, flag: JUDGE_FLAG, targetPct: 25, actor: "jumpmaster", source: "agent" });
      note(`exposure raised to ${res.toPct}% inside the signed budget`);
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
      note("3 guests hit a crash on the new code and were served the old code; guest segment stopped");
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
  const handle = `judge-${crypto.randomBytes(3).toString("hex")}`;
  const user: UserAccountRecord = {
    id: `user-${handle}`, username: handle, displayName: "Judge (sandbox)", email: `${handle}@sandbox.invalid`,
    role: "approver", passkeys: [], createdAt: new Date().toISOString(), sandbox: true,
  };
  db.users = [...(db.users ?? []), user];
  const s = createUserSession(db, user.id);
  appendAuditLog(db, { category: "security", action: "sandbox_account_created", actor: handle, actorRole: "approver", detail: "Sandbox account limited to judge_* flags" });
  return { user, rawToken: s.rawToken, csrfToken: s.csrfToken };
}

/** Sandbox accounts may only act on judge_* releases and never see keys, project settings or the audit log. */
export function sandboxMayAccess(urlPath: string): boolean {
  if (/^\/api\/parachute\/(keys|project-settings|audit)(\/|$)/.test(urlPath)) return false;
  if (/^\/api\/parachute\/(sweep|ingest|connect|proofs)/.test(urlPath)) return false;
  const m = urlPath.match(/^\/api\/parachute\/releases\/([^/]+)\/.+/);
  if (m) return isJudgeFlag(decodeURIComponent(m[1]));
  return true;
}
