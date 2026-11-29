import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

export type AiTier = "strong" | "fast";
export type AiProviderId = "gemini" | "groq" | "openrouter" | "ollama";

export const AI_DRAFT_LABEL = "AI draft, may be wrong";
export const MAX_AI_CALLS_PER_RELEASE = 3;
export const MAX_AI_PROMPT_CHARS = 12_000;
export const MAX_AI_SYSTEM_CHARS = 3_000;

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
  releaseCalls?: Record<string, number>;
}

export interface AiProviderTarget {
  provider: AiProviderId;
  endpoint: string;
  apiKey?: string;
  models: string[];
  extraHeaders?: Record<string, string>;
}

export interface AiProviderStatus {
  provider: AiProviderId;
  label: string;
  configured: boolean;
  reachable: boolean;
  models: string[];
  detail: string;
}

export interface AiStatusReport {
  enabled: boolean;
  cacheOnly: boolean;
  callsUsedToday: number;
  maxCallsPerRelease: number;
  providers: AiProviderStatus[];
  workingProviders: AiProviderId[];
}

export interface AiCallRequest {
  tier: AiTier;
  prompt: string;
  systemPrompt?: string;
  temperature?: number;
  maxOutputTokens?: number;
  /** Optional explicit model override (e.g. for controlled A/B bake-offs), skips fallback chain if set */
  explicitModel?: string;
  /** Optional release identifier to enforce max 3 AI calls per release */
  releaseId?: string;
  /** Optional cache key discriminator when evaluating specific models side-by-side */
  cacheTag?: string;
}

export interface AiCallResult {
  text: string | null;
  model: string | null;
  provider?: AiProviderId | null;
  tier: AiTier;
  cached: boolean;
  skipped: boolean;
  skipReason?: string;
  waitedMs?: number;
  attemptedModels: string[];
  errors?: string[];
  label: string;
}

