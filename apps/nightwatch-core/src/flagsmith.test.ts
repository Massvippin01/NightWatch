import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";

function walkTsFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (["node_modules", "dist", ".next"].includes(entry.name)) continue;
      results.push(...walkTsFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

describe("Flagsmith CLI Write Enforcement & Timeout Safety", () => {
  it("contains zero HTTP POST/PATCH/PUT/DELETE Flagsmith writes outside flagsmith.ts", () => {
    let repoRoot = process.cwd();
    while (
      !fs.existsSync(path.join(repoRoot, "pnpm-workspace.yaml")) &&
      path.dirname(repoRoot) !== repoRoot
    ) {
      repoRoot = path.dirname(repoRoot);
    }

    // 1. packages/flagsmith-client must be strictly read-only
    const clientFile = path.join(repoRoot, "packages/flagsmith-client/src/index.ts");
    const clientSrc = fs.readFileSync(clientFile, "utf8");
    expect(clientSrc).not.toMatch(/["'](POST|PATCH|PUT|DELETE)["']/);

    // 2. apps/nightwatch-core/src (excluding flagsmith.ts and *.test.ts) must have no HTTP write/fetch calls
    const coreFiles = walkTsFiles(path.join(repoRoot, "apps/nightwatch-core/src"));
    for (const file of coreFiles) {
      const base = path.basename(file);
      if (base === "flagsmith.ts" || base.endsWith(".test.ts")) continue;
      const src = fs.readFileSync(file, "utf8");
      expect(src, `${base} must not call fetch() directly`).not.toMatch(/\bfetch\s*\(/);
      expect(src, `${base} must not specify HTTP write methods`).not.toMatch(
        /method\s*:\s*["'](POST|PATCH|PUT|DELETE)["']/
      );
      expect(src, `${base} must not use axios/http.request`).not.toMatch(
        /\b(axios|http\.request|https\.request)\b/
      );
    }

    // 3. No other package or app may call Flagsmith Admin API with write methods
    const otherDirs = ["packages/shared/src", "packages/stats/src", "apps/demo-shop/src", "simulator/src"];
    for (const rel of otherDirs) {
      for (const file of walkTsFiles(path.join(repoRoot, rel))) {
        const src = fs.readFileSync(file, "utf8");
        expect(src, `${file} must not write to Flagsmith Admin API`).not.toMatch(
          /\/api\/v1\/(environments|projects|organisations|experiments)[\s\S]{0,160}["'](POST|PATCH|PUT|DELETE)["']/
        );
      }
    }
  });

  describe("flagsmithCliApi timeout and failure behavior", () => {
    const origMaster = process.env.FLAGSMITH_MASTER_API_KEY;

    beforeEach(() => {
      vi.resetModules();
      vi.doUnmock("./flagsmith.js");
      process.env.FLAGSMITH_MASTER_API_KEY = "testprefix.testsecret";
    });

    afterEach(() => {
      vi.restoreAllMocks();
      if (origMaster === undefined) {
        delete process.env.FLAGSMITH_MASTER_API_KEY;
      } else {
        process.env.FLAGSMITH_MASTER_API_KEY = origMaster;
      }
    });

    it("passes --no-input and timeout to spawnSync and throws cleanly on ETIMEDOUT", async () => {
      const spawnSyncMock = vi.fn().mockReturnValue({
        status: null,
        signal: "SIGKILL",
        stdout: "",
        stderr: "",
        error: Object.assign(new Error("spawnSync flagsmith ETIMEDOUT"), { code: "ETIMEDOUT" }),
      });

      vi.doMock("node:child_process", () => ({
        spawnSync: spawnSyncMock,
      }));

      const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const { flagsmithCliApi, DEFAULT_CLI_TIMEOUT_MS } = await import("./flagsmith.js");

      expect(() =>
        flagsmithCliApi("/api/v1/environments/env/experiments/1/pause/", { method: "POST" })
      ).toThrow(/timed out after 10000ms/);

      expect(spawnSyncMock).toHaveBeenCalledTimes(1);
      const [, args, opts] = spawnSyncMock.mock.calls[0];
      expect(args).toContain("--no-input");
      expect(opts.timeout).toBe(DEFAULT_CLI_TIMEOUT_MS);
      expect(opts.killSignal).toBe("SIGKILL");
      expect(errSpy).toHaveBeenCalled();
    });

    it("throws descriptive error on non-zero exit code without hanging", async () => {
      const spawnSyncMock = vi.fn().mockReturnValue({
        status: 1,
        signal: null,
        stdout: "",
        stderr: "500 Internal Server Error",
        error: undefined,
      });

      vi.doMock("node:child_process", () => ({
        spawnSync: spawnSyncMock,
      }));

      const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const { flagsmithCliApi } = await import("./flagsmith.js");

      expect(() =>
        flagsmithCliApi("/api/v1/environments/env/experiments/1/rollout/", {
          method: "PATCH",
          body: { rollout_percentage: 0 },
          timeoutMs: 2500,
        })
      ).toThrow(/exit code 1/);

      const [, , opts] = spawnSyncMock.mock.calls[0];
      expect(opts.timeout).toBe(2500);
      expect(errSpy).toHaveBeenCalled();
    });

    it("executeBrakeCycle logs CLI failure and leaves rollout status running without crashing", async () => {
      const os = await import("node:os");
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-loop-test-"));
      process.env.STATE_FILE_PATH = path.join(tempDir, ".nightwatch-state.json");
      const stateMod = await import("./state.js");

      try {
        stateMod.saveState({
          featureName: "new_checkout",
          experimentId: 1,
          status: "running",
          currentStep: 3,
          rolloutPercentage: 100,
          startedAt: new Date(Date.now() - 60_000).toISOString(),
          stepStartedAt: new Date(Date.now() - 60_000).toISOString(),
          consecutiveKillBreaches: 1,
          updatedAt: new Date().toISOString(),
        });

        process.env.AUTO_KILL = "true";
        vi.doMock("./events.js", () => ({
          getBrakeEventsData: vi.fn().mockResolvedValue({
            control: { exposed: 100, errors: 5, checkouts: 40 },
            treatment: { exposed: 100, errors: 30, checkouts: 20 },
            checkoutViews: 200,
            windows: [],
          }),
          closeEventsDbPool: vi.fn(),
        }));
        vi.doMock("./flagsmith.js", async (importOriginal) => {
          const actual = await importOriginal<typeof import("./flagsmith.js")>();
          return {
            ...actual,
            startExperiment: vi.fn().mockResolvedValue({}),
            patchRollout: vi.fn().mockResolvedValue({}),
            killExperiment: vi.fn().mockRejectedValue(new Error("Flagsmith CLI timed out after 10000ms")),
            pauseExperiment: vi.fn().mockRejectedValue(new Error("CLI failure")),
            completeExperiment: vi.fn().mockResolvedValue({}),
            refreshExperimentResults: vi.fn().mockResolvedValue({}),
          };
        });

        const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
        const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
        const { executeBrakeCycle } = await import("./loop.js");

        const currentState = stateMod.loadState()!;
        const decision = await executeBrakeCycle(currentState);
        expect(decision.type).toBe("KILL_TRIGGERED");
        expect(errSpy).toHaveBeenCalledWith(
          expect.stringContaining("[BRAKE] Failed to execute kill through Flagsmith CLI:"),
          "Flagsmith CLI timed out after 10000ms"
        );
        const afterState = stateMod.loadState()!;
        expect(afterState.status).toBe("running");
        expect(afterState.lastBrakeAction).toBe("KILL_TRIGGERED_FAILED");
        logSpy.mockRestore();
      } finally {
        delete process.env.AUTO_KILL;
        delete process.env.STATE_FILE_PATH;
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });
  });

  describe("Flagsmith targeting overrides & end-of-release cleanup via CLI", () => {
    const origMaster = process.env.FLAGSMITH_MASTER_API_KEY;

    beforeEach(() => {
      vi.resetModules();
      vi.doUnmock("./flagsmith.js");
      process.env.FLAGSMITH_MASTER_API_KEY = "testprefix.testsecret";
    });

    afterEach(() => {
      vi.restoreAllMocks();
      if (origMaster === undefined) {
        delete process.env.FLAGSMITH_MASTER_API_KEY;
      } else {
        process.env.FLAGSMITH_MASTER_API_KEY = origMaster;
      }
    });

    it("creates segment + identity overrides and deletes every Nightwatch-created resource in order", async () => {
      const calls: Array<{ path: string; method: string; body?: any }> = [];
      const spawnSyncMock = vi.fn().mockImplementation((_bin: string, args: string[], opts: any) => {
        const apiPath = args[1];
        const methodIdx = args.indexOf("-X");
        const method = methodIdx !== -1 ? args[methodIdx + 1] : "GET";
        const body = opts?.input ? JSON.parse(opts.input) : undefined;
        calls.push({ path: apiPath, method, body });

        if (apiPath.includes("/segments/") && method === "GET") {
          return { status: 0, signal: null, stdout: JSON.stringify({ results: [] }), stderr: "" };
        }
        if (apiPath.includes("/segments/") && method === "POST") {
          return { status: 0, signal: null, stdout: JSON.stringify({ id: 77 }), stderr: "" };
        }
        if (apiPath.includes("create-segment-override/") && method === "POST") {
          return {
            status: 0,
            signal: null,
            stdout: JSON.stringify({ id: 888, feature_segment: { id: 999, priority: 2 } }),
            stderr: "",
          };
        }
        if (apiPath.includes("/feature-segments/") && method === "GET") {
          return {
            status: 0,
            signal: null,
            stdout: JSON.stringify({
              results: [
                { id: 500, segment: 10, priority: 0 },
                { id: 999, segment: 77, priority: 1 },
              ],
            }),
            stderr: "",
          };
        }
        if (apiPath.includes("/identities/?q=") && method === "GET") {
          return { status: 0, signal: null, stdout: JSON.stringify({ results: [] }), stderr: "" };
        }
        if (apiPath.endsWith("/identities/") && method === "POST") {
          return { status: 0, signal: null, stdout: JSON.stringify({ id: 321 }), stderr: "" };
        }
        if (apiPath.endsWith("/featurestates/") && method === "GET") {
          return { status: 0, signal: null, stdout: JSON.stringify({ results: [] }), stderr: "" };
        }
        if (apiPath.endsWith("/featurestates/") && method === "POST") {
          return { status: 0, signal: null, stdout: JSON.stringify({ id: 654 }), stderr: "" };
        }
        return { status: 0, signal: null, stdout: "{}", stderr: "" };
      });

      vi.doMock("node:child_process", () => ({ spawnSync: spawnSyncMock }));
      const fsMod = await import("./flagsmith.js");

      const seg = await fsMod.getOrCreateSegment(1, {
        name: "nw_ios_rollback",
        trait: "platform",
        value: "mobile_ios",
      });
      expect(seg).toEqual({ segmentId: 77, created: true });

      const ov = await fsMod.createSegmentOverride("env_key", 12, {
        segmentId: seg.segmentId,
        mvOptionId: 44,
        variant: "control",
        priority: 0,
        envId: 5,
      });
      expect(ov).toEqual({ featureStateId: 888, featureSegmentId: 999 });

      const prioCall = calls.find((c) => c.path.includes("update-priorities/"));
      expect(prioCall?.body).toEqual([
        { id: 999, priority: 0 },
        { id: 500, priority: 1 },
      ]);

      const idNum = await fsMod.getOrCreateIdentity("env_key", 5, "alice@company.com");
      const idOv = await fsMod.setIdentityOverride("env_key", idNum, {
        featureId: 12,
        mvOptionId: 44,
        variant: "treatment",
      });
      expect(idOv).toEqual({ identityId: 321, featureStateId: 654 });

      const res = await fsMod.cleanupNightwatchTargeting({
        projectId: 1,
        envApiKey: "env_key",
        cleanup: {
          identityOverrides: [idOv],
          featureStateIds: [ov.featureStateId],
          featureSegmentIds: [ov.featureSegmentId],
          segmentIds: [seg.segmentId],
        },
      });
      expect(res).toEqual({
        deletedIdentityOverrides: 1,
        deletedOverrides: 1,
        deletedSegments: 1,
        errors: [],
      });

      const deleteMethods = calls.filter((c) => c.method === "DELETE").map((c) => c.path);
      expect(deleteMethods).toEqual([
        "/api/v1/environments/env_key/identities/321/featurestates/654/",
        "/api/v1/features/featurestates/888/",
        "/api/v1/features/feature-segments/999/",
        "/api/v1/projects/1/segments/77/",
      ]);
    });
  });
});
