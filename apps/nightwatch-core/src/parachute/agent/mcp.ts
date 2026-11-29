import * as readline from "node:readline";
import { buildReleaseApiView } from "../brain.js";
import { explainUserAcrossFlags } from "../explain_user.js";
import { enforceUnifiedExposurePolicy } from "../exposure_policy.js";
import { createCliFlagsmithSyncAdapter, type FlagsmithSyncAdapter } from "../flagsmith_sync.js";
import { loadParachuteDb, saveParachuteDb } from "../store.js";
import type { ParachuteApiKeyRecord } from "../types.js";
import {
  agentLowerRisk,
  agentProposeRaiseRiskInstead,
  applyApprovedShadowSetup,
  buildAgentInboxView,
  computeTimeSaved,
  runAgentIntake,
  runAgentWatchAndExplain,
  type AgentRuntimeOptions,
} from "./core.js";

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const PARACHUTE_MCP_TOOLS: McpToolDefinition[] = [
  {
    name: "plan_release",
    description:
      "Analyze changed files/diffs, classify sideEffects (yes/none) & commit points, and output a release() plan card.",
    inputSchema: {
      type: "object",
      properties: {
        flagName: { type: "string" },
        title: { type: "string" },
        files: {
          type: "array",
          items: {
            type: "object",
            properties: {
              path: { type: "string" },
              oldContent: { type: "string" },
              newContent: { type: "string" },
              patch: { type: "string" },
            },
            required: ["path"],
          },
        },
      },
      required: ["files"],
    },
  },
  {
    name: "request_budget",
    description:
      "Request a passkey-signed autonomy budget or shadow approval for a flag. Never mutates exposure; returns the human Dashboard passkey approval URL.",
    inputSchema: {
      type: "object",
      properties: {
        flag: { type: "string" },
        targetMode: { type: "string", enum: ["shadow", "live", "released"] },
        targetPct: { type: "number" },
      },
      required: ["flag"],
    },
  },
  {
    name: "release_status",
    description: "Return compact token-efficient JSON status for a flag or all releases.",
    inputSchema: {
      type: "object",
      properties: {
        flag: { type: "string" },
      },
    },
  },
  {
    name: "explain",
    description:
      "Explain shadow mismatch groups, confirmed failures, cause investigation board, and active escalations in plain English.",
    inputSchema: {
      type: "object",
      properties: {
        flag: { type: "string" },
      },
      required: ["flag"],
    },
  },
  {
    name: "explain_user",
    description:
      "Given an identity, explain every pc_ flag mode, what variant the user receives and why (segment, quarantine, budget bucket), plus their parachute events.",
    inputSchema: {
      type: "object",
      properties: {
        identity: { type: "string" },
        traits: { type: "object" },
      },
      required: ["identity"],
    },
  },
  {
    name: "lower_exposure",
    description:
      "Autonomously lower exposure or risk (lower targetPct, lower_mode, quarantine identity, or stop_segment). Refuses any attempt to raise exposure.",
    inputSchema: {
      type: "object",
      properties: {
        flag: { type: "string" },
        action: { type: "string", enum: ["lower_mode", "quarantine", "stop_segment", "lower_pct"] },
        targetPct: { type: "number" },
        reason: { type: "string" },
        identity: { type: "string" },
        trait: { type: "string" },
        value: { type: "string" },
      },
      required: ["flag", "reason"],
    },
  },
];

export interface McpHandlerDeps {
  sync?: FlagsmithSyncAdapter;
  agentKeyRecord?: ParachuteApiKeyRecord | null;
  agentOpts?: AgentRuntimeOptions;
}

