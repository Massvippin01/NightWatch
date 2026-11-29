import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  AI_DRAFT_LABEL,
  capAiInput,
  draftIncidentSummaryText,
  draftMinimalEvidenceFix,
  draftPreflightFlows,
  draftPrRiskHints,
  generateWithTier,
  getAiStatusReport,
  getProviderChainFromEnv,
  getTierModelsFromEnv,
  loadAiQuotaStore,
  redactSecretsAndPii,
  saveAiQuotaStore,
} from "./index.js";

describe("@parachute-dev/ai Provider Chain, Budget, Cache & Redaction (Mocked Only)", () => {
  let tmpDir = "";

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-ai-test-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("reads exact model IDs & provider chain from .env (zero hard-coded models)", () => {
    expect(getTierModelsFromEnv("strong", {})).toEqual([]);
    expect(getTierModelsFromEnv("fast", {})).toEqual([]);
    expect(getProviderChainFromEnv("strong", {})).toEqual([]);

    const chain = getProviderChainFromEnv("strong", {
      AI_GEMINI_KEY: "gem-k",
      AI_MODEL_STRONG: "m-gem",
      AI_GROQ_KEY: "groq-k",
      AI_GROQ_MODEL: "m-groq",
      AI_OPENROUTER_KEY: "or-k",
      AI_OPENROUTER_MODEL: "m-or:free",
      AI_OLLAMA_URL: "http://localhost:11434",
      AI_OLLAMA_MODEL: "m-local",
    });
    expect(chain.map((c) => `${c.provider}:${c.models[0]}`)).toEqual([
      "gemini:m-gem",
      "groq:m-groq",
      "openrouter:m-or:free",
      "ollama:m-local",
    ]);
  });

  it("never calls network when AI_ENABLED=false or AI_CACHE_ONLY=true on miss", async () => {
    const fetchSpy = vi.fn();
    const disabled = await generateWithTier(
      { tier: "fast", prompt: "hello" },
      { env: { AI_ENABLED: "false", AI_GEMINI_KEY: "k", AI_DATA_DIR: tmpDir }, fetchFn: fetchSpy }
    );
    expect(disabled.skipped).toBe(true);
    expect(disabled.label).toBe(AI_DRAFT_LABEL);
    expect(fetchSpy).not.toHaveBeenCalled();

    const cacheOnlyMiss = await generateWithTier(
      { tier: "strong", prompt: "uncached" },
      {
        env: {
          AI_ENABLED: "true",
          AI_CACHE_ONLY: "true",
          AI_GEMINI_KEY: "k",
          AI_MODEL_STRONG: "m-strong",
          AI_DATA_DIR: tmpDir,
        },
        fetchFn: fetchSpy,
      }
    );
    expect(cacheOnlyMiss.skipped).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("redacts secrets & PII and caps input size before sending", () => {
    const dirty = [
      "Authorization: Bearer ghp_abcdefghijklmnopqrstuvwxyz123456",
      "api_key=AIzaSyDummyKeyValue1234567890",
      "user=alice@example.com nightwatch_user_id=user-123-abc ip=192.168.1.44",
    ].join("\n");
    const clean = redactSecretsAndPii(dirty);
    expect(clean).not.toContain("ghp_");
    expect(clean).not.toContain("AIzaSyDummy");
    expect(clean).not.toContain("alice@example.com");
    expect(clean).not.toContain("user-123-abc");
    expect(clean).not.toContain("192.168.1.44");

    const capped = capAiInput("x".repeat(500), 100);
    expect(capped.length).toBeLessThanOrEqual(105);
    expect(capped).toContain("[truncated]");
  });

  it("retries once on 429/timeout, falls across Gemini -> Groq -> OpenRouter -> Ollama, caches by hash, and enforces 3 calls/release", async () => {
    let clock = Date.parse("2026-11-28T10:00:00Z");
    const calls: string[] = [];

    const fetchSpy = vi.fn(async (url: string, init: any) => {
      const payload = JSON.parse(String(init?.body || "{}"));
      calls.push(`${url}|${payload.model}`);
      // Gemini returns 429 twice (retry once -> next provider)
      if (url.includes("generativelanguage.googleapis.com")) {
        return new Response("rate limit", { status: 429 });
      }
      // Groq times out / throws network error twice (retry once -> next provider)
      if (url.includes("api.groq.com")) {
        throw new Error("timeout");
      }
      // OpenRouter succeeds cleanly with OpenAI format!
      if (url.includes("openrouter.ai")) {
        return new Response(
          JSON.stringify({ choices: [{ message: { content: "ok-from-openrouter" } }] }),
          { status: 200 }
        );
      }
      return new Response("unexpected", { status: 500 });
    });

    const env = {
      AI_ENABLED: "true",
      AI_DATA_DIR: tmpDir,
      AI_GEMINI_KEY: "gem-k",
      AI_MODEL_STRONG: "gem-model",
      AI_GROQ_KEY: "groq-k",
      AI_GROQ_MODEL: "groq-model",
      AI_OPENROUTER_KEY: "or-k",
      AI_OPENROUTER_MODEL: "or-free-model:free",
    };

    const res = await generateWithTier(
      { tier: "strong", prompt: "analyze bug", releaseId: "rel-1" },
      { env, nowFn: () => clock, sleepFn: async (ms) => { clock += ms; }, retryWaitMs: 10, fetchFn: fetchSpy as any }
    );

    expect(res.cached).toBe(false);
    expect(res.provider).toBe("openrouter");
    expect(res.model).toBe("or-free-model:free");
    expect(res.text).toBe("ok-from-openrouter");
    expect(res.label).toBe(AI_DRAFT_LABEL);
    // 2 tries on Gemini + 2 tries on Groq + 1 try on OpenRouter = 5 calls
    expect(calls).toHaveLength(5);

    // Re-running identical prompt hits disk cache and costs 0 calls even under release cap!
    const cached = await generateWithTier(
      { tier: "strong", prompt: "analyze bug", releaseId: "rel-1" },
      { env: { ...env, AI_CACHE_ONLY: "true" }, fetchFn: vi.fn() as any }
    );
    expect(cached.cached).toBe(true);
    expect(cached.text).toBe("ok-from-openrouter");

    // Exhaust 3-call per-release limit on distinct uncached prompts
    await generateWithTier({ tier: "strong", prompt: "call 2", releaseId: "rel-1" }, { env, nowFn: () => clock, retryWaitMs: 0, fetchFn: fetchSpy as any });
    await generateWithTier({ tier: "strong", prompt: "call 3", releaseId: "rel-1" }, { env, nowFn: () => clock, retryWaitMs: 0, fetchFn: fetchSpy as any });
    const blockedByCap = await generateWithTier(
      { tier: "strong", prompt: "call 4 should be skipped", releaseId: "rel-1" },
      { env, nowFn: () => clock, fetchFn: fetchSpy as any }
    );
    expect(blockedByCap.skipped).toBe(true);
    expect(blockedByCap.skipReason).toContain("Max 3 AI calls per release reached");
  });

  it("respects daily quota skip & RPM wait, reports doctor AI status, and parses helper outputs", async () => {
    let clock = Date.parse("2026-11-28T10:00:00Z");
    saveAiQuotaStore(tmpDir, {
      date: "2026-11-28",
      counts: { "gemini:m1": 20 },
      recentTimestamps: { "gemini:m2": [clock - 5000, clock - 4000, clock - 3000, clock - 2000, clock - 1000] },
    });
    const sleepSpy = vi.fn(async (ms: number) => { clock += ms; });
    let turn = 0;
    const responses = [
      JSON.stringify({ flows: [{ name: "View", method: "GET", path: "/checkout", cohort: { trait: "user_type", value: "guest" } }] }),
      JSON.stringify({ hints: [{ whatCouldBreak: "Discount crash", forWhom: "guest users", trait: "user_type", value: "guest" }] }),
      JSON.stringify({ targetText: "a.b", replacementText: "a?.b", explanation: "Null guard" }),
      "Sentence one. Sentence two. Sentence three.",
    ];
    const fetchSpy = vi.fn(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: responses[turn++] } }] }), { status: 200 })
    );
    const env = {
      AI_ENABLED: "true",
      AI_DATA_DIR: tmpDir,
      AI_GEMINI_KEY: "k",
      AI_MODEL_STRONG: "m1",
      AI_MODEL_STRONG_FALLBACKS: "m2",
      AI_MODEL_FAST: "m-fast",
    };

    const flows = await draftPreflightFlows(
      { featureName: "new_checkout", cohorts: [{ trait: "user_type", value: "guest" }], routeFiles: [{ path: "route.ts", content: "GET" }] },
      { env, nowFn: () => clock, sleepFn: sleepSpy, fetchFn: fetchSpy as any }
    );
    expect(flows?.flows[0].path).toBe("/checkout");
    expect(sleepSpy).toHaveBeenCalledTimes(1);

    const hints = await draftPrRiskHints(
      { featureName: "new_checkout", files: [{ filename: "route.ts", additions: 5, deletions: 1 }] },
      { env, nowFn: () => clock, fetchFn: fetchSpy as any }
    );
    expect(hints?.hints[0].value).toBe("guest");

    const fix = await draftMinimalEvidenceFix(
      { errorMessage: "TypeError", fileLocation: "route.ts:10", cohortSummary: "guest", lineStart: 1, lineEnd: 20, snippetCode: "a.b" },
      { env, nowFn: () => clock, fetchFn: fetchSpy as any }
    );
    expect(fix?.replacementText).toBe("a?.b");

    const summary = await draftIncidentSummaryText(
      { featureName: "new_checkout", outcome: "blocked", errorMessage: "err", cohortSummary: "guest", usersProtected: 0, controlRatePct: 0, treatmentRatePct: 100 },
      { env, nowFn: () => clock, fetchFn: fetchSpy as any }
    );
    expect(summary?.text).toContain("Sentence one");
    expect(loadAiQuotaStore(tmpDir, clock).counts["gemini:m2"]).toBe(2);
    expect(loadAiQuotaStore(tmpDir, clock).counts["gemini:m-fast"]).toBe(2);

    const status = await getAiStatusReport(env, { nowFn: () => clock });
    expect(status.callsUsedToday).toBeGreaterThanOrEqual(21);
    expect(status.workingProviders).toEqual(["gemini"]);
  });
});
