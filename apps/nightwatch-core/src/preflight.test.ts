import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  discoverPreflightCohorts,
  extractVariantFromResponse,
  formatPreflightSummaryComment,
  renderPreflightTemplate,
  runPreflightChecks,
  sweepOrphanedSyntheticIdentities,
} from "./preflight.js";
import { buildSignedPreflightHeader } from "./flagsmith.js";
import { nonSyntheticSqlPredicate } from "./events.js";
import { applyGithubActionsCycle, FlagsmithActionHandlers } from "./loop.js";
import { loadState, saveState, RolloutState } from "./state.js";

describe("Phase 12A Preflight Checks", () => {
  let tmpDir = "";
  const origEnv = { ...process.env };

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-pf-"));
    process.env.STATE_FILE_PATH = path.join(tmpDir, "state.json");
    process.env.FLAGSMITH_CLIENT_KEY = "env-client-key";
    process.env.FLAGSMITH_PROJECT_ID = "1";
    process.env.FLAGSMITH_FEATURE_ID = "1";
    process.env.FLAGSMITH_MV_OPTION_ID = "2";
    process.env.PREFLIGHT_ENABLED = "true";
  });

  afterEach(() => {
    process.env = { ...origEnv };
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("discovers cohorts from 7d SQL first, then nightwatch.yml fallback, then defaults", async () => {
    const fromSql = await discoverPreflightCohorts(
      {
        envApiKey: "k",
        traits: ["user_type", "platform"],
        fallbackCohorts: [{ trait: "plan", value: "pro" }],
      },
      {
        discoverSqlCohorts: async () => [
          { trait: "user_type", value: "guest" },
          { trait: "platform", value: "mobile_ios" },
        ],
      }
    );
    expect(fromSql.source).toBe("sql_7d");
    expect(fromSql.cohorts).toHaveLength(2);

    const fromCfg = await discoverPreflightCohorts(
      {
        envApiKey: "k",
        traits: ["user_type", "platform"],
        fallbackCohorts: [{ trait: "plan", value: "pro" }],
      },
      { discoverSqlCohorts: async () => [] }
    );
    expect(fromCfg.source).toBe("config_fallback");
    expect(fromCfg.cohorts).toEqual([{ trait: "plan", value: "pro" }]);

    const fromDef = await discoverPreflightCohorts(
      { envApiKey: "k", traits: ["user_type", "platform"] },
      { discoverSqlCohorts: async () => { throw new Error("db offline"); } }
    );
    expect(fromDef.source).toBe("default");
    expect(fromDef.cohorts.length).toBeGreaterThanOrEqual(4);
  });

  it("renders templates, extracts variants, excludes synthetic SQL rows, and signs non-prod headers", () => {
    expect(
      renderPreflightTemplate("/checkout?u={{userId}}&t={{user_type}}", {
        userId: "nw-synth-1",
        user_type: "guest",
      })
    ).toBe("/checkout?u=nw-synth-1&t=guest");

    expect(extractVariantFromResponse("<div>Treatment: New Checkout Flow</div>")).toBe("treatment");
    expect(extractVariantFromResponse("<div>Current Flow</div>")).toBe("control");

    const sqlPred = nonSyntheticSqlPredicate("e");
    expect(sqlPred).toContain("nightwatch_synthetic");
    expect(sqlPred).toContain("nw-synth-%");

    const hdrs = buildSignedPreflightHeader({
      identifier: "nw-synth-guest-1",
      traits: { nightwatch_synthetic: "true", user_type: "guest" },
      secret: "test-secret",
    });
    expect(hdrs["X-Nightwatch-Test"]).toMatch(/^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/);
    const [encodedPayload] = hdrs["X-Nightwatch-Test"].split(".");
    const parsed = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
    expect(parsed.identifier).toBe("nw-synth-guest-1");
    expect(parsed.traits.nightwatch_synthetic).toBe("true");
  });

  it("blocks guest cohort failure with Evidence and always deletes all created synthetic identities", async () => {
    let nextIdentityId = 100;
    const deletedIds: number[] = [];
    const createdOverrides: Array<{ id: number; variant: string }> = [];

    const result = await runPreflightChecks(
      {
        envApiKey: "env-client-key",
        featureName: "new_checkout",
        featureId: 1,
        mvOptionId: 2,
        guardrailEvents: ["error"],
        appBaseUrl: "http://demo-shop:3000",
      },
      {
        discoverSqlCohorts: async () => [
          { trait: "user_type", value: "guest" },
          { trait: "user_type", value: "logged_in" },
          { trait: "platform", value: "web" },
          { trait: "platform", value: "mobile_ios" },
        ],
        getEnvironmentId: async () => 1,
        getOrCreateIdentity: async () => ++nextIdentityId,
        setIdentityTraits: async () => {},
        setIdentityOverride: async (_k, identityId, opts) => {
          createdOverrides.push({ id: identityId, variant: opts.variant });
          return { identityId, featureStateId: identityId + 1000 };
        },
        deleteIdentity: async (_k, identityId) => {
          deletedIds.push(identityId);
        },
        getSyntheticErrorRows: async (ids) =>
          ids.map((id) => ({
            identifier: id,
            timestamp: new Date().toISOString(),
            traits: { user_type: "guest", nightwatch_synthetic: "true", cohort: "guest" },
            metadata: {
              message: "Cannot read properties of undefined (reading 'discount_code')",
              stack:
                "TypeError: Cannot read properties of undefined (reading 'discount_code')\n    at POST (app/api/checkout/route.ts:149:44)",
            },
          })),
        sleep: async () => {},
        refreshWaitMs: 0,
        executeHttpStep: async (step) => {
          if (step.method === "GET") {
            return { status: 200, ok: true, bodyText: "<h1>Treatment: New Checkout Flow</h1>" };
          }
          if (step.headers?.["x-nw-user-type"] === "guest") {
            return {
              status: 500,
              ok: false,
              bodyText: JSON.stringify({
                error: "Cannot read properties of undefined (reading 'discount_code')",
              }),
            };
          }
          return { status: 200, ok: true, bodyText: JSON.stringify({ success: true }) };
        },
      }
    );

    expect(result.status).toBe("blocked");
    expect(result.cohortsTested).toBe(4);
    expect(result.syntheticIdentitiesCreated).toBe(12); // 4 cohorts * 3 identities
    expect(result.cleanedUpCount).toBe(12);
    expect(deletedIds).toHaveLength(12);
    expect(createdOverrides.every((o) => o.variant === "treatment")).toBe(true);
    expect(result.verdicts.find((v) => v.value === "guest")?.passed).toBe(false);
    expect(result.verdicts.filter((v) => v.passed)).toHaveLength(3);
    expect(result.summaryLine).toContain("4 groups tested");
    expect(result.summaryLine).toContain("Release blocked");
    expect(result.summaryLine).toContain("0 real users affected");

    const comment = formatPreflightSummaryComment(result);
    expect(comment).toContain("Preflight:");
    expect(comment).toContain("❌ **guest users**");
    expect(comment).toContain("0 real users affected");
  });

  it("cleans up synthetic identities even when flow execution throws mid-run, and sweeps orphans on startup", async () => {
    let nextId = 500;
    const deleted: number[] = [];

    saveState({
      featureName: "new_checkout",
      experimentId: 1,
      status: "waiting",
      currentStep: 0,
      rolloutPercentage: 0,
      steps: [10, 50, 100],
      holdMinutes: 3,
      startedAt: "",
      stepStartedAt: "",
      consecutiveKillBreaches: 0,
      syntheticIdentityIds: [{ identifier: "nw-synth-stale-1", identityId: 999 }],
      updatedAt: new Date().toISOString(),
    });

    await expect(
      runPreflightChecks(
        { envApiKey: "env-client-key", featureName: "new_checkout", featureId: 1, mvOptionId: 2 },
        {
          discoverSqlCohorts: async () => [{ trait: "user_type", value: "guest" }],
          getEnvironmentId: async () => 1,
          getOrCreateIdentity: async () => ++nextId,
          setIdentityTraits: async () => {},
          setIdentityOverride: async (_k, identityId) => ({ identityId, featureStateId: identityId + 1000 }),
          deleteIdentity: async (_k, id) => {
            deleted.push(id);
          },
          executeHttpStep: async () => {
            throw new Error("connection reset");
          },
          sleep: async () => {},
          refreshWaitMs: 0,
        }
      )
    ).rejects.toThrow("connection reset");

    expect(deleted).toEqual([501, 502, 503]);
    expect(loadState()?.syntheticIdentityIds).toEqual([]);

    // Startup sweep removes both stale state IDs and orphaned Flagsmith nw-synth-* identities
    saveState({
      featureName: "new_checkout",
      experimentId: 1,
      status: "waiting",
      currentStep: 0,
      rolloutPercentage: 0,
      steps: [10, 50, 100],
      holdMinutes: 3,
      startedAt: "",
      stepStartedAt: "",
      consecutiveKillBreaches: 0,
      syntheticIdentityIds: [{ identifier: "nw-synth-crash-1", identityId: 777 }],
      updatedAt: new Date().toISOString(),
    });
    const swept: number[] = [];
    const count = await sweepOrphanedSyntheticIdentities("env-client-key", {
      deleteIdentity: async (_k, id) => {
        swept.push(id);
      },
      listSyntheticIdentities: async () => [
        { id: 777, identifier: "nw-synth-crash-1" },
        { id: 888, identifier: "nw-synth-orphan-2" },
      ],
    });
    expect(count).toBe(2);
    expect(swept).toEqual([777, 888]);
    expect(loadState()?.syntheticIdentityIds).toEqual([]);
  });

  it("blocks release BEFORE startExperiment/patchRollout in watch loop and marks Feature Health unhealthy", async () => {
    const startExperiment = vi.fn(async () => {});
    const patchRollout = vi.fn(async () => {});
    const reportFeatureHealth = vi.fn(async () => true);

    const state: RolloutState = {
      featureName: "new_checkout",
      featureId: 1,
      mvOptionId: 2,
      experimentId: 10,
      rolloutMode: "autopilot",
      status: "waiting",
      currentStep: 0,
      rolloutPercentage: 0,
      steps: [10, 50, 100],
      holdMinutes: 0.2,
      startedAt: "",
      stepStartedAt: "",
      consecutiveKillBreaches: 0,
      issueNumber: 42,
      issueUrl: "https://github.com/org/repo/issues/42",
      decisionCommentId: 101,
      pendingDecision: "approve_plan",
      preflightConfig: {
        enabled: true,
        traits: ["user_type", "platform"],
        identitiesPerCohort: 3,
        flows: [],
      },
      updatedAt: new Date().toISOString(),
    };
    saveState(state);

    const postedComments: string[] = [];
    const ghMock: any = {
      checkPermission: async () => ({ allowed: true, permission: "write" }),
      pollPendingActions: async () => [
        {
          source: "reaction",
          actionId: 901,
          username: "alice",
          userType: "User",
          command: "approve_plan",
          createdAt: new Date().toISOString(),
        },
      ],
      postComment: async (_n: number, body: string) => {
        postedComments.push(body);
        return postedComments.length + 200;
      },
      closeIssue: async () => {},
    };

    const handlers: FlagsmithActionHandlers = {
      startExperiment,
      patchRollout,
      killExperiment: async () => {},
      pauseExperiment: async () => {},
      completeExperiment: async () => {},
      reportFeatureHealth,
      runPreflight: async () => ({
        status: "blocked",
        ranAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
        durationMs: 420,
        source: "default",
        cohortsTested: 4,
        syntheticIdentitiesCreated: 12,
        cleanedUpCount: 12,
        verdicts: [
          {
            trait: "user_type",
            value: "guest",
            label: "guest users",
            passed: false,
            identitiesTested: 3,
            stepsRun: 2,
            failedStep: "Submit checkout",
            httpStatus: 500,
            errorMessage: "Cannot read properties of undefined",
            topCodeLocation: "app/api/checkout/route.ts:56",
            variantObserved: "treatment",
          },
        ],
        summaryLine:
          "Preflight: 4 groups tested · ❌ guest users: crash at route.ts:56 · Release blocked · 0 real users affected",
      }),
    };

    const updated = await applyGithubActionsCycle(state, ghMock, handlers);
    expect(startExperiment).not.toHaveBeenCalled();
    expect(patchRollout).not.toHaveBeenCalled();
    expect(updated.status).toBe("blocked");
    expect(updated.rolloutPercentage).toBe(0);
    expect(reportFeatureHealth).toHaveBeenCalledWith(
      expect.objectContaining({
        featureName: "new_checkout",
        status: "unhealthy",
        reasonText: expect.stringContaining("Preflight blocked (guest users)"),
      })
    );
    expect(postedComments.some((c) => c.includes("Release blocked · 0 real users affected"))).toBe(true);
  });
});
