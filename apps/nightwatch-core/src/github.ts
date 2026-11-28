import { Octokit } from "@octokit/rest";
import { ROLLOUT_STEPS } from "@nightwatch/shared";
import { BrakeDecision, GateChecklist } from "./rules.js";
import { BrakeEventData } from "./events.js";
import { RolloutState } from "./state.js";

export type GithubCommandName =
  | "approve"
  | "approve_plan"
  | "approve_preflight_draft"
  | "partial_kill"
  | "kill"
  | "pause"
  | "resume"
  | "ship"
  | "abandon"
  | "abort";

export interface ParsedGithubAction {
  source: "comment" | "reaction";
  actionId: number;
  username: string;
  userType: string;
  command: GithubCommandName | "unknown";
  rawText: string;
  createdAt: string;
}

export interface PermissionCheckResult {
  allowed: boolean;
  ignoreSilently: boolean;
  permission?: string;
  reason: string;
}

export interface GithubRepoRef {
  owner: string;
  repo: string;
}

export interface GithubStatusContext {
  state: RolloutState;
  data: BrakeEventData;
  brakeDecision: BrakeDecision;
  usersProtected: number;
  estimatedErrorsPrevented: number;
  acceleratorSummary: string;
  errorHistoryControl: number[];
  errorHistoryTreatment: number[];
}

const SPARK_CHARS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];
const ALLOWED_PERMISSIONS = new Set(["admin", "maintain", "write"]);

/**
 * Parse "owner/repo" into structured fields.
 */
export function parseGithubRepo(repoSlug: string): GithubRepoRef {
  const parts = repoSlug.trim().split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`Invalid GITHUB_REPO '${repoSlug}'. Expected 'owner/repo'.`);
  }
  return { owner: parts[0], repo: parts[1] };
}

/**
 * Render numeric series as an 8-level Unicode sparkline (▁▂▃▄▅▆▇█).
 */
export function toSparkline(values: number[], width = 8): string {
  const slice = values.slice(-width);
  while (slice.length < width) {
    slice.unshift(0);
  }
  const max = Math.max(...slice);
  if (max <= 0) {
    return SPARK_CHARS[0].repeat(width);
  }
  return slice
    .map((v) => {
      const clamped = Math.max(0, v);
      const idx = Math.min(
        SPARK_CHARS.length - 1,
        Math.floor((clamped / max) * (SPARK_CHARS.length - 1))
      );
      return SPARK_CHARS[idx];
    })
    .join("");
}

/**
 * Extract slash command from the first non-empty line of a GitHub issue comment.
 * Returns null if the comment is ordinary conversation (does not start with '/').
 */
export function parseSlashCommand(body: string): GithubCommandName | "unknown" | null {
  const firstLine =
    body
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) || "";

  if (!firstLine.startsWith("/")) {
    return null;
  }

  const token = firstLine.slice(1).split(/\s+/)[0].toLowerCase();
  if (token === "approve-plan" || token === "approve_plan") {
    return "approve_plan";
  }
  if (token === "partial-kill" || token === "partial_kill") {
    return "partial_kill";
  }
  if (
    token === "approve" ||
    token === "kill" ||
    token === "pause" ||
    token === "resume" ||
    token === "ship" ||
    token === "abandon" ||
    token === "abort"
  ) {
    return token;
  }
  return "unknown";
}

function formatPct(num: number, denom: number): string {
  if (denom <= 0) return "0.0%";
  return `${((num / denom) * 100).toFixed(1)}%`;
}

function formatCount(n: number): string {
  return n.toLocaleString("en-US");
}

function formatGateChecklist(gates?: GateChecklist): string {
  if (!gates) return "";
  const icon = (ok: boolean) => (ok ? "✅" : "⬜");
  return ` · Safety checks: ${icon(gates.minExposed)} ≥50/version · ${icon(gates.minErrors)} ≥5 err · ${icon(gates.minRatio)} ≥1.5× · ${icon(gates.minConfidence)} ≥95% sure · ${gates.consecutiveChecks}/2`;
}

function describeStatusLabel(state: RolloutState, brakeDecision: BrakeDecision): string {
  if (state.status === "waiting") {
    return state.rolloutMode === "autopilot"
      ? "WAITING PLAN APPROVAL (Autopilot)"
      : "WAITING APPROVAL (Step 1)";
  }
  if (state.status === "killed") return "STOPPED (new version 0%)";
  if (state.status === "completed") return "SHIPPED";
  if (state.status === "paused") return `PAUSED (${state.pauseReason || "manual"})`;
  if (brakeDecision.type === "KILL_PROPOSED") return "HOLDING (STOP PROPOSED)";
  return state.rolloutMode === "autopilot" ? "AUTOPILOT (healthy)" : "HOLDING (healthy)";
}