export interface AiRuntimeDeps {
  env?: NodeJS.ProcessEnv;
  nowFn?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
  fetchFn?: typeof fetch;
  waitOnRpm?: boolean;
  timeoutMs?: number;
  retryWaitMs?: number;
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

function splitModelCsv(...rawValues: Array<string | undefined>): string[] {
  const models: string[] = [];
  for (const raw of rawValues) {
    if (!raw?.trim()) continue;
    for (const part of raw.split(",")) {
      const m = part.trim();
      if (m && !models.includes(m)) {
        models.push(m);
      }
    }
  }
  return models;
}

/**
 * Redact API keys, tokens, passwords, emails, cookies, IPs, and PII before sending any text to an AI provider.
 */
export function redactSecretsAndPii(raw: string): string {
  let out = String(raw || "");
  if (!out) return "";

  // Bearer tokens & JWTs
  out = out.replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED_TOKEN]");
  out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_JWT]");

  // Known provider/GitHub/Flagsmith secret formats
  out = out.replace(/\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{16,}\b/g, "[REDACTED_GITHUB_TOKEN]");
  out = out.replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[REDACTED_GITHUB_PAT]");
  out = out.replace(/\bAIza[0-9A-Za-z\-_]{20,}\b/g, "[REDACTED_GEMINI_KEY]");
  out = out.replace(/\bgsk_[A-Za-z0-9]{16,}\b/g, "[REDACTED_GROQ_KEY]");
  out = out.replace(/\bsk-or-v1-[A-Za-z0-9]{16,}\b/g, "[REDACTED_OPENROUTER_KEY]");
  out = out.replace(/\bsk-[A-Za-z0-9\-_]{20,}\b/g, "[REDACTED_API_KEY]");
  out = out.replace(/\b(ser|env)\.[A-Za-z0-9]{8,}\b/g, "[REDACTED_FLAGSMITH_KEY]");

  // Generic env/JSON key=value secrets
  out = out.replace(
    /((?:password|passwd|secret|api_key|apikey|token|private_key|signing_secret|authorization)\s*[:=]\s*["']?)([^\s"',}\]]{4,})/gi,
    "$1[REDACTED_SECRET]"
  );

  // Emails, cookies, IPv4 addresses
  out = out.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[REDACTED_EMAIL]");
  out = out.replace(/(nightwatch_user_id=)([^;\s"']+)/gi, "$1[REDACTED_USER_ID]");
  out = out.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[REDACTED_IP]");

  return out;
}

/**
 * Enforce deterministic input size limits before hashing or calling AI providers.
 */
export function capAiInput(raw: string, maxChars = MAX_AI_PROMPT_CHARS): string {
  const s = String(raw || "");
  if (s.length <= maxChars) return s;
  return `${s.slice(0, Math.max(0, maxChars - 18))}\n...[truncated]`;
}

/**
 * Read candidate Gemini model IDs for a tier strictly from environment variables (zero hard-coded defaults).
 */
export function getTierModelsFromEnv(
  tier: AiTier,
  env: NodeJS.ProcessEnv = process.env
): string[] {
  if (tier === "strong") {
    return splitModelCsv(
      env.AI_MODEL_STRONG,
      env.AI_MODEL_STRONG_FALLBACKS,
      env.AI_GEMINI_MODEL_STRONG,
      env.AI_GEMINI_MODEL
    );
  }
  return splitModelCsv(
    env.AI_MODEL_FAST,
    env.AI_MODEL_FAST_FALLBACKS,
    env.AI_GEMINI_MODEL_FAST,
    env.AI_GEMINI_MODEL
  );
}

/**
 * Resolve OpenAI-compatible provider chain in strict priority order:
 * Gemini (AI_GEMINI_KEY) -> Groq (AI_GROQ_KEY) -> OpenRouter (AI_OPENROUTER_KEY) -> Ollama (AI_OLLAMA_URL) -> none.
 * All model names come strictly from .env (zero hard-coded IDs).
 */
export function getProviderChainFromEnv(
  tier: AiTier,
  env: NodeJS.ProcessEnv = process.env
): AiProviderTarget[] {
  const chain: AiProviderTarget[] = [];

  const geminiKey = env.AI_GEMINI_KEY?.trim() || env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim();
  const geminiModels = getTierModelsFromEnv(tier, env);
  if (geminiKey && geminiModels.length > 0) {
    const geminiBase = (
      env.AI_GEMINI_BASE_URL?.trim() || "https://generativelanguage.googleapis.com/v1beta/openai"
    ).replace(/\/$/, "");
    chain.push({
      provider: "gemini",
      endpoint: `${geminiBase}/chat/completions`,
      apiKey: geminiKey,
      models: geminiModels,
    });
  }

  const groqKey = env.AI_GROQ_KEY?.trim();
  const groqModels = splitModelCsv(
    tier === "strong" ? env.AI_GROQ_MODEL_STRONG : env.AI_GROQ_MODEL_FAST,
    env.AI_GROQ_MODEL
  );
  if (groqKey && groqModels.length > 0) {
    const groqBase = (env.AI_GROQ_BASE_URL?.trim() || "https://api.groq.com/openai/v1").replace(/\/$/, "");
    chain.push({
      provider: "groq",
      endpoint: `${groqBase}/chat/completions`,
      apiKey: groqKey,
      models: groqModels,
    });
  }

  const orKey = env.AI_OPENROUTER_KEY?.trim();
  const orModels = splitModelCsv(
    tier === "strong" ? env.AI_OPENROUTER_MODEL_STRONG : env.AI_OPENROUTER_MODEL_FAST,
    env.AI_OPENROUTER_MODEL
  );
  if (orKey && orModels.length > 0) {
    const orBase = (env.AI_OPENROUTER_BASE_URL?.trim() || "https://openrouter.ai/api/v1").replace(/\/$/, "");
    chain.push({
      provider: "openrouter",
      endpoint: `${orBase}/chat/completions`,
      apiKey: orKey,
      models: orModels,
      extraHeaders: {
        "HTTP-Referer": "https://github.com/Massvippin01/NightWatch",
        "X-Title": "Nightwatch Guarded Rollouts",
      },
    });
  }

  const ollamaUrl = env.AI_OLLAMA_URL?.trim();
  const ollamaModels = splitModelCsv(
    tier === "strong" ? env.AI_OLLAMA_MODEL_STRONG : env.AI_OLLAMA_MODEL_FAST,
    env.AI_OLLAMA_MODEL
  );
  if (ollamaUrl && ollamaModels.length > 0) {
    const base = ollamaUrl.replace(/\/$/, "");
    chain.push({
      provider: "ollama",
      endpoint: base.endsWith("/chat/completions")
        ? base
        : base.endsWith("/v1")
          ? `${base}/chat/completions`
          : `${base}/v1/chat/completions`,
      ...(env.AI_OLLAMA_KEY?.trim() ? { apiKey: env.AI_OLLAMA_KEY.trim() } : {}),
      models: ollamaModels,
    });
  }

  return chain;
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
          releaseCalls: parsed.releaseCalls ? { ...parsed.releaseCalls } : {},
        };
      }
    }
  } catch {
    // Corrupted/missing quota store starts fresh for today
  }
  return { date: today, counts: {}, recentTimestamps: {}, releaseCalls: {} };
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

function parseOpenAiOrGeminiResponse(json: any): string {
  // 1. Standard OpenAI-compatible chat/completions payload
  const content = json?.choices?.[0]?.message?.content;
  if (typeof content === "string" && content.trim()) {
    return content.trim();
  }
  if (Array.isArray(content)) {
    const joined = content
      .map((c: any) => (typeof c === "string" ? c : c?.text || ""))
      .join("")
      .trim();
    if (joined) return joined;
  }
  // 2. Native Gemini fallback format
  const parts: Array<{ text?: string }> = json?.candidates?.[0]?.content?.parts || [];
  return parts
    .map((p) => p.text || "")
    .join("")
    .trim();
}

/**
 * Call OpenAI-compatible provider chain with disk cache, redaction, size caps,
 * max 3 calls per release, daily/RPM guards, single retry on 429/timeout, and provider fallback.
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
  const timeoutMs = deps.timeoutMs ?? 45_000;
  const retryWaitMs = deps.retryWaitMs ?? 250;

  if (env.AI_ENABLED !== "true") {
    return {
      text: null,
      model: null,
      provider: null,
      tier: req.tier,
      cached: false,
      skipped: true,
      skipReason: "AI_ENABLED is not 'true'",
      attemptedModels: [],
      label: AI_DRAFT_LABEL,
    };
  }

  const sanitizedPrompt = capAiInput(redactSecretsAndPii(req.prompt), MAX_AI_PROMPT_CHARS);
  const sanitizedSystem = req.systemPrompt
    ? capAiInput(redactSecretsAndPii(req.systemPrompt), MAX_AI_SYSTEM_CHARS)
    : undefined;

  const dataDir = resolveAiDataDir(env);
  const inputHash = computeAiInputHash({
    tier: req.tier,
    systemPrompt: sanitizedSystem,
    prompt: sanitizedPrompt,
    cacheTag: req.cacheTag ?? req.explicitModel,
  });
  const cachePath = getCacheFilePath(dataDir, inputHash);

  // 1. Return disk cache by input hash (re-runs cost 0 calls)
  try {
    if (fs.existsSync(cachePath)) {
      const cached = JSON.parse(fs.readFileSync(cachePath, "utf8")) as {
        text: string;
        model: string;
        provider?: AiProviderId;
      };
      if (cached && typeof cached.text === "string") {
        return {
          text: cached.text,
          model: cached.model || null,
          provider: cached.provider ?? null,
          tier: req.tier,
          cached: true,
          skipped: false,
          attemptedModels: [],
          label: AI_DRAFT_LABEL,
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
      provider: null,
      tier: req.tier,
      cached: false,
      skipped: true,
      skipReason: "AI_CACHE_ONLY=true and no cached response for input hash",
      attemptedModels: [],
      label: AI_DRAFT_LABEL,
    };
  }

  // 2. Enforce max 3 calls per release (only live misses count)
  if (req.releaseId) {
    const storeNow = loadAiQuotaStore(dataDir, nowFn());
    const usedRelease = storeNow.releaseCalls?.[req.releaseId] || 0;
    if (usedRelease >= MAX_AI_CALLS_PER_RELEASE) {
      return {
        text: null,
        model: null,
        provider: null,
        tier: req.tier,
        cached: false,
        skipped: true,
        skipReason: `Max ${MAX_AI_CALLS_PER_RELEASE} AI calls per release reached (${usedRelease}/${MAX_AI_CALLS_PER_RELEASE})`,
        attemptedModels: [],
        label: AI_DRAFT_LABEL,
      };
    }
  }

  let targets = getProviderChainFromEnv(req.tier, env);
  if (req.explicitModel) {
    const geminiKey = env.AI_GEMINI_KEY?.trim() || env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim();
    if (geminiKey) {
      const geminiBase = (
        env.AI_GEMINI_BASE_URL?.trim() || "https://generativelanguage.googleapis.com/v1beta/openai"
      ).replace(/\/$/, "");
      targets = [
        {
          provider: "gemini",
          endpoint: `${geminiBase}/chat/completions`,
          apiKey: geminiKey,
          models: [req.explicitModel],
        },
      ];
    } else if (targets.length > 0) {
      targets = [{ ...targets[0], models: [req.explicitModel] }];
    }
  }

  if (targets.length === 0) {
    return {
      text: null,
      model: null,
      provider: null,
      tier: req.tier,
      cached: false,
      skipped: true,
      skipReason: `No AI providers configured with key/URL and model IDs in .env`,
      attemptedModels: [],
      label: AI_DRAFT_LABEL,
    };
  }

  const limits = TIER_LIMITS[req.tier];
  const attemptedModels: string[] = [];
  const errors: string[] = [];
  let totalWaitedMs = 0;

  // Record 1 release AI call attempt when actually querying remote chain (cap 3/release)
  if (req.releaseId) {
    const s = loadAiQuotaStore(dataDir, nowFn());
    s.releaseCalls = { ...(s.releaseCalls || {}), [req.releaseId]: (s.releaseCalls?.[req.releaseId] || 0) + 1 };
    saveAiQuotaStore(dataDir, s);
  }

  for (const target of targets) {
    for (const modelId of target.models) {
      const quotaKey = `${target.provider}:${modelId}`;
      const now0 = nowFn();
      const store = loadAiQuotaStore(dataDir, now0);
      const usedToday = store.counts[quotaKey] ?? store.counts[modelId] ?? 0;

      if (usedToday >= limits.rpd) {
        errors.push(`${quotaKey}: skipped (daily limit ${usedToday}/${limits.rpd})`);
        continue;
      }

      let windowTs = pruneMinuteWindow(store.recentTimestamps[quotaKey] || store.recentTimestamps[modelId] || [], now0);
      if (windowTs.length >= limits.rpm) {
        const oldest = Math.min(...windowTs);
        const waitMs = Math.max(25, oldest + 60_000 - now0 + 50);
        if (!waitOnRpm) {
          errors.push(`${quotaKey}: rpm limit (${windowTs.length}/${limits.rpm}) and waitOnRpm=false`);
          continue;
        }
        await sleepFn(waitMs);
        totalWaitedMs += waitMs;
      }

      const callNow = nowFn();
      const updatedStore = loadAiQuotaStore(dataDir, callNow);
      updatedStore.counts[quotaKey] = (updatedStore.counts[quotaKey] || 0) + 1;
      updatedStore.recentTimestamps[quotaKey] = [
        ...pruneMinuteWindow(updatedStore.recentTimestamps[quotaKey] || [], callNow),
        callNow,
      ];
      saveAiQuotaStore(dataDir, updatedStore);
      attemptedModels.push(modelId);

      const messages: Array<{ role: "system" | "user"; content: string }> = [];
      if (sanitizedSystem) {
        messages.push({ role: "system", content: sanitizedSystem });
      }
      messages.push({ role: "user", content: sanitizedPrompt });

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...(target.apiKey ? { Authorization: `Bearer ${target.apiKey}` } : {}),
        ...(target.extraHeaders || {}),
      };

      const body = JSON.stringify({
        model: modelId,
        messages,
        temperature: req.temperature ?? (req.tier === "strong" ? 0.2 : 0.3),
        ...(req.maxOutputTokens ? { max_tokens: req.maxOutputTokens } : {}),
      });

      // Retry once on 429, 5xx, or timeout/network failure, then move to next model/provider
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const fetchInit: RequestInit = { method: "POST", headers, body };
          if (!deps.fetchFn && typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
            fetchInit.signal = AbortSignal.timeout(timeoutMs);
          }
          const res = await fetchFn(target.endpoint, fetchInit);

          if (res.status === 429 || res.status >= 500) {
            const errBody = await res.text().catch(() => "");
            errors.push(`${quotaKey} (try ${attempt}): HTTP ${res.status} (${errBody.slice(0, 100)})`);
            if (attempt === 1) {
              await sleepFn(retryWaitMs);
              totalWaitedMs += retryWaitMs;
              continue;
            }
            break;
          }

          if (!res.ok) {
            const errBody = await res.text().catch(() => "");
            errors.push(`${quotaKey}: HTTP ${res.status} (${errBody.slice(0, 140)})`);
            break;
          }

          const json: any = await res.json();
          const text = parseOpenAiOrGeminiResponse(json);
          if (!text) {
            errors.push(`${quotaKey}: empty response`);
            break;
          }

          fs.mkdirSync(path.dirname(cachePath), { recursive: true });
          fs.writeFileSync(
            cachePath,
            JSON.stringify(
              {
                hash: inputHash,
                tier: req.tier,
                provider: target.provider,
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
            provider: target.provider,
            tier: req.tier,
            cached: false,
            skipped: false,
            waitedMs: totalWaitedMs || undefined,
            attemptedModels,
            ...(errors.length > 0 ? { errors } : {}),
            label: AI_DRAFT_LABEL,
          };
        } catch (err: any) {
          errors.push(`${quotaKey} (try ${attempt}): ${err?.message || String(err)}`);
          if (attempt === 1) {
            await sleepFn(retryWaitMs);
            totalWaitedMs += retryWaitMs;
            continue;
          }
        }
      }
    }
  }

  return {
    text: null,
    model: null,
    provider: null,
    tier: req.tier,
    cached: false,
    skipped: true,
    skipReason: `All candidate providers failed or exhausted (${errors.join("; ")})`,
    waitedMs: totalWaitedMs || undefined,
    attemptedModels,
    errors,
    label: AI_DRAFT_LABEL,
  };
}

/**
 * Inspect configured providers and daily call counts for `nightwatch doctor`.
 */
export async function getAiStatusReport(
  env: NodeJS.ProcessEnv = process.env,
  deps: { checkReachable?: boolean; fetchFn?: typeof fetch; nowFn?: () => number } = {}
): Promise<AiStatusReport> {
  const dataDir = resolveAiDataDir(env);
  const store = loadAiQuotaStore(dataDir, deps.nowFn ? deps.nowFn() : Date.now());
  const callsUsedToday = Object.values(store.counts).reduce((sum, n) => sum + (Number(n) || 0), 0);
  const enabled = env.AI_ENABLED === "true";
  const cacheOnly = env.AI_CACHE_ONLY === "true";
  const fetchFn = deps.fetchFn ?? fetch;

  const specs: Array<{
    provider: AiProviderId;
    label: string;
    keyOrUrl: string | undefined;
    models: string[];
    probeUrl?: string;
    headers?: Record<string, string>;
  }> = [
    {
      provider: "gemini",
      label: "Gemini (AI Studio)",
      keyOrUrl: env.AI_GEMINI_KEY?.trim() || env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim(),
      models: splitModelCsv(...getTierModelsFromEnv("strong", env), ...getTierModelsFromEnv("fast", env)),
      probeUrl: "https://generativelanguage.googleapis.com/v1beta/openai/models",
      headers: env.AI_GEMINI_KEY?.trim() || env.GEMINI_API_KEY?.trim()
        ? { Authorization: `Bearer ${env.AI_GEMINI_KEY?.trim() || env.GEMINI_API_KEY?.trim()}` }
        : undefined,
    },
    {
      provider: "groq",
      label: "Groq",
      keyOrUrl: env.AI_GROQ_KEY?.trim(),
      models: splitModelCsv(env.AI_GROQ_MODEL, env.AI_GROQ_MODEL_STRONG, env.AI_GROQ_MODEL_FAST),
      probeUrl: "https://api.groq.com/openai/v1/models",
      headers: env.AI_GROQ_KEY?.trim() ? { Authorization: `Bearer ${env.AI_GROQ_KEY.trim()}` } : undefined,
    },
    {
      provider: "openrouter",
      label: "OpenRouter (:free)",
      keyOrUrl: env.AI_OPENROUTER_KEY?.trim(),
      models: splitModelCsv(env.AI_OPENROUTER_MODEL, env.AI_OPENROUTER_MODEL_STRONG, env.AI_OPENROUTER_MODEL_FAST),
      probeUrl: "https://openrouter.ai/api/v1/models",
      headers: env.AI_OPENROUTER_KEY?.trim()
        ? { Authorization: `Bearer ${env.AI_OPENROUTER_KEY.trim()}` }
        : undefined,
    },
    {
      provider: "ollama",
      label: "Ollama",
      keyOrUrl: env.AI_OLLAMA_URL?.trim(),
      models: splitModelCsv(env.AI_OLLAMA_MODEL, env.AI_OLLAMA_MODEL_STRONG, env.AI_OLLAMA_MODEL_FAST),
      probeUrl: env.AI_OLLAMA_URL?.trim()
        ? `${env.AI_OLLAMA_URL.trim().replace(/\/$/, "")}/api/tags`
        : undefined,
    },
  ];

  const providers: AiProviderStatus[] = [];
  for (const s of specs) {
    const configured = Boolean(s.keyOrUrl && s.models.length > 0);
    let reachable = configured;
    let detail = !s.keyOrUrl
      ? "no key/URL set"
      : s.models.length === 0
        ? "key/URL set, no model ID configured in .env"
        : `models: ${s.models.join(", ")}`;

    if (configured && enabled && deps.checkReachable && s.probeUrl) {
      try {
        const res = await fetchFn(s.probeUrl, {
          headers: s.headers,
          signal: AbortSignal.timeout(3500),
        });
        reachable = res.ok;
        detail = res.ok
          ? `${detail} (reachable)`
          : `${detail} (HTTP ${res.status})`;
      } catch (err: any) {
        reachable = false;
        detail = `${detail} (unreachable: ${err?.message || "timeout"})`;
      }
    }

    providers.push({
      provider: s.provider,
      label: s.label,
      configured,
      reachable,
      models: s.models,
      detail,
    });
  }

  return {
    enabled,
    cacheOnly,
    callsUsedToday,
    maxCallsPerRelease: MAX_AI_CALLS_PER_RELEASE,
    providers,
    workingProviders: providers.filter((p) => p.configured && p.reachable).map((p) => p.provider),
  };
}

function stripJsonCodeFence(raw: string): string {
  const m = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return (m ? m[1] : raw).trim();
}

export interface DraftedPreflightFlow {
  name: string;
  method: string;
  path: string;
  body?: string;
  expectStatus?: number;
  cohort?: { trait: string; value: string };
}

/**
 * Draft preflight HTTP test flows per cohort from route/handler sources and merged PR diff.
 */
export async function draftPreflightFlows(
  input: {
    featureName: string;
    cohorts: Array<{ trait: string; value: string }>;
    routeFiles: Array<{ path: string; content: string }>;
    prDiffSummary?: string;
    releaseId?: string;
  },
  deps?: AiRuntimeDeps
): Promise<{ flows: DraftedPreflightFlow[]; model: string | null; provider: AiProviderId | null; cached: boolean; label: string } | null> {
  const filesBlock = input.routeFiles
    .slice(0, 6)
    .map((f) => `### ${f.path}\n\`\`\`\n${capAiInput(redactSecretsAndPii(f.content), 2200)}\n\`\`\``)
    .join("\n\n");

  const prompt = [
    `Feature flag: ${input.featureName}`,
    `Cohorts to cover: ${input.cohorts.map((c) => `${c.trait}=${c.value}`).join(", ")}`,
    input.prDiffSummary ? `Merged PR diff:\n${capAiInput(redactSecretsAndPii(input.prDiffSummary), 2500)}` : "",
    "Route/handler source snippets:",
    filesBlock,
    "",
    "Return ONLY JSON matching:",
    `{"flows":[{"name":"...","method":"GET"|"POST","path":"/checkout","body":"optional JSON string with {{userId}},{{variant}},{{user_type}},{{platform}},{{country}}","cohort":{"trait":"user_type","value":"guest"}}]}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const res = await generateWithTier(
    {
      tier: "strong",
      releaseId: input.releaseId,
      systemPrompt:
        "Generate concise HTTP preflight smoke flows for feature-flag cohorts based strictly on the provided routes and PR diff. Output valid JSON only with key 'flows'.",
      prompt,
      temperature: 0.1,
      maxOutputTokens: 900,
    },
    deps
  );

  if (!res.text) return null;
  try {
    const parsed = JSON.parse(stripJsonCodeFence(res.text)) as { flows?: any[] };
    const rawFlows = Array.isArray(parsed?.flows) ? parsed.flows : [];
    const flows: DraftedPreflightFlow[] = [];
    for (const item of rawFlows) {
      if (!item || typeof item.path !== "string" || !item.path.trim()) continue;
      const method = String(item.method || "GET").trim().toUpperCase();
      if (!["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].includes(method)) continue;
      const bodyStr =
        item.body === undefined || item.body === ""
          ? undefined
          : typeof item.body === "string"
            ? item.body
            : JSON.stringify(item.body);
      const cohort =
        item.cohort && typeof item.cohort.trait === "string" && item.cohort.value !== undefined
          ? { trait: item.cohort.trait.trim(), value: String(item.cohort.value).trim() }
          : undefined;
      flows.push({
        name: String(item.name || `${method} ${item.path}`).trim(),
        method,
        path: item.path.trim(),
        ...(bodyStr !== undefined ? { body: bodyStr } : {}),
        ...(typeof item.expectStatus === "number" ? { expectStatus: item.expectStatus } : {}),
        ...(cohort ? { cohort } : {}),
      });
    }
    return {
      flows,
      model: res.model,
      provider: res.provider ?? null,
      cached: res.cached,
      label: AI_DRAFT_LABEL,
    };
  } catch {
    return null;
  }
}

export interface AiRiskHintItem {
  whatCouldBreak: string;
  forWhom: string;
  trait?: string;
  value?: string;
}

/**
 * Up to 3 "what could break, for whom" risk hints from PR diff so Preflight tests risky cohorts first.
 */
export async function draftPrRiskHints(
  input: {
    featureName: string;
    prTitle?: string;
    files: Array<{ filename: string; additions: number; deletions: number; patch?: string }>;
    releaseId?: string;
  },
  deps?: AiRuntimeDeps
): Promise<{ hints: AiRiskHintItem[]; model: string | null; provider: AiProviderId | null; cached: boolean; label: string } | null> {
  const diffText = input.files
    .slice(0, 10)
    .map(
      (f) =>
        `- ${f.filename} (+${f.additions}/-${f.deletions})${f.patch ? `\n${capAiInput(redactSecretsAndPii(f.patch), 1000)}` : ""}`
    )
    .join("\n");

  const res = await generateWithTier(
    {
      tier: "fast",
      releaseId: input.releaseId,
      systemPrompt:
        'Identify up to 3 concise "what could break, for whom" risks from this PR diff. Return ONLY JSON: {"hints":[{"whatCouldBreak":"...","forWhom":"...","trait":"user_type|platform","value":"guest|logged_in|web|mobile_ios"}]}.',
      prompt: `Feature: ${input.featureName}\nPR: ${input.prTitle || ""}\nDiff:\n${diffText}`,
      temperature: 0.2,
      maxOutputTokens: 400,
    },
    deps
  );

  if (!res.text) return null;
  try {
    const parsed = JSON.parse(stripJsonCodeFence(res.text)) as { hints?: any[] };
    const hints = (Array.isArray(parsed?.hints) ? parsed.hints : [])
      .slice(0, 3)
      .filter((h) => h && typeof h.whatCouldBreak === "string" && typeof h.forWhom === "string")
      .map((h) => ({
        whatCouldBreak: h.whatCouldBreak.trim(),
        forWhom: h.forWhom.trim(),
        ...(typeof h.trait === "string" && h.trait.trim() ? { trait: h.trait.trim() } : {}),
        ...(h.value !== undefined && String(h.value).trim() ? { value: String(h.value).trim() } : {}),
      }));
    if (hints.length === 0) return null;
    return {
      hints,
      model: res.model,
      provider: res.provider ?? null,
      cached: res.cached,
      label: AI_DRAFT_LABEL,
    };
  } catch {
    return null;
  }
}

/**
 * Legacy single-line PR risk helper preserved for compatibility.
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
 * 3-sentence plain-English incident summary for PMs & support teams (labelled AI draft, may be wrong).
 */
export async function draftIncidentSummaryText(
  input: {
    featureName: string;
    outcome: "killed" | "blocked";
    errorMessage: string;
    codeLocation?: string;
    cohortSummary: string;
    usersProtected: number;
    controlRatePct: number;
    treatmentRatePct: number;
    releaseId?: string;
  },
  deps?: AiRuntimeDeps
): Promise<{ text: string; model: string | null; provider: AiProviderId | null; cached: boolean; label: string } | null> {
  const res = await generateWithTier(
    {
      tier: "fast",
      releaseId: input.releaseId,
      systemPrompt:
        "Write an incident summary in EXACTLY 3 clear plain-English sentences for product managers and customer support: (1) what failed, (2) which users were affected vs unaffected, and (3) how Nightwatch protected users. No markdown headings.",
      prompt: [
        `Feature: ${input.featureName}`,
        `Outcome: ${input.outcome === "blocked" ? "Blocked in preflight before Step 1 (0 real users exposed)" : "Auto-stopped and rolled back to 0%"}`,
        `Error: ${input.errorMessage}`,
        `Location: ${input.codeLocation || "unknown"}`,
        `Cohort breakdown: ${input.cohortSummary}`,
        `Rates: current ${input.controlRatePct.toFixed(1)}% vs new ${input.treatmentRatePct.toFixed(1)}%`,
        `Users protected: ${input.usersProtected}`,
      ].join("\n"),
      temperature: 0.2,
      maxOutputTokens: 220,
    },
    deps
  );
  if (!res.text) return null;
  return {
    text: res.text,
    model: res.model,
    provider: res.provider ?? null,
    cached: res.cached,
    label: AI_DRAFT_LABEL,
  };
}

export async function draftReleaseSummaryText(
  input: { featureName: string; outcome: string; summaryLine: string; releaseId?: string },
  deps?: AiRuntimeDeps
): Promise<string | null> {
  const res = await generateWithTier(
    {
      tier: "fast",
      releaseId: input.releaseId,
      systemPrompt: "Write one concise plain-English release takeaway sentence. Text only.",
      prompt: `Feature: ${input.featureName}. Outcome: ${input.outcome}. Summary: ${input.summaryLine}`,
      maxOutputTokens: 100,
    },
    deps
  );
  return res.text;
}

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
 * Propose a minimal patch from deterministic Evidence + +-40 line source snippet only.
 */
export async function draftMinimalEvidenceFix(
  input: {
    errorMessage: string;
    fileLocation: string;
    cohortSummary: string;
    lineStart: number;
    lineEnd: number;
    snippetCode: string;
    releaseId?: string;
  },
  deps?: AiRuntimeDeps
): Promise<{
  targetText: string;
  replacementText: string;
  explanation: string;
  model: string | null;
  provider: AiProviderId | null;
  cached: boolean;
  label: string;
} | null> {
  const res = await generateWithTier(
    {
      tier: "strong",
      releaseId: input.releaseId,
      systemPrompt:
        'Propose the smallest possible TypeScript/JS/Python bug fix for the regression shown in Evidence. Return ONLY JSON: {"targetText":"exact verbatim lines from the snippet","replacementText":"minimal patched lines","explanation":"short 1-sentence reason"}.',
      prompt: [
        `Error: ${input.errorMessage}`,
        `Location: ${input.fileLocation}`,
        `Cohort: ${input.cohortSummary}`,
        `Snippet (lines ${input.lineStart}-${input.lineEnd}):`,
        "```ts",
        input.snippetCode,
        "```",
      ].join("\n"),
      temperature: 0.1,
      maxOutputTokens: 900,
    },
    deps
  );

  if (!res.text) return null;
  try {
    const parsed = JSON.parse(stripJsonCodeFence(res.text)) as {
      targetText?: string;
      replacementText?: string;
      explanation?: string;
    };
    if (
      typeof parsed?.targetText !== "string" ||
      !parsed.targetText ||
      typeof parsed?.replacementText !== "string"
    ) {
      return null;
    }
    return {
      targetText: parsed.targetText,
      replacementText: parsed.replacementText,
      explanation: String(parsed.explanation || "Minimal null/guard fix for failing cohort").trim(),
      model: res.model,
      provider: res.provider ?? null,
      cached: res.cached,
      label: AI_DRAFT_LABEL,
    };
  } catch {
    return null;
  }
}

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
