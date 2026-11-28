import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

export type AiTier = "strong" | "fast";

export interface TierLimits {
  rpm: number;
  rpd: number;
}

export const TIER_LIMITS: Record<AiTier, TierLimits> = {
  strong: { rpm: 5, rpd: 20 },
  fast: { rpm: 15, rpd: 500 },
};

export interface AiQuotaStore {
  date: string; // YYYY-MM-DD (UTC)
  counts: Record<string, number>;
  recentTimestamps: Record<string, number[]>;
}

export interface AiCallRequest {
  tier: AiTier;
  prompt: string;
  systemPrompt?: string;
  temperature?: number;
  maxOutputTokens?: number;
  /** Optional explicit model override (e.g. for controlled A/B bake-offs), skips fallback chain if set */
  explicitModel?: string;
  /** Optional cache key discriminator when evaluating specific models side-by-side */
  cacheTag?: string;
}

export interface AiCallResult {
  text: string | null;
  model: string | null;
  tier: AiTier;
  cached: boolean;
  skipped: boolean;
  skipReason?: string;
  waitedMs?: number;
  attemptedModels: string[];
  errors?: string[];
}

export interface AiRuntimeDeps {
  env?: NodeJS.ProcessEnv;
  nowFn?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  fetchFn?: typeof fetch;
  waitOnRpm?: boolean;
}

function getTodayUtc(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function resolveAiDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.AI_DATA_DIR?.trim();
  if (explicit) return path.resolve(explicit);
  const statePath = env.STATE_FILE_PATH?.trim();
  if (statePath) return path.dirname(path.resolve(statePath));
  return path.resolve(process.cwd(), ".nightwatch-data");
}

/**
 * Read candidate model IDs for a tier strictly from environment variables (never hard-coded).
 */
export function getTierModelsFromEnv(
  tier: AiTier,
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const primary =
    tier === "strong" ? env.AI_MODEL_STRONG?.trim() : env.AI_MODEL_FAST?.trim();
  const fallbacksRaw =
    tier === "strong"
      ? env.AI_MODEL_STRONG_FALLBACKS?.trim()
      : env.AI_MODEL_FAST_FALLBACKS?.trim();

  const models: string[] = [];
  if (primary) models.push(primary);
  if (fallbacksRaw) {
    for (const part of fallbacksRaw.split(",")) {
      const m = part.trim();
      if (m && !models.includes(m)) {
        models.push(m);
      }
    }
  }
  return models;
}

export function computeAiInputHash(params: {
  tier: AiTier;
  systemPrompt?: string;
  prompt: string;
  cacheTag?: string;
}): string {
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        tier: params.tier,
        systemPrompt: params.systemPrompt || "",
        prompt: params.prompt,
        cacheTag: params.cacheTag || "",
      })
    )
    .digest("hex");
}

function getQuotaFilePath(dataDir: string): string {
  return path.join(dataDir, "ai-quota.json");
}

function getCacheFilePath(dataDir: string, hash: string): string {
  return path.join(dataDir, "ai-cache", `${hash}.json`);
}

export function loadAiQuotaStore(dataDir: string, nowMs = Date.now()): AiQuotaStore {
  const today = getTodayUtc(nowMs);
  const filePath = getQuotaFilePath(dataDir);
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as AiQuotaStore;
      if (parsed && parsed.date === today && parsed.counts) {
        return {
          date: today,
          counts: { ...parsed.counts },
          recentTimestamps: parsed.recentTimestamps ? { ...parsed.recentTimestamps } : {},
        };
      }
    }
  } catch {
    // Corrupted/missing quota store starts fresh for today
  }
  return { date: today, counts: {}, recentTimestamps: {} };
}

export function saveAiQuotaStore(dataDir: string, store: AiQuotaStore): void {
  fs.mkdirSync(dataDir, { recursive: true });
  const target = getQuotaFilePath(dataDir);
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), "utf8");
  fs.renameSync(tmp, target);
}

function pruneMinuteWindow(timestamps: number[], nowMs: number): number[] {
  const cutoff = nowMs - 60_000;
  return timestamps.filter((ts) => ts > cutoff);
}

/**
 * Call Gemini with two-tier env model routing, per-model daily/per-minute limits,
 * automatic fallback, disk caching by input hash, and AI_ENABLED / AI_CACHE_ONLY support.
 */