/**
 * Format the single status comment edited in place (PLAN.md 6.7 exact layout).
 */
export function formatStatusComment(ctx: GithubStatusContext): string {
  const { state, data, brakeDecision, usersProtected, estimatedErrorsPrevented } = ctx;
  const stepCfg = ROLLOUT_STEPS[state.currentStep] || ROLLOUT_STEPS[0];
  const pctUsersSeeingNew = stepCfg.expectedTreatmentShare;
  const statusLabel = describeStatusLabel(state, brakeDecision);

  const oldSpark = toSparkline(ctx.errorHistoryControl);
  const newSpark = toSparkline(ctx.errorHistoryTreatment);

  const chanceWorse = brakeDecision.details?.chanceControlBeatsTreatmentOnError;
  const chancePct = chanceWorse !== undefined ? `${Math.round(chanceWorse * 100)}%` : "0%";
  const brakeHealth =
    brakeDecision.type === "NONE"
      ? `OK (chance new is worse on errors: ${chancePct})`
      : `${brakeDecision.type}: ${brakeDecision.message}`;
  const gateSummary = formatGateChecklist(brakeDecision.details?.gateChecklist);

  const usersHarmed =
    state.status === "blocked" ? 0 : Math.max(0, state.usersHarmed ?? data.treatment.errors ?? 0);
  const usersProtectedLine =
    state.status === "killed" || brakeDecision.type === "KILL_PROPOSED"
      ? `${formatCount(usersProtected)} (${formatPct(usersProtected, data.checkoutViews)} never saw the bug · ~${formatCount(estimatedErrorsPrevented)} errors prevented)`
      : "—";

  const modeBadge =
    state.rolloutMode === "autopilot"
      ? ` · mode: **AUTOPILOT** (ship: \`${state.shipMode ?? "ask"}\`${state.planApproved ? ", plan approved" : ", awaiting plan"})`
      : "";

  return [
    `## 🌙 Nightwatch — \`${state.featureName}\``,
    `**Step ${state.currentStep}/3** · ${pctUsersSeeingNew}% of users see the new version · status: ${statusLabel}${modeBadge}`,
    "",
    "| | Current version | New version |",
    "|---|---|---|",
    `| users | ${formatCount(data.control.exposed)} | ${formatCount(data.treatment.exposed)} |`,
    `| hit an error | ${formatPct(data.control.errors, data.control.exposed)} | ${formatPct(data.treatment.errors, data.treatment.exposed)} |`,
    `| completed checkout | ${formatPct(data.control.checkouts, data.control.exposed)} | ${formatPct(data.treatment.checkouts, data.treatment.exposed)} |`,
    `errors  current ${oldSpark}  new ${newSpark}`,
    "",
    `Brake: ${brakeHealth}${gateSummary} · Next check in 30 s`,
    `Accelerator: ${ctx.acceleratorSummary}`,
    `Users harmed: **${formatCount(usersHarmed)}** · Users protected so far: ${usersProtectedLine}`,
    "",
    "<sub>🌙 Nightwatch · Self-driving releases for Flagsmith</sub>",
  ].join("\n");
}

/**
 * Format decision comments posted only when human action is required (PLAN.md 6.3 & 6.7).
 */
