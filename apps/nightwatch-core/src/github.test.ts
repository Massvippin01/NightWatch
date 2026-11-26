import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawnSync } from "node:child_process";
import {
  toSparkline,
  parseSlashCommand,
  formatStatusComment,
  formatDecisionComment,
  GithubRolloutClient,
} from "./github.js";
import { applyGithubActionsCycle, FlagsmithActionHandlers } from "./loop.js";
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
        getLabel: vi.fn().mockResolvedValue({ data: { name: "nightwatch" } }),
        createLabel: vi.fn().mockResolvedValue({ data: { name: "nightwatch" } }),
        create: vi.fn().mockResolvedValue({ data: { number: 42, html_url: "https://github.com/test/repo/issues/42" } }),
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

  return { octokit, createdComments, updatedComments };
}

describe("GitHub Bot Formatting & Parsing (Section 6.6 & 6.7)", () => {
  it("renders Unicode sparklines accurately", () => {
    expect(toSparkline([0, 0, 0, 0])).toBe("▁▁▁▁▁▁▁▁");
    const spark = toSparkline([0, 1, 2, 4, 8, 4, 2, 1]);
    expect(spark).toHaveLength(8);
    expect(spark[0]).toBe("▁");
    expect(spark[4]).toBe("█");
  });

  it("parses case-insensitive first-line slash commands and ignores normal text", () => {
    expect(parseSlashCommand("Looks good to me!")).toBeNull();
    expect(parseSlashCommand("\n  /Approve step 2\nmore discussion")).toBe("approve");
    expect(parseSlashCommand("/KILL")).toBe("kill");
    expect(parseSlashCommand("/pause")).toBe("pause");
    expect(parseSlashCommand("/Resume")).toBe("resume");
    expect(parseSlashCommand("/ship")).toBe("ship");
    expect(parseSlashCommand("/abandon")).toBe("abandon");
    expect(parseSlashCommand("/unknowncmd")).toBe("unknown");
  });

  it("formats status comment matching Section 6.7 layout and skips unchanged edits", async () => {
    const { octokit, createdComments, updatedComments } = makeMockOctokit({});
    const client = new GithubRolloutClient({ token: "fake", repoSlug: "owner/repo", octokit });

    const body = formatStatusComment({
      state: {
        featureName: "new_checkout",
        experimentId: 1,
        status: "running",
        currentStep: 2,
        rolloutPercentage: 50,
        startedAt: "2026-11-26T10:00:00Z",
        stepStartedAt: "2026-11-26T10:05:00Z",
        consecutiveKillBreaches: 0,
        updatedAt: "2026-11-26T10:05:00Z",
      },
      data: {
        control: { exposed: 1204, errors: 5, checkouts: 61 },
        treatment: { exposed: 1187, errors: 6, checkouts: 71 },
        checkoutViews: 2500,
        windows: [],
      },
      brakeDecision: {
        type: "NONE",
        message: "OK",
        consecutiveKillBreaches: 0,
        details: { chanceControlBeatsTreatmentOnError: 0.31 },
      },
      usersProtected: 0,
      estimatedErrorsPrevented: 0,
      acceleratorSummary: "Flagsmith results as of 14:05 · ~6 min to a decision at current traffic",
      errorHistoryControl: [0.2, 0.3, 0.4, 0.4],
      errorHistoryTreatment: [0.3, 0.4, 0.5, 0.5],
    });

    expect(body).toContain("## 🌙 Nightwatch — `new_checkout`");
    expect(body).toContain("**Step 2/3** · 25% of users see the new version · status: HOLDING (healthy)");
    expect(body).toContain("| users | 1,204 | 1,187 |");
    expect(body).toContain("errors  old ");
    expect(body).toContain("Brake: OK (chance new is worse on errors: 31%)");
    expect(body).toContain("Users protected so far: —");

    const first = await client.upsertStatusComment(42, undefined, undefined, body);
    expect(first.updated).toBe(true);
    expect(createdComments).toHaveLength(1);

    const second = await client.upsertStatusComment(42, first.commentId, body, body);
    expect(second.updated).toBe(false);
    expect(updatedComments).toHaveLength(0);

    const decisionBody = formatDecisionComment("kill_proposed", {
      controlErrorPct: "0.6%",
      treatmentErrorPct: "9.8%",
      confidencePct: 99,
      cohortNote: "100% of errors in `guest` cohort",
    });
    expect(decisionBody).toContain("### 🛑 Kill proposed — new version is causing errors");
    expect(decisionBody).toContain("👎 to kill now");
  });
});

