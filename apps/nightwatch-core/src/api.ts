import * as http from "node:http";
import { loadState, RolloutState } from "./state.js";
import { evaluateBrakeRules, getDefaultRulesConfig } from "./rules.js";
import { formatAffectedUsersCsv, getAffectedUsersReport } from "./events.js";
import { buildReleaseHistorySummary } from "./memory.js";
import { evaluateReleaseWindow } from "./policy.js";
import { handleParachuteRoutes, resolveAllowedDashboardOrigin } from "./parachute/routes.js";
import type { AgentRuntimeOptions } from "./parachute/agent/core.js";
import { loadParachuteDb } from "./parachute/store.js";
import type { FlagsmithSyncAdapter } from "./parachute/flagsmith_sync.js";
import {
  applyWizardConfigToEnv,
  checkRecentEventsWizardStep,
  consumeSetupCode,
  getWizardPublicStatus,
  initializeSetupCode,
  isLocalhostRequest,
  saveWizardConfiguration,
  startFirstReleaseFromWizard,
  testFlagsmithWizardStep,
  testGithubWizardStep,
  verifySetupCode,
} from "./wizard.js";

export interface RolloutSummary {
  id: string;
  featureName: string;
  experimentId: number;
  status: RolloutState["status"];
  currentStep: number;
  steps: number[];
  rolloutPercentage: number;
  holdMinutes: number;
  startedAt: string;
  stepStartedAt: string;
  health: "healthy" | "kill_proposed" | "killed" | "blocked" | "paused" | "waiting" | "completed";
  rolloutMode?: "guarded" | "autopilot";
  planApproved?: boolean;
  shipMode?: "auto" | "ask";
  pendingDecision?: RolloutState["pendingDecision"];
  decisionCommentId?: number;
  decisionCommentUrl?: string;
  pauseReason?: string;
  usersHarmed: number;
  usersProtected: number;
  protectedPercentage: number;
  estimatedErrorsPrevented: number;
  humanActionsCount: number;
  issueUrl?: string;
  updatedAt: string;
}

function countHumanActions(state: RolloutState): number {
  const entries = state.timeline ?? [];
  return entries.filter((e) => e.source === "github" && !e.actor.startsWith("nightwatch")).length;
}

function computeConfidencePct(state: RolloutState): number | null {
  const ctrlExp = state.controlExposed ?? 0;
  const ctrlErr = state.controlErrors ?? 0;
  const trtExp = state.treatmentExposed ?? 0;
  const trtErr = state.treatmentErrors ?? 0;
  if (ctrlExp < 2 || trtExp < 2 || trtErr === 0) return null;
  const decision = evaluateBrakeRules(
    {
      control: { exposed: ctrlExp, errors: ctrlErr, checkouts: state.controlCheckouts ?? 0 },
      treatment: { exposed: trtExp, errors: trtErr, checkouts: state.treatmentCheckouts ?? 0 },
      checkoutViews: state.checkoutViews ?? ctrlExp + trtExp,
      windows: [],
      consecutiveKillBreaches: state.consecutiveKillBreaches ?? 0,
    },
    getDefaultRulesConfig()
  );
  const chance = decision.details?.chanceControlBeatsTreatmentOnError;
  return typeof chance === "number" ? Math.round(chance * 100) : null;
}

function deriveHealth(state: RolloutState): RolloutSummary["health"] {
  if (state.status === "blocked") return "blocked";
  if (state.status === "killed") return "killed";
  if (state.status === "paused") return "paused";
  if (state.status === "completed") return "completed";
  if (state.status === "waiting") return "waiting";
  if (state.pendingDecision === "kill_proposed" || state.lastBrakeAction === "KILL_PROPOSED") {
    return "kill_proposed";
  }
  return "healthy";
}

