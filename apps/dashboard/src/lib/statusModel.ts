export type ParachuteUnifiedStatus =
  | "Protecting"
  | "Shadow testing"
  | "Needs you"
  | "Contained"
  | "Off"
  | "Released";

export type UnifiedTone = "green" | "sky" | "amber" | "orange" | "red" | "neutral";

export interface UnifiedStatusPresentation {
  status: ParachuteUnifiedStatus;
  tone: UnifiedTone;
  headline: string;
  badgeClass: string;
}

const TONE_CLASSES: Record<UnifiedTone, string> = {
  green:
    "bg-emerald-500/12 text-emerald-800 border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/35",
  sky:
    "bg-sky-500/12 text-sky-800 border-sky-500/30 dark:bg-sky-400/15 dark:text-sky-300 dark:border-sky-400/35",
  amber:
    "bg-amber-500/15 text-amber-900 border-amber-500/35 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/35",
  orange:
    "bg-orange-500/15 text-orange-900 border-orange-500/40 dark:bg-orange-500/15 dark:text-orange-300 dark:border-orange-500/40",
  red:
    "bg-red-500/15 text-red-900 border-red-500/35 dark:bg-red-500/15 dark:text-red-300 dark:border-red-500/35",
  neutral:
    "bg-slate-200/70 text-slate-800 border-slate-300 dark:bg-slate-800/80 dark:text-slate-300 dark:border-slate-700",
};

/**
 * Single source of truth mapping release telemetry & proposals to one of 6 plain-English statuses:
 * Protecting · Shadow testing · Needs you · Contained · Off · Released
 */
export function resolveUnifiedReleaseStatus(input: {
  mode: "off" | "shadow" | "live" | "released" | string;
  healthStatus?: "healthy" | "unhealthy";
  hasPendingDecision?: boolean;
  usersHarmed?: number;
  activeSegmentStops?: number;
  activeBudgetStatus?: string | null;
  exposurePct?: number;
}): UnifiedStatusPresentation {
  if (input.hasPendingDecision) {
    return {
      status: "Needs you",
      tone: "amber",
      headline: "Waiting for your passkey approval before raising exposure.",
      badgeClass: TONE_CLASSES.amber,
    };
  }
  if (
    input.healthStatus === "unhealthy" ||
    (input.activeSegmentStops ?? 0) > 0 ||
    input.activeBudgetStatus === "revoked"
  ) {
    const harmed = (input.usersHarmed ?? 0) > 0;
    return {
      status: "Contained",
      tone: harmed ? "red" : "orange",
      headline: harmed
        ? "Stopped failing traffic automatically; current version kept service safe."
        : "Automatic containment active; affected users protected on current version.",
      badgeClass: harmed ? TONE_CLASSES.red : TONE_CLASSES.orange,
    };
  }
  if (input.mode === "released") {
    return {
      status: "Released",
      tone: "green",
      headline: "New version is serving 100% of eligible users cleanly.",
      badgeClass: TONE_CLASSES.green,
    };
  }
  if (input.mode === "live") {
    return {
      status: "Protecting",
      tone: "green",
      headline: `New version active at ${input.exposurePct ?? 100}% with automatic rescue armed.`,
      badgeClass: TONE_CLASSES.green,
    };
  }
  if (input.mode === "shadow") {
    return {
      status: "Shadow testing",
      tone: "sky",
      headline: "Running silently alongside current code — zero user impact.",
      badgeClass: TONE_CLASSES.sky,
    };
  }
  return {
    status: "Off",
    tone: "neutral",
    headline: "Paused on current version for 100% of users.",
    badgeClass: TONE_CLASSES.neutral,
  };
}

/** Adapter from the core's release API view to the unified status. */
export function statusFromRelease(
  rel: {
    settings?: { mode?: string };
    healthStatus?: "healthy" | "unhealthy";
    segmentStops?: Array<{ active: boolean }>;
    metrics?: { usersHarmed?: number };
    activeBudget?: { status?: string } | null;
    exposurePct?: number;
  },
  hasPendingDecision = false
): UnifiedStatusPresentation {
  return resolveUnifiedReleaseStatus({
    mode: rel.settings?.mode ?? "off",
    healthStatus: rel.healthStatus,
    hasPendingDecision,
    usersHarmed: rel.metrics?.usersHarmed,
    activeSegmentStops: (rel.segmentStops ?? []).filter((s) => s.active).length,
    activeBudgetStatus: rel.activeBudget?.status ?? null,
    exposurePct: rel.exposurePct,
  });
}
