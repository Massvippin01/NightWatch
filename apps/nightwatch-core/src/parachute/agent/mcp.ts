import * as readline from "node:readline";
import { buildReleaseApiView } from "../brain.js";
import { requestExposure } from "../budget.js";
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
    name: "apply_shadow",
    description:
      "Never mutates exposure directly; returns a human Dashboard passkey approval link for provisioning companion flag pc_<flag> in shadow mode.",
    inputSchema: {
      type: "object",
      properties: {
        flag: { type: "string" },
        planId: { type: "string" },
        approver: { type: "string" },
        confirmationToken: { type: "string" },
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
      "Explain shadow mismatch groups, confirmed failures, and active escalations in plain English.",
    inputSchema: {
      type: "object",
      properties: {
        flag: { type: "string" },
      },
      required: ["flag"],
    },
  },
  {
    name: "lower_risk",
    description: "Lower risk autonomously (lower_mode, quarantine identity, stop_segment) and record reason.",
    inputSchema: {
      type: "object",
      properties: {
        flag: { type: "string" },
        action: { type: "string", enum: ["lower_mode", "quarantine", "stop_segment"] },
        reason: { type: "string" },
        identity: { type: "string" },
        trait: { type: "string" },
        value: { type: "string" },
      },
      required: ["flag", "action", "reason"],
    },
  },
  {
    name: "raise_risk",
    description:
      "Request or propose raising release exposure via G7 enforcement. Inside an active signed budget, executes safely via Flagsmith CLI; otherwise returns an approval link.",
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
    name: "request_exposure",
    description:
      "Request a specific live exposure percentage (0-100) enforced against the human-signed G7 autonomy budget.",
    inputSchema: {
      type: "object",
      properties: {
        flag: { type: "string" },
        targetPct: { type: "number" },
      },
      required: ["flag", "targetPct"],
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

      case "apply_shadow": {
        const flag = String(args.flag || "");
        payload = agentProposeRaiseRiskInstead(db, flag, "shadow", "mcp-agent", deps.agentOpts);
        saveParachuteDb(db);
        break;
      }

      case "release_status": {
        const flag = typeof args.flag === "string" ? args.flag : undefined;
        if (flag && db.releases[flag]) {
          const view = buildReleaseApiView(db.releases[flag]);
          payload = {
            flag: view.flag,
            mode: view.settings.mode,
            health: view.healthStatus,
            metrics: view.metrics,
            segmentStops: view.segmentStops.map((s) => `${s.trait}=${s.value}`),
            inbox: buildAgentInboxView(db, flag),
          };
        } else {
          payload = {
            releases: Object.values(db.releases).map((r) => {
              const v = buildReleaseApiView(r);
              return { flag: v.flag, mode: v.settings.mode, health: v.healthStatus, metrics: v.metrics };
            }),
            timeSaved: computeTimeSaved(db, flag),
          };
        }
        break;
      }

      case "explain": {
        const res = await runAgentWatchAndExplain(db, sync, String(args.flag || ""), deps.agentOpts);
        saveParachuteDb(db);
        payload = res;
        break;
      }

      case "lower_risk": {
        const rel = await agentLowerRisk(db, sync, {
          flag: String(args.flag || ""),
          action: args.action,
          reason: String(args.reason || "MCP lower_risk"),
          identity: args.identity,
          trait: args.trait,
          value: args.value,
          keyRecord: agentKey,
        });
        saveParachuteDb(db);
        payload = { ok: true, flag: rel.flag, mode: rel.settings.mode, health: rel.healthStatus };
        break;
      }

      case "raise_risk": {
        const flag = String(args.flag || "");
        const targetPct = typeof args.targetPct === "number" ? args.targetPct : args.targetMode === "released" ? 100 : undefined;
        if (targetPct !== undefined) {
          const expRes = await requestExposure({
            db,
            sync,
            flag,
            targetPct,
            targetMode: args.targetMode,
            keyRecord: agentKey,
            dashboardBaseUrl: deps.agentOpts?.dashboardBaseUrl,
            source: "mcp",
          });
          saveParachuteDb(db);
          payload = expRes;
          break;
        }
        const res = agentProposeRaiseRiskInstead(
          db,
          flag,
          args.targetMode || "live",
          "mcp-agent",
          deps.agentOpts
        );
        saveParachuteDb(db);
        payload = res;
        break;
      }

      case "request_exposure": {
        const expRes = await requestExposure({
          db,
          sync,
          flag: String(args.flag || ""),
          targetPct: Number(args.targetPct ?? 0),
          keyRecord: agentKey,
          dashboardBaseUrl: deps.agentOpts?.dashboardBaseUrl,
          source: "mcp",
        });
        saveParachuteDb(db);
        payload = expRes;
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