export function toRolloutSummary(state: RolloutState, overrideId?: string): RolloutSummary {
  const decisionCommentUrl =
    state.issueUrl && state.decisionCommentId
      ? `${state.issueUrl}#issuecomment-${state.decisionCommentId}`
      : state.issueUrl;
  return {
    id: overrideId ?? state.featureName,
    featureName: state.featureName,
    experimentId: state.experimentId,
    rolloutMode: state.rolloutMode ?? "guarded",
    planApproved: state.planApproved,
    shipMode: state.shipMode ?? "ask",
    status: state.status,
    currentStep: state.currentStep,
    steps: state.steps ?? [10, 50, 100],
    rolloutPercentage: state.rolloutPercentage,
    holdMinutes: state.holdMinutes ?? 3,
    startedAt: state.startedAt,
    stepStartedAt: state.stepStartedAt,
    health: deriveHealth(state),
    pendingDecision: state.pendingDecision,
    decisionCommentId: state.decisionCommentId,
    decisionCommentUrl,
    pauseReason: state.pauseReason,
    usersHarmed: state.status === "blocked" ? 0 : Math.max(0, state.usersHarmed ?? state.treatmentErrors ?? 0),
    usersProtected: state.usersProtected ?? 0,
    protectedPercentage: state.protectedPercentage ?? 100,
    estimatedErrorsPrevented: state.estimatedErrorsPrevented ?? 0,
    humanActionsCount: countHumanActions(state),
    issueUrl: state.issueUrl,
    updatedAt: state.updatedAt,
  };
}

function readJsonBody(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > 65_536) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

/**
 * Create the strictly read-only Nightwatch Core HTTP server for the Dashboard
 * plus localhost-only, setup-code-guarded onboarding routes (/api/setup/*).
 */
