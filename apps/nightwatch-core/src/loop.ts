import { FlagsmithApiClient, findTreatmentProbeIdentities, probeTreatmentStopped } from "@parachute-dev/flagsmith-client";
import { loadState, updateState, saveState, RolloutState, CorruptStateError, TimelineEntry, PendingPartialTarget, PartialRollbackRecord } from "./state.js";
import { buildStepConfig, loadNightwatchConfig } from "./config.js";
import { getBrakeEventsData, getKillErrorRows, BrakeEventData } from "./events.js";
import { buildEvidenceReport } from "./evidence.js";
import {
  evaluateBrakeRules,
  evaluateAcceleratorRules,
  getDefaultRulesConfig,
  BrakeDecision,
  AcceleratorDecision,
  computeImpactMetrics,
  computeUsersHarmed,
  estimateTimeToDecisionMinutes,
} from "./rules.js";
import { startReadOnlyApiServer } from "./api.js";
import { initStorage } from "./parachute/store.js";
import {
  startExperiment,
  patchRollout,
  killExperiment,
  pauseExperiment,
  completeExperiment,
  refreshExperimentResults,
  setFeatureDescription,
  cleanupNightwatchTargeting,
  archiveFeature,
  reportFeatureHealthFromEnv,
} from "./flagsmith.js";
import {
  FeatureHealthStatus,
  formatBrakeHealthReason,
  formatCodeLocationShort,
} from "./health.js";
import {
  activateStageSegmentOverride,
  applyPartialRollbackOverride,
  formatStageSummary,
} from "./targeting.js";
import {
  formatPreflightSummaryComment,
  runPreflightChecks,
  sweepOrphanedSyntheticIdentities,
} from "./preflight.js";
import {
  approvePreflightDraftYaml,
  buildPriorityCohortsFromHints,
  generateAiIncidentSummary,
  proposeAiFixAfterStopOrBlock,
} from "./ai_assist.js";
import { recordFinishedReleaseToMemory } from "./memory.js";
import { planFlagCleanupChanges } from "./cleanup.js";
import { evaluateReleaseWindow } from "./policy.js";
import {
  renderReleaseReport,
  saveReleaseReportFile,
  syncFlagsmithDescription,
  restoreFlagsmithDescription,
  RolloutOutcome,
} from "./report.js";
import {
  GithubRolloutClient,
  createGithubClientFromEnv,
  formatStatusComment,
  formatDecisionComment,
} from "./github.js";
import { drainNextQueuedStart, pollAndHandleAutoStartIssues } from "./autostart.js";
import { applyWizardConfigToEnv } from "./wizard.js";

export interface WatchLoopOptions {
  runOnce?: boolean;
  brakeIntervalMs?: number;
  githubPollIntervalMs?: number;
  acceleratorIntervalMs?: number;
  githubClient?: GithubRolloutClient | null;
}

export interface FlagsmithActionHandlers {
  startExperiment: typeof startExperiment;
  patchRollout: typeof patchRollout;
  killExperiment: typeof killExperiment;
  pauseExperiment: typeof pauseExperiment;
  completeExperiment: typeof completeExperiment;
  setFeatureDescription?: typeof setFeatureDescription;
  reportFeatureHealth?: (params: {
    featureName: string;
    status: FeatureHealthStatus;
    reasonText?: string;
    title?: string;
    issueUrl?: string;
    environment?: string;
  }) => Promise<boolean>;
  runPreflight?: typeof runPreflightChecks;
  proposeAiFix?: typeof proposeAiFixAfterStopOrBlock;
  generateIncidentSummary?: typeof generateAiIncidentSummary;
}

const defaultFlagsmithHandlers: FlagsmithActionHandlers = {
  startExperiment,
  patchRollout,
  killExperiment,
  pauseExperiment,
  completeExperiment,
  setFeatureDescription: (...args) => setFeatureDescription(...args),
  reportFeatureHealth: (...args) => reportFeatureHealthFromEnv(...args),
};

async function syncRolloutFeatureHealth(
  state: RolloutState,
  params: {
    handlers?: FlagsmithActionHandlers;
    status: FeatureHealthStatus;
    reasonText?: string;
    title?: string;
  }
): Promise<RolloutState> {
  const reporter =
    params.handlers?.reportFeatureHealth ??
    (params.handlers === undefined || params.handlers === defaultFlagsmithHandlers
      ? reportFeatureHealthFromEnv
      : undefined);

  if (reporter) {
    await reporter({
      featureName: state.featureName,
      status: params.status,
      reasonText: params.reasonText,
      title: params.title,
      issueUrl: state.issueUrl,
    }).catch(() => false);
  }

  return updateState({
    lastHealthStatus: params.status,
    lastHealthReason: params.reasonText,
  });
}

function appendTimeline(state: RolloutState, entry: Omit<TimelineEntry, "timestamp">): TimelineEntry[] {
  const list = [...(state.timeline || [])];
  list.push({ ...entry, timestamp: new Date().toISOString() });
  return list;
}

function getExcludedSegmentRules(state: Pick<RolloutState, "partialRollbacks">): Array<{ trait: string; value: string }> {
  return (state.partialRollbacks || []).map((r) => ({ trait: r.trait, value: r.value }));
}

async function executePreflightGateBeforeStep1(
  state: RolloutState,
  params: {
    envApiKey: string;
    mvOptionId: number;
    actor: string;
    githubClient: GithubRolloutClient | null;
    handlers: FlagsmithActionHandlers;
  }
): Promise<"passed" | "blocked" | "pending_draft" | "skipped"> {
  const preflightEnabled = Boolean(
    state.preflightConfig?.enabled ||
      state.preflightDraft?.status === "approved" ||
      process.env.PREFLIGHT_ENABLED === "true"
  );
  if (!preflightEnabled || state.preflight) {
    return "skipped";
  }

  if (
    state.preflightDraft?.status === "pending_approval" &&
    (!state.preflightConfig?.flows || state.preflightConfig.flows.length === 0)
  ) {
    if (params.githubClient && state.issueNumber) {
      await params.githubClient
        .postComment(
          state.issueNumber,
          `⏳ Preflight drafted flows are awaiting human 👍 approval on the draft comment before Step 1 starts.`
        )
        .catch(() => {});
    }
    return "pending_draft";
  }

  const featureId = state.featureId ?? parseInt(process.env.FLAGSMITH_FEATURE_ID || "1", 10);
  const runFn = params.handlers.runPreflight ?? runPreflightChecks;
  const effectiveCfg =
    state.preflightDraft?.status === "approved" &&
    (!state.preflightConfig?.flows || state.preflightConfig.flows.length === 0)
      ? {
          enabled: true,
          identitiesPerCohort: state.preflightConfig?.identitiesPerCohort ?? 3,
          traits: state.preflightConfig?.traits ?? ["user_type", "platform"],
          ...(state.preflightConfig?.cohorts ? { cohorts: state.preflightConfig.cohorts } : {}),
          flows: state.preflightDraft.flows,
        }
      : state.preflightConfig;
  const pf = await runFn({
    envApiKey: params.envApiKey,
    featureName: state.featureName,
    featureId,
    mvOptionId: state.mvOptionId ?? params.mvOptionId,
    preflightConfig: effectiveCfg,
    priorityCohorts: buildPriorityCohortsFromHints(state.aiRiskHints),
    guardrailEvents: state.guardrailEvents,
  });

  state.preflight = pf;
  const commentBody = formatPreflightSummaryComment(pf);

  if (pf.status === "blocked") {
    const firstFail = pf.verdicts.find((v) => !v.passed);
    const shortLoc = firstFail?.topCodeLocation
      ? formatCodeLocationShort(firstFail.topCodeLocation)
      : undefined;
    const healthReason = firstFail
      ? `Preflight blocked (${firstFail.label}): ${firstFail.errorMessage || "error"}${shortLoc ? ` · ${shortLoc}` : ""}`
      : "Preflight blocked before Step 1";

    state.status = "blocked";
    state.rolloutPercentage = 0;
    state.usersHarmed = 0;
    state.pendingDecision = undefined;
    state.decisionCommentId = undefined;
    if (pf.evidence) {
      state.evidence = pf.evidence;
      state.evidencePosted = true;
    }
    state.timeline = appendTimeline(state, {
      actor: params.actor,
      source: "system",
      action: "preflight_block",
      details: pf.summaryLine,
    });
    saveState(state);

    if (params.githubClient && state.issueNumber) {
      await params.githubClient.postComment(state.issueNumber, commentBody).catch(() => {});
    }

    const synced = await syncRolloutFeatureHealth(state, {
      handlers: params.handlers,
      status: "unhealthy",
      reasonText: healthReason,
    });
    Object.assign(state, synced);

    const finalized = await finalizeRolloutRelease(state, "blocked", params.githubClient, {
      handlers: params.handlers,
    });
    Object.assign(state, finalized);
    return "blocked";
  }

  state.timeline = appendTimeline(state, {
    actor: params.actor,
    source: "system",
    action: "preflight_pass",
    details: pf.summaryLine,
  });
  saveState(state);
  if (params.githubClient && state.issueNumber) {
    await params.githubClient.postComment(state.issueNumber, commentBody).catch(() => {});
  }
  return "passed";
}

async function enterStageInRollout(
  state: RolloutState,
  stageIndex: number,
  params: {
    envApiKey: string;
    projectId: number;
    mvOptionId: number;
    handlers: FlagsmithActionHandlers;
  }
): Promise<string> {
  const stages = state.stages || [];
  const stage = stages[stageIndex];
  const nowIso = new Date().toISOString();

  if (!stage) {
    return "rollout";
  }

  if (stage.kind === "segment") {
    const res = await activateStageSegmentOverride({
      envApiKey: params.envApiKey,
      projectId: params.projectId,
      featureId: state.featureId ?? parseInt(process.env.FLAGSMITH_FEATURE_ID || "1", 10),
      mvOptionId: params.mvOptionId,
      featureName: state.featureName,
      stage,
      existingCleanup: state.flagsmithCleanup,
    });
    state.flagsmithCleanup = res.cleanup;
    state.currentStageIndex = stageIndex;
    state.stageStartedAt = nowIso;
    state.stepStartedAt = nowIso;
    state.rolloutPercentage = 0;
    return formatStageSummary(stage);
  }

  const pct = stage.percentage ?? 10;
  const pctStepNum = Math.max(
    1,
    stages.slice(0, stageIndex + 1).filter((s) => s.kind === "percentage").length
  );
  await params.handlers.patchRollout(
    params.envApiKey,
    state.experimentId,
    params.mvOptionId,
    pct,
    50.0
  );
  state.currentStageIndex = stageIndex;
  state.currentStep = pctStepNum;
  state.rolloutPercentage = pct;
  state.stageStartedAt = nowIso;
  state.stepStartedAt = nowIso;
  return formatStageSummary(stage);
}

