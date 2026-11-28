import type { NightwatchConfig, RolloutStageConfig } from "./config.js";
import { AI_DRAFT_LABEL, AiRiskHintItem, draftPrRiskHints, draftRiskHintText } from "@parachute-dev/ai";
import { applyReleaseMemoryToPlan } from "./memory.js";

export interface BlockedWindowRule {
  start: string;
  end: string;
  reason?: string;
}

export interface ReleaseWindowsConfig {
  timezone: string;
  blocked: BlockedWindowRule[];
}

export interface ReleaseWindowEvaluation {
  allowed: boolean;
  timezone: string;
  currentLocalTime: string;
  reason?: string;
  nextOpenSummary?: string;
  matchedRuleKey?: string;
}

export interface RiskPolicyConfig {
  sensitivePaths: string[];
  highRiskForceGuarded: boolean;
  highRiskInternalStageFirst: boolean;
  highRiskHoldMultiplier: number;
  highRiskHoldMinutes?: number;
}

export interface PrDiffFile {
  filename: string;
  additions: number;
  deletions: number;
  patch?: string;
}

export interface PrRiskAssessment {
  level: "Low" | "Medium" | "High";
  score: number;
  reasons: string[];
  appliedActions: string[];
  prNumber?: number;
  prUrl?: string;
  prTitle?: string;
  filesChanged: number;
  linesChanged: number;
  prFiles?: string[];
  sensitiveFiles: string[];
  testsTouched: boolean;
  aiHint?: string;
  aiRiskHints?: AiRiskHintItem[];
  aiLabel?: string;
  memoryReasons?: string[];
}

const WEEKDAY_MAP: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function getDefaultRiskPolicy(): RiskPolicyConfig {
  return {
    sensitivePaths: ["checkout", "payment", "auth", "billing"],
    highRiskForceGuarded: true,
    highRiskInternalStageFirst: true,
    highRiskHoldMultiplier: 2,
  };
}

export function validateTimezone(tz: string): string {
  const clean = tz.trim() || "UTC";
  // Throws RangeError if invalid IANA timezone
  new Intl.DateTimeFormat("en-US", { timeZone: clean }).format(new Date());
  return clean;
}

export function parseWindowEndpoint(raw: string): {
  hasDay: boolean;
  dayIdx?: number;
  minuteOfDay: number;
  weekMinute?: number;
  formatted: string;
} {
  const s = raw.trim();
  const dayTime = s.match(/^([a-zA-Z]+)\s+(\d{1,2}):(\d{2})$/);
  if (dayTime) {
    const dayIdx = WEEKDAY_MAP[dayTime[1].toLowerCase()];
    const hh = parseInt(dayTime[2], 10);
    const mm = parseInt(dayTime[3], 10);
    if (dayIdx === undefined || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
      throw new Error(`Invalid release window endpoint '${raw}'. Expected e.g. 'Fri 16:00'.`);
    }
    const minuteOfDay = hh * 60 + mm;
    const pad = (n: number) => String(n).padStart(2, "0");
    return {
      hasDay: true,
      dayIdx,
      minuteOfDay,
      weekMinute: dayIdx * 1440 + minuteOfDay,
      formatted: `${WEEKDAY_NAMES[dayIdx]} ${pad(hh)}:${pad(mm)}`,
    };
  }

  const timeOnly = s.match(/^(\d{1,2}):(\d{2})$/);
  if (timeOnly) {
    const hh = parseInt(timeOnly[1], 10);
    const mm = parseInt(timeOnly[2], 10);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) {
      throw new Error(`Invalid release window time '${raw}'. Expected HH:MM.`);
    }
    const minuteOfDay = hh * 60 + mm;
    const pad = (n: number) => String(n).padStart(2, "0");
    return {
      hasDay: false,
      minuteOfDay,
      formatted: `${pad(hh)}:${pad(mm)}`,
    };
  }

  throw new Error(
    `Invalid release window endpoint '${raw}'. Expected 'Day HH:MM' (e.g. 'Fri 16:00') or 'HH:MM'.`
  );
}

