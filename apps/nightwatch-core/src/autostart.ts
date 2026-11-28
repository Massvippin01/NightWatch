import { EXPERIMENT_NAME, FEATURE_NAME } from "@parachute-dev/shared";
import { buildStepConfig, loadNightwatchConfig, NightwatchConfig } from "./config.js";
import {
  ensureFeatureReady,
  getFeatureDescription,
  getOrCreateExperiment,
  getOrCreateMetric,
  setFeatureDescription,
} from "./flagsmith.js";
import {
  extractFlagFromAutoStartIssue,
  extractHypothesisFromAutoStartIssue,
  extractPrNumberFromAutoStartIssue,
  formatDecisionComment,
  formatStatusComment,
  GithubRolloutClient,
} from "./github.js";
import { assessAndApplyPrRisk, assessMemoryRiskForPlan, formatRiskSummaryLine } from "./policy.js";
import { syncFlagsmithDescription } from "./report.js";
import { getDefaultRulesConfig } from "./rules.js";
import {
  archiveAndStartNewRollout,
  loadState,
  QueuedRolloutStart,
  RolloutState,
  saveState,
} from "./state.js";
import { buildAudiencePlanDecisionFields, provisionInitialTargeting } from "./targeting.js";

export interface AutoStartProvisioners {
  ensureFeatureReady: typeof ensureFeatureReady;
  getFeatureDescription: typeof getFeatureDescription;
  getOrCreateMetric: typeof getOrCreateMetric;
  getOrCreateExperiment: typeof getOrCreateExperiment;
  setFeatureDescription: typeof setFeatureDescription;
}

export const defaultAutoStartProvisioners: AutoStartProvisioners = {
  ensureFeatureReady,
  getFeatureDescription,
  getOrCreateMetric,
  getOrCreateExperiment,
  setFeatureDescription,
};

export function isRolloutActive(state: RolloutState | null): boolean {
  return Boolean(
    state && (state.status === "waiting" || state.status === "running" || state.status === "paused")
  );
}

/**
 * Provision Flagsmith feature, keyed 'treatment' option, guardrail/success metrics, and experiment at 0%.
 */
export async function provisionFlagsmithForRollout(
  params: {
    envApiKey: string;
    projectId: number;
    featureName: string;
    hypothesis: string;
    cfg: NightwatchConfig;
  },
  provisioners: AutoStartProvisioners = defaultAutoStartProvisioners
): Promise<{
  featureId: number;
  mvOptionId: number;
  originalFlagDescription: string;
  experiment: { id: number; status: string; startedAt: string | null };
}> {
  const { featureId, mvOptionId } = await provisioners.ensureFeatureReady(
    params.projectId,
    params.featureName
  );
  const originalFlagDescription = await provisioners
    .getFeatureDescription(params.projectId, featureId)
    .catch(() => "");

  const guardrailMetricIds: number[] = [];
  for (const gEvent of params.cfg.guardrailEvents) {
    const id = await provisioners.getOrCreateMetric(params.envApiKey, {
      name: gEvent,
      aggregation: "occurrence",
      direction: "down",
      event: gEvent,
    });
    guardrailMetricIds.push(id);
  }
  const errorMetricId = guardrailMetricIds[0];
  const checkoutMetricId = await provisioners.getOrCreateMetric(params.envApiKey, {
    name: params.cfg.successEvent,
    aggregation: "occurrence",
    direction: "up",
    event: params.cfg.successEvent,
  });

  const expName =
    params.featureName === FEATURE_NAME ? EXPERIMENT_NAME : `${params.featureName}_experiment`;
  const experiment = await provisioners.getOrCreateExperiment(params.envApiKey, {
    featureId,
    name: expName,
    hypothesis: params.hypothesis,
    errorMetricId,
    checkoutMetricId,
    mvOptionId,
    rolloutPercentage: 0,
  });

  return { featureId, mvOptionId, originalFlagDescription, experiment };
}