async function executePartialRollback(
  state: RolloutState,
  target: PendingPartialTarget,
  params: {
    actor: string;
    source: TimelineEntry["source"];
    auto: boolean;
    envApiKey: string;
    projectId: number;
    mvOptionId: number;
    handlers: FlagsmithActionHandlers;
    githubClient: GithubRolloutClient | null;
    reason: string;
  }
): Promise<RolloutState> {
  const featureId = state.featureId ?? parseInt(process.env.FLAGSMITH_FEATURE_ID || "1", 10);
  const applied = await applyPartialRollbackOverride({
    envApiKey: params.envApiKey,
    projectId: params.projectId,
    featureId,
    mvOptionId: params.mvOptionId,
    featureName: state.featureName,
    trait: target.trait,
    value: target.value,
    existingCleanup: state.flagsmithCleanup,
  });

  const nowIso = new Date().toISOString();
  const record: PartialRollbackRecord = {
    trait: target.trait,
    value: target.value,
    humanLabel: target.humanLabel,
    segmentId: applied.segmentId,
    featureSegmentId: applied.featureSegmentId,
    featureStateId: applied.featureStateId,
    triggeredAt: nowIso,
    reason: params.reason,
    actor: params.actor,
    auto: params.auto,
    confidence: target.confidence,
  };

  const trtPct =
    target.treatmentExposed > 0
      ? ((target.treatmentErrors / target.treatmentExposed) * 100).toFixed(1)
      : "0.0";
  const ctrlPct =
    target.controlExposed > 0
      ? ((target.controlErrors / target.controlExposed) * 100).toFixed(1)
      : "0.0";

  const updated = updateState({
    flagsmithCleanup: applied.cleanup,
    partialRollbacks: [...(state.partialRollbacks || []), record],
    pendingPartialTarget: undefined,
    pendingDecision: undefined,
    decisionCommentId: undefined,
    consecutiveKillBreaches: 0,
    detectorBreaches: { errorRate: 0, newErrorType: 0, segment: 0, latency: 0 },
    lastBrakeCheck: nowIso,
    lastBrakeAction: "PARTIAL_KILL_TRIGGERED",
    timeline: appendTimeline(state, {
      actor: params.actor,
      source: params.source,
      action: params.auto ? "auto_partial_kill" : "partial_kill",
      details: `Stopped new version for ${target.humanLabel} only (${target.trait}=${target.value}; ${trtPct}% vs ${ctrlPct}%). Other users continue rollout.`,
    }),
  });

  if (params.githubClient && updated.issueNumber) {
    const byLine = params.auto
      ? `🛑 **Autopilot Auto-Stopped for ${target.humanLabel} only**`
      : `🛑 **Stopped for ${target.humanLabel} only** by @${params.actor}`;
    await params.githubClient.postComment(
      updated.issueNumber,
      [
        byLine,
        `- **Segment rule:** \`${target.trait}=${target.value}\` forced to **current version (0%)** via priority-0 Flagsmith segment override`,
        `- **Evidence:** ${trtPct}% errors (${target.treatmentErrors}/${target.treatmentExposed}) vs ${ctrlPct}% (${target.controlErrors}/${target.controlExposed}) · ${Math.round(target.confidence * 100)}% sure`,
        `- **Healthy cohorts:** continuing rollout normally.`,
      ].join("\n")
    );
  }
  if (params.handlers.setFeatureDescription) {
    await syncFlagsmithDescription(updated, "healthy", params.handlers.setFeatureDescription).catch(
      () => { }
    );
  }
  const segLabel = target.humanLabel.replace(/\s+users$/i, " only");
  const healthReason =
    params.reason ||
    `${segLabel.charAt(0).toUpperCase() + segLabel.slice(1)}: ${trtPct}% errors vs ${ctrlPct}% (partial stop)`;
  return await syncRolloutFeatureHealth(updated, {
    handlers: params.handlers,
    status: "unhealthy",
    reasonText: healthReason,
  });
}

