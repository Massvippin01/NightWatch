import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawnSync } from "node:child_process";
import { Octokit } from "@octokit/rest";
import { GithubRolloutClient, parseSlashCommand, formatDecisionComment } from "./github.js";
import {
  applyGithubActionsCycle,
  executeBrakeCycle,
  executeAcceleratorCycle,
  FlagsmithActionHandlers,
} from "./loop.js";
import { saveState, loadState, RolloutState } from "./state.js";

function makeMockOctokit(overrides: {
  botLogin?: string;
  permissions?: Record<string, string | Error>;
  comments?: any[];
  reactionsByComment?: Record<number, any[]>;
}) {
  const createdComments: Array<{ issue_number: number; body: string }> = [];
  const updatedComments: Array<{ comment_id: number; body: string }> = [];

  const octokit: any = {
    rest: {
      users: {
        getAuthenticated: vi.fn().mockResolvedValue({ data: { login: overrides.botLogin ?? "nightwatch-bot" } }),
      },
      repos: {
        getCollaboratorPermissionLevel: vi.fn().mockImplementation(async ({ username }: { username: string }) => {
          const entry = overrides.permissions?.[username];
          if (entry instanceof Error) throw entry;
          return { data: { permission: entry ?? "none" } };
        }),
      },
      issues: {
        createComment: vi.fn().mockImplementation(async ({ issue_number, body }: any) => {
          createdComments.push({ issue_number, body });
          return { data: { id: 900 + createdComments.length } };
        }),
        updateComment: vi.fn().mockImplementation(async ({ comment_id, body }: any) => {
          updatedComments.push({ comment_id, body });
          return { data: { id: comment_id } };
        }),
        listComments: vi.fn().mockResolvedValue({ data: overrides.comments ?? [] }),
      },
      reactions: {
        listForIssueComment: vi.fn().mockImplementation(async ({ comment_id }: { comment_id: number }) => ({
          data: overrides.reactionsByComment?.[comment_id] ?? [],
        })),
      },
    },
  };

  return { octokit: octokit as Octokit, createdComments, updatedComments };
}

function mockHandlers(): FlagsmithActionHandlers {
  return {
    startExperiment: vi.fn().mockResolvedValue({}),
    patchRollout: vi.fn().mockResolvedValue({}),
    killExperiment: vi.fn().mockResolvedValue({}),
    pauseExperiment: vi.fn().mockResolvedValue({}),
    completeExperiment: vi.fn().mockResolvedValue({}),
  };
}