export function formatDecisionComment(
  kind:
    | "approve_step"
    | "approve_plan"
    | "kill_proposed"
    | "partial_kill_proposed"
    | "ship"
    | "resume",
  opts: {
    stepNumber?: number;
    treatmentShare?: number;
    stageLabel?: string;
    stagePlanSummary?: string;
    targetingSummary?: string;
    controlErrorPct?: string;
    treatmentErrorPct?: string;
    confidencePct?: number;
    pauseReason?: string;
    cohortNote?: string;
    segmentLabel?: string;
    segmentTrait?: string;
    segmentValue?: string;
    holdMinutes?: number;
    shipMode?: "auto" | "ask";
    minExposed?: number;
    minErrors?: number;
    minRatio?: number;
    killConfidencePct?: number;
    riskSummary?: string;
    aiRiskHints?: Array<{ whatCouldBreak: string; forWhom: string; trait?: string; value?: string }>;
    releaseWindowNote?: string;
    draftSummary?: string;
  } = {}
): string {
  if (kind === "approve_plan") {
    const hold = opts.holdMinutes ?? 3;
    const shipMode = opts.shipMode ?? "ask";
    const minExp = opts.minExposed ?? 50;
    const minErr = opts.minErrors ?? 5;
    const minRatio = opts.minRatio ?? 1.5;
    const killConf = opts.killConfidencePct ?? 95;
    const stepsLine = opts.stagePlanSummary
      ? `- **Audience plan:** ${opts.stagePlanSummary}`
      : `- **Steps:** Step 1 (**5%** new version / 10% rollout) → Step 2 (**25%** / 50%) → Step 3 (**50%** / 100%)`;
    const targetLines = opts.targetingSummary ? [`- **Targeting:** ${opts.targetingSummary}`] : [];
    const policyLines: string[] = [];
    if (opts.riskSummary) policyLines.push(`- **PR risk check:** ${opts.riskSummary}`);
    if (opts.aiRiskHints && opts.aiRiskHints.length > 0) {
      policyLines.push("- **AI risk hints (_AI draft, may be wrong_ — tested first in preflight):**");
      for (const h of opts.aiRiskHints.slice(0, 3)) {
        const cohortTag = h.trait && h.value ? ` (\`${h.trait}=${h.value}\`)` : "";
        policyLines.push(`  - **${h.forWhom}**${cohortTag}: ${h.whatCouldBreak}`);
      }
    }
    if (opts.releaseWindowNote) policyLines.push(`- **Release window:** ${opts.releaseWindowNote}`);
    return [
      "### 🤖 Autopilot Rollout Plan — One Approval Starts Full Guarded Rollout",
      stepsLine,
      ...targetLines,
      ...policyLines,
      `- **Hold time:** \`${hold} min\` per step (auto-advances when Flagsmith/telemetry safety checks pass)`,
      `- **Safety rules:** \`>= ${minExp}\` exposed/version, \`>= ${minErr}\` new-version errors, \`>= ${minRatio}×\` current error rate, \`>= ${killConf}%\` sure on 2 consecutive checks → **auto-stop to 0%**`,
      `- **Final ship policy:** \`ship: ${shipMode}\` (${shipMode === "auto" ? "auto-ships 100% on Step 3 pass" : "asks human before 100% ship"})`,
      `- **Human override anytime:** reply \`/pause\`, \`/kill\`, \`/resume\`, or \`/abort\``,
      "",
      "👍 to approve the full autopilot plan · or reply `/approve-plan`",
    ].join("\n");
  }
  if (kind === "partial_kill_proposed") {
    const segLabel = opts.segmentLabel || `${opts.segmentTrait}=${opts.segmentValue}`;
    return [
      `### ⚠️ Problem isolated to ${segLabel} — choose how to stop`,
      `In **${segLabel}** (\`${opts.segmentTrait}=${opts.segmentValue}\`): New version error rate is **${opts.treatmentErrorPct || "0.0%"}** vs Current version **${opts.controlErrorPct || "0.0%"}** (${opts.confidencePct ?? 95}% sure, Bonferroni-adjusted).`,
      `- 👍 to **stop for ${segLabel} only** (keeps healthy cohorts rolling out)`,
      `- 👎 to **stop for everyone** (new version 0%)`,
    ].join("\n");
  }
  if (kind === "kill_proposed") {
    return [
      "### 🛑 Stop proposed — new version is causing errors",
      `New version: ${opts.treatmentErrorPct || "0.0%"} of users hit an error · Current version: ${opts.controlErrorPct || "0.0%"} · ${opts.confidencePct ?? 95}% sure the new version is worse (2 checks in a row)${opts.cohortNote ? ` · ${opts.cohortNote}` : ""}`,
      "👎 to stop now · or reply `/pause`",
    ].join("\n");
  }
  if (kind === "ship") {
    return [
      "### 🚀 Step 3 healthy — ready to ship to 100% of users",
      "All Flagsmith statistical and hold-time criteria are met.",
      "👍 to ship (`complete/` on new version) · or reply `/ship` or `/pause`",
    ].join("\n");
  }
  if (kind === "resume") {
    return [
      `### ⏸️ Rollout paused (${opts.pauseReason || "safety check"})`,
      "New version remains paused for human review.",
      "Reply `/resume` to continue at the current step · or `/kill` to stop new version",
    ].join("\n");
  }
  const formatHintsBlock = (
    hints?: Array<{ whatCouldBreak: string; forWhom: string; trait?: string; value?: string }>
  ) => {
    if (!hints || hints.length === 0) return "";
    const items = hints.slice(0, 3).map((h) => {
      const cohortTag = h.trait && h.value ? ` (\`${h.trait}=${h.value}\`)` : "";
      return `\n  - **${h.forWhom}**${cohortTag}: ${h.whatCouldBreak}`;
    });
    return `\n- **AI risk hints (_AI draft, may be wrong_ — tested first in preflight):**${items.join("")}`;
  };
  if (opts.stageLabel) {
    const riskExtra = opts.riskSummary ? `\n- **PR risk check:** ${opts.riskSummary}` : "";
    return `Ready for stage: **${opts.stageLabel}**. 👍 to approve.${riskExtra}${formatHintsBlock(opts.aiRiskHints)}`;
  }
  const stepNum = opts.stepNumber ?? 1;
  const share = opts.treatmentShare ?? 5;
  const riskExtra = opts.riskSummary ? `\n- **PR risk check:** ${opts.riskSummary}` : "";
  return `Ready to start at step ${stepNum} (${share}% of users see the new version). 👍 to approve.${riskExtra}${formatHintsBlock(opts.aiRiskHints)}`;
}

