import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  extractFlagFromAutoStartIssue,
  extractHypothesisFromAutoStartIssue,
  GithubRolloutClient,
} from "./github.js";
import {
  AutoStartProvisioners,
  drainNextQueuedStart,
  pollAndHandleAutoStartIssues,
} from "./autostart.js";
import { loadState, saveState, RolloutState } from "./state.js";

function makeAutoStartOctokit(openStartIssues: any[]) {
  const createdComments: Array<{ issue_number: number; body: string }> = [];
  const updatedComments: Array<{ comment_id: number; body: string }> = [];
  const addedLabels: Array<{ issue_number: number; labels: string[] }> = [];
  const removedLabels: Array<{ issue_number: number; name: string }> = [];

  const octokit: any = {
    rest: {
      users: {
        getAuthenticated: vi.fn().mockResolvedValue({ data: { login: "nightwatch-bot" } }),
      },
      repos: {
        getCollaboratorPermissionLevel: vi.fn().mockResolvedValue({ data: { permission: "write" } }),
      },
      issues: {
        getLabel: vi.fn().mockResolvedValue({ data: { name: "nightwatch" } }),
        createLabel: vi.fn().mockResolvedValue({ data: {} }),
        listForRepo: vi.fn().mockResolvedValue({ data: openStartIssues }),
        addLabels: vi.fn().mockImplementation(async (args: any) => {
          addedLabels.push({ issue_number: args.issue_number, labels: args.labels });
          return { data: [] };
        }),
        removeLabel: vi.fn().mockImplementation(async (args: any) => {
          removedLabels.push({ issue_number: args.issue_number, name: args.name });
          return { data: [] };
        }),
        createComment: vi.fn().mockImplementation(async ({ issue_number, body }: any) => {
          createdComments.push({ issue_number, body });
          return { data: { id: 800 + createdComments.length } };
        }),
        updateComment: vi.fn().mockImplementation(async ({ comment_id, body }: any) => {
          updatedComments.push({ comment_id, body });
          return { data: { id: comment_id } };
        }),
        listComments: vi.fn().mockResolvedValue({ data: [] }),
      },
      reactions: {
        listForIssueComment: vi.fn().mockResolvedValue({ data: [] }),
      },
    },
  };

  return { octokit, createdComments, updatedComments, addedLabels, removedLabels };
}

function mockProvisioners(): AutoStartProvisioners & { descriptions: string[] } {
  const descriptions: string[] = [];
  let nextExp = 50;
  return {
    descriptions,
    ensureFeatureReady: vi.fn().mockResolvedValue({ featureId: 12, mvOptionId: 99 }),
    getFeatureDescription: vi.fn().mockResolvedValue("Original description"),
    getOrCreateMetric: vi.fn().mockResolvedValue(7),
    getOrCreateExperiment: vi.fn().mockImplementation(async () => ({
      id: nextExp++,
      status: "waiting",
      startedAt: "2026-11-27T12:00:00Z",
    })),
    setFeatureDescription: vi.fn().mockImplementation(async (_p, _f, desc) => {
      descriptions.push(desc);
    }),
  };
}