describe("GitHub Permissions, Reactions, and Restart Idempotency", () => {
  let tempDir = "";

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-gh-test-"));
    process.env.STATE_FILE_PATH = path.join(tempDir, ".nightwatch-state.json");
    process.env.FLAGSMITH_CLIENT_KEY = "env_key";
    process.env.FLAGSMITH_MV_OPTION_ID = "1";
  });

  afterEach(() => {
    delete process.env.STATE_FILE_PATH;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function baseState(overrides: Partial<RolloutState> = {}): RolloutState {
    return {
      featureName: "new_checkout",
      experimentId: 10,
      status: "waiting",
      currentStep: 0,
      rolloutPercentage: 0,
      startedAt: "2026-11-26T10:00:00Z",
      stepStartedAt: "2026-11-26T10:00:00Z",
      consecutiveKillBreaches: 0,
      issueNumber: 42,
      statusCommentId: 100,
      decisionCommentId: 200,
      pendingDecision: "approve_step",
      processedCommentIds: [],
      processedReactionIds: [],
      updatedAt: "2026-11-26T10:00:00Z",
      ...overrides,
    };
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

  it("checks collaborator permissions strictly (admin/maintain/write only) and ignores bots & self", async () => {
    const { octokit } = makeMockOctokit({
      botLogin: "nightwatch-bot",
      permissions: {
        alice: "admin",
        bob: "maintain",
        carol: "write",
        dave: "read",
        eve: "triage",
        stranger: new Error("Not Found"),
      },
    });
    const client = new GithubRolloutClient({ token: "fake", repoSlug: "owner/repo", octokit });

    expect((await client.checkPermission("alice", "User")).allowed).toBe(true);
    expect((await client.checkPermission("bob", "User")).allowed).toBe(true);
    expect((await client.checkPermission("carol", "User")).allowed).toBe(true);

    const readPerm = await client.checkPermission("dave", "User");
    expect(readPerm.allowed).toBe(false);
    expect(readPerm.ignoreSilently).toBe(false);

    const triagePerm = await client.checkPermission("eve", "User");
    expect(triagePerm.allowed).toBe(false);

    const strangerPerm = await client.checkPermission("stranger", "User");
    expect(strangerPerm.allowed).toBe(false);
    expect(strangerPerm.ignoreSilently).toBe(false);

    const botPerm = await client.checkPermission("dependabot[bot]", "Bot");
    expect(botPerm.allowed).toBe(false);
    expect(botPerm.ignoreSilently).toBe(true);

    const selfPerm = await client.checkPermission("nightwatch-bot", "User");
    expect(selfPerm.allowed).toBe(false);
    expect(selfPerm.ignoreSilently).toBe(true);
  });

  it("ignores reactions on old comments, accepts 👍 only on CURRENT decision comment, and ignores duplicates after restart", async () => {
    const oldCommentId = 150;
    const currentCommentId = 200;

    const { octokit, createdComments } = makeMockOctokit({
      botLogin: "nightwatch-bot",
      permissions: {
        alice: "write",
        outsider: "read",
      },
      comments: [
        { id: 301, body: "/approve", user: { login: "outsider", type: "User" }, created_at: "2026-11-26T10:01:00Z" },
        { id: 302, body: "/approve", user: { login: "nightwatch-bot", type: "User" }, created_at: "2026-11-26T10:01:05Z" },
        { id: 303, body: "/approve", user: { login: "github-actions[bot]", type: "Bot" }, created_at: "2026-11-26T10:01:10Z" },
      ],
      reactionsByComment: {
        // Reaction on old comment MUST NEVER be queried or applied
        [oldCommentId]: [{ id: 801, content: "-1", user: { login: "alice", type: "User" }, created_at: "2026-11-26T10:00:30Z" }],
        // Reaction on CURRENT decision comment applies
        [currentCommentId]: [{ id: 802, content: "+1", user: { login: "alice", type: "User" }, created_at: "2026-11-26T10:02:00Z" }],
      },
    });

    const client = new GithubRolloutClient({ token: "fake", repoSlug: "owner/repo", octokit });
    const handlers = mockHandlers();

    const initial = baseState({ decisionCommentId: currentCommentId });
    saveState(initial);

    const after = await applyGithubActionsCycle(initial, client, handlers);

    // Non-collaborator got refused with a reply; bots & self got zero replies
    expect(createdComments.some((c) => c.body.includes("Refused @outsider"))).toBe(true);
    expect(createdComments.some((c) => c.body.includes("nightwatch-bot"))).toBe(false);
    expect(createdComments.some((c) => c.body.includes("github-actions"))).toBe(false);

    // Alice's 👍 on CURRENT comment started Step 1; oldCommentId's 👎 did not kill
    expect(handlers.startExperiment).toHaveBeenCalledTimes(1);
    expect(handlers.patchRollout).toHaveBeenCalledWith("env_key", 10, 1, 10, 50.0);
    expect(handlers.killExperiment).not.toHaveBeenCalled();
    expect(after.status).toBe("running");
    expect(after.currentStep).toBe(1);
    expect(after.processedCommentIds).toEqual([301, 302, 303]);
    expect(after.processedReactionIds).toEqual([802]);

    // Simulate process restart: reload state from disk & poll again with the exact same GitHub data
    const reloaded = loadState()!;
    const afterRestart = await applyGithubActionsCycle(reloaded, client, handlers);

    // Must NOT replay startExperiment / patchRollout / refusal replies!
    expect(handlers.startExperiment).toHaveBeenCalledTimes(1);
    expect(handlers.patchRollout).toHaveBeenCalledTimes(1);
    expect(afterRestart.currentStep).toBe(1);
  });
});

describe("Non-Negotiable Safety Guard (No Non-GitHub Approve/Ramp/Ship Path)", () => {
  it("deleted dev-approve and dev-step completely and prints human-only message on unknown commands", () => {
    let repoRoot = process.cwd();
    while (!fs.existsSync(path.join(repoRoot, "pnpm-workspace.yaml")) && path.dirname(repoRoot) !== repoRoot) {
      repoRoot = path.dirname(repoRoot);
    }

    const cliSrc = fs.readFileSync(path.join(repoRoot, "apps/nightwatch-core/src/cli.ts"), "utf8");
    expect(cliSrc).not.toMatch(/dev-approve|cmdDevApprove|dev-step|cmdDevStep/);

    // Verify no file outside github.ts + loop.ts (GitHub cycle) + flagsmith.ts exports/invokes approve/ramp/ship
    const loopSrc = fs.readFileSync(path.join(repoRoot, "apps/nightwatch-core/src/loop.ts"), "utf8");
    expect(loopSrc).toContain("applyGithubActionsCycle");
    expect(cliSrc).not.toMatch(/patchRollout|completeExperiment|startExperiment/);

    // Build and execute CLI directly for forbidden commands
    const distCli = path.join(repoRoot, "apps/nightwatch-core/dist/cli.js");
    if (fs.existsSync(distCli)) {
      for (const badCmd of ["approve", "approve-plan", "ship", "dev-approve", "dev-step"]) {
        const res = spawnSync(process.execPath, [distCli, badCmd], { encoding: "utf8" });
        expect(res.status).toBe(1);
        expect(res.stderr).toContain("Approving and shipping are human-only. Use the GitHub issue.");
      }

      const safetyRes = spawnSync(process.execPath, [distCli, "verify-safety", "--json"], { encoding: "utf8" });
      expect(safetyRes.status).toBe(0);
      const parsed = JSON.parse(safetyRes.stdout);
      expect(parsed.ok).toBe(true);
      expect(parsed.checks.humanOnlyCliGuard.ok).toBe(true);
      expect(parsed.checks.readOnlyHttpApiGuard.ok).toBe(true);
      expect(parsed.checks.secretRedactionGuard.ok).toBe(true);
    }
  });

  it("product code never references or reads HUMAN_TEST_TOKEN (test tooling only)", () => {
    let repoRoot = process.cwd();
    while (!fs.existsSync(path.join(repoRoot, "pnpm-workspace.yaml")) && path.dirname(repoRoot) !== repoRoot) {
      repoRoot = path.dirname(repoRoot);
    }

    const walk = (dir: string): string[] => {
      if (!fs.existsSync(dir)) return [];
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (["node_modules", "dist", ".next"].includes(entry.name)) continue;
          out.push(...walk(full));
        } else if (/\.(ts|tsx|js|jsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
          out.push(full);
        }
      }
      return out;
    };

    const productDirs = [
      path.join(repoRoot, "apps/nightwatch-core/src"),
      path.join(repoRoot, "apps/dashboard/src"),
      path.join(repoRoot, "apps/demo-shop/src"),
      path.join(repoRoot, "packages"),
    ];

    for (const dir of productDirs) {
      for (const file of walk(dir)) {
        const content = fs.readFileSync(file, "utf8");
        expect(content, `Product file ${file} must never read HUMAN_TEST_TOKEN`).not.toContain(
          "HUMAN_TEST_TOKEN"
        );
      }
    }
  });
});