/**
 * Initialize a rollout attached to an existing GitHub issue (e.g. from nightwatch-start or queue).
 * Never approves or promotes on its own: posts the autopilot plan waiting for human 👍.
 */
export async function initializeRolloutForIssue(
  params: {
    featureName: string;
    hypothesis?: string;
    prNumber?: number;
    issueNumber: number;
    issueUrl: string;
    mode?: "autopilot" | "guarded";
    source?: "github" | "cli";
    existingQueuedStarts?: QueuedRolloutStart[];
    handledStartIssueNumbers?: number[];
  },
  githubClient: GithubRolloutClient,
  provisioners: AutoStartProvisioners = defaultAutoStartProvisioners
): Promise<RolloutState> {
  const envApiKey = process.env.FLAGSMITH_CLIENT_KEY;
  if (!envApiKey) {
    throw new Error("Missing FLAGSMITH_CLIENT_KEY in environment.");
  }
  const projectId = parseInt(process.env.FLAGSMITH_PROJECT_ID || "1", 10);

  let cfg = loadNightwatchConfig({
    flag: params.featureName,
    mode: params.mode ?? "autopilot",
  });
  let riskAssessment = undefined as Awaited<ReturnType<typeof assessAndApplyPrRisk>>["risk"];
  if (params.prNumber) {
    try {
      const assessed = await assessAndApplyPrRisk(cfg, params.prNumber, githubClient);
      cfg = assessed.config;
      riskAssessment = assessed.risk;
    } catch {
      // Non-blocking if PR metadata unavailable
    }
  } else {
    const memAssessed = assessMemoryRiskForPlan(cfg);
    cfg = memAssessed.config;
    riskAssessment = memAssessed.risk;
  }
  const rulesCfg = { ...getDefaultRulesConfig(), HOLD_MINUTES: cfg.holdMinutes };
  const hypText =
    params.hypothesis ||
    `Treatment ${params.featureName} increases ${cfg.successEvent} without increasing ${cfg.guardrailEvents.join("/")}`;

  const { featureId, mvOptionId, originalFlagDescription, experiment } =
    await provisionFlagsmithForRollout(
      {
        envApiKey,
        projectId,
        featureName: params.featureName,
        hypothesis: hypText,
        cfg,
      },
      provisioners
    );

  const initialCleanup = await provisionInitialTargeting({
    envApiKey,
    projectId,
    featureId,
    mvOptionId,
    featureName: params.featureName,
    cfg,
  });

  const nowIso = new Date().toISOString();
  const source = params.source ?? "github";
  const step1 = buildStepConfig(cfg.steps, 1);

  const state: RolloutState = {
    featureName: params.featureName,
    featureId,
    mvOptionId,
    originalFlagDescription,
    experimentId: experiment.id,
    rolloutMode: cfg.mode,
    planApproved: cfg.mode === "autopilot" ? false : undefined,
    shipMode: cfg.ship,
    steps: cfg.steps,
    holdMinutes: cfg.holdMinutes,
    guardrailEvents: cfg.guardrailEvents,
    successEvent: cfg.successEvent,
    viewEvent: cfg.viewEvent,
    ...(cfg.stages ? { stages: cfg.stages, currentStageIndex: 0 } : {}),
    ...(cfg.pinnedIdentities ? { pinnedIdentities: cfg.pinnedIdentities } : {}),
    ...(cfg.excludedIdentities ? { excludedIdentities: cfg.excludedIdentities } : {}),
    ...(cfg.excludedSegments ? { excludedSegments: cfg.excludedSegments } : {}),
    ...(cfg.releaseWindows ? { releaseWindows: cfg.releaseWindows } : {}),
    ...(cfg.preflight ? { preflightConfig: cfg.preflight } : {}),
    ...(riskAssessment ? { riskAssessment } : {}),
    ...(riskAssessment?.aiRiskHints?.length ? { aiRiskHints: riskAssessment.aiRiskHints } : {}),
    flagsmithCleanup: initialCleanup,
    status: "waiting",
    currentStep: 0,
    rolloutPercentage: 0,
    startedAt: experiment.startedAt || nowIso,
    stepStartedAt: nowIso,
    consecutiveKillBreaches: 0,
    issueNumber: params.issueNumber,
    issueUrl: params.issueUrl,
    processedCommentIds: [],
    processedReactionIds: [],
    queuedStarts: params.existingQueuedStarts ?? [],
    handledStartIssueNumbers: Array.from(
      new Set([...(params.handledStartIssueNumbers ?? []), params.issueNumber])
    ),
    timeseries: [],
    timeline: [
      {
        timestamp: nowIso,
        actor: source === "github" ? "nightwatch-autostart" : "cli",
        source,
        action: "start",
        details: `Created experiment #${experiment.id} at 0% rollout for '${params.featureName}' (steps=${cfg.steps.join(",")})`,
      },
    ],
    updatedAt: nowIso,
  };

  const initialStatusBody = formatStatusComment({
    state,
    data: {
      control: { exposed: 0, errors: 0, checkouts: 0 },
      treatment: { exposed: 0, errors: 0, checkouts: 0 },
      checkoutViews: 0,
      windows: [],
    },
    brakeDecision: {
      type: "NONE",
      message:
        cfg.mode === "autopilot" ? "Awaiting autopilot plan approval" : "Awaiting Step 1 approval",
      consecutiveKillBreaches: 0,
    },
    usersProtected: 0,
    estimatedErrorsPrevented: 0,
    acceleratorSummary:
      cfg.mode === "autopilot"
        ? `Autopilot awaiting human plan 👍 / /approve-plan (ship: ${cfg.ship})`
        : "Waiting for Step 1 human approval",
    errorHistoryControl: [0],
    errorHistoryTreatment: [0],
  });

  await githubClient.swapAutoStartIssueLabels(params.issueNumber, "nightwatch", [
    "nightwatch-start",
    "nightwatch-queued",
  ]);

  const statusRes = await githubClient.upsertStatusComment(
    params.issueNumber,
    undefined,
    undefined,
    initialStatusBody
  );
  state.statusCommentId = statusRes.commentId;
  state.lastStatusBody = initialStatusBody;

  const planFields = buildAudiencePlanDecisionFields(cfg);
  const riskSummary = riskAssessment ? formatRiskSummaryLine(riskAssessment) : undefined;
  const releaseWindowNote = cfg.releaseWindows
    ? `${cfg.releaseWindows.blocked.map((b) => `${b.start}–${b.end}`).join(", ")} (${cfg.releaseWindows.timezone})`
    : undefined;
  const decId =
    cfg.mode === "autopilot"
      ? await githubClient.postComment(
          params.issueNumber,
          formatDecisionComment("approve_plan", {
            holdMinutes: rulesCfg.HOLD_MINUTES,
            shipMode: cfg.ship,
            minExposed: rulesCfg.MIN_IDENTITIES_PER_VARIANT,
            minErrors: rulesCfg.MIN_ERROR_IDENTITIES,
            minRatio: rulesCfg.KILL_MIN_RATIO,
            killConfidencePct: Math.round(rulesCfg.KILL_CONFIDENCE * 100),
            stagePlanSummary: planFields.stagePlanSummary,
            targetingSummary: planFields.targetingSummary,
            riskSummary,
            aiRiskHints: riskAssessment?.aiRiskHints,
            releaseWindowNote,
          })
        )
      : await githubClient.postComment(
          params.issueNumber,
          formatDecisionComment("approve_step", {
            stepNumber: 1,
            treatmentShare: step1.expectedTreatmentShare,
            stageLabel: cfg.stages?.[0] ? planFields.firstStageLabel : undefined,
            riskSummary,
            aiRiskHints: riskAssessment?.aiRiskHints,
          })
        );

  state.decisionCommentId = decId;
  state.pendingDecision = cfg.mode === "autopilot" ? "approve_plan" : "approve_step";
  state.lastGithubPollAt = nowIso;

  await syncFlagsmithDescription(state, "healthy", provisioners.setFeatureDescription).catch(
    () => {}
  );
  return archiveAndStartNewRollout(state);
}