describe("PR Auto-Start & Queueing (Phase 5B)", () => {
  let tmpDir = "";

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-autostart-"));
    process.env.STATE_FILE_PATH = path.join(tmpDir, "state.json");
    process.env.FLAGSMITH_CLIENT_KEY = "env_key";
    process.env.FLAGSMITH_PROJECT_ID = "1";
  });

  afterEach(() => {
    delete process.env.STATE_FILE_PATH;
    delete process.env.FLAGSMITH_CLIENT_KEY;
    delete process.env.FLAGSMITH_PROJECT_ID;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("extracts flag names and hypotheses from marker, label, body, or title", () => {
    expect(
      extractFlagFromAutoStartIssue({
        title: "New rollout",
        body: "<!-- nightwatch-flag:checkout_v2 -->\nPR #12 merged",
      })
    ).toBe("checkout_v2");

    expect(
      extractFlagFromAutoStartIssue({
        title: "Anything",
        labels: [{ name: "nightwatch-start" }, { name: "nightwatch:promo_banner" }],
      })
    ).toBe("promo_banner");

    expect(
      extractFlagFromAutoStartIssue({
        title: "[Nightwatch] Guarded Rollout: search_rerank",
        body: "Triggered from PR merge",
      })
    ).toBe("search_rerank");

    expect(
      extractHypothesisFromAutoStartIssue({
        body: "<!-- nightwatch-hypothesis:Faster checkout boosts conversion -->",
      })
    ).toBe("Faster checkout boosts conversion");
  });

  it("starts an autopilot rollout plan on an open nightwatch-start issue when idle (with no approve/ship calls)", async () => {
    const { octokit, createdComments, addedLabels, removedLabels } = makeAutoStartOctokit([
      {
        number: 61,
        html_url: "https://github.com/Massvippin01/Test/issues/61",
        title: "[Nightwatch] Guarded Rollout: checkout_v2",
        body: "<!-- nightwatch-flag:checkout_v2 -->\nPR #15 merged.",
        labels: [{ name: "nightwatch-start" }],
      },
    ]);
    const gh = new GithubRolloutClient({ token: "fake", repoSlug: "Massvippin01/Test", octokit });
    const prov = mockProvisioners();

    const state = await pollAndHandleAutoStartIssues(gh, prov);

    expect(state).not.toBeNull();
    expect(state?.featureName).toBe("checkout_v2");
    expect(state?.rolloutMode).toBe("autopilot");
    expect(state?.planApproved).toBe(false);
    expect(state?.pendingDecision).toBe("approve_plan");
    expect(state?.status).toBe("waiting");
    expect(state?.issueNumber).toBe(61);
    expect(createdComments.some((c) => c.body.includes("Autopilot Rollout Plan"))).toBe(true);
    expect(createdComments.some((c) => c.body.includes("👍 to approve"))).toBe(true);
    expect(addedLabels).toContainEqual({ issue_number: 61, labels: ["nightwatch"] });
    expect(removedLabels).toContainEqual({ issue_number: 61, name: "nightwatch-start" });
    expect(prov.descriptions[0]).toContain("🌙 Guarded by Nightwatch · step 0/3 · healthy");
  });

  it("queues a second nightwatch-start issue when a rollout is active and starts it on drain", async () => {
    const active: RolloutState = {
      featureName: "existing_flag",
      experimentId: 10,
      rolloutMode: "autopilot",
      planApproved: true,
      shipMode: "auto",
      status: "running",
      currentStep: 1,
      rolloutPercentage: 10,
      startedAt: "2026-11-27T11:00:00Z",
      stepStartedAt: "2026-11-27T11:00:00Z",
      consecutiveKillBreaches: 0,
      issueNumber: 60,
      issueUrl: "https://github.com/Massvippin01/Test/issues/60",
      updatedAt: "2026-11-27T11:00:00Z",
    };
    saveState(active);

    const { octokit, createdComments, addedLabels, removedLabels } = makeAutoStartOctokit([
      {
        number: 62,
        html_url: "https://github.com/Massvippin01/Test/issues/62",
        title: "[Nightwatch] Guarded Rollout: checkout_v2",
        body: "<!-- nightwatch-flag:checkout_v2 -->",
        labels: [{ name: "nightwatch-start" }],
      },
    ]);
    const gh = new GithubRolloutClient({ token: "fake", repoSlug: "Massvippin01/Test", octokit });
    const prov = mockProvisioners();

    const duringActive = await pollAndHandleAutoStartIssues(gh, prov);
    expect(duringActive?.featureName).toBe("existing_flag");
    expect(duringActive?.queuedStarts).toHaveLength(1);
    expect(duringActive?.queuedStarts?.[0].featureName).toBe("checkout_v2");
    expect(createdComments.some((c) => c.issue_number === 62 && c.body.includes("Queued by Nightwatch"))).toBe(true);
    expect(addedLabels).toContainEqual({ issue_number: 62, labels: ["nightwatch", "nightwatch-queued"] });
    expect(removedLabels).toContainEqual({ issue_number: 62, name: "nightwatch-start" });

    // Complete active rollout and drain queue
    saveState({ ...loadState()!, status: "completed" });
    const next = await drainNextQueuedStart(gh, prov);
    expect(next).not.toBeNull();
    expect(next?.featureName).toBe("checkout_v2");
    expect(next?.issueNumber).toBe(62);
    expect(next?.queuedStarts).toHaveLength(0);
    expect(next?.history).toHaveLength(1);
    expect(next?.history?.[0].featureName).toBe("existing_flag");
  });
});