function getZonedClock(now: Date, timeZone: string): {
  dayIdx: number;
  dayName: string;
  hour: number;
  minute: number;
  dayMinute: number;
  weekMinute: number;
  formatted: string;
} {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);

  const weekdayPart = (parts.find((p) => p.type === "weekday")?.value || "Mon").toLowerCase();
  const hourRaw = parseInt(parts.find((p) => p.type === "hour")?.value || "0", 10);
  const hour = hourRaw === 24 ? 0 : hourRaw;
  const minute = parseInt(parts.find((p) => p.type === "minute")?.value || "0", 10);
  const dayIdx = WEEKDAY_MAP[weekdayPart] ?? 1;
  const dayMinute = hour * 60 + minute;
  const weekMinute = dayIdx * 1440 + dayMinute;
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    dayIdx,
    dayName: WEEKDAY_NAMES[dayIdx],
    hour,
    minute,
    dayMinute,
    weekMinute,
    formatted: `${WEEKDAY_NAMES[dayIdx]} ${pad(hour)}:${pad(minute)} ${timeZone}`,
  };
}

/**
 * Evaluate whether automated or human ramp-ups are currently permitted by configured release windows.
 * Note: safety brakes are ALWAYS permitted regardless of release windows.
 */
export function evaluateReleaseWindow(
  cfg: ReleaseWindowsConfig | undefined,
  now: Date = new Date()
): ReleaseWindowEvaluation {
  if (!cfg || !cfg.blocked || cfg.blocked.length === 0) {
    return {
      allowed: true,
      timezone: cfg?.timezone || "UTC",
      currentLocalTime: now.toISOString(),
    };
  }

  const tz = validateTimezone(cfg.timezone || "UTC");
  const clock = getZonedClock(now, tz);

  for (const rule of cfg.blocked) {
    const start = parseWindowEndpoint(rule.start);
    const end = parseWindowEndpoint(rule.end);

    let inBlocked = false;
    if (start.hasDay && end.hasDay) {
      const s = start.weekMinute!;
      const e = end.weekMinute!;
      inBlocked =
        s <= e
          ? clock.weekMinute >= s && clock.weekMinute < e
          : clock.weekMinute >= s || clock.weekMinute < e;
    } else if (!start.hasDay && !end.hasDay) {
      const s = start.minuteOfDay;
      const e = end.minuteOfDay;
      inBlocked =
        s <= e
          ? clock.dayMinute >= s && clock.dayMinute < e
          : clock.dayMinute >= s || clock.dayMinute < e;
    } else {
      throw new Error(
        `Release window '${rule.start} – ${rule.end}' must either both specify weekdays or both be time-of-day.`
      );
    }

    if (inBlocked) {
      const reason =
        rule.reason || `No ramp-ups during ${start.formatted}–${end.formatted} (${tz})`;
      return {
        allowed: false,
        timezone: tz,
        currentLocalTime: clock.formatted,
        reason,
        nextOpenSummary: end.formatted,
        matchedRuleKey: `${start.formatted}->${end.formatted}`,
      };
    }
  }

  return {
    allowed: true,
    timezone: tz,
    currentLocalTime: clock.formatted,
  };
}

/**
 * Rule-based PR diff risk assessment (100% deterministic, zero LLM).
 */