export async function finalizeRolloutRelease(
  initialState: RolloutState,
  outcome: RolloutOutcome,
  githubClient: GithubRolloutClient | null,
  options?: {
    handlers?: FlagsmithActionHandlers;
    probePromise?: Promise<{ stopped: boolean; elapsedMs: number } | null> | null;
    reportsDir?: string;
  }
): Promise<RolloutState> {
  if (options?.probePromise) {
    await triggerPostKillPropagationProbe(initialState, githubClient, options.probePromise);
  }

  let latest = { ...(loadState() ?? initialState) };
  const setDescFn = options?.handlers?.setFeatureDescription;
  if (setDescFn) {
    try {
      await restoreFlagsmithDescription(latest, setDescFn);
      latest = updateState({ lastFlagDescription: latest.lastFlagDescription });
    } catch (err: any) {
      console.error("[FLAGSMITH] Failed to restore flag description:", err.message);
    }
  }

  const hasTargetingCleanup = Boolean(
    latest.flagsmithCleanup &&
    (latest.flagsmithCleanup.identityOverrides.length > 0 ||
      latest.flagsmithCleanup.featureStateIds.length > 0 ||
      latest.flagsmithCleanup.featureSegmentIds.length > 0 ||
      latest.flagsmithCleanup.segmentIds.length > 0)
  );
  if (
    hasTargetingCleanup &&
    (options?.handlers === undefined || options.handlers === defaultFlagsmithHandlers)
  ) {
    const projectId = parseInt(process.env.FLAGSMITH_PROJECT_ID || "1", 10);
    const envApiKey = process.env.FLAGSMITH_CLIENT_KEY || "";
    if (envApiKey) {
      try {
        const res = await cleanupNightwatchTargeting({
          projectId,
          envApiKey,
          cleanup: latest.flagsmithCleanup,
        });
        console.log(
          `[FLAGSMITH] Cleaned up targeting overrides at end of release: ${res.deletedIdentityOverrides} identity overrides, ${res.deletedOverrides} segment overrides, ${res.deletedSegments} segments.`
        );
        latest = updateState({
          flagsmithCleanup: {
            segmentIds: [],
            featureSegmentIds: [],
            featureStateIds: [],
            identityOverrides: [],
          },
        });
      } catch (err: any) {
        console.error("[FLAGSMITH] Targeting cleanup error:", err.message);
      }
    }
  }

  if (latest.releaseReportPosted) {
    return latest;
  }

  if (
    outcome === "shipped" &&
    githubClient &&
    !latest.cleanupPr &&
    typeof githubClient.listRepoCandidateSourceFiles === "function" &&
    typeof githubClient.createCleanupDraftPr === "function"
  ) {
    try {
      const repoSnapshot = await githubClient.listRepoCandidateSourceFiles();
      const plan = await planFlagCleanupChanges(repoSnapshot.files, latest.featureName);
      if (plan.changedFiles.length > 0) {
        const branchName = `nightwatch/cleanup-${latest.featureName}-${Date.now()}`
          .toLowerCase()
          .replace(/[^a-z0-9/_-]+/g, "-");
        const pr = await githubClient.createCleanupDraftPr({
          flagName: latest.featureName,
          branchName,
          defaultBranch: repoSnapshot.defaultBranch,
          baseCommitSha: repoSnapshot.baseCommitSha,
          changedFiles: plan.changedFiles,
          skippedFiles: plan.skippedFiles,
          issueUrl: latest.issueUrl,
        });
        latest = updateState({
          cleanupPr: {
            number: pr.number,
            url: pr.url,
            branch: pr.branch,
            draft: true,
            cleanedFiles: plan.changedFiles.map((f) => f.path),
            skippedFiles: plan.skippedFiles,
            createdAt: new Date().toISOString(),
            merged: false,
            archived: false,
          },
          timeline: appendTimeline(latest, {
            actor: "nightwatch",
            source: "system",
            action: "cleanup_pr",
            details: `Opened draft cleanup PR #${pr.number} (${pr.url}) — never auto-merges`,
          }),
        });
        if (latest.issueNumber) {
          await githubClient.postComment(
            latest.issueNumber,
            [
              `🧹 **Draft Cleanup PR opened:** [#${pr.number}](${pr.url})`,
              `- Cleaned simple flag checks in: ${plan.changedFiles.map((f) => `\`${f.path}\``).join(", ")}`,
              ...(plan.skippedFiles.length > 0
                ? [`- Needs manual cleanup: ${plan.skippedFiles.map((s) => `\`${s.path}\` (${s.reason})`).join(", ")}`]
                : []),
              "- **Never auto-merged.** Merge when ready and Parachute will archive the flag in Flagsmith on the next poll.",
            ].join("\n")
          );
        }
      } else if (plan.skippedFiles.length > 0 && latest.issueNumber) {
        await githubClient.postComment(
          latest.issueNumber,
          `🧹 **Cleanup scan:** No simple flag checks could be auto-cleaned safely (${plan.skippedFiles.map((s) => `\`${s.path}\`: ${s.reason}`).join("; ")}).`
        );
      }
    } catch (err: any) {
      console.error("[CLEANUP PR] Non-blocking cleanup PR step failed:", err.message);
    }
  }

  let officialResults: any = null;
  if (options?.handlers === undefined || options.handlers === defaultFlagsmithHandlers) {
    const apiUrl = process.env.FLAGSMITH_API_URL || "http://localhost:8000/api/v1/";
    const token = process.env.FLAGSMITH_MASTER_API_KEY || process.env.FLAGSMITH_USER_TOKEN;
    const envApiKey = process.env.FLAGSMITH_CLIENT_KEY || "";
    if (token && envApiKey) {
      try {
        const roClient = new FlagsmithApiClient({ apiUrl, token });
        officialResults = await roClient.getResults(envApiKey, latest.experimentId);
      } catch {
        officialResults = null;
      }
    }
  }

  if (outcome === "killed" || outcome === "blocked") {
    const sumFn = options?.handlers?.generateIncidentSummary ?? generateAiIncidentSummary;
    const summaryRes = await sumFn(latest, outcome).catch(() => null);
    if (summaryRes) {
      latest = updateState({ aiIncidentSummary: summaryRes });
    }

    if (!latest.aiFixPr) {
      const fixFn = options?.handlers?.proposeAiFix ?? proposeAiFixAfterStopOrBlock;
      const fixRes = await fixFn({
        state: latest,
        outcome,
        githubClient,
      }).catch(() => null);
      if (fixRes) {
        latest = updateState({ aiFixPr: fixRes });
      }
    }
  }

  const markdown = renderReleaseReport({
    state: latest,
    outcome,
    officialResults,
  });
  let savedPath: string | undefined;
  try {
    savedPath = saveReleaseReportFile(latest.featureName, markdown, {
      reportsDir: options?.reportsDir,
      issueNumber: latest.issueNumber,
    });
  } catch (err: any) {
    console.error("[REPORT] Failed to save release report file:", err.message);
  }

  if (githubClient && latest.issueNumber) {
    try {
      await githubClient.postComment(latest.issueNumber, markdown);
    } catch (err: any) {
      console.error("[REPORT] Failed to post closing release report:", err.message);
    }
    try {
      await githubClient.closeIssue(latest.issueNumber);
    } catch {
      // Mock clients or restricted tokens may omit close permissions
    }
  }

  latest = updateState({
    releaseReport: markdown,
    releaseReportPath: savedPath,
    releaseReportPosted: true,
  });

  try {
    recordFinishedReleaseToMemory(latest, outcome);
  } catch (err: any) {
    console.error("[MEMORY] Failed recording finished release to memory:", err?.message || err);
  }

  if (outcome === "shipped") {
    latest = await syncRolloutFeatureHealth(latest, {
      handlers: options?.handlers,
      status: "healthy",
      reasonText: "Shipped cleanly to 100% of users",
    });
  }

  if (githubClient && latest.queuedStarts && latest.queuedStarts.length > 0) {
    try {
      await drainNextQueuedStart(githubClient);
    } catch (err: any) {
      console.error("[AUTOSTART] Failed to start next queued rollout:", err.message);
    }
  }

  return latest;
}

/**
 * Poll GitHub comments & reactions (using `since` and persisted IDs) and apply human-only commands.
 */
export async function applyGithubActionsCycle(
  initialState: RolloutState,
  githubClient: GithubRolloutClient,
  handlers: FlagsmithActionHandlers = defaultFlagsmithHandlers
): Promise<RolloutState> {
  if (!initialState.issueNumber) {
    return initialState;
  }

  const issueNumber = initialState.issueNumber;
  let state = { ...initialState };
  const processedComments = new Set(state.processedCommentIds || []);
  const processedReactions = new Set(state.processedReactionIds || []);
  const envApiKey = process.env.FLAGSMITH_CLIENT_KEY || "";
  const mvOptionId = state.mvOptionId ?? parseInt(process.env.FLAGSMITH_MV_OPTION_ID || "1", 10);

  const actions = await githubClient.pollPendingActions({
    issueNumber,
    decisionCommentId: state.decisionCommentId,
    preflightDraftCommentId: state.preflightDraft?.commentId,
    pendingDecision: state.pendingDecision,
    since: state.lastGithubPollAt,
    processedCommentIds: Array.from(processedComments),
    processedReactionIds: Array.from(processedReactions),
  });

  const pollNow = new Date(Date.now() - 2000).toISOString();

  for (const action of actions) {
    if (action.source === "comment" && processedComments.has(action.actionId)) continue;
    if (action.source === "reaction" && processedReactions.has(action.actionId)) continue;

    const perm = await githubClient.checkPermission(action.username, action.userType);

    if (action.source === "comment") processedComments.add(action.actionId);
    else processedReactions.add(action.actionId);

    const persistIds = () => {
      state.processedCommentIds = Array.from(processedComments);
      state.processedReactionIds = Array.from(processedReactions);
      saveState(state);
    };

    if (perm.ignoreSilently) {
      persistIds();
      continue;
    }

    if (!perm.allowed) {
      await githubClient.postComment(state.issueNumber!, `⛔ ${perm.reason}`);
      state.timeline = appendTimeline(state, {
        actor: action.username,
        source: "github",
        action: `rejected:${action.command}`,
        details: perm.reason,
      });
      persistIds();
      continue;
    }

    const cmd = action.command;
    if (cmd === "unknown") {
      await githubClient.postComment(
        state.issueNumber!,
        `⚠️ Ignored @${action.username}: unrecognized command. Valid commands: \`/approve\`, \`/approve-plan\`, \`/kill\`, \`/abort\`, \`/pause\`, \`/resume\`, \`/ship\`, \`/abandon\`.`
      );
      persistIds();
      continue;
    }

    try {
      if (cmd === "approve_preflight_draft") {
        if (state.preflightDraft) {
          const nowDraftIso = new Date().toISOString();
          state.preflightDraft = {
            ...state.preflightDraft,
            status: "approved",
            approvedAt: nowDraftIso,
            approvedBy: action.username,
          };
          const baseCfg = state.preflightConfig;
          state.preflightConfig = {
            enabled: true,
            identitiesPerCohort: baseCfg?.identitiesPerCohort ?? 3,
            traits: baseCfg?.traits ?? ["user_type", "platform"],
            ...(baseCfg?.cohorts ? { cohorts: baseCfg.cohorts } : {}),
            ...(baseCfg?.appBaseUrl ? { appBaseUrl: baseCfg.appBaseUrl } : {}),
            ...(baseCfg?.signedHeaderSecret ? { signedHeaderSecret: baseCfg.signedHeaderSecret } : {}),
            flows: state.preflightDraft.flows,
          };
          approvePreflightDraftYaml(
            state.preflightDraft.draftPath,
            baseCfg?.cohorts || [],
            state.preflightDraft.flows,
            state.preflightDraft.label
          );
          if (state.pendingDecision === "approve_preflight_draft") {
            state.pendingDecision = undefined;
            state.decisionCommentId = undefined;
          }
          state.timeline = appendTimeline(state, {
            actor: action.username,
            source: "github",
            action: "approve_preflight_draft",
            details: `Approved ${state.preflightDraft.flows.length} drafted flow(s)`,
          });
          saveState(state);
          await githubClient.postComment(
            state.issueNumber!,
            `✅ @${action.username} approved **${state.preflightDraft.flows.length}** drafted Preflight flow(s) (\`${state.preflightDraft.label}\`). Preflight will run these flows before Step 1.`
          );
        }
      } else if (cmd === "approve_plan") {
        const rw = evaluateReleaseWindow(state.releaseWindows);
        if (!rw.allowed) {
          await githubClient.postComment(
            state.issueNumber!,
            `⏸️ **Ramp waiting (outside release window)** — ${rw.reason}. Safety brake monitoring remains active 24/7; resumes ${rw.nextOpenSummary}.`
          );
          persistIds();
          continue;
        }
        if (state.status === "waiting" && state.rolloutMode === "autopilot") {
          const gate = await executePreflightGateBeforeStep1(state, {
            envApiKey,
            mvOptionId,
            actor: action.username,
            githubClient,
            handlers,
          });
          if (gate === "blocked" || gate === "pending_draft") {
            persistIds();
            continue;
          }
          const projectId = parseInt(process.env.FLAGSMITH_PROJECT_ID || "1", 10);
          await handlers.startExperiment(envApiKey, state.experimentId);
          state.status = "running";
          state.planApproved = true;
          state.startedAt = new Date().toISOString();
          state.pendingDecision = undefined;
          state.decisionCommentId = undefined;

          if (state.stages && state.stages.length > 0) {
            const stageLabel = await enterStageInRollout(state, 0, {
              envApiKey,
              projectId,
              mvOptionId,
              handlers,
            });
            state.timeline = appendTimeline(state, {
              actor: action.username,
              source: "github",
              action: "approve_plan:stage1",
              details: `${stageLabel} · ${action.source} (${perm.permission}, ship=${state.shipMode ?? "ask"})`,
            });
            saveState(state);
            await githubClient.postComment(
              state.issueNumber!,
              `🤖✅ Autopilot plan approved by @${action.username}. Starting Stage 1/${state.stages.length}: **${stageLabel}** · ship policy: \`${state.shipMode ?? "ask"}\`.`
            );
          } else {
            const step1 = buildStepConfig(state.steps || [10, 50, 100], 1);
            await handlers.patchRollout(envApiKey, state.experimentId, mvOptionId, step1.rolloutPercentage, 50.0);
            state.currentStep = 1;
            state.rolloutPercentage = step1.rolloutPercentage;
            state.stepStartedAt = state.startedAt;
            state.timeline = appendTimeline(state, {
              actor: action.username,
              source: "github",
              action: "approve_plan:step1",
              details: `${action.source} (${perm.permission}, ship=${state.shipMode ?? "ask"})`,
            });
            await githubClient.postComment(
              state.issueNumber!,
              `🤖✅ Autopilot plan approved by @${action.username}. Starting **Step 1/3 (${step1.expectedTreatmentShare}% treatment)** · ship policy: \`${state.shipMode ?? "ask"}\`. Parachute will auto-advance on passing rules and auto-kill on brake breaches.`
            );
          }
          if (handlers.setFeatureDescription) {
            await syncFlagsmithDescription(state, "healthy", handlers.setFeatureDescription).catch(() => { });
          }
        } else {
          await githubClient.postComment(
            state.issueNumber!,
            `⚠️ Ignored @${action.username}: \`/approve-plan\` applies only while awaiting plan approval in autopilot mode (status '${state.status}', mode '${state.rolloutMode ?? "guarded"}').`
          );
        }
      } else if (cmd === "approve") {
        const rw = evaluateReleaseWindow(state.releaseWindows);
        if (!rw.allowed) {
          await githubClient.postComment(
            state.issueNumber!,
            `⏸️ **Ramp waiting (outside release window)** — ${rw.reason}. Safety brake monitoring remains active 24/7; resumes ${rw.nextOpenSummary}.`
          );
          persistIds();
          continue;
        }
        const projectId = parseInt(process.env.FLAGSMITH_PROJECT_ID || "1", 10);
        if (state.status === "waiting" && state.rolloutMode === "autopilot" && !state.planApproved) {
          await githubClient.postComment(
            state.issueNumber!,
            `⚠️ @${action.username}: Autopilot plan approval is required before Step 1. React 👍 on the plan comment or reply \`/approve-plan\`.`
          );
        } else if (state.status === "waiting") {
          const gate = await executePreflightGateBeforeStep1(state, {
            envApiKey,
            mvOptionId,
            actor: action.username,
            githubClient,
            handlers,
          });
          if (gate === "blocked" || gate === "pending_draft") {
            persistIds();
            continue;
          }
          await handlers.startExperiment(envApiKey, state.experimentId);
          state.status = "running";
          state.startedAt = new Date().toISOString();
          state.pendingDecision = undefined;
          state.decisionCommentId = undefined;
          if (state.stages && state.stages.length > 0) {
            const stageLabel = await enterStageInRollout(state, 0, {
              envApiKey,
              projectId,
              mvOptionId,
              handlers,
            });
            state.timeline = appendTimeline(state, {
              actor: action.username,
              source: "github",
              action: "approve:stage1",
              details: `${stageLabel} · ${action.source} (${perm.permission})`,
            });
            await githubClient.postComment(
              state.issueNumber!,
              `✅ Approved by @${action.username}. Starting Stage 1/${state.stages.length}: **${stageLabel}**.`
            );
          } else {
            const step1 = buildStepConfig(state.steps || [10, 50, 100], 1);
            await handlers.patchRollout(envApiKey, state.experimentId, mvOptionId, step1.rolloutPercentage, 50.0);
            state.currentStep = 1;
            state.rolloutPercentage = step1.rolloutPercentage;
            state.stepStartedAt = state.startedAt;
            state.timeline = appendTimeline(state, {
              actor: action.username,
              source: "github",
              action: "approve:step1",
              details: `${action.source} (${perm.permission})`,
            });
            await githubClient.postComment(
              state.issueNumber!,
              `✅ Approved by @${action.username}. Starting Step 1/${(state.steps || [10, 50, 100]).length} (${step1.expectedTreatmentShare}% of users see the new version).`
            );
          }
          if (handlers.setFeatureDescription) {
            await syncFlagsmithDescription(state, "healthy", handlers.setFeatureDescription).catch(() => { });
          }
        } else if (
          state.status === "running" &&
          state.stages &&
          state.stages.length > 0 &&
          (state.currentStageIndex ?? 0) + 1 < state.stages.length
        ) {
          const nextStageIdx = (state.currentStageIndex ?? 0) + 1;
          const stageLabel = await enterStageInRollout(state, nextStageIdx, {
            envApiKey,
            projectId,
            mvOptionId,
            handlers,
          });
          state.pendingDecision = undefined;
          state.decisionCommentId = undefined;
          state.timeline = appendTimeline(state, {
            actor: action.username,
            source: "github",
            action: `approve:stage${nextStageIdx + 1}`,
            details: `${stageLabel} · ${action.source} (${perm.permission})`,
          });
          await githubClient.postComment(
            state.issueNumber!,
            `✅ Approved by @${action.username}. Moving to Stage ${nextStageIdx + 1}/${state.stages.length}: **${stageLabel}**.`
          );
          if (handlers.setFeatureDescription) {
            await syncFlagsmithDescription(state, "healthy", handlers.setFeatureDescription).catch(() => { });
          }
        } else if (state.status === "running" && !state.stages && state.currentStep < (state.steps || [10, 50, 100]).length) {
          const stepsArr = state.steps || [10, 50, 100];
          const nextStepNum = state.currentStep + 1;
          const nextStep = buildStepConfig(stepsArr, nextStepNum);
          await handlers.patchRollout(
            envApiKey,
            state.experimentId,
            mvOptionId,
            nextStep.rolloutPercentage,
            50.0
          );
          state.currentStep = nextStepNum;
          state.rolloutPercentage = nextStep.rolloutPercentage;
          state.stepStartedAt = new Date().toISOString();
          state.pendingDecision = undefined;
          state.decisionCommentId = undefined;
          state.timeline = appendTimeline(state, {
            actor: action.username,
            source: "github",
            action: `approve:step${nextStepNum}`,
            details: `${action.source} (${perm.permission})`,
          });
          await githubClient.postComment(
            state.issueNumber!,
            `✅ Approved by @${action.username}. Moving to ${nextStep.expectedTreatmentShare}% of users seeing the new version (Step ${nextStepNum}/${stepsArr.length}).`
          );
          if (handlers.setFeatureDescription) {
            await syncFlagsmithDescription(state, "healthy", handlers.setFeatureDescription).catch(() => { });
          }
        } else {
          await githubClient.postComment(
            state.issueNumber!,
            `⚠️ Ignored @${action.username}: \`/approve\` is not valid at current step/stage with status '${state.status}'.`
          );
        }
      } else if (cmd === "partial_kill") {
        if (state.status === "running" && state.pendingPartialTarget) {
          const projectId = parseInt(process.env.FLAGSMITH_PROJECT_ID || "1", 10);
          const updated = await executePartialRollback(state, state.pendingPartialTarget, {
            actor: action.username,
            source: "github",
            auto: false,
            envApiKey,
            projectId,
            mvOptionId,
            handlers,
            githubClient,
            reason: `Human chose partial stop (${action.source}, ${perm.permission})`,
          });
          Object.assign(state, updated);
        } else {
          await githubClient.postComment(
            state.issueNumber!,
            `⚠️ Ignored @${action.username}: no pending per-segment rollback decision.`
          );
        }
      } else if (cmd === "kill") {
        if (state.status === "running" || state.status === "paused" || state.status === "waiting") {
          const shopBase = process.env.DEMO_SHOP_URL?.trim().replace(/\/$/, "");
          const preKillIds = shopBase
            ? await findTreatmentProbeIdentities(`${shopBase}/checkout`).catch(() => [])
            : [];
          await handlers.killExperiment(envApiKey, state.experimentId, mvOptionId, state.rolloutPercentage || 100);
          const patchReturnedAt = Date.now();
          const probePromise =
            shopBase && preKillIds.length > 0
              ? probeTreatmentStopped(`${shopBase}/checkout`, {
                treatmentIds: preKillIds,
                startedAtMs: patchReturnedAt,
                pollIntervalMs: 100,
                timeoutMs: 8000,
              })
              : null;
          const nowKillIso = new Date(patchReturnedAt).toISOString();
          state.status = "killed";
          state.killAppliedAt = nowKillIso;
          if (state.killProposedAt) {
            state.timeToKillMs = Math.max(0, patchReturnedAt - new Date(state.killProposedAt).getTime());
          }
          state.pendingDecision = undefined;
          state.decisionCommentId = undefined;
          state.timeline = appendTimeline(state, {
            actor: action.username,
            source: "github",
            action: "kill",
            details: `${action.source} (${perm.permission})`,
          });
          await githubClient.postComment(
            state.issueNumber!,
            `🛑 Stopped by @${action.username}. New version set to 0% (current version gets 100%). Reply \`/abandon\` to end the experiment on current version, or fix and start a new rollout.`
          );
          saveState(state);
          await triggerPostKillEvidence(state, githubClient);
          const withEvidence = loadState() ?? state;
          const shortLoc = formatCodeLocationShort(withEvidence.evidence?.topCodeLocation?.location);
          await syncRolloutFeatureHealth(withEvidence, {
            handlers,
            status: "unhealthy",
            reasonText: `Stopped by @${action.username}${shortLoc ? ` · ${shortLoc}` : ""}`,
          });
          const finalized = await finalizeRolloutRelease(loadState() ?? withEvidence, "killed", githubClient, {
            handlers,
            probePromise,
          });
          Object.assign(state, finalized);
        } else {
          await githubClient.postComment(
            state.issueNumber!,
            `⚠️ Ignored @${action.username}: rollout is already '${state.status}'.`
          );
        }
      } else if (cmd === "pause") {
        if (state.status === "running") {
          await handlers.pauseExperiment(envApiKey, state.experimentId);
          state.status = "paused";
          state.pauseReason = "manual";
          const decId = await githubClient.postComment(
            state.issueNumber!,
            formatDecisionComment("resume", { pauseReason: `paused by @${action.username}` })
          );
          state.decisionCommentId = decId;
          state.pendingDecision = "resume";
          state.timeline = appendTimeline(state, {
            actor: action.username,
            source: "github",
            action: "pause",
            details: `${action.source} (${perm.permission})`,
          });
          await githubClient.postComment(
            state.issueNumber!,
            state.rolloutMode === "autopilot"
              ? `⏸️ Paused by @${action.username}. Autopilot auto-advancement halted until \`/resume\` (or \`/kill\` / \`/abort\`).`
              : `⏸️ Paused by @${action.username}.`
          );
          if (handlers.setFeatureDescription) {
            await syncFlagsmithDescription(state, "paused", handlers.setFeatureDescription).catch(() => { });
          }
        } else {
          await githubClient.postComment(
            state.issueNumber!,
            `⚠️ Ignored @${action.username}: cannot pause while status is '${state.status}'.`
          );
        }
      } else if (cmd === "resume") {
        if (state.status === "paused") {
          await handlers.startExperiment(envApiKey, state.experimentId);
          state.status = "running";
          state.pauseReason = undefined;
          state.pendingDecision = undefined;
          state.decisionCommentId = undefined;
          state.timeline = appendTimeline(state, {
            actor: action.username,
            source: "github",
            action: "resume",
            details: `${action.source} (${perm.permission})`,
          });
          await githubClient.postComment(
            state.issueNumber!,
            `▶️ Resumed by @${action.username} at Step ${state.currentStep}/3.`
          );
          if (handlers.setFeatureDescription) {
            await syncFlagsmithDescription(state, "healthy", handlers.setFeatureDescription).catch(() => { });
          }
        } else {
          await githubClient.postComment(
            state.issueNumber!,
            `⚠️ Ignored @${action.username}: rollout is not paused (status '${state.status}').`
          );
        }
      } else if (cmd === "ship") {
        const atFinalStage = state.stages?.length
          ? (state.currentStageIndex ?? 0) >= state.stages.length - 1
          : state.currentStep >= (state.steps || [10, 50, 100]).length;
        if (state.status === "running" && atFinalStage) {
          await handlers.completeExperiment(envApiKey, state.experimentId, "variant", mvOptionId);
          state.status = "completed";
          state.pendingDecision = undefined;
          state.decisionCommentId = undefined;
          state.timeline = appendTimeline(state, {
            actor: action.username,
            source: "github",
            action: "ship",
            details: `${action.source} (${perm.permission})`,
          });
          await githubClient.postComment(
            state.issueNumber!,
            `🚀 Shipped by @${action.username}! Experiment completed on new version (100% of users).`
          );
          saveState(state);
          const finalized = await finalizeRolloutRelease(state, "shipped", githubClient, { handlers });
          Object.assign(state, finalized);
        } else {
          await githubClient.postComment(
            state.issueNumber!,
            `⚠️ Rejected @${action.username}: \`/ship\` requires running at Step 3/3 (currently Step ${state.currentStep}, status '${state.status}').`
          );
        }
      } else if (cmd === "abandon") {
        if (state.status !== "completed") {
          await handlers.completeExperiment(envApiKey, state.experimentId, "control");
          state.status = "completed";
          state.pendingDecision = undefined;
          state.decisionCommentId = undefined;
          state.timeline = appendTimeline(state, {
            actor: action.username,
            source: "github",
            action: "abandon",
            details: `${action.source} (${perm.permission})`,
          });
          await githubClient.postComment(
            state.issueNumber!,
            `🧹 Abandoned by @${action.username}. Experiment completed on current version.`
          );
          saveState(state);
          const finalized = await finalizeRolloutRelease(state, "abandoned", githubClient, { handlers });
          Object.assign(state, finalized);
        } else {
          await githubClient.postComment(
            state.issueNumber!,
            `⚠️ Ignored @${action.username}: rollout is already completed.`
          );
        }
      } else if (cmd === "abort") {
        if (state.status !== "completed" && state.status !== "killed") {
          if (state.status === "running" || state.status === "paused") {
            await handlers.killExperiment(envApiKey, state.experimentId, mvOptionId, state.rolloutPercentage || 100);
          }
          const nowAbortIso = new Date().toISOString();
          state.status = "killed";
          state.killAppliedAt = nowAbortIso;
          state.pendingDecision = undefined;
          state.decisionCommentId = undefined;
          state.timeline = appendTimeline(state, {
            actor: action.username,
            source: "github",
            action: "abort",
            details: `${action.source} (${perm.permission})`,
          });
          await githubClient.postComment(
            state.issueNumber!,
            `🛑 Aborted by @${action.username}. New version set to 0% and rollout halted.`
          );
          saveState(state);
          await triggerPostKillEvidence(state, githubClient);
          const finalized = await finalizeRolloutRelease(state, "killed", githubClient, { handlers });
          Object.assign(state, finalized);
        } else {
          await githubClient.postComment(
            state.issueNumber!,
            `⚠️ Ignored @${action.username}: rollout is already '${state.status}'.`
          );
        }
      }
    } catch (err: any) {
      await githubClient.postComment(
        state.issueNumber!,
        `❌ Command \`/${cmd}\` by @${action.username} failed cleanly via Flagsmith CLI: ${err.message}`
      );
    }

    persistIds();
  }

  state.lastGithubPollAt = pollNow;
  state.processedCommentIds = Array.from(processedComments);
  state.processedReactionIds = Array.from(processedReactions);
  saveState(state);
  return state;
}

async function triggerPostKillPropagationProbe(
  state: RolloutState,
  githubClient: GithubRolloutClient | null,
  probePromise: Promise<{ stopped: boolean; elapsedMs: number } | null>
): Promise<void> {
  try {
    const probe = await probePromise;
    if (!probe || !probe.stopped) return;

    const current = loadState();
    const secs = (probe.elapsedMs / 1000).toFixed(2);
    const timeline = current
      ? appendTimeline(current, {
        actor: "nightwatch-probe",
        source: "brake",
        action: "kill_verified_live",
        details: `Treatment stopped reaching live checkout in ${secs}s`,
      })
      : undefined;

    updateState({
      killPropagationMs: probe.elapsedMs,
      ...(timeline ? { timeline } : {}),
    });

    if (githubClient && state.issueNumber) {
      await githubClient.postComment(
        state.issueNumber,
        `⚡ Verified live: treatment stopped reaching users in \`${secs}s\`.`
      );
    }
  } catch {
    // Non-blocking: demo shop may be unreachable in unit test environments
  }
}

async function triggerPostKillEvidence(
  state: RolloutState,
  githubClient: GithubRolloutClient | null,
  brakeData?: BrakeEventData
): Promise<void> {
  if (state.evidencePosted) return;
  try {
    const envApiKey = process.env.FLAGSMITH_CLIENT_KEY || "";
    const started = new Date(state.startedAt);
    const evOpts = {
      guardrailEvents: state.guardrailEvents,
      successEvent: state.successEvent,
      viewEvent: state.viewEvent,
    };
    const rows = await getKillErrorRows(state.featureName, started, envApiKey, 500, state.guardrailEvents);
    const metrics =
      brakeData ??
      (await getBrakeEventsData(state.featureName, started, envApiKey, evOpts).catch(() => null));

    const controlExposed = metrics?.control.exposed ?? state.controlExposed ?? 0;
    const controlErrors = metrics?.control.errors ?? state.controlErrors ?? 0;
    const treatmentExposed = metrics?.treatment.exposed ?? state.treatmentExposed ?? 0;
    const treatmentErrors = metrics?.treatment.errors ?? state.treatmentErrors ?? rows.length;
    const sourceDir = process.env.APP_SOURCE_DIR?.trim() || undefined;

    const latSum = state.latencySummary;
    const latencySummaryLine = latSum
      ? `p95 ${latSum.treatmentP95Ms} ms vs ${latSum.controlP95Ms} ms (${latSum.p95Ratio.toFixed(1)}×), mean ${latSum.treatmentMeanMs} ms vs ${latSum.controlMeanMs} ms`
      : undefined;

    const evidence = buildEvidenceReport({
      rows,
      controlExposed,
      controlErrors,
      treatmentExposed,
      treatmentErrors,
      stepNumber: state.currentStep,
      rolloutPercentage: state.rolloutPercentage,
      stepStartedAt: state.stepStartedAt || state.startedAt,
      sourceDir,
      detectorName: state.triggeredDetector?.name,
      detectorHeadline: state.triggeredDetector?.headline,
      latencySummaryLine,
    });

    updateState({ evidencePosted: true, evidence });
    if (githubClient && state.issueNumber) {
      await githubClient.postComment(state.issueNumber, evidence.markdown);
    }
  } catch (err: any) {
    console.error("[EVIDENCE] Non-blocking evidence builder failed:", err.message);
  }
}

async function syncGithubStatusComment(
  state: RolloutState,
  data: BrakeEventData,
  brakeDecision: BrakeDecision,
  githubClient: GithubRolloutClient | null
): Promise<void> {
  if (!githubClient || !state.issueNumber) return;

  const trtErrRate = data.treatment.exposed > 0 ? data.treatment.errors / data.treatment.exposed : 0;
  const impact = computeImpactMetrics(data.checkoutViews, data.treatment.exposed, trtErrRate);
  const series = state.timeseries || [];
  const errorHistoryControl = series.map((p) => p.controlRate * 100);
  const errorHistoryTreatment = series.map((p) => p.treatmentRate * 100);

  const accelText = state.lastAcceleratorCheck
    ? `Flagsmith results as of ${state.lastAcceleratorCheck.slice(11, 16)} UTC`
    : "Collecting initial window (official refresh every 5 min)";

  const body = formatStatusComment({
    state,
    data,
    brakeDecision,
    usersProtected: impact.usersProtected,
    estimatedErrorsPrevented: impact.estimatedErrorsPrevented,
    acceleratorSummary: accelText,
    errorHistoryControl,
    errorHistoryTreatment,
  });

  const { commentId, updated } = await githubClient.upsertStatusComment(
    state.issueNumber,
    state.statusCommentId,
    state.lastStatusBody,
    body
  );
  if (updated) {
    updateState({ statusCommentId: commentId, lastStatusBody: body });
  }
}

/**
 * Execute a single cycle of the 30-second Brake check.
 */
export async function executeBrakeCycle(
  state: RolloutState,
  githubClient: GithubRolloutClient | null = createGithubClientFromEnv(),
  options?: { handlers?: FlagsmithActionHandlers; eventData?: BrakeEventData }
): Promise<BrakeDecision> {
  const actionHandlers = options?.handlers ?? defaultFlagsmithHandlers;
  const config = getDefaultRulesConfig();
  try {
    const fileCfg = loadNightwatchConfig();
    if (fileCfg.detection) {
      config.DETECTION = { ...fileCfg.detection, ...(config.DETECTION ?? {}) };
    }
  } catch {
    // fallback safely to default thresholds if config file is missing/unreadable during brake cycle
  }
  const isAutopilot = state.rolloutMode === "autopilot" && Boolean(state.planApproved);
  if (isAutopilot) {
    config.AUTO_KILL = true;
  }
  const envApiKey = process.env.FLAGSMITH_CLIENT_KEY || "";
  const mvOptionId = state.mvOptionId ?? parseInt(process.env.FLAGSMITH_MV_OPTION_ID || "1", 10);

  const startedAt = new Date(state.startedAt);
  const evOpts = {
    guardrailEvents: state.guardrailEvents,
    successEvent: state.successEvent,
    viewEvent: state.viewEvent,
    latencyEvent: config.DETECTION?.latencyEvent,
    segmentTraits: config.DETECTION?.segmentTraits,
    excludedSegmentRules: getExcludedSegmentRules(state),
  };
  const data =
    options?.eventData ?? (await getBrakeEventsData(state.featureName, startedAt, envApiKey, evOpts));

  const decision = evaluateBrakeRules(
    {
      control: data.control,
      treatment: data.treatment,
      checkoutViews: data.checkoutViews,
      windows: data.windows,
      consecutiveKillBreaches: state.consecutiveKillBreaches || 0,
      controlFingerprints: data.controlFingerprints,
      treatmentFingerprints: data.treatmentFingerprints,
      segmentStats: data.segmentStats,
      controlLatencies: data.controlLatencies,
      treatmentLatencies: data.treatmentLatencies,
      browserErrorUsers: data.browserErrorUsers,
      detectorBreaches: state.detectorBreaches,
    },
    config
  );

  const ctrlErrRate = data.control.exposed > 0 ? data.control.errors / data.control.exposed : 0;
  const trtErrRate = data.treatment.exposed > 0 ? data.treatment.errors / data.treatment.exposed : 0;
  const impact = computeImpactMetrics(data.checkoutViews, data.treatment.exposed, trtErrRate);
  const cohortInfo =
    data.treatmentCohort &&
      (data.treatmentCohort.guestErrors > 0 || data.treatmentCohort.authenticatedErrors > 0)
      ? ` | Cohort Errors: guest=${data.treatmentCohort.guestErrors}, auth=${data.treatmentCohort.authenticatedErrors}`
      : "";

  const ts = new Date().toISOString();
  const elapsedMin = Math.max(0.01, (Date.now() - startedAt.getTime()) / 60000);
  const etaMinutes = estimateTimeToDecisionMinutes(
    data.control.exposed,
    data.treatment.exposed,
    elapsedMin,
    config.MIN_IDENTITIES_PER_VARIANT
  );

  console.log(
    `[${ts}] [BRAKE 30s] Feature: ${state.featureName} | Step: ${state.currentStep} (${state.rolloutPercentage}%) | Control: ${data.control.exposed} (err: ${data.control.errors}, chk: ${data.control.checkouts}) | Treatment: ${data.treatment.exposed} (err: ${data.treatment.errors}, chk: ${data.treatment.checkouts}) | Users Protected: ${impact.usersProtected} (${impact.protectedPercentage}%, est. ${impact.estimatedErrorsPrevented} errors prevented)${cohortInfo}`
  );

  const nextSeries = [
    ...(state.timeseries || []),
    {
      timestamp: ts,
      controlRate: ctrlErrRate,
      treatmentRate: trtErrRate,
      step: state.currentStep,
      event: decision.type !== "NONE" ? decision.type : undefined,
    },
  ].slice(-500);

  let firstBreachAt = state.firstBreachAt;
  if (!firstBreachAt && decision.consecutiveKillBreaches === 1) {
    firstBreachAt = ts;
  }

  let latestState = updateState({
    timeseries: nextSeries,
    controlExposed: data.control.exposed,
    controlErrors: data.control.errors,
    controlCheckouts: data.control.checkouts,
    treatmentExposed: data.treatment.exposed,
    treatmentErrors: data.treatment.errors,
    treatmentCheckouts: data.treatment.checkouts,
    checkoutViews: data.checkoutViews,
    usersHarmed: computeUsersHarmed(data.treatment.errors),
    usersProtected: impact.usersProtected,
    protectedPercentage: impact.protectedPercentage,
    estimatedErrorsPrevented: impact.estimatedErrorsPrevented,
    cohortBreakdown: data.treatmentCohort
      ? {
        guestErrors: data.treatmentCohort.guestErrors,
        authenticatedErrors: data.treatmentCohort.authenticatedErrors,
      }
      : undefined,
    gateChecklist: decision.details?.gateChecklist,
    detectorBreaches: decision.details?.detectorBreaches,
    ...(decision.details?.detector ? { triggeredDetector: decision.details.detector } : {}),
    ...(decision.details?.latencySummary ? { latencySummary: decision.details.latencySummary } : {}),
    timeToDecisionMinutes: etaMinutes,
    firstBreachAt,
  });

  if (decision.type === "KILL_TRIGGERED") {
    console.log(`[${new Date().toISOString()}] [BRAKE] ${decision.message}`);
    const failingSeg = decision.details?.failingSegment;
    const alreadyRolledBack = Boolean(
      failingSeg &&
      (latestState.partialRollbacks || []).some(
        (r) => r.trait === failingSeg.trait && r.value === failingSeg.value
      )
    );
    const canAutoPartialStop = Boolean(
      decision.details?.detector?.id === "segment" &&
      failingSeg &&
      !alreadyRolledBack &&
      failingSeg.confidence >= failingSeg.bonferroniThreshold
    );

    if (canAutoPartialStop && failingSeg) {
      try {
        const projectId = parseInt(process.env.FLAGSMITH_PROJECT_ID || "1", 10);
        latestState = await executePartialRollback(
          latestState,
          {
            trait: failingSeg.trait,
            value: failingSeg.value,
            humanLabel: failingSeg.humanLabel,
            confidence: failingSeg.confidence,
            bonferroniThreshold: failingSeg.bonferroniThreshold,
            controlExposed: failingSeg.controlExposed,
            controlErrors: failingSeg.controlErrors,
            treatmentExposed: failingSeg.treatmentExposed,
            treatmentErrors: failingSeg.treatmentErrors,
          },
          {
            actor: isAutopilot ? "nightwatch-autopilot" : "nightwatch-brake",
            source: "brake",
            auto: true,
            envApiKey,
            projectId,
            mvOptionId,
            handlers: actionHandlers,
            githubClient,
            reason: formatBrakeHealthReason({
              decision,
              state: latestState,
              controlRate: ctrlErrRate,
              treatmentRate: trtErrRate,
            }),
          }
        );
      } catch (err: any) {
        console.error(`[${new Date().toISOString()}] [BRAKE] Partial rollback failed, keeping rollout guarded:`, err.message);
      }
      try {
        await syncGithubStatusComment(latestState, data, decision, githubClient);
      } catch { }
      return decision;
    }

    try {
      const shopBase = process.env.DEMO_SHOP_URL?.trim().replace(/\/$/, "");
      const preKillIds = shopBase
        ? await findTreatmentProbeIdentities(`${shopBase}/checkout`).catch(() => [])
        : [];
      await actionHandlers.killExperiment(envApiKey, state.experimentId, mvOptionId, state.rolloutPercentage);
      const patchReturnedAt = Date.now();
      const probePromise =
        shopBase && preKillIds.length > 0
          ? probeTreatmentStopped(`${shopBase}/checkout`, {
            treatmentIds: preKillIds,
            startedAtMs: patchReturnedAt,
            pollIntervalMs: 100,
            timeoutMs: 8000,
          })
          : null;
      const killIso = new Date(patchReturnedAt).toISOString();
      const timeToDetectMs = firstBreachAt
        ? Math.max(0, patchReturnedAt - new Date(firstBreachAt).getTime())
        : undefined;
      const confPct = Math.round((decision.details?.chanceControlBeatsTreatmentOnError ?? 0.95) * 100);
      console.log(`[${killIso}] [BRAKE] Executed kill through Flagsmith CLI: treatment weight set to 0%.`);
      latestState = updateState({
        status: "killed",
        consecutiveKillBreaches: decision.consecutiveKillBreaches,
        lastBrakeCheck: killIso,
        lastBrakeAction: "KILL_TRIGGERED",
        killProposedAt: latestState.killProposedAt || killIso,
        killAppliedAt: killIso,
        timeToDetectMs,
        timeToKillMs: 0,
        pendingDecision: undefined,
        timeline: appendTimeline(latestState, {
          actor: isAutopilot ? "nightwatch-autopilot" : "nightwatch-brake",
          source: "brake",
          action: isAutopilot ? "auto_kill" : "kill_triggered",
          details: decision.message,
        }),
      });
      if (githubClient && latestState.issueNumber) {
        const msg = isAutopilot
          ? [
            `🛑 **Autopilot Auto-Stopped** (new version set to **0%**, current version gets 100%)`,
            `Evidence: New version errors ${(trtErrRate * 100).toFixed(1)}% (${data.treatment.errors}/${data.treatment.exposed}) vs Current version ${(ctrlErrRate * 100).toFixed(1)}% (${data.control.errors}/${data.control.exposed}) · ${confPct}% sure · 2/2 consecutive safety checks · Users protected: ${impact.usersProtected.toLocaleString("en-US")} (${impact.protectedPercentage.toFixed(1)}%).`,
          ].join("\n")
          : `🛑 Auto-stopped by Parachute safety check (AUTO_KILL=true): new version set to 0%. Reply \`/abandon\` to complete on current version.`;
        await githubClient.postComment(latestState.issueNumber, msg);
      }
      await triggerPostKillEvidence(latestState, githubClient, data);
      const afterEvidence = loadState() ?? latestState;
      latestState = await syncRolloutFeatureHealth(afterEvidence, {
        handlers: actionHandlers,
        status: "unhealthy",
        reasonText: formatBrakeHealthReason({
          decision,
          state: afterEvidence,
          controlRate: ctrlErrRate,
          treatmentRate: trtErrRate,
        }),
      });
      latestState = await finalizeRolloutRelease(latestState, "killed", githubClient, {
        handlers: actionHandlers,
        probePromise,
      });
    } catch (err: any) {
      console.error(`[${new Date().toISOString()}] [BRAKE] Failed to execute kill through Flagsmith CLI:`, err.message);
      latestState = updateState({
        consecutiveKillBreaches: decision.consecutiveKillBreaches,
        lastBrakeCheck: new Date().toISOString(),
        lastBrakeAction: "KILL_TRIGGERED_FAILED",
      });
    }
  } else if (decision.type === "KILL_PROPOSED") {
    const proposedIso = new Date().toISOString();
    console.log(`[${proposedIso}] [BRAKE] ${decision.message}`);
    let decisionCommentId = latestState.decisionCommentId;
    let pendingDecision = latestState.pendingDecision;
    let pendingPartialTarget = latestState.pendingPartialTarget;
    const killProposedAt = latestState.killProposedAt || proposedIso;
    const timeToDetectMs =
      latestState.timeToDetectMs ??
      (firstBreachAt ? Math.max(0, new Date(killProposedAt).getTime() - new Date(firstBreachAt).getTime()) : undefined);

    const failingSeg = decision.details?.failingSegment;
    const isSegmentProposal = Boolean(
      decision.details?.detector?.id === "segment" && failingSeg
    );

    if (isSegmentProposal && failingSeg) {
      pendingPartialTarget = {
        trait: failingSeg.trait,
        value: failingSeg.value,
        humanLabel: failingSeg.humanLabel,
        confidence: failingSeg.confidence,
        bonferroniThreshold: failingSeg.bonferroniThreshold,
        controlExposed: failingSeg.controlExposed,
        controlErrors: failingSeg.controlErrors,
        treatmentExposed: failingSeg.treatmentExposed,
        treatmentErrors: failingSeg.treatmentErrors,
      };
      if (githubClient && latestState.issueNumber && latestState.pendingDecision !== "partial_kill_proposed") {
        const segTrtPct =
          failingSeg.treatmentExposed > 0
            ? `${((failingSeg.treatmentErrors / failingSeg.treatmentExposed) * 100).toFixed(1)}%`
            : "0.0%";
        const segCtrlPct =
          failingSeg.controlExposed > 0
            ? `${((failingSeg.controlErrors / failingSeg.controlExposed) * 100).toFixed(1)}%`
            : "0.0%";
        decisionCommentId = await githubClient.postComment(
          latestState.issueNumber,
          formatDecisionComment("partial_kill_proposed", {
            segmentLabel: failingSeg.humanLabel,
            segmentTrait: failingSeg.trait,
            segmentValue: failingSeg.value,
            controlErrorPct: segCtrlPct,
            treatmentErrorPct: segTrtPct,
            confidencePct: Math.round(failingSeg.confidence * 100),
          })
        );
      }
      pendingDecision = "partial_kill_proposed";
    } else if (githubClient && latestState.issueNumber && latestState.pendingDecision !== "kill_proposed") {
      const confPct = Math.round((decision.details?.chanceControlBeatsTreatmentOnError ?? 0.95) * 100);
      const guestErrors = data.treatmentCohort?.guestErrors ?? 0;
      const cohortNote =
        guestErrors > 0 && data.treatment.errors > 0
          ? `${Math.round((guestErrors / data.treatment.errors) * 100)}% of errors in \`guest\` cohort`
          : undefined;
      decisionCommentId = await githubClient.postComment(
        latestState.issueNumber,
        formatDecisionComment("kill_proposed", {
          controlErrorPct: `${(ctrlErrRate * 100).toFixed(1)}%`,
          treatmentErrorPct: `${(trtErrRate * 100).toFixed(1)}%`,
          confidencePct: confPct,
          cohortNote,
        })
      );
      pendingDecision = "kill_proposed";
    }

    latestState = updateState({
      consecutiveKillBreaches: decision.consecutiveKillBreaches,
      lastBrakeCheck: proposedIso,
      lastBrakeAction: "KILL_PROPOSED",
      killProposedAt,
      timeToDetectMs,
      decisionCommentId,
      pendingDecision,
      pendingPartialTarget,
    });
    latestState = await syncRolloutFeatureHealth(latestState, {
      handlers: actionHandlers,
      status: "unhealthy",
      reasonText: formatBrakeHealthReason({
        decision,
        state: latestState,
        controlRate: ctrlErrRate,
        treatmentRate: trtErrRate,
      }),
    });
  } else if (
    decision.type === "PAUSE_NOT_YOUR_FAULT" ||
    decision.type === "PAUSE_SRM_ALARM" ||
    decision.type === "PAUSE_CHECKOUT_DROP"
  ) {
    const labelMap = {
      PAUSE_NOT_YOUR_FAULT: ["not your fault", "not_your_fault", "PAUSE_NOT_YOUR_FAULT"],
      PAUSE_SRM_ALARM: ["SRM alarm", "srm_alarm", "PAUSE_SRM_ALARM"],
      PAUSE_CHECKOUT_DROP: ["checkout drop", "checkout_drop", "PAUSE_CHECKOUT_DROP"],
    } as const;
    const [logLabel, pauseReason, actionKey] = labelMap[decision.type];

    console.log(`[${new Date().toISOString()}] [BRAKE] PAUSE (${logLabel}): ${decision.message}`);
    try {
      await actionHandlers.pauseExperiment(envApiKey, state.experimentId);
      let decisionCommentId = latestState.decisionCommentId;
      if (githubClient && latestState.issueNumber) {
        decisionCommentId = await githubClient.postComment(
          latestState.issueNumber,
          formatDecisionComment("resume", { pauseReason: decision.message })
        );
      }
      latestState = updateState({
        status: "paused",
        pauseReason,
        consecutiveKillBreaches: 0,
        lastBrakeCheck: new Date().toISOString(),
        lastBrakeAction: actionKey,
        decisionCommentId,
        pendingDecision: "resume",
        timeline: appendTimeline(latestState, {
          actor: "nightwatch-brake",
          source: "brake",
          action: actionKey.toLowerCase(),
          details: decision.message,
        }),
      });
      if (actionHandlers.setFeatureDescription) {
        await syncFlagsmithDescription(latestState, "paused", actionHandlers.setFeatureDescription).catch(() => { });
        latestState = updateState({ lastFlagDescription: latestState.lastFlagDescription });
      }
    } catch (err: any) {
      console.error(`[${new Date().toISOString()}] [BRAKE] Failed to pause via Flagsmith CLI:`, err.message);
      latestState = updateState({
        consecutiveKillBreaches: 0,
        lastBrakeCheck: new Date().toISOString(),
        lastBrakeAction: `${actionKey}_FAILED`,
      });
    }
    latestState = await syncRolloutFeatureHealth(latestState, {
      handlers: actionHandlers,
      status: "unhealthy",
      reasonText: formatBrakeHealthReason({
        decision,
        state: latestState,
        controlRate: ctrlErrRate,
        treatmentRate: trtErrRate,
      }),
    });
  } else {
    latestState = updateState({
      consecutiveKillBreaches: decision.consecutiveKillBreaches,
      lastBrakeCheck: new Date().toISOString(),
    });
    const dBreaches = decision.details?.detectorBreaches;
    const activeEarlyBreach = Math.max(
      decision.consecutiveKillBreaches || 0,
      dBreaches?.errorRate || 0,
      dBreaches?.newErrorType || 0,
      dBreaches?.segment || 0,
      dBreaches?.latency || 0
    );
    if (activeEarlyBreach > 0) {
      latestState = await syncRolloutFeatureHealth(latestState, {
        handlers: actionHandlers,
        status: "unhealthy",
        reasonText: formatBrakeHealthReason({
          decision,
          state: latestState,
          controlRate: ctrlErrRate,
          treatmentRate: trtErrRate,
          earlyCheckNumber: activeEarlyBreach,
        }),
      });
    } else if (latestState.lastHealthStatus === "unhealthy" && latestState.status === "running") {
      latestState = await syncRolloutFeatureHealth(latestState, {
        handlers: actionHandlers,
        status: "healthy",
        reasonText: "Recovered: guardrail error and latency checks normal",
      });
    }
  }

  try {
    await syncGithubStatusComment(latestState, data, decision, githubClient);
  } catch (err: any) {
    console.error(`[${new Date().toISOString()}] [GITHUB] Failed to update status comment:`, err.message);
  }

  return decision;
}

async function fetchOfficialFlagsmithMetrics(
  envApiKey: string,
  experimentId: number
): Promise<{ control: { exposed: number; errors: number; checkouts: number }; treatment: { exposed: number; errors: number; checkouts: number }; asOf?: string } | null> {
  const apiUrl = process.env.FLAGSMITH_API_URL || "http://localhost:8000/api/v1/";
  const token = process.env.FLAGSMITH_MASTER_API_KEY || process.env.FLAGSMITH_USER_TOKEN;
  if (!token) return null;

  try {
    await refreshExperimentResults(envApiKey, experimentId);
  } catch {
    // Rate limited (5 min cooldown) or transient error: continue reading cached official results
  }

  try {
    const client = new FlagsmithApiClient({ apiUrl, token });
    const res = await client.getResults(envApiKey, experimentId);
    const metrics = res?.results?.payload?.metrics;
    if (!Array.isArray(metrics) || metrics.length === 0) {
      return null;
    }

    const errMetricId = parseInt(process.env.FLAGSMITH_METRIC_ERROR_ID || "1", 10);
    const chkMetricId = parseInt(process.env.FLAGSMITH_METRIC_CHECKOUT_ID || "2", 10);
    const errRow = metrics.find((m: any) => m.metric_id === errMetricId);
    const chkRow = metrics.find((m: any) => m.metric_id === chkMetricId);
    if (!errRow && !chkRow) return null;

    const baseRow = errRow || chkRow;
    const ctrlN = baseRow?.variants?.control?.n ?? 0;
    const trtN = baseRow?.variants?.treatment?.n ?? 0;

    return {
      control: {
        exposed: ctrlN,
        errors: errRow?.variants?.control?.sum ?? 0,
        checkouts: chkRow?.variants?.control?.sum ?? 0,
      },
      treatment: {
        exposed: trtN,
        errors: errRow?.variants?.treatment?.sum ?? 0,
        checkouts: chkRow?.variants?.treatment?.sum ?? 0,
      },
      asOf: res?.results?.as_of,
    };
  } catch {
    return null;
  }
}

/**
 * Execute a single cycle of the 5-minute Accelerator check using official Flagsmith results.
 */
export async function executeAcceleratorCycle(
  state: RolloutState,
  brakeDecision: BrakeDecision,
  githubClient: GithubRolloutClient | null = createGithubClientFromEnv(),
  options?: {
    handlers?: FlagsmithActionHandlers;
    officialMetrics?: {
      control: { exposed: number; errors: number; checkouts: number };
      treatment: { exposed: number; errors: number; checkouts: number };
      asOf?: string;
    } | null;
    rawMetrics?: BrakeEventData;
    nowMs?: number;
  }
): Promise<AcceleratorDecision> {
  if (state.status !== "running") {
    return {
      readyForApproval: false,
      canAdvanceAutomatically: false,
      reason: `Rollout status is '${state.status}'; accelerator halted.`,
    };
  }
  if (state.rolloutMode === "autopilot" && !state.planApproved) {
    return {
      readyForApproval: false,
      canAdvanceAutomatically: false,
      reason: "Autopilot plan approval required before any step.",
    };
  }

  const actionHandlers = options?.handlers ?? defaultFlagsmithHandlers;
  const baseConfig = getDefaultRulesConfig();
  const config =
    state.holdMinutes !== undefined ? { ...baseConfig, HOLD_MINUTES: state.holdMinutes } : baseConfig;
  const envApiKey = process.env.FLAGSMITH_CLIENT_KEY || "";
  const mvOptionId = state.mvOptionId ?? parseInt(process.env.FLAGSMITH_MV_OPTION_ID || "1", 10);
  const startedAt = new Date(state.startedAt);
  const stepsArr = state.steps || [10, 50, 100];
  const totalSteps = stepsArr.length;

  const evOpts = {
    guardrailEvents: state.guardrailEvents,
    successEvent: state.successEvent,
    viewEvent: state.viewEvent,
    excludedSegmentRules: getExcludedSegmentRules(state),
  };
  const rawData =
    options?.rawMetrics ?? (await getBrakeEventsData(state.featureName, startedAt, envApiKey, evOpts));
  const rawReady =
    rawData.control.exposed >= config.MIN_IDENTITIES_PER_VARIANT &&
    rawData.treatment.exposed >= config.MIN_IDENTITIES_PER_VARIANT;

  const hasStages = Boolean(state.stages && state.stages.length > 0);
  const curStageIdx = state.currentStageIndex ?? 0;
  const curStage = hasStages ? state.stages![curStageIdx] : undefined;
  const isSegmentStage = curStage?.kind === "segment";

  const official =
    options?.officialMetrics !== undefined
      ? options.officialMetrics
      : !isSegmentStage && rawReady
        ? await fetchOfficialFlagsmithMetrics(envApiKey, state.experimentId)
        : null;

  const officialPopulated =
    official && (official.control.exposed > 0 || official.treatment.exposed > 0) ? official : null;
  const metricsSource = officialPopulated ?? rawData;
  const sourceLabel = isSegmentStage
    ? `Segment stage (${curStage!.name})`
    : officialPopulated
      ? "Flagsmith official results"
      : "Postgres verified telemetry";

  const stageConfig =
    curStage?.holdMinutes !== undefined ? { ...config, HOLD_MINUTES: curStage.holdMinutes } : config;
  const stepStartedAt = new Date(state.stageStartedAt || state.stepStartedAt || state.startedAt);
  const nowMs = options?.nowMs ?? Date.now();
  const holdMinutesElapsed = (nowMs - stepStartedAt.getTime()) / (1000 * 60);

  const decision = evaluateAcceleratorRules(
    {
      control: metricsSource.control,
      treatment: metricsSource.treatment,
      holdMinutesElapsed,
      brakeDecision,
      isSegmentStage,
    },
    stageConfig
  );

  const checkTs = (officialPopulated && officialPopulated.asOf) || new Date(nowMs).toISOString();

  if (decision.readyForApproval) {
    const rw = evaluateReleaseWindow(state.releaseWindows, new Date(nowMs));
    if (!rw.allowed) {
      const blockKey = `${rw.matchedRuleKey || "blocked"}:${hasStages ? (curStageIdx ?? 0) : state.currentStep}`;
      let posted = state.windowBlockedNoticeKey === blockKey;
      if (!posted && githubClient && state.issueNumber) {
        await githubClient.postComment(
          state.issueNumber,
          `⏸️ **Ramp waiting (outside release window)** — ${rw.reason} (local time: ${rw.currentLocalTime}; resumes ${rw.nextOpenSummary}). Safety brake remains active 24/7.`
        );
        posted = true;
      }
      updateState({
        lastAcceleratorCheck: checkTs,
        lastAcceleratorAction: "WAITING_RELEASE_WINDOW",
        ...(posted ? { windowBlockedNoticeKey: blockKey } : {}),
      });
      return decision;
    }
    if (state.windowBlockedNoticeKey) {
      updateState({ windowBlockedNoticeKey: undefined });
    }

    const evidenceStr = isSegmentStage
      ? `Stage '${curStage!.name}' (${curStage!.segment || `${curStage!.trait}=${curStage!.value}`}) · Hold ${holdMinutesElapsed.toFixed(1)}m ≥ ${stageConfig.HOLD_MINUTES}m · No brake alarm`
      : `Control ${metricsSource.control.exposed} (${metricsSource.control.errors} err, ${metricsSource.control.checkouts} chk) · Treatment ${metricsSource.treatment.exposed} (${metricsSource.treatment.errors} err, ${metricsSource.treatment.checkouts} chk) · Hold ${holdMinutesElapsed.toFixed(1)}m ≥ ${stageConfig.HOLD_MINUTES}m · No brake alarm (${sourceLabel})`;
    const isAutopilot = state.rolloutMode === "autopilot" && Boolean(state.planApproved);

    if (hasStages && curStage) {
      const hasNextStage = curStageIdx + 1 < state.stages!.length;
      if (hasNextStage) {
        const nextStageIdx = curStageIdx + 1;
        const nextStage = state.stages![nextStageIdx];
        const canAutoAdvance =
          nextStage.approval === "auto" &&
          (state.rolloutMode !== "autopilot" || Boolean(state.planApproved));

        if (canAutoAdvance) {
          const projectId = parseInt(process.env.FLAGSMITH_PROJECT_ID || "1", 10);
          const stageLabel = await enterStageInRollout(state, nextStageIdx, {
            envApiKey,
            projectId,
            mvOptionId,
            handlers: actionHandlers,
          });
          let advanced = updateState({
            currentStageIndex: state.currentStageIndex,
            currentStep: state.currentStep,
            rolloutPercentage: state.rolloutPercentage,
            stageStartedAt: state.stageStartedAt,
            stepStartedAt: state.stepStartedAt,
            flagsmithCleanup: state.flagsmithCleanup,
            pendingDecision: undefined,
            decisionCommentId: undefined,
            lastAcceleratorCheck: checkTs,
            lastAcceleratorAction: `AUTO_ADVANCED_STAGE_${nextStageIdx + 1}`,
            timeline: appendTimeline(state, {
              actor: isAutopilot ? "nightwatch-autopilot" : "nightwatch-stage",
              source: "accelerator",
              action: `auto_advance:stage${nextStageIdx + 1}`,
              details: `${stageLabel} · ${evidenceStr}`,
            }),
          });
          if (actionHandlers.setFeatureDescription) {
            await syncFlagsmithDescription(advanced, "healthy", actionHandlers.setFeatureDescription).catch(() => { });
            advanced = updateState({ lastFlagDescription: advanced.lastFlagDescription });
          }
          if (githubClient && state.issueNumber) {
            await githubClient.postComment(
              state.issueNumber,
              `🚀 **Auto-Advanced** → **Stage ${nextStageIdx + 1}/${state.stages!.length}: ${stageLabel}**\nEvidence: ${evidenceStr}`
            );
          }
          return decision;
        }

        const nextLabel = formatStageSummary(nextStage);
        let decisionCommentId = state.decisionCommentId;
        if (githubClient && state.issueNumber && state.pendingDecision !== "approve_step") {
          decisionCommentId = await githubClient.postComment(
            state.issueNumber,
            formatDecisionComment("approve_step", { stageLabel: nextLabel })
          );
        }
        const pendingDecision: RolloutState["pendingDecision"] = "approve_step";
        updateState({
          lastAcceleratorCheck: checkTs,
          lastAcceleratorAction: `READY_STAGE_${nextStageIdx + 1}`,
          decisionCommentId,
          pendingDecision,
        });
        return decision;
      }

      const canAutoShip =
        state.shipMode === "auto" &&
        (state.rolloutMode === "autopilot" ? Boolean(state.planApproved) : curStage.approval === "auto");
      if (canAutoShip) {
        await actionHandlers.completeExperiment(envApiKey, state.experimentId, "variant", mvOptionId);
        updateState({
          status: "completed",
          pendingDecision: undefined,
          decisionCommentId: undefined,
          lastAcceleratorCheck: checkTs,
          lastAcceleratorAction: "AUTO_SHIPPED",
          timeline: appendTimeline(state, {
            actor: isAutopilot ? "nightwatch-autopilot" : "nightwatch-stage",
            source: "accelerator",
            action: "auto_ship",
            details: evidenceStr,
          }),
        });
        if (githubClient && state.issueNumber) {
          await githubClient.postComment(
            state.issueNumber,
            `🎉 **Auto-Shipped** (100% to new version via \`complete/\`; \`ship: auto\`)\nEvidence: ${evidenceStr}`
          );
        }
        await finalizeRolloutRelease(state, "shipped", githubClient, { handlers: actionHandlers });
        return decision;
      }

      let decisionCommentId = state.decisionCommentId;
      let pendingDecision = state.pendingDecision;
      if (githubClient && state.issueNumber && state.pendingDecision !== "ship") {
        decisionCommentId = await githubClient.postComment(state.issueNumber, formatDecisionComment("ship"));
        pendingDecision = "ship";
      }
      updateState({
        lastAcceleratorCheck: checkTs,
        lastAcceleratorAction: "READY_TO_SHIP",
        decisionCommentId,
        pendingDecision,
      });
      return decision;
    }

    if (isAutopilot && state.currentStep < totalSteps) {
      const nextStepNum = state.currentStep + 1;
      const nextStep = buildStepConfig(stepsArr, nextStepNum);
      await actionHandlers.patchRollout(
        envApiKey,
        state.experimentId,
        mvOptionId,
        nextStep.rolloutPercentage,
        50.0
      );
      const stepIso = new Date(nowMs).toISOString();
      let advanced = updateState({
        currentStep: nextStepNum,
        rolloutPercentage: nextStep.rolloutPercentage,
        stepStartedAt: stepIso,
        pendingDecision: undefined,
        decisionCommentId: undefined,
        lastAcceleratorCheck: checkTs,
        lastAcceleratorAction: `AUTO_ADVANCED_STEP_${nextStepNum}`,
        timeline: appendTimeline(state, {
          actor: "nightwatch-autopilot",
          source: "accelerator",
          action: `auto_advance:step${nextStepNum}`,
          details: evidenceStr,
        }),
      });
      if (actionHandlers.setFeatureDescription) {
        await syncFlagsmithDescription(advanced, "healthy", actionHandlers.setFeatureDescription).catch(() => { });
        advanced = updateState({ lastFlagDescription: advanced.lastFlagDescription });
      }
      console.log(
        `[AUTOPILOT] Advanced Step ${state.currentStep} -> Step ${nextStepNum} (${nextStep.expectedTreatmentShare}% treatment). ${evidenceStr}`
      );
      if (githubClient && state.issueNumber) {
        await githubClient.postComment(
          state.issueNumber,
          `🚀 **Autopilot Auto-Advanced** → **Step ${nextStepNum}/3 (${nextStep.expectedTreatmentShare}% of users see the new version)**\nEvidence: ${evidenceStr}`
        );
      }
      return decision;
    }

    if (isAutopilot && state.currentStep >= totalSteps && state.shipMode === "auto") {
      await actionHandlers.completeExperiment(envApiKey, state.experimentId, "variant", mvOptionId);
      updateState({
        status: "completed",
        pendingDecision: undefined,
        decisionCommentId: undefined,
        lastAcceleratorCheck: checkTs,
        lastAcceleratorAction: "AUTO_SHIPPED",
        timeline: appendTimeline(state, {
          actor: "nightwatch-autopilot",
          source: "accelerator",
          action: "auto_ship",
          details: evidenceStr,
        }),
      });
      console.log(`[AUTOPILOT] Auto-shipped 100% to treatment (ship: auto). ${evidenceStr}`);
      if (githubClient && state.issueNumber) {
        await githubClient.postComment(
          state.issueNumber,
          `🎉 **Autopilot Auto-Shipped** (100% to new version via \`complete/\`; \`ship: auto\`)\nEvidence: ${evidenceStr}`
        );
      }
      await finalizeRolloutRelease(state, "shipped", githubClient, { handlers: actionHandlers });
      return decision;
    }

    console.log(
      `[ACCELERATOR] Step ${state.currentStep} is healthy! Hold time satisfied (${holdMinutesElapsed.toFixed(1)}m >= ${config.HOLD_MINUTES}m). Ready to advance to Step ${state.currentStep + 1}. Awaiting human approval.`
    );

    const targetDecision: RolloutState["pendingDecision"] =
      state.currentStep >= totalSteps ? "ship" : "approve_step";
    let decisionCommentId = state.decisionCommentId;
    let pendingDecision = state.pendingDecision;

    if (githubClient && state.issueNumber && state.pendingDecision !== targetDecision) {
      if (targetDecision === "ship") {
        decisionCommentId = await githubClient.postComment(
          state.issueNumber,
          formatDecisionComment("ship")
        );
      } else {
        const nextStep = buildStepConfig(stepsArr, state.currentStep + 1);
        decisionCommentId = await githubClient.postComment(
          state.issueNumber,
          formatDecisionComment("approve_step", {
            stepNumber: state.currentStep + 1,
            treatmentShare: nextStep.expectedTreatmentShare,
          })
        );
      }
      pendingDecision = targetDecision;
    }

    updateState({
      lastAcceleratorCheck: checkTs,
      lastAcceleratorAction: "READY_FOR_APPROVAL",
      decisionCommentId,
      pendingDecision,
    });
  } else {
    console.log(`[ACCELERATOR] Step ${state.currentStep}: ${decision.reason}`);
    updateState({
      lastAcceleratorCheck: checkTs,
      lastAcceleratorAction: "NOT_READY",
    });
  }

  return decision;
}

export async function pollPendingCleanupPrs(
  githubClient: GithubRolloutClient,
  archiveFn: typeof archiveFeature = archiveFeature
): Promise<void> {
  if (typeof githubClient.getPullRequestStatus !== "function") return;
  const current = loadState();
  if (!current) return;

  const projectId = parseInt(process.env.FLAGSMITH_PROJECT_ID || "1", 10);
  const candidates: RolloutState[] = [
    current,
    ...(current.history ?? []),
  ];

  let dirty = false;
  for (const item of candidates) {
    if (!item.cleanupPr || item.cleanupPr.archived) continue;
    try {
      const prStatus = await githubClient.getPullRequestStatus(item.cleanupPr.number);
      if (prStatus.merged) {
        const fId = item.featureId ?? parseInt(process.env.FLAGSMITH_FEATURE_ID || "1", 10);
        await archiveFn(projectId, fId);
        const nowIso = new Date().toISOString();
        item.cleanupPr.merged = true;
        item.cleanupPr.mergedBy = prStatus.mergedBy;
        item.cleanupPr.archived = true;
        item.cleanupPr.archivedAt = nowIso;
        item.timeline = [
          ...(item.timeline || []),
          {
            timestamp: nowIso,
            actor: prStatus.mergedBy || "human",
            source: "github",
            action: "archive_flag",
            details: `Cleanup PR #${prStatus.number} merged by @${prStatus.mergedBy || "human"}; archived '${item.featureName}' via Flagsmith CLI`,
          },
        ];
        dirty = true;
        if (item.issueNumber) {
          await githubClient
            .postComment(
              item.issueNumber,
              `🗄️ Cleanup PR [#${prStatus.number}](${prStatus.url}) merged${prStatus.mergedBy ? ` by @${prStatus.mergedBy}` : ""}. Archived flag \`${item.featureName}\` in Flagsmith via CLI.`
            )
            .catch(() => { });
        }
      }
    } catch (err: any) {
      console.error(`[ARCHIVE POLL] Failed checking cleanup PR #${item.cleanupPr.number}:`, err.message);
    }
  }

  if (dirty) {
    saveState(current);
  }
}

/**
 * Main watch loop running the 30s GitHub poll, 30s brake check, and 5m accelerator check.
 */
export async function runWatchLoop(options: WatchLoopOptions = {}): Promise<void> {
  applyWizardConfigToEnv();
  const brakeIntervalMs = options.brakeIntervalMs ?? 30000;
  const githubPollIntervalMs = options.githubPollIntervalMs ?? 30000;
  const envAccelSec = process.env.ACCELERATOR_INTERVAL_SECONDS
    ? parseInt(process.env.ACCELERATOR_INTERVAL_SECONDS, 10)
    : 300;
  const accelIntervalMs =
    options.acceleratorIntervalMs ?? (Number.isFinite(envAccelSec) && envAccelSec > 0 ? envAccelSec * 1000 : 300000);
  let githubClient =
    options.githubClient !== undefined ? options.githubClient : createGithubClientFromEnv();

  console.log(`=== PARACHUTE GUARD LOOP STARTED ===`);
  console.log(
    `Brake interval: ${brakeIntervalMs / 1000}s | GitHub poll: ${githubPollIntervalMs / 1000}s | Accelerator interval: ${accelIntervalMs / 1000}s`
  );
  if (githubClient) {
    console.log(`GitHub Control Plane: ${githubClient.owner}/${githubClient.repo}`);
  } else {
    console.log(`GitHub Control Plane: disabled (GITHUB_TOKEN / GITHUB_REPO not set)`);
  }

  let lastBrakeTime = 0;
  let lastGithubPollTime = 0;
  let lastAccelTime = Date.now();
  let lastLoggedIdleStatus: string | null = null;
  let lastBrakeDecision: BrakeDecision = {
    type: "NONE",
    message: "Initial",
    consecutiveKillBreaches: 0,
  };

  await initStorage(); // Postgres when DATABASE_URL is set, JSON file otherwise
  const apiServer = options.runOnce ? null : startReadOnlyApiServer();

  await sweepOrphanedSyntheticIdentities(process.env.FLAGSMITH_CLIENT_KEY || "").catch(() => 0);

  try {
    while (true) {
      if (!githubClient && options.githubClient === undefined) {
        applyWizardConfigToEnv();
        const maybeGh = createGithubClientFromEnv();
        if (maybeGh) {
          githubClient = maybeGh;
          console.log(`GitHub Control Plane connected: ${githubClient.owner}/${githubClient.repo}`);
        }
      }
      let state: RolloutState | null;
      try {
        state = loadState();
      } catch (err: any) {
        if (err instanceof CorruptStateError || err.name === "CorruptStateError") {
          console.error(`[LOOP FATAL] ${err.message}`);
          console.error("[LOOP FATAL] Halting watch loop to prevent rollout state loss.");
          break;
        }
        throw err;
      }

      const now = Date.now();

      // 1. Poll GitHub every 30s (auto-start nightwatch-start issues + active rollout commands)
      if (githubClient && now - lastGithubPollTime >= githubPollIntervalMs) {
        try {
          const pickedUp = await pollAndHandleAutoStartIssues(githubClient);
          if (pickedUp) {
            state = pickedUp;
          }
          if (state && state.issueNumber && state.status !== "completed") {
            state = await applyGithubActionsCycle(state, githubClient);
          }
          await pollPendingCleanupPrs(githubClient);
          state = loadState();
          lastGithubPollTime = Date.now();
        } catch (err: any) {
          console.error("[LOOP] Error during GitHub poll:", err.message);
        }
      }

      if (!state) {
        if (lastLoggedIdleStatus !== "NO_STATE") {
          console.log("[LOOP] No active rollout state found in state file. Waiting...");
          lastLoggedIdleStatus = "NO_STATE";
        }
        if (options.runOnce) break;
        await new Promise((r) => setTimeout(r, 5000));
        continue;
      }

      if (state.status !== "running") {
        if (lastLoggedIdleStatus !== state.status) {
          console.log(`[LOOP] Rollout status is '${state.status}'. Watch loop idling.`);
          lastLoggedIdleStatus = state.status;
        }
        if (options.runOnce) break;
        await new Promise((r) => setTimeout(r, 5000));
        continue;
      }

      lastLoggedIdleStatus = null;

      // 2. Run 30s Brake cycle
      if (now - lastBrakeTime >= brakeIntervalMs) {
        try {
          lastBrakeDecision = await executeBrakeCycle(state, githubClient);
          lastBrakeTime = Date.now();
        } catch (err: any) {
          console.error("[LOOP] Error during brake cycle:", err.message);
        }
      }

      // 3. Run Accelerator cycle (5m in guarded mode; matches brake cadence in autopilot so hold windows advance promptly)
      const hasAutoStage = Boolean(state.stages?.some((s) => s.approval === "auto"));
      const effectiveAccelIntervalMs =
        (state.rolloutMode === "autopilot" || hasAutoStage) && !options.acceleratorIntervalMs
          ? Math.min(accelIntervalMs, brakeIntervalMs)
          : accelIntervalMs;
      if (now - lastAccelTime >= effectiveAccelIntervalMs) {
        try {
          const refreshed = loadState();
          if (refreshed && refreshed.status === "running") {
            await executeAcceleratorCycle(refreshed, lastBrakeDecision, githubClient);
          }
          lastAccelTime = Date.now();
        } catch (err: any) {
          console.error("[LOOP] Error during accelerator cycle:", err.message);
        }
      }

      if (options.runOnce) {
        break;
      }

      await new Promise((r) => setTimeout(r, 2000));
    }
  } finally {
    if (apiServer) {
      apiServer.close();
    }
  }

  if (options.runOnce) {
    const { closeEventsDbPool } = await import("./events.js");
    await closeEventsDbPool();
  }
}