/**
 * Poll open issues labelled 'nightwatch-start'. Starts the first if idle; queues any additional ones behind active rollouts.
 */
export async function pollAndHandleAutoStartIssues(
  githubClient: GithubRolloutClient,
  provisioners: AutoStartProvisioners = defaultAutoStartProvisioners
): Promise<RolloutState | null> {
  const candidates = await githubClient.listAutoStartIssues();
  let currentState = loadState();
  if (candidates.length === 0) {
    return currentState;
  }

  for (const issue of candidates) {
    const handled = new Set(currentState?.handledStartIssueNumbers ?? []);
    if (handled.has(issue.issueNumber) || currentState?.issueNumber === issue.issueNumber) {
      continue;
    }

    const featureName = extractFlagFromAutoStartIssue(issue);
    if (!featureName) {
      continue;
    }
    const hypothesis = extractHypothesisFromAutoStartIssue(issue);
    const prNumber = extractPrNumberFromAutoStartIssue(issue) ?? undefined;

    if (isRolloutActive(currentState) && currentState) {
      const existingQueue = currentState.queuedStarts ?? [];
      if (!existingQueue.some((q) => q.issueNumber === issue.issueNumber)) {
        const queuedEntry: QueuedRolloutStart = {
          issueNumber: issue.issueNumber,
          issueUrl: issue.issueUrl,
          featureName,
          hypothesis:
            hypothesis ||
            `Treatment ${featureName} increases conversions without increasing guardrail errors`,
          queuedAt: new Date().toISOString(),
        };
        const updatedQueue = [...existingQueue, queuedEntry];
        currentState = {
          ...currentState,
          queuedStarts: updatedQueue,
          handledStartIssueNumbers: Array.from(new Set([...handled, issue.issueNumber])),
        };
        saveState(currentState);

        await githubClient.swapAutoStartIssueLabels(issue.issueNumber, "nightwatch-queued", [
          "nightwatch-start",
        ]);
        await githubClient.postComment(
          issue.issueNumber,
          [
            `⏳ **Queued by Parachute** (position #${updatedQueue.length})`,
            "",
            `Rollout for \`${featureName}\` is queued because \`${currentState.featureName}\` (#${currentState.issueNumber}, status: \`${currentState.status}\`) is currently active.`,
            "Parachute will post the autopilot rollout plan here automatically as soon as the active rollout finishes.",
          ].join("\n")
        );
      }
      continue;
    }

    currentState = await initializeRolloutForIssue(
      {
        featureName,
        hypothesis,
        prNumber,
        issueNumber: issue.issueNumber,
        issueUrl: issue.issueUrl,
        mode: "autopilot",
        source: "github",
        existingQueuedStarts: currentState?.queuedStarts ?? [],
        handledStartIssueNumbers: Array.from(handled),
      },
      githubClient,
      provisioners
    );
  }

  return currentState;
}

/**
 * Start the next queued rollout (if any) once an active rollout reaches completion or kill.
 */
export async function drainNextQueuedStart(
  githubClient: GithubRolloutClient,
  provisioners: AutoStartProvisioners = defaultAutoStartProvisioners
): Promise<RolloutState | null> {
  const currentState = loadState();
  if (!currentState?.queuedStarts?.length) {
    return null;
  }

  const [next, ...remainingQueue] = currentState.queuedStarts;
  return initializeRolloutForIssue(
    {
      featureName: next.featureName,
      hypothesis: next.hypothesis,
      issueNumber: next.issueNumber,
      issueUrl: next.issueUrl,
      mode: "autopilot",
      source: "github",
      existingQueuedStarts: remainingQueue,
      handledStartIssueNumbers: currentState.handledStartIssueNumbers ?? [],
    },
    githubClient,
    provisioners
  );
}
