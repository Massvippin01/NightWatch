import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import {
  loadState,
  saveState,
  archiveAndStartNewRollout,
  getStateFilePath,
  CorruptStateError,
  RolloutState,
} from "./state.js";
import { mergeEnvContent } from "./setup.js";

describe("State Management and Atomicity", () => {
  let tempDir = "";
  let filePath = "";

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-state-test-"));
    filePath = path.join(tempDir, ".nightwatch-state.json");
    process.env.STATE_FILE_PATH = filePath;
  });

  afterEach(() => {
    delete process.env.STATE_FILE_PATH;
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("returns null when no state file exists", () => {
    expect(loadState()).toBeNull();
  });

  it("writes and reads state atomically", () => {
    const mockState: RolloutState = {
      featureName: "test_feature",
      experimentId: 42,
      status: "running",
      currentStep: 1,
      rolloutPercentage: 10,
      startedAt: new Date().toISOString(),
      stepStartedAt: new Date().toISOString(),
      consecutiveKillBreaches: 0,
      updatedAt: new Date().toISOString(),
    };

    saveState(mockState);
    const loaded = loadState();
    expect(loaded).not.toBeNull();
    expect(loaded?.featureName).toBe("test_feature");
    expect(loaded?.experimentId).toBe(42);
    expect(loaded?.status).toBe("running");
  });

  it("throws CorruptStateError and halts when state file is corrupted", () => {
    // Write invalid/corrupt JSON into state file
    fs.writeFileSync(filePath, "{ invalid_json: ... corrupt ...", "utf8");

    expect(() => loadState()).toThrow(CorruptStateError);
  });

  it("honors STATE_FILE_PATH env override for persistent container volumes", () => {
    const customDir = fs.mkdtempSync(path.join(os.tmpdir(), "nightwatch-state-"));
    const customPath = path.join(customDir, "state.json");
    process.env.STATE_FILE_PATH = customPath;
    try {
      expect(getStateFilePath()).toBe(customPath);
      saveState({
        featureName: "docker_feature",
        experimentId: 7,
        status: "running",
        currentStep: 1,
        rolloutPercentage: 10,
        startedAt: new Date().toISOString(),
        stepStartedAt: new Date().toISOString(),
        consecutiveKillBreaches: 0,
        updatedAt: new Date().toISOString(),
      });
      expect(fs.existsSync(customPath)).toBe(true);
      expect(loadState()?.featureName).toBe("docker_feature");
    } finally {
      delete process.env.STATE_FILE_PATH;
      fs.rmSync(customDir, { recursive: true, force: true });
    }
  });

  it("mergeEnvContent preserves existing user secrets and overrides managed Flagsmith keys", () => {
    const existing = [
      "GITHUB_TOKEN=ghp_user_secret",
      "GITHUB_REPO=owner/test-repo",
      "FLAGSMITH_CLIENT_KEY=old_key",
      "HOLD_MINUTES=5",
    ].join("\n");

    const merged = mergeEnvContent(existing, {
      FLAGSMITH_CLIENT_KEY: "new_key",
      FLAGSMITH_PROJECT_ID: "1",
    });

    expect(merged).toContain("GITHUB_TOKEN=ghp_user_secret");
    expect(merged).toContain("GITHUB_REPO=owner/test-repo");
    expect(merged).toContain("HOLD_MINUTES=5");
    expect(merged).toContain("FLAGSMITH_CLIENT_KEY=new_key");
    expect(merged).toContain("FLAGSMITH_PROJECT_ID=1");
    expect(merged).not.toContain("old_key");
  });

  it("archiveAndStartNewRollout archives completed/killed rollouts into history capped at 20", () => {
    const baseState = (id: number, status: RolloutState["status"]): RolloutState => ({
      featureName: "new_checkout",
      experimentId: id,
      status,
      currentStep: status === "waiting" ? 0 : 3,
      rolloutPercentage: status === "waiting" ? 0 : 100,
      startedAt: new Date(1700000000000 + id * 1000).toISOString(),
      stepStartedAt: new Date(1700000000000 + id * 1000).toISOString(),
      consecutiveKillBreaches: 0,
      updatedAt: new Date(1700000000000 + id * 1000).toISOString(),
    });

    for (let i = 1; i <= 22; i++) {
      saveState({ ...baseState(i, "killed"), history: loadState()?.history });
      archiveAndStartNewRollout(baseState(i + 100, "waiting"));
    }

    const latest = loadState();
    expect(latest).not.toBeNull();
    expect(latest?.experimentId).toBe(122);
    expect(latest?.history).toHaveLength(20);
    expect(latest?.history?.[0].experimentId).toBe(22);
    expect(latest?.history?.[0].history).toBeUndefined();
  });
});