export async function handleMcpJsonRpc(
  req: { jsonrpc?: string; id?: string | number | null; method: string; params?: any },
  deps: McpHandlerDeps = {}
): Promise<any> {
  const id = req.id ?? null;
  if (req.method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        serverInfo: { name: "parachute-mcp", version: "1.0.0" },
        capabilities: { tools: {} },
      },
    };
  }
  if (req.method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }
  if (req.method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: PARACHUTE_MCP_TOOLS } };
  }
  if (req.method !== "tools/call") {
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${req.method}` },
    };
  }

  const toolName = String(req.params?.name || "");
  const args = req.params?.arguments || {};
  const sync = deps.sync ?? createCliFlagsmithSyncAdapter();
  const agentKey: ParachuteApiKeyRecord = deps.agentKeyRecord ?? {
    id: "mcp-agent",
    name: "mcp-agent",
    scope: "agent",
    projectId: 1,
    keyHash: "",
    prefix: "mcp",
    createdAt: new Date().toISOString(),
  };

  try {
    const db = loadParachuteDb();
    let payload: unknown;

    switch (toolName) {
      case "plan_release": {
        const res = await runAgentIntake(
          db,
          {
            source: "coding_agent",
            flagName: args.flagName,
            title: args.title,
            files: Array.isArray(args.files) ? args.files : [],
          },
          deps.agentOpts
        );
        saveParachuteDb(db);
        payload = {
          planId: res.plan.id,
          flag: res.plan.flag,
          sideEffects: res.plan.sideEffects,
          shadowKind: res.plan.shadowKind,
          functions: res.plan.functions,
          reasons: res.plan.reasons,
          approvalRequired: true,
          approvalUrl: res.plan.approvalUrl,
        };
        break;
      }

      case "request_budget":
      case "apply_shadow":
      case "raise_risk": {
        const flag = String(args.flag || "");
        const res = agentProposeRaiseRiskInstead(
          db,
          flag,
          (args.targetMode as any) || "live",
          "mcp-agent",
          deps.agentOpts
        );
        const budgetUrl = `${(deps.agentOpts?.dashboardBaseUrl || process.env.PARACHUTE_DASHBOARD_URL || process.env.PARACHUTE_PUBLIC_URL || "http://localhost:3001").replace(/\/$/, "")}/releases/${encodeURIComponent(flag)}?approve_budget=1`;
        saveParachuteDb(db);
        payload = {
          ...res,
          approvalRequired: true,
          applied: false,
          budgetApprovalUrl: budgetUrl,
        };
        break;
      }

      case "explain_user": {
        const identity = String(args.identity || "").trim();
        if (!identity) {
          throw new Error("identity is required for explain_user.");
        }
        payload = explainUserAcrossFlags({
          db,
          identity,
          traits: args.traits && typeof args.traits === "object" ? args.traits : {},
        });
        break;
      }

      case "lower_exposure":
      case "lower_risk": {
        const flag = String(args.flag || "");
        const relExisting = db.releases[flag];
        const currentPct =
          relExisting?.settings.mode === "released"
            ? 100
            : relExisting?.settings.mode === "live"
              ? (relExisting.settings.exposurePct ?? 100)
              : 0;
        const requestedPct = typeof args.targetPct === "number" ? args.targetPct : undefined;
        if (requestedPct !== undefined && requestedPct > currentPct) {
          throw new Error(
            `MCP policy refusal: 'lower_exposure' cannot raise exposure (${requestedPct}% > ${currentPct}%). Use 'request_budget' to get a human approval link.`
          );
        }
        if (args.action === "lower_pct" || requestedPct !== undefined) {
          const decision = await enforceUnifiedExposurePolicy({
            interfaceName: "mcp",
            db,
            sync,
            flag,
            direction: "lower",
            targetPct: requestedPct ?? Math.max(0, currentPct > 25 ? 25 : currentPct > 5 ? 5 : 0),
            reason: String(args.reason || "MCP lower_exposure"),
            keyRecord: agentKey,
            dashboardBaseUrl: deps.agentOpts?.dashboardBaseUrl,
          });
          saveParachuteDb(db);
          payload = decision;
          break;
        }
        const rel = await agentLowerRisk(db, sync, {
          flag,
          action: (args.action as any) || "lower_mode",
          reason: String(args.reason || "MCP lower_exposure"),
          identity: args.identity,
          trait: args.trait,
          value: args.value,
          keyRecord: agentKey,
        });
        saveParachuteDb(db);
        payload = {
          ok: true,
          flag: rel.flag,
          mode: rel.settings.mode,
          exposurePct: rel.settings.exposurePct ?? 0,
          health: rel.healthStatus,
        };
        break;
      }

      default:
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: `Unknown MCP tool '${toolName}'.` },
        };
    }

    return {
      jsonrpc: "2.0",
      id,
      result: {
        content: [{ type: "text", text: JSON.stringify(payload) }],
      },
    };
  } catch (err: any) {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: err?.message || String(err) }) }],
      },
    };
  }
}

export function startParachuteMcpServer(deps: McpHandlerDeps = {}): void {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const req = JSON.parse(trimmed);
      if (req.method === "notifications/initialized" && req.id === undefined) {
        return;
      }
      const resp = await handleMcpJsonRpc(req, deps);
      process.stdout.write(`${JSON.stringify(resp)}\n`);
    } catch (err: any) {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: err?.message || "Parse error" } })}\n`
      );
    }
  });
}