export class GithubRolloutClient {
  private readonly octokit: Octokit;
  readonly owner: string;
  readonly repo: string;
  private botLoginPromise: Promise<string> | null = null;

  constructor(options: { token: string; repoSlug: string; octokit?: Octokit }) {
    const parsed = parseGithubRepo(options.repoSlug);
    this.owner = parsed.owner;
    this.repo = parsed.repo;
    this.octokit = options.octokit ?? new Octokit({ auth: options.token });
  }

  async getBotLogin(): Promise<string> {
    if (!this.botLoginPromise) {
      this.botLoginPromise = this.octokit.rest.users
        .getAuthenticated()
        .then((res) => res.data.login)
        .catch(() => "");
    }
    return this.botLoginPromise;
  }

  /**
   * Enforce write-access safety rules (PLAN.md Section 2):
   * - Ignore bots and the token's own user silently
   * - Accept only admin / maintain / write collaborators
   */
  async checkPermission(username: string, userType?: string): Promise<PermissionCheckResult> {
    if (!username || userType === "Bot" || username.endsWith("[bot]")) {
      return {
        allowed: false,
        ignoreSilently: true,
        reason: "Ignored bot user.",
      };
    }

    const botLogin = await this.getBotLogin();
    if (botLogin && username.toLowerCase() === botLogin.toLowerCase()) {
      return {
        allowed: false,
        ignoreSilently: true,
        reason: "Ignored Nightwatch's own bot account.",
      };
    }

    try {
      const res = await this.octokit.rest.repos.getCollaboratorPermissionLevel({
        owner: this.owner,
        repo: this.repo,
        username,
      });
      const permission = res.data.permission;
      if (ALLOWED_PERMISSIONS.has(permission)) {
        return {
          allowed: true,
          ignoreSilently: false,
          permission,
          reason: `Accepted collaborator permission '${permission}'.`,
        };
      }
      return {
        allowed: false,
        ignoreSilently: false,
        permission,
        reason: `Refused @${username}: '${permission}' permission is insufficient (admin/maintain/write required).`,
      };
    } catch {
      return {
        allowed: false,
        ignoreSilently: false,
        reason: `Refused @${username}: not a repository collaborator with write access.`,
      };
    }
  }

  async ensureLabel(name: string, color: string, description: string): Promise<void> {
    if (typeof this.octokit.rest.issues.getLabel !== "function") return;
    try {
      await this.octokit.rest.issues.getLabel({
        owner: this.owner,
        repo: this.repo,
        name,
      });
    } catch {
      try {
        await this.octokit.rest.issues.createLabel({
          owner: this.owner,
          repo: this.repo,
          name,
          color,
          description,
        });
      } catch {
        // Ignore label race/permission errors; issue creation still works
      }
    }
  }

  async ensureNightwatchLabel(): Promise<void> {
    await this.ensureLabel("nightwatch", "6366f1", "Nightwatch guarded rollout control plane");
  }

  async createRolloutIssue(
    featureName: string,
    hypothesis: string
  ): Promise<{ issueNumber: number; issueUrl: string }> {
    await this.ensureNightwatchLabel();
    const issue = await this.octokit.rest.issues.create({
      owner: this.owner,
      repo: this.repo,
      title: `🌙 Nightwatch Rollout: ${featureName}`,
      labels: ["nightwatch"],
      body: [
        `Guarded rollout initialized for feature flag \`${featureName}\`.`,
        "",
        `**Hypothesis:** ${hypothesis}`,
        "",
        "**Rollout Plan:** Step 1 (5% new version) → Step 2 (25% new version) → Step 3 (50% new version) → Ship (100%).",
        "",
        "_Safety rule: Agents can pull the brake, never the accelerator. Only repository collaborators with `admin`, `maintain`, or `write` access can `/approve`, `/resume`, `/ship`, or `/abandon` via this issue._",
        "",
        "<sub>🌙 Nightwatch · Self-driving releases for Flagsmith</sub>",
      ].join("\n"),
    });
    return {
      issueNumber: issue.data.number,
      issueUrl: issue.data.html_url,
    };
  }

  async postComment(issueNumber: number, body: string): Promise<number> {
    const res = await this.octokit.rest.issues.createComment({
      owner: this.owner,
      repo: this.repo,
      issue_number: issueNumber,
      body,
    });
    return res.data.id;
  }