export function createReadOnlyApiServer(
  opts: { parachuteSync?: FlagsmithSyncAdapter; agentOpts?: AgentRuntimeOptions } = {}
): http.Server {
  return http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");

    const urlPath = (req.url || "/").split("?")[0];

    if (urlPath.startsWith("/api/parachute")) {
      res.setHeader("Access-Control-Allow-Origin", resolveAllowedDashboardOrigin());
      res.setHeader("Vary", "Origin");
      void handleParachuteRoutes(req, res, urlPath, opts.parachuteSync, opts.agentOpts);
      return;
    }

    res.setHeader("Access-Control-Allow-Origin", "*");

    if (urlPath.startsWith("/api/setup")) {
      void (async () => {
        if (!isLocalhostRequest(req)) {
          res.statusCode = 403;
          res.end(JSON.stringify({ error: "Setup wizard is only reachable from localhost." }));
          return;
        }

        if (urlPath === "/api/setup/status" && req.method === "GET") {
          res.statusCode = 200;
          res.end(JSON.stringify(getWizardPublicStatus()));
          return;
        }

        if (req.method !== "GET" && req.method !== "POST") {
          res.statusCode = 405;
          res.end(JSON.stringify({ error: "Method Not Allowed" }));
          return;
        }

        const codeHeader = req.headers["x-nightwatch-setup-code"];
        const providedCode = Array.isArray(codeHeader) ? codeHeader[0] : codeHeader;
        if (!verifySetupCode(providedCode)) {
          res.statusCode = 401;
          res.end(
            JSON.stringify({
              error: "Invalid or expired one-time setup code. Check nightwatch-core logs for the setup code.",
            })
          );
          return;
        }

        try {
          if (urlPath === "/api/setup/verify-code" && req.method === "POST") {
            res.statusCode = 200;
            res.end(JSON.stringify({ ok: true }));
            return;
          }
          if (urlPath === "/api/setup/events" && req.method === "GET") {
            const result = await checkRecentEventsWizardStep();
            res.statusCode = 200;
            res.end(JSON.stringify(result));
            return;
          }
          if (req.method === "POST") {
            const body = await readJsonBody(req);
            if (urlPath === "/api/setup/flagsmith") {
              const result = await testFlagsmithWizardStep(body);
              res.statusCode = 200;
              res.end(JSON.stringify(result));
              return;
            }
            if (urlPath === "/api/setup/github") {
              const result = await testGithubWizardStep(body);
              res.statusCode = 200;
              res.end(JSON.stringify(result));
              return;
            }
            if (urlPath === "/api/setup/save") {
              const status = saveWizardConfiguration(body);
              res.statusCode = 200;
              res.end(JSON.stringify({ ok: true, status }));
              return;
            }
            if (urlPath === "/api/setup/start-first") {
              const started = await startFirstReleaseFromWizard();
              res.statusCode = 200;
              res.end(JSON.stringify({ ok: true, ...started }));
              return;
            }
            if (urlPath === "/api/setup/complete") {
              consumeSetupCode();
              res.statusCode = 200;
              res.end(JSON.stringify({ ok: true }));
              return;
            }
          }
          res.statusCode = 404;
          res.end(JSON.stringify({ error: "Setup endpoint not found" }));
          return;
        } catch (err: any) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: err?.message || "Setup error" }));
          return;
        }
      })();
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.statusCode = 405;
      res.end(
        JSON.stringify({
          error: "Method Not Allowed: Parachute Core HTTP API is strictly read-only.",
        })
      );
      return;
    }

    if (urlPath === "/health") {
      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true, readOnly: true }));
      return;
    }

    let state: RolloutState | null = null;
    try {
      state = loadState();
    } catch (err: any) {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: err.message }));
      return;
    }

    if (urlPath === "/api/history") {
      res.statusCode = 200;
      res.end(JSON.stringify({ history: buildReleaseHistorySummary() }));
      return;
    }

    if (urlPath === "/api/rollouts") {
      const rollouts = state
        ? [
          toRolloutSummary(state),
          ...(state.history ?? []).map((item) =>
            toRolloutSummary(item, `${item.featureName}-${item.experimentId}`)
          ),
        ]
        : [];
      const pdb = loadParachuteDb();
      const totalDroppedEvents = Object.values(pdb.releases).reduce(
        (sum, r) => sum + (r.metrics?.droppedEvents ?? 0),
        0
      );
      res.statusCode = 200;
      res.end(JSON.stringify({ rollouts, totalDroppedEvents }));
      return;
    }

    if (urlPath.startsWith("/api/rollouts/")) {
      const rest = urlPath.slice("/api/rollouts/".length);
      const isReportDownload = rest.endsWith("/report");
      const isAffectedUsers = rest.endsWith("/affected-users") || rest.endsWith("/affected-users.csv");
      const id = decodeURIComponent(
        isReportDownload
          ? rest.slice(0, -"/report".length)
          : rest.endsWith("/affected-users.csv")
            ? rest.slice(0, -"/affected-users.csv".length)
            : isAffectedUsers
              ? rest.slice(0, -"/affected-users".length)
              : rest
      );
      let target: RolloutState | undefined;
      let resolvedId: string | undefined;
      if (state && (state.featureName === id || String(state.experimentId) === id)) {
        target = state;
      } else if (state?.history) {
        const match = state.history.find(
          (item) =>
            `${item.featureName}-${item.experimentId}` === id ||
            String(item.experimentId) === id
        );
        if (match) {
          target = match;
          resolvedId = `${match.featureName}-${match.experimentId}`;
        }
      }
      if (!target) {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: `Rollout '${id}' not found` }));
        return;
      }
      if (isAffectedUsers) {
        void (async () => {
          const parsedQuery = new URL(req.url || "/", "http://127.0.0.1").searchParams;
          const wantsCsv =
            rest.endsWith(".csv") || parsedQuery.get("format") === "csv";
          const envApiKey = process.env.FLAGSMITH_CLIENT_KEY || "";
          try {
            const report = await getAffectedUsersReport(
              target!.featureName,
              new Date(target!.startedAt),
              envApiKey,
              { guardrailEvents: target!.guardrailEvents }
            );
            if (wantsCsv) {
              res.statusCode = 200;
              res.setHeader("Content-Type", "text/csv; charset=utf-8");
              res.setHeader(
                "Content-Disposition",
                `attachment; filename="${target!.featureName}-affected-users.csv"`
              );
              res.end(formatAffectedUsersCsv(report) + "\n");
              return;
            }
            res.statusCode = 200;
            res.end(JSON.stringify({ affectedUsers: report }));
            return;
          } catch (err: any) {
            res.statusCode = 500;
            res.end(JSON.stringify({ error: err?.message || "Failed querying affected users" }));
            return;
          }
        })();
        return;
      }
      if (isReportDownload) {
        if (!target.releaseReport) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: `Release report not available for rollout '${id}'` }));
          return;
        }
        const filename = (target.releaseReportPath || `${target.featureName}-report.md`).split(/[\\/]/).pop() || `${target.featureName}-report.md`;
        res.statusCode = 200;
        res.setHeader("Content-Type", "text/markdown; charset=utf-8");
        res.setHeader("Content-Disposition", `inline; filename="${filename}"`);
        res.end(target.releaseReport + "\n");
        return;
      }
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          rollout: {
            ...toRolloutSummary(target, resolvedId),
            startedAt: target.startedAt,
            stepStartedAt: target.stepStartedAt,
            controlExposed: target.controlExposed ?? 0,
            controlErrors: target.controlErrors ?? 0,
            controlCheckouts: target.controlCheckouts ?? 0,
            treatmentExposed: target.treatmentExposed ?? 0,
            treatmentErrors: target.treatmentErrors ?? 0,
            treatmentCheckouts: target.treatmentCheckouts ?? 0,
            checkoutViews: target.checkoutViews ?? 0,
            cohortBreakdown: target.cohortBreakdown ?? { guestErrors: 0, authenticatedErrors: 0 },
            gateChecklist: target.gateChecklist,
            firstBreachAt: target.firstBreachAt,
            killProposedAt: target.killProposedAt,
            killAppliedAt: target.killAppliedAt,
            timeToDetectMs: target.timeToDetectMs,
            timeToKillMs: target.timeToKillMs,
            killPropagationMs: target.killPropagationMs,
            timeToDecisionMinutes: target.timeToDecisionMinutes,
            confidencePct: computeConfidencePct(target),
            stages: target.stages,
            currentStageIndex: target.currentStageIndex,
            pinnedIdentities: target.pinnedIdentities,
            excludedIdentities: target.excludedIdentities,
            excludedSegments: target.excludedSegments,
            partialRollbacks: target.partialRollbacks,
            riskAssessment: target.riskAssessment,
            releaseWindows: target.releaseWindows,
            releaseWindowStatus: target.releaseWindows
              ? evaluateReleaseWindow(target.releaseWindows)
              : undefined,
            cleanupPr: target.cleanupPr,
            preflight: target.preflight,
            preflightDraft: target.preflightDraft,
            aiRiskHints: target.aiRiskHints,
            aiFixPr: target.aiFixPr,
            aiIncidentSummary: target.aiIncidentSummary,
            evidence: target.evidence,
            releaseReport: target.releaseReport,
            releaseReportPath: target.releaseReportPath,
            timeseries: target.timeseries ?? [],
            timeline: target.timeline ?? [],
          },
        })
      );
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ error: "Not found" }));
  });
}

export function startReadOnlyApiServer(
  port = parseInt(process.env.NIGHTWATCH_PORT || process.env.PORT || "4000", 10),
  host = process.env.NIGHTWATCH_API_HOST || "0.0.0.0"
): http.Server {
  applyWizardConfigToEnv();
  const setupCode = initializeSetupCode();
  const server = createReadOnlyApiServer();
  server.listen(port, host, () => {
    console.log(`[API] Read-only dashboard API listening on http://${host}:${port}`);
    if (setupCode) {
      console.log(`\n🔐 [SETUP] One-time setup code: ${setupCode}`);
      console.log(`   Open http://localhost:3001/setup to configure Parachute.\n`);
    }
  });
  return server;
}
