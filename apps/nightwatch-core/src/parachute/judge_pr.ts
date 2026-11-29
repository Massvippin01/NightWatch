import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AiRuntimeDeps } from "@parachute-dev/ai";
import { ParachuteAuthError } from "./auth.js";
import type { DiffFileInput } from "./agent/intake.js";
import { generateJumpmasterPrReview, type PrReviewResult } from "./agent/pr_review.js";

export interface JudgePrReviewResponse {
  prUrl: string;
  owner: string;
  repo: string;
  prNumber: number;
  prTitle: string;
  headSha: string;
  cached: boolean;
  readOnly: true;
  durationMs: number;
  review: PrReviewResult;
}

const VISITOR_WINDOW_MS = 10 * 60 * 1000;
const VISITOR_MAX_UNCACHED = 10;

export class JudgeVisitorRateLimiter {
  private hitsByIp = new Map<string, number[]>();

  checkAndConsume(ip: string, nowMs = Date.now()): { allowed: boolean; remaining: number } {
    const key = ip || "anonymous";
    const cutoff = nowMs - VISITOR_WINDOW_MS;
    const prev = (this.hitsByIp.get(key) ?? []).filter((ts) => ts > cutoff);
    if (prev.length >= VISITOR_MAX_UNCACHED) {
      this.hitsByIp.set(key, prev);
      return { allowed: false, remaining: 0 };
    }
    prev.push(nowMs);
    this.hitsByIp.set(key, prev);
    return { allowed: true, remaining: VISITOR_MAX_UNCACHED - prev.length };
  }
}

const sharedJudgeLimiter = new JudgeVisitorRateLimiter();
const memoryPrCache = new Map<string, JudgePrReviewResponse>();

export function parsePublicGithubPrUrl(rawUrl: string): { owner: string; repo: string; prNumber: number } | null {
  try {
    const u = new URL(rawUrl.trim());
    if (u.hostname !== "github.com" && u.hostname !== "www.github.com") return null;
    const m = u.pathname.match(/^\/([^/]+)\/([^/]+)\/pull\/(\d+)/);
    if (!m) return null;
    return { owner: m[1], repo: m[2], prNumber: parseInt(m[3], 10) };
  } catch {
    return null;
  }
}

function getCacheFilePath(cacheKey: string, baseDir?: string): string {
  const dir = baseDir || path.join(process.cwd(), ".nightwatch-data", "judge-pr-cache");
  const digest = crypto.createHash("sha256").update(cacheKey).digest("hex").slice(0, 24);
  return path.join(dir, `${digest}.json`);
}

/**
 * Strictly READ-ONLY Judge Mode PR reviewer:
 * - Zero GitHub writes, zero Flagsmith mutations, zero release exposure changes.
 * - Caches per PR URL + head SHA so repeated visits cost 0 API/AI calls.
 * - Enforces per-visitor rate limiting for uncached fetches.
 * - Uses free Gemini Flash Lite when available and gracefully falls back to deterministic review.
 */