  async closeIssue(issueNumber: number): Promise<void> {
    await this.octokit.rest.issues.update({
      owner: this.owner,
      repo: this.repo,
      issue_number: issueNumber,
      state: "closed",
    });
  }

  async upsertStatusComment(
    issueNumber: number,
    statusCommentId: number | undefined,
    lastBody: string | undefined,
    newBody: string
  ): Promise<{ commentId: number; updated: boolean }> {
    if (statusCommentId && lastBody === newBody) {
      return { commentId: statusCommentId, updated: false };
    }
    if (statusCommentId) {
      await this.octokit.rest.issues.updateComment({
        owner: this.owner,
        repo: this.repo,
        comment_id: statusCommentId,
        body: newBody,
      });
      return { commentId: statusCommentId, updated: true };
    }
    const createdId = await this.postComment(issueNumber, newBody);
    return { commentId: createdId, updated: true };
  }

  /**
   * Poll unprocessed slash commands and reactions (reactions strictly on CURRENT decisionCommentId).
   */
  async pollPendingActions(options: {
    issueNumber: number;
    decisionCommentId?: number;
    preflightDraftCommentId?: number;
    pendingDecision?: RolloutState["pendingDecision"];
    since?: string;
    processedCommentIds: number[];
    processedReactionIds: number[];
  }): Promise<ParsedGithubAction[]> {
    const actions: ParsedGithubAction[] = [];
    const seenComments = new Set(options.processedCommentIds);
    const seenReactions = new Set(options.processedReactionIds);

    const commentsRes = await this.octokit.rest.issues.listComments({
      owner: this.owner,
      repo: this.repo,
      issue_number: options.issueNumber,
      since: options.since,
      per_page: 100,
    });

    for (const c of commentsRes.data) {
      if (seenComments.has(c.id)) continue;
      const cmd = parseSlashCommand(c.body || "");
      if (!cmd) continue;
      actions.push({
        source: "comment",
        actionId: c.id,
        username: c.user?.login || "",
        userType: c.user?.type || "User",
        command: cmd,
        rawText: c.body || "",
        createdAt: c.created_at,
      });
    }

    if (
      options.preflightDraftCommentId &&
      options.preflightDraftCommentId !== options.decisionCommentId
    ) {
      const draftReactions = await this.octokit.rest.reactions.listForIssueComment({
        owner: this.owner,
        repo: this.repo,
        comment_id: options.preflightDraftCommentId,
        per_page: 100,
      });
      for (const r of draftReactions.data) {
        if (seenReactions.has(r.id) || r.content !== "+1") continue;
        actions.push({
          source: "reaction",
          actionId: r.id,
          username: r.user?.login || "",
          userType: r.user?.type || "User",
          command: "approve_preflight_draft",
          rawText: r.content,
          createdAt: r.created_at,
        });
      }
    }

    if (options.decisionCommentId) {
      const reactionsRes = await this.octokit.rest.reactions.listForIssueComment({
        owner: this.owner,
        repo: this.repo,
        comment_id: options.decisionCommentId,
        per_page: 100,
      });

      for (const r of reactionsRes.data) {
        if (seenReactions.has(r.id)) continue;
        let mapped: GithubCommandName | null = null;
        if (r.content === "+1") {
          if (options.pendingDecision === "approve_preflight_draft") {
            mapped = "approve_preflight_draft";
          } else if (options.pendingDecision === "approve_plan") {
            mapped = "approve_plan";
          } else if (options.pendingDecision === "partial_kill_proposed") {
            mapped = "partial_kill";
          } else if (options.pendingDecision === "ship") {
            mapped = "ship";
          } else {
            mapped = "approve";
          }
        } else if (r.content === "-1") {
          mapped = "kill";
        }
        if (!mapped) continue;

        actions.push({
          source: "reaction",
          actionId: r.id,
          username: r.user?.login || "",
          userType: r.user?.type || "User",
          command: mapped,
          rawText: r.content,
          createdAt: r.created_at,
        });
      }
    }

    return actions.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async listAutoStartIssues(): Promise<
    Array<{
      issueNumber: number;
      issueUrl: string;
      title: string;
      body: string;
      labels: string[];
    }>
  > {
    const listForRepo = (this.octokit.rest.issues as any).listForRepo;
    if (typeof listForRepo !== "function") return [];

    const res = await listForRepo.call(this.octokit.rest.issues, {
      owner: this.owner,
      repo: this.repo,
      state: "open",
      labels: "nightwatch-start",
      sort: "created",
      direction: "asc",
      per_page: 20,
    });

    return (res.data || [])
      .filter((issue: any) => !issue.pull_request)
      .map((issue: any) => ({
        issueNumber: issue.number,
        issueUrl: issue.html_url,
        title: issue.title || "",
        body: issue.body || "",
        labels: (issue.labels || []).map((l: any) => (typeof l === "string" ? l : l?.name || "")).filter(Boolean),
      }));
  }

  async swapAutoStartIssueLabels(
    issueNumber: number,
    targetLabel: "nightwatch" | "nightwatch-queued",
    removeLabels: string[] = ["nightwatch-start"]
  ): Promise<void> {
    await this.ensureNightwatchLabel();
    if (targetLabel === "nightwatch-queued") {
      await this.ensureLabel("nightwatch-queued", "f59e0b", "Queued behind an active Nightwatch rollout");
    }

    const issuesApi = this.octokit.rest.issues as any;
    if (typeof issuesApi.addLabels === "function") {
      const toAdd = targetLabel === "nightwatch" ? ["nightwatch"] : ["nightwatch", targetLabel];
      await issuesApi.addLabels
        .call(issuesApi, {
          owner: this.owner,
          repo: this.repo,
          issue_number: issueNumber,
          labels: toAdd,
        })
        .catch(() => { });
    }

    if (typeof issuesApi.removeLabel === "function") {
      for (const lbl of removeLabels) {
        await issuesApi.removeLabel
          .call(issuesApi, {
            owner: this.owner,
            repo: this.repo,
            issue_number: issueNumber,
            name: lbl,
          })
          .catch(() => { });
      }
    }
  }

  async getPullRequestDiffFiles(prNumber: number): Promise<{
    number: number;
    url: string;
    title: string;
    files: Array<{ filename: string; additions: number; deletions: number; patch?: string }>;
  }> {
    const [prRes, filesRes] = await Promise.all([
      this.octokit.rest.pulls.get({
        owner: this.owner,
        repo: this.repo,
        pull_number: prNumber,
      }),
      this.octokit.rest.pulls.listFiles({
        owner: this.owner,
        repo: this.repo,
        pull_number: prNumber,
        per_page: 100,
      }),
    ]);

    return {
      number: prRes.data.number,
      url: prRes.data.html_url,
      title: prRes.data.title || "",
      files: (filesRes.data || []).map((f) => ({
        filename: f.filename,
        additions: f.additions ?? 0,
        deletions: f.deletions ?? 0,
        ...(typeof f.patch === "string" ? { patch: f.patch } : {}),
      })),
    };
  }

  async getLatestMergedPrNumber(): Promise<number | null> {
    const res = await this.octokit.rest.pulls.list({
      owner: this.owner,
      repo: this.repo,
      state: "closed",
      sort: "updated",
      direction: "desc",
      per_page: 10,
    });
    const merged = (res.data || []).find((pr) => Boolean(pr.merged_at));
    return merged ? merged.number : null;
  }

  async getPullRequestStatus(prNumber: number): Promise<{
    number: number;
    state: string;
    merged: boolean;
    mergedBy?: string;
    url: string;
  }> {
    const res = await this.octokit.rest.pulls.get({
      owner: this.owner,
      repo: this.repo,
      pull_number: prNumber,
    });
    return {
      number: res.data.number,
      state: res.data.state,
      merged: Boolean(res.data.merged),
      mergedBy: res.data.merged_by?.login || undefined,
      url: res.data.html_url,
    };
  }

  async listRepoCandidateSourceFiles(): Promise<{
    defaultBranch: string;
    baseCommitSha: string;
    files: Array<{ path: string; content: string }>;
  }> {
    const repoRes = await this.octokit.rest.repos.get({
      owner: this.owner,
      repo: this.repo,
    });
    const defaultBranch = repoRes.data.default_branch || "main";
    const refRes = await this.octokit.rest.git.getRef({
      owner: this.owner,
      repo: this.repo,
      ref: `heads/${defaultBranch}`,
    });
    const baseCommitSha = refRes.data.object.sha;

    const treeRes = await this.octokit.rest.git.getTree({
      owner: this.owner,
      repo: this.repo,
      tree_sha: baseCommitSha,
      recursive: "true",
    });

    const candidatePaths = (treeRes.data.tree || [])
      .filter(
        (item) =>
          item.type === "blob" &&
          item.path &&
          /\.(ts|tsx|js|jsx|mjs|cjs|py)$/i.test(item.path) &&
          !/(^|\/)(node_modules|dist|\.next)\//.test(item.path)
      )
      .slice(0, 60)
      .map((item) => item.path!);

    const files: Array<{ path: string; content: string }> = [];
    for (const filePath of candidatePaths) {
      try {
        const res = await this.octokit.rest.repos.getContent({
          owner: this.owner,
          repo: this.repo,
          path: filePath,
          ref: defaultBranch,
        });
        const data: any = res.data;
        if (data && data.encoding === "base64" && typeof data.content === "string") {
          files.push({
            path: filePath,
            content: Buffer.from(data.content, "base64").toString("utf8"),
          });
        }
      } catch {
        // Ignore unreadable blob
      }
    }

    return { defaultBranch, baseCommitSha, files };
  }

  async createCleanupDraftPr(params: {
    flagName: string;
    branchName: string;
    defaultBranch: string;
    baseCommitSha: string;
    changedFiles: Array<{ path: string; content: string; summary: string }>;
    skippedFiles: Array<{ path: string; reason: string }>;
    issueUrl?: string;
  }): Promise<{ number: number; url: string; branch: string }> {
    // 1. Create branch from baseCommitSha
    await this.octokit.rest.git.createRef({
      owner: this.owner,
      repo: this.repo,
      ref: `refs/heads/${params.branchName}`,
      sha: params.baseCommitSha,
    });

    // 2. Commit cleaned file blobs onto the branch
    const baseCommit = await this.octokit.rest.git.getCommit({
      owner: this.owner,
      repo: this.repo,
      commit_sha: params.baseCommitSha,
    });
    const treeItems: Array<{ path: string; mode: "100644"; type: "blob"; sha: string }> = [];
    for (const file of params.changedFiles) {
      const blob = await this.octokit.rest.git.createBlob({
        owner: this.owner,
        repo: this.repo,
        content: file.content,
        encoding: "utf-8",
      });
      treeItems.push({
        path: file.path,
        mode: "100644",
        type: "blob",
        sha: blob.data.sha,
      });
    }
    const newTree = await this.octokit.rest.git.createTree({
      owner: this.owner,
      repo: this.repo,
      base_tree: baseCommit.data.tree.sha,
      tree: treeItems,
    });
    const newCommit = await this.octokit.rest.git.createCommit({
      owner: this.owner,
      repo: this.repo,
      message: `chore(nightwatch): remove shipped flag '${params.flagName}'`,
      tree: newTree.data.sha,
      parents: [params.baseCommitSha],
    });
    await this.octokit.rest.git.updateRef({
      owner: this.owner,
      repo: this.repo,
      ref: `heads/${params.branchName}`,
      sha: newCommit.data.sha,
    });

    // 3. Open DRAFT PR — never auto-merges
    const cleanedSection = params.changedFiles
      .map((f) => `- \`${f.path}\` — ${f.summary}`)
      .join("\n");
    const skippedSection =
      params.skippedFiles.length > 0
        ? params.skippedFiles.map((s) => `- \`${s.path}\` — ${s.reason}`).join("\n")
        : "- None — all simple checks cleaned.";

    const body = [
      `## 🧹 Nightwatch Post-Ship Cleanup Draft PR (\`${params.flagName}\`)`,
      "",
      `\`${params.flagName}\` was shipped to 100% of users${params.issueUrl ? ` (${params.issueUrl})` : ""}.`,
      "This **draft PR** removes simple `if/else` and ternary checks for the old version while keeping the shipped new code.",
      "**Nightwatch never merges PRs.** Review, run CI, and merge when ready — Nightwatch will archive the Flagsmith flag on its next poll.",
      "",
      "### Cleaned files",
      cleanedSection,
      "",
      "### Files NOT cleaned automatically (review manually)",
      skippedSection,
      "",
      "<sub>🌙 Nightwatch · Self-driving releases for Flagsmith</sub>",
    ].join("\n");

    const prRes = await this.octokit.rest.pulls.create({
      owner: this.owner,
      repo: this.repo,
      title: `chore: clean up shipped flag '${params.flagName}'`,
      head: params.branchName,
      base: params.defaultBranch,
      body,
      draft: true,
    });

    return {
      number: prRes.data.number,
      url: prRes.data.html_url,
      branch: params.branchName,
    };
  }

  async createAiFixDraftPr(params: {
    flagName: string;
    branchName: string;
    defaultBranch: string;
    baseCommitSha: string;
    filePath: string;
    patchedContent: string;
    explanation: string;
    errorLocation: string;
    checkCommand: string;
    checkOutput: string;
    issueUrl?: string;
    label: string;
  }): Promise<{ number: number; url: string; branch: string }> {
    await this.octokit.rest.git.createRef({
      owner: this.owner,
      repo: this.repo,
      ref: `refs/heads/${params.branchName}`,
      sha: params.baseCommitSha,
    });

    const baseCommit = await this.octokit.rest.git.getCommit({
      owner: this.owner,
      repo: this.repo,
      commit_sha: params.baseCommitSha,
    });
    const blob = await this.octokit.rest.git.createBlob({
      owner: this.owner,
      repo: this.repo,
      content: params.patchedContent,
      encoding: "utf-8",
    });
    const newTree = await this.octokit.rest.git.createTree({
      owner: this.owner,
      repo: this.repo,
      base_tree: baseCommit.data.tree.sha,
      tree: [{ path: params.filePath, mode: "100644", type: "blob", sha: blob.data.sha }],
    });
    const newCommit = await this.octokit.rest.git.createCommit({
      owner: this.owner,
      repo: this.repo,
      message: `fix(nightwatch): minimal patch for ${params.flagName} (${params.errorLocation})`,
      tree: newTree.data.sha,
      parents: [params.baseCommitSha],
    });
    await this.octokit.rest.git.updateRef({
      owner: this.owner,
      repo: this.repo,
      ref: `heads/${params.branchName}`,
      sha: newCommit.data.sha,
    });

    const body = [
      `## 🩺 Nightwatch Proposed Minimal Fix (${params.label})`,
      "",
      `- **Trigger:** \`${params.flagName}\`${params.issueUrl ? ` (${params.issueUrl})` : ""}`,
      `- **Evidence Location:** \`${params.errorLocation}\` (\`${params.filePath}\`)`,
      `- **Diagnosis:** ${params.explanation}`,
      `- **Checks Run:** ✅ \`${params.checkCommand}\` — ${params.checkOutput}`,
      "",
      "**Safety Notice:** This is a **Draft PR** on an isolated branch. Nightwatch **never auto-merges** and **never pushes to `main`**.",
      "",
      "<sub>🌙 Nightwatch · AI-assisted fix proposal</sub>",
    ].join("\n");

    const prRes = await this.octokit.rest.pulls.create({
      owner: this.owner,
      repo: this.repo,
      title: `fix(ai-draft): minimal patch for ${params.flagName} at ${params.errorLocation}`,
      head: params.branchName,
      base: params.defaultBranch,
      body,
      draft: true,
    });

    return {
      number: prRes.data.number,
      url: prRes.data.html_url,
      branch: params.branchName,
    };
  }
}

export function extractPrNumberFromAutoStartIssue(issue: {
  title?: string;
  body?: string | null;
}): number | null {
  const body = issue.body || "";
  const marker = body.match(/<!--\s*nightwatch-pr:(\d+)\s*-->/);
  if (marker?.[1]) return parseInt(marker[1], 10);
  const urlMatch = body.match(/\/pull\/(\d+)/);
  if (urlMatch?.[1]) return parseInt(urlMatch[1], 10);
  const labelMatch = body.match(/(?:\*\*PR:\*\*|PR:)\s*#?(\d+)/i);
  if (labelMatch?.[1]) return parseInt(labelMatch[1], 10);
  return null;
}

export function extractFlagFromAutoStartIssue(issue: {
  title: string;
  body?: string | null;
  labels?: Array<string | { name?: string }>;
}): string | null {
  const body = issue.body || "";
  const markerMatch = body.match(/<!--\s*nightwatch-flag:([a-zA-Z0-9_.:-]+)\s*-->/);
  if (markerMatch?.[1]) return markerMatch[1];

  const labels = (issue.labels || []).map((l) => (typeof l === "string" ? l : l?.name || ""));
  for (const lbl of labels) {
    const labelMatch = lbl.match(/^nightwatch:([a-zA-Z0-9_.:-]+)$/);
    if (labelMatch?.[1]) return labelMatch[1];
  }

  const bodyFlagMatch = body.match(/(?:\*\*Flag:\*\*|Flag:)\s*`?([a-zA-Z0-9_.:-]+)`?/i);
  if (bodyFlagMatch?.[1]) return bodyFlagMatch[1];

  const titleMatch = (issue.title || "").match(/Rollout:\s*`?([a-zA-Z0-9_.:-]+)`?/i);
  if (titleMatch?.[1]) return titleMatch[1];

  return null;
}

export function extractHypothesisFromAutoStartIssue(issue: {
  body?: string | null;
}): string | undefined {
  const body = issue.body || "";
  const markerMatch = body.match(/<!--\s*nightwatch-hypothesis:([\s\S]*?)-->/);
  if (markerMatch?.[1]?.trim()) return markerMatch[1].trim();
  const lineMatch = body.match(/(?:\*\*Hypothesis:\*\*|Hypothesis:)\s*(.+)/i);
  if (lineMatch?.[1]?.trim()) return lineMatch[1].trim();
  return undefined;
}

export function createGithubClientFromEnv(): GithubRolloutClient | null {
  const token = process.env.GITHUB_TOKEN?.trim();
  const repoSlug = process.env.GITHUB_REPO?.trim();
  if (!token || !repoSlug || token.includes("your_github_token")) {
    return null;
  }
  return new GithubRolloutClient({ token, repoSlug });
}