describe("Autopilot Mode (ROLLOUT_MODE=autopilot)", () => {
  let tempDir = "";

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-autopilot-test-"));
    process.env.STATE_FILE_PATH = path.join(tempDir, ".nightwatch-state.json");
    process.env.REPORTS_DIR = path.join(tempDir, "reports");
    process.env.FLAGSMITH_CLIENT_KEY = "env_key";
    process.env.FLAGSMITH_MV_OPTION_ID = "1";
    process.env.HOLD_MINUTES = "1";
    process.env.AUTO_KILL = "false";
  });

  afterEach(() => {
    delete process.env.STATE_FILE_PATH;
    delete process.env.REPORTS_DIR;
    delete process.env.HOLD_MINUTES;
    delete process.env.AUTO_KILL;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function autopilotState(overrides: Partial<RolloutState> = {}): RolloutState {
    return {
      featureName: "new_checkout",
      experimentId: 10,
      rolloutMode: "autopilot",
      planApproved: false,
      shipMode: "auto",
      status: "waiting",
      currentStep: 0,
      rolloutPercentage: 0,
      startedAt: "2026-11-26T10:00:00Z",
      stepStartedAt: "2026-11-26T10:00:00Z",
      consecutiveKillBreaches: 0,
      issueNumber: 7,
      statusCommentId: 100,
      decisionCommentId: 200,
      pendingDecision: "approve_plan",
      processedCommentIds: [],
      processedReactionIds: [],
      updatedAt: "2026-11-26T10:00:00Z",
      ...overrides,
    };
  }

  it("formats full autopilot plan comment and parses /approve-plan & /abort", () => {
    expect(parseSlashCommand("/approve-plan")).toBe("approve_plan");
    expect(parseSlashCommand("/ABORT")).toBe("abort");

    const plan = formatDecisionComment("approve_plan", {
      holdMinutes: 2,
      shipMode: "auto",
      minExposed: 50,
      minErrors: 5,
      minRatio: 1.5,
      killConfidencePct: 95,
    });
    expect(plan).toContain("Autopilot Rollout Plan");
    expect(plan).toContain("Hold time:");
    expect(plan).toContain("Safety rules:");
    expect(plan).toContain("ship: auto");
    expect(plan).toContain("/approve-plan");
  });

  it("requires human plan approval before any step (blocks unapproved /read users and unapproved accelerator)", async () => {
    const handlers = mockHandlers();
    const unapproved = autopilotState({ planApproved: false, status: "waiting" });
    saveState(unapproved);

    // Accelerator MUST NOT advance when awaiting plan approval
    const accRes = await executeAcceleratorCycle(
      unapproved,
      { type: "NONE", message: "OK", consecutiveKillBreaches: 0 },
      null,
      {
        handlers,
        rawMetrics: {
          control: { exposed: 80, errors: 0, checkouts: 35 },
          treatment: { exposed: 80, errors: 0, checkouts: 45 },
          checkoutViews: 160,
          windows: [],
        },
        nowMs: Date.now() + 10 * 60_000,
      }
    );
    expect(accRes.readyForApproval).toBe(false);
    expect(handlers.patchRollout).not.toHaveBeenCalled();

    // Read-only user commenting /approve-plan is REFUSED
    const { octokit, createdComments } = makeMockOctokit({
      permissions: { reader: "read", admin: "admin" },
      comments: [
        { id: 301, body: "/approve-plan", user: { login: "reader", type: "User" }, created_at: "2026-11-26T10:01:00Z" },
      ],
      reactionsByComment: {
        200: [{ id: 801, content: "+1", user: { login: "admin", type: "User" }, created_at: "2026-11-26T10:02:00Z" }],
      },
    });
    const client = new GithubRolloutClient({ token: "fake", repoSlug: "owner/repo", octokit });
    const after = await applyGithubActionsCycle(unapproved, client, handlers);

    expect(createdComments.some((c) => c.body.includes("Refused @reader"))).toBe(true);
    expect(after.status).toBe("running");
    expect(after.planApproved).toBe(true);
    expect(after.currentStep).toBe(1);
    expect(handlers.startExperiment).toHaveBeenCalledTimes(1);
    expect(handlers.patchRollout).toHaveBeenCalledWith("env_key", 10, 1, 10, 50.0);
  });

  it("auto-advances Step 1 -> 2 -> 3 -> auto-ships ONLY when accelerator rules pass, and honors ship=ask", async () => {
    const handlers = mockHandlers();
    const { octokit, createdComments } = makeMockOctokit({});
    const client = new GithubRolloutClient({ token: "fake", repoSlug: "owner/repo", octokit });

    const stepStarted = Date.parse("2026-11-26T10:00:00Z");
    const st1 = autopilotState({
      status: "running",
      planApproved: true,
      currentStep: 1,
      rolloutPercentage: 10,
      stepStartedAt: "2026-11-26T10:00:00Z",
    });
    saveState(st1);

    const healthyMetrics = {
      control: { exposed: 100, errors: 0, checkouts: 35 },
      treatment: { exposed: 100, errors: 0, checkouts: 50 },
      checkoutViews: 200,
      windows: [],
    };

    // Hold time NOT met (20s < 1m) -> must NOT advance
    await executeAcceleratorCycle(
      st1,
      { type: "NONE", message: "OK", consecutiveKillBreaches: 0 },
      client,
      { handlers, rawMetrics: healthyMetrics, officialMetrics: null, nowMs: stepStarted + 20_000 }
    );
    expect(handlers.patchRollout).not.toHaveBeenCalled();

    // Brake alarm active -> must NOT advance even when hold time met
    await executeAcceleratorCycle(
      st1,
      { type: "PAUSE_SRM_ALARM", message: "SRM alarm", consecutiveKillBreaches: 0 },
      client,
      { handlers, rawMetrics: healthyMetrics, officialMetrics: null, nowMs: stepStarted + 90_000 }
    );
    expect(handlers.patchRollout).not.toHaveBeenCalled();

    // Rules pass Step 1 -> auto-advance to Step 2
    await executeAcceleratorCycle(
      st1,
      { type: "NONE", message: "OK", consecutiveKillBreaches: 0 },
      client,
      { handlers, rawMetrics: healthyMetrics, officialMetrics: null, nowMs: stepStarted + 90_000 }
    );
    expect(handlers.patchRollout).toHaveBeenLastCalledWith("env_key", 10, 1, 50, 50.0);
    expect(loadState()?.currentStep).toBe(2);
    expect(createdComments.some((c) => c.body.includes("Autopilot Auto-Advanced") && c.body.includes("Step 2/3"))).toBe(true);

    // Rules pass Step 3 with shipMode="auto" -> completeExperiment("variant")
    const st3Auto = autopilotState({
      status: "running",
      planApproved: true,
      shipMode: "auto",
      currentStep: 3,
      rolloutPercentage: 100,
      stepStartedAt: "2026-11-26T10:00:00Z",
    });
    saveState(st3Auto);
    await executeAcceleratorCycle(
      st3Auto,
      { type: "NONE", message: "OK", consecutiveKillBreaches: 0 },
      client,
      { handlers, rawMetrics: healthyMetrics, officialMetrics: null, nowMs: stepStarted + 90_000 }
    );
    expect(handlers.completeExperiment).toHaveBeenCalledWith("env_key", 10, "variant", 1);
    expect(loadState()?.status).toBe("completed");
    expect(createdComments.some((c) => c.body.includes("Autopilot Auto-Shipped"))).toBe(true);

    // Rules pass Step 3 with shipMode="ask" -> posts ship question, does NOT auto-ship
    const handlersAsk = mockHandlers();
    const st3Ask = autopilotState({
      status: "running",
      planApproved: true,
      shipMode: "ask",
      currentStep: 3,
      rolloutPercentage: 100,
      stepStartedAt: "2026-11-26T10:00:00Z",
    });
    saveState(st3Ask);
    await executeAcceleratorCycle(
      st3Ask,
      { type: "NONE", message: "OK", consecutiveKillBreaches: 0 },
      client,
      { handlers: handlersAsk, rawMetrics: healthyMetrics, officialMetrics: null, nowMs: stepStarted + 90_000 }
    );
    expect(handlersAsk.completeExperiment).not.toHaveBeenCalled();
    expect(loadState()?.pendingDecision).toBe("ship");
  });

  it("auto-kills on 2 consecutive brake breaches in autopilot even when AUTO_KILL=false", async () => {
    const handlers = mockHandlers();
    const { octokit, createdComments } = makeMockOctokit({});
    const client = new GithubRolloutClient({ token: "fake", repoSlug: "owner/repo", octokit });

    const bugData = {
      control: { exposed: 100, errors: 0, checkouts: 45 },
      treatment: { exposed: 100, errors: 30, checkouts: 20 },
      checkoutViews: 200,
      windows: [],
    };

    const st = autopilotState({
      status: "running",
      planApproved: true,
      currentStep: 2,
      rolloutPercentage: 50,
      consecutiveKillBreaches: 1, // 2nd breach triggers auto-kill
    });
    saveState(st);

    const decision = await executeBrakeCycle(st, client, { handlers, eventData: bugData });
    expect(decision.type).toBe("KILL_TRIGGERED");
    expect(handlers.killExperiment).toHaveBeenCalledWith("env_key", 10, 1, 50);
    expect(loadState()?.status).toBe("killed");
    expect(createdComments.some((c) => c.body.includes("Autopilot Auto-Stopped"))).toBe(true);
  });

  it("/pause stops autopilot advancement until /resume, and /abort halts treatment immediately", async () => {
    const handlers = mockHandlers();
    const { octokit, createdComments } = makeMockOctokit({
      permissions: { alice: "admin" },
      comments: [
        { id: 401, body: "/pause", user: { login: "alice", type: "User" }, created_at: "2026-11-26T10:01:00Z" },
      ],
    });
    const client = new GithubRolloutClient({ token: "fake", repoSlug: "owner/repo", octokit });

    const running = autopilotState({ status: "running", planApproved: true, currentStep: 1, rolloutPercentage: 10 });
    saveState(running);

    const paused = await applyGithubActionsCycle(running, client, handlers);
    expect(paused.status).toBe("paused");
    expect(handlers.pauseExperiment).toHaveBeenCalledTimes(1);

    // Accelerator MUST NOT advance while paused
    const accWhilePaused = await executeAcceleratorCycle(
      paused,
      { type: "NONE", message: "OK", consecutiveKillBreaches: 0 },
      client,
      {
        handlers,
        rawMetrics: {
          control: { exposed: 100, errors: 0, checkouts: 40 },
          treatment: { exposed: 100, errors: 0, checkouts: 50 },
          checkoutViews: 200,
          windows: [],
        },
        nowMs: Date.now() + 10 * 60_000,
      }
    );
    expect(accWhilePaused.readyForApproval).toBe(false);
    expect(handlers.patchRollout).not.toHaveBeenCalled();

    // /resume restores running
    const { octokit: oct2 } = makeMockOctokit({
      permissions: { alice: "admin" },
      comments: [
        { id: 401, body: "/pause", user: { login: "alice", type: "User" }, created_at: "2026-11-26T10:01:00Z" },
        { id: 402, body: "/resume", user: { login: "alice", type: "User" }, created_at: "2026-11-26T10:02:00Z" },
      ],
    });
    const client2 = new GithubRolloutClient({ token: "fake", repoSlug: "owner/repo", octokit: oct2 });
    const resumed = await applyGithubActionsCycle(paused, client2, handlers);
    expect(resumed.status).toBe("running");

    // /abort kills treatment immediately
    const { octokit: oct3, createdComments: cc3 } = makeMockOctokit({
      permissions: { alice: "admin" },
      comments: [
        { id: 401, body: "/pause", user: { login: "alice", type: "User" }, created_at: "2026-11-26T10:01:00Z" },
        { id: 402, body: "/resume", user: { login: "alice", type: "User" }, created_at: "2026-11-26T10:02:00Z" },
        { id: 403, body: "/abort", user: { login: "alice", type: "User" }, created_at: "2026-11-26T10:03:00Z" },
      ],
    });
    const client3 = new GithubRolloutClient({ token: "fake", repoSlug: "owner/repo", octokit: oct3 });
    const aborted = await applyGithubActionsCycle(resumed, client3, handlers);
    expect(aborted.status).toBe("killed");
    expect(handlers.killExperiment).toHaveBeenCalledTimes(1);
    expect(cc3.some((c) => c.body.includes("Aborted by @alice"))).toBe(true);
    expect(createdComments.some((c) => c.body.includes("Autopilot auto-advancement halted"))).toBe(true);
  });

  it("CLI refuses approve-plan cleanly with HUMAN_ONLY_MESSAGE", () => {
    let repoRoot = process.cwd();
    while (!fs.existsSync(path.join(repoRoot, "pnpm-workspace.yaml")) && path.dirname(repoRoot) !== repoRoot) {
      repoRoot = path.dirname(repoRoot);
    }
    const distCli = path.join(repoRoot, "apps/nightwatch-core/dist/cli.js");
    if (fs.existsSync(distCli)) {
      const res = spawnSync(process.execPath, [distCli, "approve-plan"], { encoding: "utf8" });
      expect(res.status).toBe(1);
      expect(res.stderr).toContain("Approving and shipping are human-only. Use the GitHub issue.");
    }
  });
});
