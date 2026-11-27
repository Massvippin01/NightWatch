import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

describe("Phase 10B Targeting: Stages, Pinned/Excluded & Partial Rollback", () => {
  let tmpDir = "";
  const origEnv = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-target-"));
    process.env.STATE_FILE_PATH = path.join(tmpDir, "state.json");
    process.env.FLAGSMITH_CLIENT_KEY = "env_key_test";
    process.env.FLAGSMITH_PROJECT_ID = "1";
    process.env.FLAGSMITH_FEATURE_ID = "10";
    process.env.FLAGSMITH_MV_OPTION_ID = "20";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...origEnv };
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("provisions pinned identities, excluded identities/segments, and cleans up every resource on finalize", async () => {
    const cliOps: string[] = [];
    vi.doMock("./flagsmith.js", () => ({
      startExperiment: vi.fn(),
      patchRollout: vi.fn(),
      killExperiment: vi.fn(),
      pauseExperiment: vi.fn(),
      completeExperiment: vi.fn(),
      refreshExperimentResults: vi.fn(),
      setFeatureDescription: vi.fn(),
      getEnvironmentIdByKey: vi.fn().mockResolvedValue(5),
      getOrCreateIdentity: vi.fn().mockImplementation(async (_e, _id, identifier: string) => {
        cliOps.push(`id:${identifier}`);
        return identifier === "alice@company.com" ? 101 : 102;
      }),
      setIdentityOverride: vi.fn().mockImplementation(async (_e, identityId: number, spec: any) => {
        cliOps.push(`id_ov:${identityId}:${spec.variant}`);
        return { identityId, featureStateId: identityId * 10 };
      }),
      getOrCreateSegment: vi.fn().mockImplementation(async (_p, spec: any) => {
        cliOps.push(`seg:${spec.name}:${spec.trait}=${spec.value}`);
        return { segmentId: 301, created: true };
      }),
      createSegmentOverride: vi.fn().mockImplementation(async (_e, _f, spec: any) => {
        cliOps.push(`seg_ov:${spec.segmentId}:${spec.variant}`);
        return { featureStateId: 401, featureSegmentId: 501 };
      }),
      cleanupNightwatchTargeting: vi.fn().mockResolvedValue({
        deletedIdentityOverrides: 2,
        deletedOverrides: 1,
        deletedSegments: 1,
        errors: [],
      }),
    }));

    const { provisionInitialTargeting } = await import("./targeting.js");
    const cleanup = await provisionInitialTargeting({
      envApiKey: "env_key_test",
      projectId: 1,
      featureId: 10,
      mvOptionId: 20,
      featureName: "new_checkout",
      cfg: {
        pinnedIdentities: ["alice@company.com"],
        excludedIdentities: ["locked_partner"],
        excludedSegments: [{ name: "enterprise_vip", trait: "plan", operator: "EQUAL", value: "enterprise" }],
      },
    });

    expect(cliOps).toEqual([
      "id:alice@company.com",
      "id_ov:101:treatment",
      "id:locked_partner",
      "id_ov:102:control",
      "seg:enterprise_vip:plan=enterprise",
      "seg_ov:301:control",
    ]);
    expect(cleanup).toEqual({
      segmentIds: [301],
      featureSegmentIds: [501],
      featureStateIds: [401],
      identityOverrides: [
        { identityId: 101, featureStateId: 1010 },
        { identityId: 102, featureStateId: 1020 },
      ],
    });
  });

  it("segment stage advances after holdMinutes without waiting for A/B sample sizes, honoring approval: auto|human", async () => {
    const patchMock = vi.fn().mockResolvedValue({});
    const startMock = vi.fn().mockResolvedValue({});
    const segCreateMock = vi.fn().mockResolvedValue({ segmentId: 77, created: true });
    const segOvMock = vi.fn().mockResolvedValue({ featureStateId: 88, featureSegmentId: 99 });

    vi.doMock("./flagsmith.js", async (importOriginal) => {
      const actual = await importOriginal<typeof import("./flagsmith.js")>();
      return {
        ...actual,
        startExperiment: startMock,
        patchRollout: patchMock,
        killExperiment: vi.fn(),
        pauseExperiment: vi.fn(),
        completeExperiment: vi.fn(),
        refreshExperimentResults: vi.fn(),
        setFeatureDescription: vi.fn(),
        getEnvironmentIdByKey: vi.fn().mockResolvedValue(5),
        getOrCreateSegment: segCreateMock,
        createSegmentOverride: segOvMock,
        cleanupNightwatchTargeting: vi.fn(),
      };
    });
    vi.doMock("./events.js", () => ({
      getBrakeEventsData: vi.fn().mockResolvedValue({
        control: { exposed: 0, errors: 0, checkouts: 0 },
        treatment: { exposed: 0, errors: 0, checkouts: 0 },
        checkoutViews: 0,
        windows: [],
      }),
      getKillErrorRows: vi.fn().mockResolvedValue([]),
      closeEventsDbPool: vi.fn(),
    }));

    const stateMod = await import("./state.js");
    const { executeAcceleratorCycle } = await import("./loop.js");

    const now = Date.now();
    stateMod.saveState({
      featureName: "staged_checkout",
      featureId: 10,
      mvOptionId: 20,
      experimentId: 99,
      rolloutMode: "autopilot",
      planApproved: true,
      issueNumber: 42,
      shipMode: "ask",
      steps: [10, 100],
      stages: [
        { name: "internal", kind: "segment", trait: "is_internal", operator: "EQUAL", value: "true", holdMinutes: 0.2, approval: "human" },
        { name: "beta", kind: "segment", trait: "tier", operator: "EQUAL", value: "beta", holdMinutes: 0.2, approval: "auto" },
        { name: "everyone_10%", kind: "percentage", percentage: 10, holdMinutes: 0.2, approval: "human" },
      ],
      currentStageIndex: 0,
      stageStartedAt: new Date(now - 30_000).toISOString(),
      status: "running",
      currentStep: 0,
      rolloutPercentage: 0,
      startedAt: new Date(now - 30_000).toISOString(),
      stepStartedAt: new Date(now - 30_000).toISOString(),
      consecutiveKillBreaches: 0,
      updatedAt: new Date(now).toISOString(),
    });
    const initialState = stateMod.loadState()!;

    const mockGh = {
      postComment: vi.fn().mockResolvedValue(555),
      upsertStatusComment: vi.fn().mockResolvedValue({ commentId: 1, updated: true }),
    } as any;

    // 1. Stage 0 (internal, 0.5m > 0.2m hold) auto-advances to Stage 1 (beta, approval: auto) even with 0 A/B exposures
    const accel1 = await executeAcceleratorCycle(
      initialState,
      { type: "NONE", message: "healthy", consecutiveKillBreaches: 0 },
      mockGh,
      {
        nowMs: now,
        handlers: {
          startExperiment: startMock,
          patchRollout: patchMock,
          killExperiment: vi.fn(),
          pauseExperiment: vi.fn(),
          completeExperiment: vi.fn(),
        },
      }
    );
    expect(accel1.readyForApproval).toBe(true);
    expect(segCreateMock).toHaveBeenCalledWith(1, expect.objectContaining({ trait: "tier", value: "beta" }));
    expect(segOvMock).toHaveBeenCalled();

    const afterStage1 = stateMod.loadState()!;
    expect(afterStage1.currentStageIndex).toBe(1);

    // 2. Stage 1 hold expires -> Stage 2 has approval: human, so it asks human instead of auto-advancing
    stateMod.updateState({ stageStartedAt: new Date(now - 60_000).toISOString() });
    await executeAcceleratorCycle(
      stateMod.loadState()!,
      { type: "NONE", message: "healthy", consecutiveKillBreaches: 0 },
      mockGh,
      {
        nowMs: now,
        handlers: {
          startExperiment: startMock,
          patchRollout: patchMock,
          killExperiment: vi.fn(),
          pauseExperiment: vi.fn(),
          completeExperiment: vi.fn(),
        },
      }
    );
    const waitingHuman = stateMod.loadState()!;
    expect(waitingHuman.currentStageIndex).toBe(1);
    expect(waitingHuman.pendingDecision).toBe("approve_step");
    expect(patchMock).not.toHaveBeenCalled();
  });

  it("partial rollback: autopilot auto-stops failing confident segment only; guarded asks 👍 partial vs 👎 everyone", async () => {
    const segCreateMock = vi.fn().mockResolvedValue({ segmentId: 801, created: true });
    const segOvMock = vi.fn().mockResolvedValue({ featureStateId: 901, featureSegmentId: 951 });
    const killMock = vi.fn().mockResolvedValue({});

    vi.doMock("./flagsmith.js", async (importOriginal) => {
      const actual = await importOriginal<typeof import("./flagsmith.js")>();
      return {
        ...actual,
        startExperiment: vi.fn(),
        patchRollout: vi.fn(),
        killExperiment: killMock,
        pauseExperiment: vi.fn(),
        completeExperiment: vi.fn(),
        refreshExperimentResults: vi.fn(),
        setFeatureDescription: vi.fn(),
        getEnvironmentIdByKey: vi.fn().mockResolvedValue(5),
        getOrCreateSegment: segCreateMock,
        createSegmentOverride: segOvMock,
        cleanupNightwatchTargeting: vi.fn(),
      };
    });

    const stateMod = await import("./state.js");
    const { executeBrakeCycle } = await import("./loop.js");

    const now = Date.now();
    const iosFailingData = {
      control: { exposed: 90, errors: 1, checkouts: 40 },
      treatment: { exposed: 90, errors: 18, checkouts: 30 },
      checkoutViews: 180,
      windows: [],
      segmentStats: [
        { trait: "platform", value: "web", control: { exposed: 30, errors: 1 }, treatment: { exposed: 30, errors: 1 } },
        { trait: "platform", value: "mobile_android", control: { exposed: 30, errors: 0 }, treatment: { exposed: 30, errors: 0 } },
        { trait: "platform", value: "mobile_ios", control: { exposed: 30, errors: 0 }, treatment: { exposed: 30, errors: 17 } },
      ],
    };

    // Case A: Guarded mode proposes 👍 Stop for iOS only vs 👎 Stop for everyone
    stateMod.saveState({
      featureName: "ios_test",
      featureId: 10,
      mvOptionId: 20,
      experimentId: 12,
      issueNumber: 42,
      rolloutMode: "guarded",
      steps: [10, 50, 100],
      status: "running",
      currentStep: 2,
      rolloutPercentage: 50,
      startedAt: new Date(now - 60_000).toISOString(),
      stepStartedAt: new Date(now - 60_000).toISOString(),
      consecutiveKillBreaches: 1,
      detectorBreaches: { errorRate: 1, newErrorType: 0, segment: 1, latency: 0 },
      updatedAt: new Date(now).toISOString(),
    });
    const guardedState = stateMod.loadState()!;

    const ghMock = {
      postComment: vi.fn().mockResolvedValue(700),
      upsertStatusComment: vi.fn().mockResolvedValue({ commentId: 2, updated: true }),
    } as any;

    await executeBrakeCycle(guardedState, ghMock, { eventData: iosFailingData });
    const proposedState = stateMod.loadState()!;
    expect(proposedState.status).toBe("running");
    expect(proposedState.pendingDecision).toBe("partial_kill_proposed");
    expect(proposedState.pendingPartialTarget?.value).toBe("mobile_ios");

    // Verify with issueNumber so GitHub comment is posted with both options
    stateMod.updateState({ issueNumber: 42, pendingDecision: undefined, consecutiveKillBreaches: 1, detectorBreaches: { errorRate: 1, newErrorType: 0, segment: 1, latency: 0 } });
    await executeBrakeCycle(stateMod.loadState()!, ghMock, { eventData: iosFailingData });
    expect(ghMock.postComment).toHaveBeenCalledWith(
      42,
      expect.stringContaining("stop for iOS users only")
    );
    expect(ghMock.postComment).toHaveBeenCalledWith(
      42,
      expect.stringContaining("stop for everyone")
    );

    // Case B: Autopilot auto-stops only iOS users via priority-0 segment override & keeps rollout running!
    stateMod.updateState({
      rolloutMode: "autopilot",
      planApproved: true,
      consecutiveKillBreaches: 1,
      detectorBreaches: { errorRate: 1, newErrorType: 0, segment: 1, latency: 0 },
      pendingDecision: undefined,
    });
    await executeBrakeCycle(stateMod.loadState()!, ghMock, { eventData: iosFailingData });
    const afterAuto = stateMod.loadState()!;
    expect(afterAuto.status).toBe("running");
    expect(killMock).not.toHaveBeenCalled();
    expect(afterAuto.partialRollbacks).toHaveLength(1);
    expect(afterAuto.partialRollbacks?.[0]).toMatchObject({
      trait: "platform",
      value: "mobile_ios",
      auto: true,
    });
    expect(afterAuto.flagsmithCleanup?.segmentIds).toContain(801);
    expect(afterAuto.timeline?.some((t) => t.action === "auto_partial_kill")).toBe(true);
  });
});