export function evaluatePrRisk(
  input: {
    prNumber?: number;
    prUrl?: string;
    prTitle?: string;
    files: PrDiffFile[];
  },
  policyInput?: Partial<RiskPolicyConfig>
): PrRiskAssessment {
  const policy = { ...getDefaultRiskPolicy(), ...(policyInput || {}) };
  const files = input.files || [];
  const filesChanged = files.length;
  const linesChanged = files.reduce(
    (sum, f) => sum + Math.max(0, f.additions || 0) + Math.max(0, f.deletions || 0),
    0
  );

  const sensitivePatterns = policy.sensitivePaths.filter(Boolean).map((p) => p.toLowerCase());
  const sensitiveFiles = files
    .map((f) => f.filename)
    .filter((name) => {
      const lower = name.toLowerCase();
      return sensitivePatterns.some((pat) => lower.includes(pat));
    });

  const testsTouched = files.some((f) =>
    /(\.test\.|\.spec\.|__tests__|\/tests\/|test_[^/]+\.py$)/i.test(f.filename)
  );

  let score = 0;
  const reasons: string[] = [];

  if (sensitiveFiles.length > 0) {
    score += 3;
    if (sensitiveFiles.length >= 2) score += 1;
    const preview = sensitiveFiles.slice(0, 3).join(", ");
    const suffix = sensitiveFiles.length > 3 ? ` (+${sensitiveFiles.length - 3} more)` : "";
    reasons.push(`Touched sensitive path(s): ${preview}${suffix}`);
  }

  if (linesChanged >= 250) {
    score += 2;
    reasons.push(`Large change (${linesChanged} lines changed)`);
  } else if (linesChanged >= 100) {
    score += 1;
    reasons.push(`Moderate change (${linesChanged} lines changed)`);
  }

  if (filesChanged >= 8) {
    score += 2;
    reasons.push(`Spans ${filesChanged} files`);
  } else if (filesChanged >= 4) {
    score += 1;
    reasons.push(`Touched ${filesChanged} files`);
  }

  if (!testsTouched && linesChanged >= 20) {
    score += 2;
    reasons.push("No test files modified");
  } else if (testsTouched) {
    reasons.push("Includes test updates");
  }

  if (reasons.length === 0) {
    reasons.push(`Small localized change (${filesChanged} file(s), ${linesChanged} lines)`);
  }

  const level: PrRiskAssessment["level"] =
    score >= 5 ? "High" : score >= 2 ? "Medium" : "Low";

  return {
    level,
    score,
    reasons,
    appliedActions: [],
    prNumber: input.prNumber,
    prUrl: input.prUrl,
    prTitle: input.prTitle,
    filesChanged,
    linesChanged,
    prFiles: files.map((f) => f.filename),
    sensitiveFiles,
    testsTouched,
  };
}

/**
 * Enforce High-risk release safeguards on NightwatchConfig:
 * guarded mode, internal users stage first, and longer hold times.
 */
export function applyHighRiskPolicyToConfig(
  cfg: NightwatchConfig,
  risk: PrRiskAssessment,
  policyInput?: Partial<RiskPolicyConfig>
): { config: NightwatchConfig; risk: PrRiskAssessment } {
  if (risk.level !== "High") {
    return { config: cfg, risk };
  }

  const policy = { ...getDefaultRiskPolicy(), ...(policyInput || cfg.riskPolicy || {}) };
  const nextCfg: NightwatchConfig = { ...cfg };
  const appliedActions: string[] = [];

  if (policy.highRiskForceGuarded && nextCfg.mode !== "guarded") {
    nextCfg.mode = "guarded";
    appliedActions.push("Switched to guarded mode (human approves every step)");
  }

  const newHold =
    policy.highRiskHoldMinutes !== undefined && policy.highRiskHoldMinutes > 0
      ? policy.highRiskHoldMinutes
      : Number((nextCfg.holdMinutes * Math.max(1.1, policy.highRiskHoldMultiplier || 2)).toFixed(2));
  if (newHold > nextCfg.holdMinutes) {
    nextCfg.holdMinutes = newHold;
    appliedActions.push(`Increased hold time to ${newHold} min per stage`);
  }

  const updatedStages: RolloutStageConfig[] = nextCfg.stages
    ? nextCfg.stages.map((s) => ({
        ...s,
        holdMinutes: Math.max(s.holdMinutes, newHold),
        ...(policy.highRiskForceGuarded ? { approval: "human" as const } : {}),
      }))
    : nextCfg.steps.map((pct) => ({
        name: `rollout_${pct}%`,
        kind: "percentage" as const,
        percentage: pct,
        holdMinutes: newHold,
        approval: policy.highRiskForceGuarded ? ("human" as const) : (nextCfg.mode === "autopilot" ? "auto" : "human"),
      }));

  if (policy.highRiskInternalStageFirst) {
    const alreadyHasInternalFirst =
      updatedStages.length > 0 &&
      updatedStages[0].kind === "segment" &&
      (updatedStages[0].name === "internal" || updatedStages[0].trait === "is_internal");
    if (!alreadyHasInternalFirst) {
      updatedStages.unshift({
        name: "internal",
        kind: "segment",
        trait: "is_internal",
        operator: "EQUAL",
        value: "true",
        holdMinutes: newHold,
        approval: "human",
      });
      appliedActions.push("Added internal users stage first (is_internal=true)");
    }
  }

  if (appliedActions.some((a) => a.includes("internal")) || nextCfg.stages) {
    nextCfg.stages = updatedStages;
  }

  return {
    config: nextCfg,
    risk: {
      ...risk,
      appliedActions,
    },
  };
}

