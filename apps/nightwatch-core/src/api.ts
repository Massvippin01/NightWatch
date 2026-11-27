import * as http from "node:http";
import { loadState, RolloutState } from "./state.js";

export interface RolloutSummary {
  id: string;
  featureName: string;
  experimentId: number;
  status: RolloutState["status"];
  currentStep: number;
  rolloutPercentage: number;
  health: "healthy" | "kill_proposed" | "killed" | "paused" | "waiting" | "completed";
  rolloutMode?: "guarded" | "autopilot";
  planApproved?: boolean;
  shipMode?: "auto" | "ask";
  usersProtected: number;
  protectedPercentage: number;
  estimatedErrorsPrevented: number;
  issueUrl?: string;
  updatedAt: string;
}

function deriveHealth(state: RolloutState): RolloutSummary["health"] {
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
  return {
    id: overrideId ?? state.featureName,
    featureName: state.featureName,
    experimentId: state.experimentId,
    rolloutMode: state.rolloutMode ?? "guarded",
    planApproved: state.planApproved,
    shipMode: state.shipMode ?? "ask",
    status: state.status,
    currentStep: state.currentStep,
    rolloutPercentage: state.rolloutPercentage,
    health: deriveHealth(state),
    usersProtected: state.usersProtected ?? 0,
    protectedPercentage: state.protectedPercentage ?? 100,
    estimatedErrorsPrevented: state.estimatedErrorsPrevented ?? 0,
    issueUrl: state.issueUrl,
    updatedAt: state.updatedAt,
  };
}

/**
 * Create the strictly read-only Nightwatch Core HTTP server for the Dashboard.
 * Exposes ONLY GET /health, GET /api/rollouts, and GET /api/rollouts/:id.
 */
export function createReadOnlyApiServer(): http.Server {
  return http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Access-Control-Allow-Origin", "*");

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.statusCode = 405;
      res.end(
        JSON.stringify({
          error: "Method Not Allowed: Nightwatch Core HTTP API is strictly read-only.",
        })
      );
      return;
    }

    const urlPath = (req.url || "/").split("?")[0];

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

    if (urlPath === "/api/rollouts") {
      const rollouts = state
        ? [
            toRolloutSummary(state),
            ...(state.history ?? []).map((item) =>
              toRolloutSummary(item, `${item.featureName}-${item.experimentId}`)
            ),
          ]
        : [];
      res.statusCode = 200;
      res.end(JSON.stringify({ rollouts }));
      return;
    }

    if (urlPath.startsWith("/api/rollouts/")) {
      const rest = urlPath.slice("/api/rollouts/".length);
      const isReportDownload = rest.endsWith("/report");
      const id = decodeURIComponent(isReportDownload ? rest.slice(0, -"/report".length) : rest);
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
  port = parseInt(process.env.NIGHTWATCH_PORT || "4000", 10),
  host = process.env.NIGHTWATCH_API_HOST || "0.0.0.0"
): http.Server {
  const server = createReadOnlyApiServer();
  server.listen(port, host, () => {
    console.log(`[API] Read-only dashboard API listening on http://${host}:${port}`);
  });
  return server;
}
