import * as fs from "node:fs";
import * as path from "node:path";
import type { RolloutState } from "./state.js";

export type FlagsmithHealthStatus = "healthy" | "paused" | "killed" | "shipped";
export type RolloutOutcome = "shipped" | "killed" | "blocked" | "abandoned";

/**
 * Format active rollout description displayed on the Flagsmith feature flag row.
 */
export function formatFlagsmithGuardedDescription(params: {
  currentStep: number;
  totalSteps?: number;
  health: FlagsmithHealthStatus;
  issueUrl?: string;
}): string {
  const total = params.totalSteps ?? 3;
  const issuePart = params.issueUrl || "local";
  return `🪂 Protected by Parachute · step ${params.currentStep}/${total} · ${params.health} · ${issuePart}`;
}

export function resolveHealthLabelForState(
  state: Pick<RolloutState, "status" | "pauseReason">,
  explicitOutcome?: RolloutOutcome
): FlagsmithHealthStatus {
  if (explicitOutcome === "shipped") return "shipped";
  if (explicitOutcome === "killed" || state.status === "killed") return "killed";
  if (state.status === "paused") return "paused";
  if (state.status === "completed") return "shipped";
  return "healthy";
}

function fmtPct(num: number, den: number): string {
  if (den <= 0) return "0.0%";
  return `${((num / den) * 100).toFixed(1)}%`;
}