export async function generateWithTier(
  req: AiCallRequest,
  deps: AiRuntimeDeps = {}
): Promise<AiCallResult> {
  const env = deps.env ?? process.env;
  const nowFn = deps.nowFn ?? (() => Date.now());
  const sleepFn = deps.sleepFn ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const fetchFn = deps.fetchFn ?? fetch;
  const waitOnRpm = deps.waitOnRpm ?? true;

  if (env.AI_ENABLED !== "true") {
    return {
      text: null,
      model: null,
      tier: req.tier,
      cached: false,
      skipped: true,
      skipReason: "AI_ENABLED is not 'true'",
      attemptedModels: [],
    };
  }

  const dataDir = resolveAiDataDir(env);
  const inputHash = computeAiInputHash({
    tier: req.tier,
    systemPrompt: req.systemPrompt,
    prompt: req.prompt,
    cacheTag: req.cacheTag ?? req.explicitModel,
  });
  const cachePath = getCacheFilePath(dataDir, inputHash);

  // 1. Return cached response by input hash before consuming any quota
  try {
    if (fs.existsSync(cachePath)) {
      const cached = JSON.parse(fs.readFileSync(cachePath, "utf8")) as {
        text: string;
        model: string;
      };
      if (cached && typeof cached.text === "string") {
        return {
          text: cached.text,
          model: cached.model || null,
          tier: req.tier,
          cached: true,
          skipped: false,
          attemptedModels: [],
        };
      }
    }
  } catch {
    // Ignore malformed cache file and proceed
  }

  if (env.AI_CACHE_ONLY === "true") {
    return {
      text: null,
      model: null,
      tier: req.tier,
      cached: false,
      skipped: true,
      skipReason: "AI_CACHE_ONLY=true and no cached response for input hash",
      attemptedModels: [],
    };
  }

  const apiKey = env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim();
  if (!apiKey) {
    return {
      text: null,
      model: null,
      tier: req.tier,
      cached: false,
      skipped: true,
      skipReason: "Missing GEMINI_API_KEY in environment",
      attemptedModels: [],
    };
  }

  const candidates = req.explicitModel
    ? [req.explicitModel]
    : getTierModelsFromEnv(req.tier, env);

  if (candidates.length === 0) {
    return {
      text: null,
      model: null,
      tier: req.tier,
      cached: false,
      skipped: true,
      skipReason: `No models configured in env for tier '${req.tier}'`,
      attemptedModels: [],
    };
  }

  const limits = TIER_LIMITS[req.tier];
  const attemptedModels: string[] = [];
  const errors: string[] = [];
  let totalWaitedMs = 0;

  for (const modelId of candidates) {
    const now0 = nowFn();
    const store = loadAiQuotaStore(dataDir, now0);
    const usedToday = store.counts[modelId] || 0;

    // Daily quota guard: skip immediately at daily limit and try next fallback
    if (usedToday >= limits.rpd) {
      errors.push(`${modelId}: skipped (daily limit ${usedToday}/${limits.rpd})`);
      continue;
    }

    // Per-minute rate guard: wait until oldest timestamp in the 60s window expires
    let windowTs = pruneMinuteWindow(store.recentTimestamps[modelId] || [], now0);
    if (windowTs.length >= limits.rpm) {
      const oldest = Math.min(...windowTs);
      const waitMs = Math.max(25, oldest + 60_000 - now0 + 50);
      if (!waitOnRpm) {
        errors.push(`${modelId}: rpm limit (${windowTs.length}/${limits.rpm}) and waitOnRpm=false`);
        continue;
      }
      await sleepFn(waitMs);
      totalWaitedMs += waitMs;
      windowTs = pruneMinuteWindow(windowTs, nowFn());
    }

    const callNow = nowFn();
    const updatedStore = loadAiQuotaStore(dataDir, callNow);
    updatedStore.counts[modelId] = (updatedStore.counts[modelId] || 0) + 1;
    updatedStore.recentTimestamps[modelId] = [
      ...pruneMinuteWindow(updatedStore.recentTimestamps[modelId] || [], callNow),
      callNow,
    ];
    saveAiQuotaStore(dataDir, updatedStore);
    attemptedModels.push(modelId);

    const apiPathName = modelId.startsWith("models/") ? modelId : `models/${modelId}`;
    const url = `https://generativelanguage.googleapis.com/v1beta/${apiPathName}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const body: Record<string, unknown> = {
      contents: [{ role: "user", parts: [{ text: req.prompt }] }],
      generationConfig: {
        temperature: req.temperature ?? (req.tier === "strong" ? 0.2 : 0.3),
        ...(req.maxOutputTokens ? { maxOutputTokens: req.maxOutputTokens } : {}),
      },
    };
    if (req.systemPrompt) {
      body.systemInstruction = { parts: [{ text: req.systemPrompt }] };
    }

    try {
      const fetchInit: RequestInit = {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      };
      if (!deps.fetchFn && typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
        fetchInit.signal = AbortSignal.timeout(120_000);
      }
      const res = await fetchFn(url, fetchInit);

      if (res.status === 429 || res.status === 503) {
        const errBody = await res.text().catch(() => "");
        errors.push(`${modelId}: HTTP ${res.status} (${errBody.slice(0, 120)})`);
        // If remote says quota/rate exceeded, fall cleanly to next model
        continue;
      }

      if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        errors.push(`${modelId}: HTTP ${res.status} (${errBody.slice(0, 160)})`);
        continue;
      }

      const json: any = await res.json();
      const parts: Array<{ text?: string }> = json?.candidates?.[0]?.content?.parts || [];
      const text = parts
        .map((p) => p.text || "")
        .join("")
        .trim();

      if (!text) {
        errors.push(`${modelId}: empty response`);
        continue;
      }

      fs.mkdirSync(path.dirname(cachePath), { recursive: true });
      fs.writeFileSync(
        cachePath,
        JSON.stringify(
          {
            hash: inputHash,
            tier: req.tier,
            model: modelId,
            text,
            cachedAt: new Date(nowFn()).toISOString(),
          },
          null,
          2
        ),
        "utf8"
      );

      return {
        text,
        model: modelId,
        tier: req.tier,
        cached: false,
        skipped: false,
        waitedMs: totalWaitedMs || undefined,
        attemptedModels,
        ...(errors.length > 0 ? { errors } : {}),
      };
    } catch (err: any) {
      errors.push(`${modelId}: ${err?.message || String(err)}`);
    }
  }

  return {
    text: null,
    model: null,
    tier: req.tier,
    cached: false,
    skipped: true,
    skipReason: `All candidate models failed or exhausted (${errors.join("; ")})`,
    waitedMs: totalWaitedMs || undefined,
    attemptedModels,
    errors,
  };
}

/**
 * Text-only Fast tier helper for optional risk hints. Never mutates flags or merges PRs.
 */
export async function draftRiskHintText(
  input: { level: string; score: number; reasons: string[]; filesChanged: number; linesChanged: number },
  deps?: AiRuntimeDeps
): Promise<string | null> {
  const res = await generateWithTier(
    {
      tier: "fast",
      systemPrompt:
        "You summarize PR rollout risk in ONE short plain-English sentence (under 25 words). Text only.",
      prompt: `Risk level: ${input.level} (score ${input.score}). Files: ${input.filesChanged}, lines: ${input.linesChanged}. Reasons: ${input.reasons.join("; ")}.`,
      maxOutputTokens: 80,
    },
    deps
  );
  return res.text;
}

/**
 * Text-only Fast tier helper for optional plain release summary.
 */
export async function draftReleaseSummaryText(
  input: { featureName: string; outcome: string; summaryLine: string },
  deps?: AiRuntimeDeps
): Promise<string | null> {
  const res = await generateWithTier(
    {
      tier: "fast",
      systemPrompt: "Write one concise plain-English release takeaway sentence. Text only.",
      prompt: `Feature: ${input.featureName}. Outcome: ${input.outcome}. Summary: ${input.summaryLine}`,
      maxOutputTokens: 100,
    },
    deps
  );
  return res.text;
}

/**
 * Text-only Strong tier helper for drafting flow check steps.
 */
export async function draftFlowStepsText(
  input: { featureName: string; hypothesis: string; routes: string[] },
  deps?: AiRuntimeDeps
): Promise<string | null> {
  const res = await generateWithTier(
    {
      tier: "strong",
      systemPrompt:
        "Draft a concise numbered verification checklist for a feature flag rollout. Output Markdown text only.",
      prompt: `Feature: ${input.featureName}\nHypothesis: ${input.hypothesis}\nRoutes: ${input.routes.join(", ")}`,
      maxOutputTokens: 300,
    },
    deps
  );
  return res.text;
}

/**
 * Text-only Strong tier helper for drafting a TypeScript/code fix patch suggestion.
 */
export async function draftFixPatchText(
  input: {
    bugTitle: string;
    errorMessage: string;
    filePath: string;
    sourceCode: string;
    explicitModel?: string;
    cacheTag?: string;
  },
  deps?: AiRuntimeDeps
): Promise<AiCallResult> {
  return generateWithTier(
    {
      tier: "strong",
      systemPrompt:
        "You are fixing a production TypeScript regression. Return ONLY the complete fixed TypeScript file inside a ```ts code fence with no prose before or after.",
      prompt: [
        `Bug: ${input.bugTitle}`,
        `Error: ${input.errorMessage}`,
        `File: ${input.filePath}`,
        "```ts",
        input.sourceCode,
        "```",
      ].join("\n"),
      temperature: 0.1,
      ...(input.explicitModel ? { explicitModel: input.explicitModel } : {}),
      ...(input.cacheTag ? { cacheTag: input.cacheTag } : {}),
    },
    deps
  );
}