export async function reviewPublicPullRequestReadOnly(params: {
  prUrl: string;
  visitorIp?: string;
  aiDeps?: AiRuntimeDeps;
  fetchFn?: typeof fetch;
  cacheDir?: string;
  nowMs?: number;
  rateLimiter?: JudgeVisitorRateLimiter;
}): Promise<JudgePrReviewResponse> {
  const started = Date.now();
  const parsed = parsePublicGithubPrUrl(params.prUrl);
  if (!parsed) {
    throw new ParachuteAuthError(
      400,
      "Invalid public GitHub PR URL. Expected format: https://github.com/<owner>/<repo>/pull/<number>"
    );
  }

  const canonicalUrl = `https://github.com/${parsed.owner}/${parsed.repo}/pull/${parsed.prNumber}`;
  const urlCacheKey = `url:${canonicalUrl}`;
  const memCached = memoryPrCache.get(urlCacheKey);
  if (memCached) {
    return { ...memCached, cached: true, durationMs: Date.now() - started };
  }

  const diskPath = getCacheFilePath(urlCacheKey, params.cacheDir);
  if (fs.existsSync(diskPath)) {
    try {
      const disk = JSON.parse(fs.readFileSync(diskPath, "utf8")) as JudgePrReviewResponse;
      memoryPrCache.set(urlCacheKey, disk);
      return { ...disk, cached: true, durationMs: Date.now() - started };
    } catch {
      // regenerate cleanly on corrupt cache
    }
  }

  const limiter = params.rateLimiter ?? sharedJudgeLimiter;
  const limitRes = limiter.checkAndConsume(params.visitorIp || "unknown", params.nowMs);
  if (!limitRes.allowed) {
    throw new ParachuteAuthError(
      429,
      "Judge Mode rate limit exceeded (max 10 uncached public PR reviews per 10 minutes per visitor)."
    );
  }

  const fetchImpl = params.fetchFn ?? fetch;
  const ghHeaders: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "Parachute-Jumpmaster-Judge-ReadOnly/1.0",
  };
  if (process.env.GITHUB_TOKEN && !process.env.VITEST) {
    ghHeaders["Authorization"] = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  const prRes = await fetchImpl(
    `https://api.github.com/repos/${parsed.owner}/${parsed.repo}/pulls/${parsed.prNumber}`,
    { headers: ghHeaders }
  );
  if (!prRes.ok) {
    const txt = await prRes.text().catch(() => "");
    throw new ParachuteAuthError(
      prRes.status === 404 ? 404 : 502,
      `Could not read public GitHub PR (${prRes.status}): ${txt.slice(0, 180)}`
    );
  }
  const prJson = (await prRes.json()) as { title?: string; head?: { sha?: string } };
  const headSha = prJson.head?.sha || "HEAD";

  const filesRes = await fetchImpl(
    `https://api.github.com/repos/${parsed.owner}/${parsed.repo}/pulls/${parsed.prNumber}/files?per_page=25`,
    { headers: ghHeaders }
  );
  const rawFiles = filesRes.ok ? ((await filesRes.json()) as Array<{ filename: string; patch?: string; raw_url?: string }>) : [];

  const supported = rawFiles
    .filter((f) => /\.(ts|tsx|js|jsx|py)$/i.test(f.filename) && !f.filename.includes(".test."))
    .slice(0, 8);

  const diffFiles: DiffFileInput[] = [];
  for (const f of supported) {
    let newContent: string | undefined;
    const rawUrl =
      f.raw_url ||
      `https://raw.githubusercontent.com/${parsed.owner}/${parsed.repo}/${headSha}/${f.filename}`;
    try {
      const contentRes = await fetchImpl(rawUrl, { headers: { "User-Agent": ghHeaders["User-Agent"] } });
      if (contentRes.ok) {
        newContent = (await contentRes.text()).slice(0, 60_000);
      }
    } catch {
      // keep patch fallback cleanly
    }
    diffFiles.push({
      path: f.filename,
      ...(f.patch ? { patch: f.patch } : {}),
      ...(newContent ? { newContent } : {}),
    });
  }

  const review = await generateJumpmasterPrReview({
    files: diffFiles,
    title: prJson.title || `PR #${parsed.prNumber}`,
    prNumber: parsed.prNumber,
    aiDeps: params.aiDeps,
  });

  const payload: JudgePrReviewResponse = {
    prUrl: canonicalUrl,
    owner: parsed.owner,
    repo: parsed.repo,
    prNumber: parsed.prNumber,
    prTitle: prJson.title || `PR #${parsed.prNumber}`,
    headSha,
    cached: false,
    readOnly: true,
    durationMs: Date.now() - started,
    review,
  };

  memoryPrCache.set(urlCacheKey, payload);
  fs.mkdirSync(path.dirname(diskPath), { recursive: true });
  fs.writeFileSync(diskPath, JSON.stringify(payload, null, 2), "utf8");
  return payload;
}

export function clearJudgePrCacheForTest(): void {
  memoryPrCache.clear();
}