function fmtDurationSec(ms?: number): string {
  if (ms === undefined || ms === null) return "—";
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

function formatFlagsmithResultsSection(officialResults: any): string[] {
  if (!officialResults) {
    return [
      "- Official Flagsmith warehouse results were not populated within this run window (Postgres read-only SQL metrics above reflect full live telemetry).",
    ];
  }

  const lines: string[] = [];
  if (officialResults.computed_at) {
    lines.push(`- Computed at: \`${officialResults.computed_at}\``);
  }

  const evals: any[] = Array.isArray(officialResults.evaluations) ? officialResults.evaluations : [];
  if (evals.length === 0) {
    lines.push(
      "- No completed 5-minute Flagsmith metric evaluations recorded yet (see live Postgres counts above)."
    );
    return lines;
  }

  for (const ev of evals) {
    const metricName = ev?.metric?.name || ev?.metric_name || "metric";
    const ctrl = ev?.control;
    const vars: any[] = Array.isArray(ev?.variants) ? ev.variants : [];
    const varParts = vars.map((v) => {
      const name = v?.variant_key || v?.name || "variant";
      const val = v?.metric_value ?? v?.value ?? "n/a";
      const chance =
        typeof v?.chance_to_win === "number" ? `, ${(v.chance_to_win * 100).toFixed(1)}% win prob` : "";
      const pVal = typeof v?.p_value === "number" ? `, p=${v.p_value.toFixed(4)}` : "";
      return `${name}: ${val} (n=${v?.exposures ?? 0}${chance}${pVal})`;
    });
    const ctrlPart = ctrl ? `current version: ${ctrl.metric_value ?? ctrl.value ?? "n/a"} (n=${ctrl.exposures ?? 0})` : "";
    lines.push(`- **${metricName}**: ${[ctrlPart, ...varParts].filter(Boolean).join(" | ")}`);
  }
  return lines;
}

/**
 * Render a deterministic Markdown Release Report when a rollout ends (shipped/killed/abandoned).
 */
export function renderReleaseReport(params: {
  state: RolloutState;
  outcome: RolloutOutcome;
  officialResults?: any;
  generatedAt?: Date;
}): string {
  const { state, outcome, officialResults } = params;
  const generatedIso = (params.generatedAt ?? new Date()).toISOString();
  const totalSteps = (state.steps && state.steps.length) || 3;

  const ctrlExposed = state.controlExposed ?? 0;
  const ctrlErr = state.controlErrors ?? 0;
  const ctrlChk = state.controlCheckouts ?? 0;
  const trtExposed = state.treatmentExposed ?? 0;
  const trtErr = state.treatmentErrors ?? 0;
  const trtChk = state.treatmentCheckouts ?? 0;
  const views = state.checkoutViews ?? ctrlExposed + trtExposed;
  const usersProtected = state.usersProtected ?? ctrlExposed;
  const usersHarmed = state.status === "blocked" ? 0 : (state.usersHarmed ?? trtErr);
  const protectedPct =
    state.protectedPercentage !== undefined
      ? state.protectedPercentage.toFixed(1)
      : views > 0
      ? ((usersProtected / views) * 100).toFixed(1)
      : "100.0";
  const errPrevented = state.estimatedErrorsPrevented ?? 0;

  const outcomeLabel = outcome === "killed" ? "STOPPED" : outcome === "blocked" ? "BLOCKED" : outcome.toUpperCase();
  const outcomeLower = outcome === "killed" ? "stopped" : outcome;

  let summaryLine = "";
  if (outcome === "shipped") {
    summaryLine = `**Summary:** Shipped \`${state.featureName}\` cleanly to 100% of users at Step ${state.currentStep}/${totalSteps} (New version errors ${fmtPct(trtErr, trtExposed)} vs Current version ${fmtPct(ctrlErr, ctrlExposed)}; ${ctrlExposed + trtExposed} exposed users).`;
  } else if (outcome === "blocked") {
    summaryLine = `**Summary:** Blocked \`${state.featureName}\` during preflight before Step 1 — **0 real users affected**.${state.preflight?.summaryLine ? ` (${state.preflight.summaryLine})` : ""}`;
  } else if (outcome === "killed") {
    summaryLine = `**Summary:** Stopped \`${state.featureName}\` at Step ${state.currentStep}/${totalSteps} — protected **${usersProtected.toLocaleString("en-US")}** users (${protectedPct}% never saw the bug, ~**${errPrevented}** errors prevented).`;
  } else {
    summaryLine = `**Summary:** Abandoned \`${state.featureName}\` at Step ${state.currentStep}/${totalSteps} and reverted 100% of users to current version.`;
  }

  const timelineEntries = state.timeline || [];
  const timelineLines =
    timelineEntries.length > 0
      ? timelineEntries.map(
          (t) =>
            `- \`${t.timestamp}\` · **${t.action}** by \`@${t.actor}\` (${t.source})${t.details ? ` — ${t.details}` : ""}`
        )
      : ["- No timeline events recorded."];

  const sections: string[] = [
    `## 📋 Parachute Release Report — \`${state.featureName}\` (${outcomeLabel})`,
    "",
    summaryLine,
    "",
    `- **Feature / Experiment:** \`${state.featureName}\` (#${state.experimentId}) · mode: \`${state.rolloutMode ?? "guarded"}\` · outcome: **${outcomeLower}**`,
    `- **GitHub Issue:** ${state.issueUrl || "N/A"}`,
    `- **Started:** \`${state.startedAt}\` · **Ended:** \`${generatedIso}\``,
    "",
    "### Timeline",
    ...timelineLines,
    "",
    "### Measured Numbers",
    "| Metric | Current version | New version |",
    "|---|---|---|",
    `| Exposed users | ${ctrlExposed} | ${trtExposed} |`,
    `| Guardrail errors | ${ctrlErr} (${fmtPct(ctrlErr, ctrlExposed)}) | ${trtErr} (${fmtPct(trtErr, trtExposed)}) |`,
    `| Success checkouts | ${ctrlChk} (${fmtPct(ctrlChk, ctrlExposed)}) | ${trtChk} (${fmtPct(trtChk, trtExposed)}) |`,
    "",
    `- **Users harmed:** ${usersHarmed.toLocaleString("en-US")} (distinct real users affected) · **Users protected:** ${usersProtected.toLocaleString("en-US")} (${protectedPct}%) · **Est. errors prevented:** ~${errPrevented}`,
    `- **Time to detect:** ${fmtDurationSec(state.timeToDetectMs)} · **Time to stop:** ${fmtDurationSec(state.timeToKillMs)} · **Live cutoff (users):** ${fmtDurationSec(state.killPropagationMs)}`,
  ];

  if ((outcome === "killed" || outcome === "blocked") && (state.evidence?.markdown || state.preflight?.evidenceMarkdown)) {
    sections.push("", state.evidence?.markdown || state.preflight!.evidenceMarkdown!);
  }

  if (state.aiIncidentSummary?.text) {
    sections.push(
      "",
      `### Incident Summary (${state.aiIncidentSummary.label})`,
      state.aiIncidentSummary.text
    );
  }

  if (state.aiFixPr) {
    sections.push(
      "",
      `### Fix Proposal (${state.aiFixPr.label})`,
      state.aiFixPr.status === "draft_pr_opened" && state.aiFixPr.prUrl
        ? `- **Draft PR:** [#${state.aiFixPr.prNumber}](${state.aiFixPr.prUrl}) (\`${state.aiFixPr.branch}\`) · Verification: ✅ \`${state.aiFixPr.checkCommand || "typecheck"}\``
        : `- **Status:** ${state.aiFixPr.status} (\`${state.aiFixPr.filePath}\`) — ${state.aiFixPr.checkOutput || state.aiFixPr.explanation}`
    );
  }

  if (state.preflight) {
    sections.push(
      "",
      "### Preflight Check",
      `- **Status:** ${state.preflight.status.toUpperCase()} (${state.preflight.cohortsTested} groups tested, ${state.preflight.syntheticIdentitiesCreated} synthetic runs deleted, source: \`${state.preflight.source}\`)`,
      ...state.preflight.verdicts.map(
        (v) =>
          `- ${v.passed ? "✅" : "❌"} **${v.label}** (\`${v.trait}=${v.value}\`): ${
            v.passed ? `${v.stepsRun} steps OK` : `${v.errorMessage || "failed"}${v.topCodeLocation ? ` @ ${v.topCodeLocation}` : ""}`
          }`
      )
    );
  }

  if (
    (state.stages && state.stages.length > 0) ||
    (state.pinnedIdentities && state.pinnedIdentities.length > 0) ||
    (state.excludedIdentities && state.excludedIdentities.length > 0) ||
    (state.excludedSegments && state.excludedSegments.length > 0)
  ) {
    sections.push("", "### Audience & Targeting");
    if (state.stages && state.stages.length > 0) {
      const stageList = state.stages
        .map((st, idx) => {
          const desc = st.kind === "segment"
            ? `${st.name} (${st.segment || `${st.trait}=${st.value}`})`
            : `${st.percentage}%`;
          const marker = state.currentStageIndex === idx ? " [current]" : "";
          return `${idx + 1}. ${desc}${marker}`;
        })
        .join(" → ");
      sections.push(`- **Stages:** ${stageList}`);
    }
    if (state.pinnedIdentities && state.pinnedIdentities.length > 0) {
      sections.push(`- **Pinned (always new version):** \`${state.pinnedIdentities.join("`, `")}\``);
    }
    const exclParts: string[] = [];
    if (state.excludedIdentities?.length) {
      exclParts.push(...state.excludedIdentities.map((id) => `\`${id}\``));
    }
    if (state.excludedSegments?.length) {
      exclParts.push(
        ...state.excludedSegments.map((s) =>
          s.segment ? `segment:${s.segment}` : `${s.trait}=${s.value}`
        )
      );
    }
    if (exclParts.length > 0) {
      sections.push(`- **Excluded (always current version):** ${exclParts.join(", ")}`);
    }
  }

  if (state.partialRollbacks && state.partialRollbacks.length > 0) {
    sections.push("", "### Partial Rollbacks");
    for (const pr of state.partialRollbacks) {
      sections.push(
        `- \`${pr.triggeredAt}\` · Stopped **${pr.humanLabel}** only (\`${pr.trait}=${pr.value}\`) via ${pr.auto ? "autopilot" : `@${pr.actor}`} — ${pr.reason}`
      );
    }
  }

  if (state.riskAssessment) {
    sections.push(
      "",
      "### PR Risk Check",
      `- **Level:** **${state.riskAssessment.level}** (score ${state.riskAssessment.score})`,
      `- **Reasons:** ${state.riskAssessment.reasons.join("; ")}`
    );
    if (state.riskAssessment.appliedActions.length > 0) {
      sections.push(`- **Policy applied:** ${state.riskAssessment.appliedActions.join("; ")}`);
    }
  }

  if (state.cleanupPr) {
    sections.push(
      "",
      "### Cleanup Draft PR",
      `- **PR:** [#${state.cleanupPr.number}](${state.cleanupPr.url}) (\`${state.cleanupPr.branch}\`)`,
      `- **Flagsmith archive:** ${state.cleanupPr.archived ? "archived via CLI after merge" : "pending merge"}`
    );
  }

  sections.push(
    "",
    "### Final Flagsmith Results",
    ...formatFlagsmithResultsSection(officialResults),
    "",
    "<sub>🪂 Parachute · Every Flagsmith flag gets a parachute</sub>"
  );

  return sections.join("\n");
}

export function resolveReportsDir(cwd = process.cwd()): string {
  const configured = process.env.REPORTS_DIR?.trim();
  if (configured) {
    return path.resolve(configured);
  }
  let dir = path.resolve(cwd);
  while (
    !fs.existsSync(path.join(dir, "pnpm-workspace.yaml")) &&
    path.dirname(dir) !== dir
  ) {
    dir = path.dirname(dir);
  }
  const base = fs.existsSync(path.join(dir, "pnpm-workspace.yaml")) ? dir : path.resolve(cwd);
  return path.join(base, "reports");
}

/**
 * Persist the release report markdown to reports/<flag>-<YYYY-MM-DD>.md.
 */
export function saveReleaseReportFile(
  featureName: string,
  markdown: string,
  options: { reportsDir?: string; date?: Date; issueNumber?: number } = {}
): string {
  const dir = options.reportsDir ?? resolveReportsDir();
  fs.mkdirSync(dir, { recursive: true });
  const safeFlag = featureName.replace(/[^a-zA-Z0-9._-]/g, "_");
  const tsStr = (options.date ?? new Date())
    .toISOString()
    .slice(0, 16)
    .replace("T", "-")
    .replace(":", "");
  const issuePart = options.issueNumber !== undefined ? `-issue${options.issueNumber}` : "-issue0";
  const filePath = path.join(dir, `${safeFlag}-${tsStr}${issuePart}.md`);
  fs.writeFileSync(filePath, markdown + "\n", "utf8");
  return filePath;
}

/**
 * Update Flagsmith feature description ONLY when the computed Nightwatch status string changes.
 */
export async function syncFlagsmithDescription(
  state: RolloutState,
  health: FlagsmithHealthStatus,
  setter: (projectId: number, featureId: number, description: string) => Promise<void>
): Promise<boolean> {
  if (!state.featureId) return false;
  const projectId = parseInt(process.env.FLAGSMITH_PROJECT_ID || "1", 10);
  const totalSteps = (state.steps && state.steps.length) || 3;
  const nextDesc = formatFlagsmithGuardedDescription({
    currentStep: state.currentStep,
    totalSteps,
    health,
    issueUrl: state.issueUrl,
  });
  if (state.lastFlagDescription === nextDesc) {
    return false;
  }
  await setter(projectId, state.featureId, nextDesc);
  state.lastFlagDescription = nextDesc;
  return true;
}

/**
 * Restore the original Flagsmith feature description saved at rollout start (only if changed).
 */
export async function restoreFlagsmithDescription(
  state: RolloutState,
  setter: (projectId: number, featureId: number, description: string) => Promise<void>
): Promise<boolean> {
  if (!state.featureId || state.originalFlagDescription === undefined) return false;
  const projectId = parseInt(process.env.FLAGSMITH_PROJECT_ID || "1", 10);
  const orig = state.originalFlagDescription;
  if (state.lastFlagDescription === orig) {
    return false;
  }
  await setter(projectId, state.featureId, orig);
  state.lastFlagDescription = orig;
  return true;
}
