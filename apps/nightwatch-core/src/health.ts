import type { BrakeDecision } from "./rules.js";
import type { RolloutState } from "./state.js";

export type FeatureHealthStatus = "healthy" | "unhealthy";

export interface FeatureHealthWebhookPayload {
  feature: string;
  environment?: string;
  status: FeatureHealthStatus;
  reason?: {
    text_blocks: Array<{ text: string; title?: string }>;
    url_blocks: Array<{ url: string; title?: string }>;
  };
}

/**
 * Format percentages cleanly: e.g. 31.0 -> "31%", 0.4 -> "0.4%".
 */
function fmtHealthPct(rate: number): string {
  const pct = rate * 100;
  const fixed = pct >= 10 ? pct.toFixed(1) : pct.toFixed(1);
  return `${fixed.replace(/\.0$/, "")}%`;
}

/**
 * Reduce a source location like "app/api/checkout/route.ts:56" to "route.ts:56".
 */
export function formatCodeLocationShort(loc?: string): string | undefined {
  if (!loc) return undefined;
  const trimmed = loc.trim();
  if (!trimmed) return undefined;
  const normalized = trimmed.replace(/\\/g, "/");
  const base = normalized.split("/").pop() || normalized;
  return base;
}

/**
 * Resolve a Flagsmith webhook URL for the active runtime host (e.g. Docker `flagsmith:8000` vs host `localhost:8000`).
 */
export function resolveFeatureHealthWebhookUrl(webhookUrl: string, apiUrl?: string): string {
  const raw = (webhookUrl || "").trim();
  if (!raw) return "";
  try {
    const u = new URL(raw);
    if (apiUrl) {
      const api = new URL(apiUrl);
      const isLoopbackOrCompose =
        (u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "flagsmith") &&
        (api.hostname === "localhost" || api.hostname === "127.0.0.1" || api.hostname === "flagsmith");
      if (isLoopbackOrCompose) {
        u.protocol = api.protocol;
        u.host = api.host;
      }
    }
    return u.toString();
  } catch {
    return raw;
  }
}

/**
 * Mask the cryptographic webhook signature in logs and doctor output.
 */
export function maskWebhookUrl(webhookUrl: string): string {
  const raw = (webhookUrl || "").trim();
  if (!raw) return "(none)";
  try {
    const u = new URL(raw);
    const segs = u.pathname.split("/").filter(Boolean);
    const tail = segs[segs.length - 1] || "";
    if (tail.length > 8) {
      segs[segs.length - 1] = `${tail.slice(0, 6)}...${tail.slice(-4)}`;
    }
    return `${u.origin}/${segs.join("/")}/`;
  } catch {
    return raw.length > 16 ? `${raw.slice(0, 10)}...${raw.slice(-4)}` : "****";
  }
}

/**
 * Map a plain reason string + optional GitHub issue URL into the exact Flagsmith OSS Webhook payload.
 */
export function buildFeatureHealthWebhookPayload(params: {
  feature: string;
  environment?: string;
  status: FeatureHealthStatus;
  reasonText?: string;
  title?: string;
  issueUrl?: string;
}): FeatureHealthWebhookPayload {
  const envName = (params.environment ?? process.env.FLAGSMITH_ENVIRONMENT_NAME ?? "Production").trim();
  const payload: FeatureHealthWebhookPayload = {
    feature: params.feature,
    ...(envName ? { environment: envName } : {}),
    status: params.status,
  };

  const trimmedReason = params.reasonText?.trim();
  const trimmedUrl = params.issueUrl?.trim();
  if (trimmedReason || trimmedUrl) {
    payload.reason = {
      text_blocks: trimmedReason
        ? [
            {
              title: params.title?.trim() || (params.status === "unhealthy" ? "Nightwatch Brake" : "Nightwatch Guard"),
              text: trimmedReason,
            },
          ]
        : [],
      url_blocks: trimmedUrl
        ? [
            {
              title: "Release Issue",
              url: trimmedUrl,
            },
          ]
        : [],
    };
  }

  return payload;
}

/**
 * Format a plain-language reason string for brake signals, stops, partial stops, or preflight blocks.
 * Example: "iOS only: 31% errors vs 0.4% · route.ts:56"
 */
export function formatBrakeHealthReason(params: {
  decision: BrakeDecision;
  state?: Pick<RolloutState, "evidence" | "triggeredDetector">;
  topFileLine?: string;
  controlRate?: number;
  treatmentRate?: number;
  earlyCheckNumber?: number;
}): string {
  const { decision, state } = params;
  const det = decision.details?.detector ?? state?.triggeredDetector;
  const failingSeg = decision.details?.failingSegment;
  const shortLoc = formatCodeLocationShort(
    params.topFileLine || state?.evidence?.topCodeLocation?.location
  );
  const locSuffix = shortLoc ? ` · ${shortLoc}` : "";
  const earlySuffix = params.earlyCheckNumber ? ` (check ${params.earlyCheckNumber}/2)` : "";

  if (decision.type === "PAUSE_NOT_YOUR_FAULT") {
    const rate = decision.details?.latestControlWindowErrorRate;
    const base =
      rate !== undefined
        ? `Paused (not your fault): current version errors spiked to ${fmtHealthPct(rate)}`
        : "Paused (not your fault): current version error spike";
    return `${base}${locSuffix}`;
  }
  if (decision.type === "PAUSE_SRM_ALARM") {
    return "Paused: traffic split mismatch (SRM alarm)";
  }
  if (decision.type === "PAUSE_CHECKOUT_DROP") {
    return "Paused: checkout completion drop-off detected";
  }

  if (failingSeg) {
    const segLabel = failingSeg.humanLabel.replace(/\s+users$/i, " only");
    const capSeg = /^iOS\b/i.test(segLabel)
      ? `iOS${segLabel.slice(3)}`
      : segLabel.charAt(0).toUpperCase() + segLabel.slice(1);
    const trtPct = fmtHealthPct(failingSeg.treatmentErrorRatePct / 100);
    const ctrlPct = fmtHealthPct(failingSeg.controlErrorRatePct / 100);
    return `${capSeg}: ${trtPct} errors vs ${ctrlPct}${locSuffix}${earlySuffix}`;
  }

  if (det?.id === "latency" && decision.details?.latencySummary) {
    const l = decision.details.latencySummary;
    return `Slow checkout p95: ${l.treatmentP95Ms} ms vs ${l.controlP95Ms} ms (${l.p95Ratio.toFixed(1)}×)${earlySuffix}`;
  }

  if (det?.id === "browser_error") {
    const rates =
      params.treatmentRate !== undefined && params.controlRate !== undefined
        ? `: ${fmtHealthPct(params.treatmentRate)} errors vs ${fmtHealthPct(params.controlRate)}`
        : "";
    return `Browser JS errors${rates}${locSuffix}${earlySuffix}`;
  }

  if (det?.id === "new_error_type") {
    const base = det.headline || decision.message || "New error type in new version";
    return shortLoc && !base.includes(shortLoc) ? `${base}${locSuffix}${earlySuffix}` : `${base}${earlySuffix}`;
  }

  if (params.treatmentRate !== undefined && params.controlRate !== undefined) {
    const base = `High error rate: ${fmtHealthPct(params.treatmentRate)} vs ${fmtHealthPct(params.controlRate)}`;
    return `${base}${locSuffix}${earlySuffix}`;
  }

  return `${decision.message || "Brake signal triggered"}${locSuffix}${earlySuffix}`;
}
