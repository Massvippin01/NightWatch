import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { generateWithTier, getTierModelsFromEnv, loadAiQuotaStore, saveAiQuotaStore } from "./index.js";

describe("@nightwatch/ai Two-Tier Gemini Router, Quotas & Cache", () => {
  let tmpDir = "";

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-ai-test-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("reads exact model IDs from env only (zero hard-coded defaults)", () => {
    expect(getTierModelsFromEnv("strong", {})).toEqual([]);
    expect(getTierModelsFromEnv("fast", {})).toEqual([]);
    expect(
      getTierModelsFromEnv("strong", {
        AI_MODEL_STRONG: "m-primary",
        AI_MODEL_STRONG_FALLBACKS: "m-fb1, m-fb2, m-primary",
      })
    ).toEqual(["m-primary", "m-fb1", "m-fb2"]);
  });

  it("never calls network when AI_ENABLED=false or AI_CACHE_ONLY=true on miss", async () => {
    const fetchSpy = vi.fn();
    const disabled = await generateWithTier(
      { tier: "fast", prompt: "hello" },
      { env: { AI_ENABLED: "false", GEMINI_API_KEY: "k", AI_DATA_DIR: tmpDir }, fetchFn: fetchSpy }
    );
    expect(disabled.skipped).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();

    const cacheOnlyMiss = await generateWithTier(
      { tier: "strong", prompt: "uncached" },
      {
        env: {
          AI_ENABLED: "true",
          AI_CACHE_ONLY: "true",
          GEMINI_API_KEY: "k",
          AI_MODEL_STRONG: "m-strong",
          AI_DATA_DIR: tmpDir,
        },
        fetchFn: fetchSpy,
      }
    );
    expect(cacheOnlyMiss.skipped).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("skips a model at its daily limit (20 strong / 500 fast), waits on RPM, falls back, and caches by input hash", async () => {
    let clock = Date.parse("2026-11-28T10:00:00Z");
    saveAiQuotaStore(tmpDir, {
      date: "2026-11-28",
      counts: { "strong-1": 20, "strong-2": 4 }, // strong-1 hit 20/day limit!
      recentTimestamps: {
        // strong-2 already sent 5 requests in last 60s -> hits 5 RPM -> must wait!
        "strong-2": [clock - 5000, clock - 4000, clock - 3000, clock - 2000, clock - 1000],
      },
    });

    const sleepSpy = vi.fn(async (ms: number) => {
      clock += ms;
    });
    const fetchSpy = vi.fn(async (url: string) => {
      // strong-2 returns 429 quota/rate error, strong-3 succeeds!
      if (url.includes("strong-2")) {
        return new Response("rate limited", { status: 429 });
      }
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: "ok-from-strong-3" }] } }] }),
        { status: 200 }
      );
    });

    const env = {
      AI_ENABLED: "true",
      GEMINI_API_KEY: "test-key",
      AI_DATA_DIR: tmpDir,
      AI_MODEL_STRONG: "strong-1",
      AI_MODEL_STRONG_FALLBACKS: "strong-2,strong-3",
    };

    const res = await generateWithTier(
      { tier: "strong", prompt: "fix checkout bug" },
      { env, nowFn: () => clock, sleepFn: sleepSpy, fetchFn: fetchSpy as any }
    );

    expect(res.cached).toBe(false);
    expect(res.model).toBe("strong-3");
    expect(res.text).toBe("ok-from-strong-3");
    // Skipped strong-1 cleanly without fetching; waited on strong-2 RPM; fell back to strong-3
    expect(res.attemptedModels).toEqual(["strong-2", "strong-3"]);
    expect(sleepSpy).toHaveBeenCalledTimes(1);
    expect(loadAiQuotaStore(tmpDir, clock).counts["strong-3"]).toBe(1);

    // Second identical call hits disk cache by input hash even in AI_CACHE_ONLY=true mode!
    const fetchSpy2 = vi.fn();
    const cached = await generateWithTier(
      { tier: "strong", prompt: "fix checkout bug" },
      { env: { ...env, AI_CACHE_ONLY: "true" }, fetchFn: fetchSpy2 }
    );
    expect(cached.cached).toBe(true);
    expect(cached.text).toBe("ok-from-strong-3");
    expect(fetchSpy2).not.toHaveBeenCalled();
  });
});