export function formatRiskSummaryLine(risk: PrRiskAssessment): string {
  const base = `**${risk.level}** (score ${risk.score}: ${risk.reasons.join("; ")})`;
  const withActions =
    risk.appliedActions.length > 0 ? `${base} → ${risk.appliedActions.join(", ")}` : base;
  return risk.aiHint ? `${withActions} · AI hint: ${risk.aiHint}` : withActions;
}

export async function assessAndApplyPrRisk(
  cfg: NightwatchConfig,
  prNumber: number | null | undefined,
  githubClient?: {
    getPullRequestDiffFiles?: (pr: number) => Promise<{
      number: number;
      url: string;
      title: string;
      files: PrDiffFile[];
    }>;
  } | null,
  options: { memoryPath?: string } = {}
): Promise<{ config: NightwatchConfig; risk?: PrRiskAssessment }> {
  if (!prNumber || !githubClient || typeof githubClient.getPullRequestDiffFiles !== "function") {
    return assessMemoryRiskForPlan(cfg, options);
  }
  const diff = await githubClient.getPullRequestDiffFiles(prNumber);
  const rawRisk = evaluatePrRisk(diff, cfg.riskPolicy);
  const applied = applyHighRiskPolicyToConfig(cfg, rawRisk, cfg.riskPolicy);
  const mem = applyReleaseMemoryToPlan(applied.config, {
    prFiles: diff.files.map((f) => f.filename),
    featureName: cfg.flag,
    memoryPath: options.memoryPath,
  });
  const combinedRisk: PrRiskAssessment = {
    ...applied.risk,
    reasons: [...applied.risk.reasons, ...mem.reasons],
    appliedActions: Array.from(new Set([...applied.risk.appliedActions, ...mem.appliedActions])),
    ...(mem.reasons.length > 0 ? { memoryReasons: mem.reasons } : {}),
    ...(mem.triggered && applied.risk.level === "Low" ? { level: "High" as const, score: Math.max(applied.risk.score, 5) } : {}),
  };

  const releaseId = `risk:${cfg.flag}:${prNumber}`;
  const hintsRes = await draftPrRiskHints(
    {
      featureName: cfg.flag,
      prTitle: diff.title,
      files: diff.files,
      releaseId,
    },
    undefined
  ).catch(() => null);
  const aiHint = hintsRes?.hints?.length
    ? undefined
    : await draftRiskHintText(combinedRisk).catch(() => null);
  return {
    config: mem.config,
    risk: {
      ...combinedRisk,
      ...(aiHint ? { aiHint } : {}),
      ...(hintsRes?.hints?.length ? { aiRiskHints: hintsRes.hints, aiLabel: hintsRes.label || AI_DRAFT_LABEL } : {}),
    },
  };
}

export function assessMemoryRiskForPlan(
  cfg: NightwatchConfig,
  options: { prFiles?: string[]; memoryPath?: string } = {}
): { config: NightwatchConfig; risk?: PrRiskAssessment } {
  const mem = applyReleaseMemoryToPlan(cfg, {
    prFiles: options.prFiles,
    featureName: cfg.flag,
    memoryPath: options.memoryPath,
  });
  if (!mem.triggered) {
    return { config: cfg };
  }
  return {
    config: mem.config,
    risk: {
      level: "High",
      score: 5,
      reasons: mem.reasons,
      appliedActions: mem.appliedActions,
      filesChanged: options.prFiles?.length ?? 0,
      linesChanged: 0,
      ...(options.prFiles ? { prFiles: options.prFiles } : {}),
      sensitiveFiles: [],
      testsTouched: false,
      memoryReasons: mem.reasons,
    },
  };
}
