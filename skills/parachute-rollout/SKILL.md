---
name: parachute-rollout
description: Run a guarded Flagsmith rollout with Parachute and its agent Jumpmaster. Use when shipping or changing risky code behind a Flagsmith feature flag, when planning a rollout from a pull request or diff, when a release is failing and risk must be lowered, or when asked why a user sees a flag value. The agent plans, watches, explains and lowers risk with the Parachute and Flagsmith CLIs; only a human may start a rollout or raise exposure.
license: Proprietary, all rights reserved. See LICENSE in the repository root.
compatibility: Needs Node 20+, the Parachute CLI (pnpm parachute, i.e. node apps/nightwatch-core/dist/cli.js), a running Parachute core and a Flagsmith instance (self-hosted or Cloud).
metadata:
  author: Vippin Antony P
  version: "1.1"
---

# Parachute Agent & Guarded Rollout Skill

Wrap risky functions once with `release(flag, { current, next, sideEffects }, { identity, traits })`. Let Parachute Agent plan, provision Flagsmith flags via the `flagsmith` CLI, watch shadow/live telemetry, explain issues, draft fix PRs, and lower risk automatically — while humans keep final sign-off over every risk increase.

## Safety Contract (Non-Negotiable G5 Rule)

| Action | Coding Agent (`parachute agent` / `mcp`) | Human (Dashboard Approve Flow / `write` collaborator) |
|---|---|---|
| `agent plan`, `agent status`, `agent explain` | **Yes** (use `--json` for compact tokens) | Yes |
| `agent lower-risk` (`lower_mode`, `quarantine`, `stop_segment`) | **Yes** (autonomous protection + logged reason) | Yes |
| `agent apply` (shadow), `agent request-exposure` above the signed budget, raising mode (`off -> shadow -> live -> released`), un-quarantine | **NO — refused (403 or `needs_human` with an approval link) until a human signs with a passkey** | **Yes** |

- **Never** bypass the Dashboard human confirmation token or attempt to raise risk directly from an API key, CLI subcommand, chat message, or MCP call.
- **Always** use compact JSON (`parachute agent plan --json --brief`, `parachute agent status --json`) to conserve agent context tokens.
- **Always** route Flagsmith mutations through the `flagsmith` CLI and inspect `flagsmithCliCommand` in the audit trail.

## Quick Workflow (Parachute CLI & MCP)

### 1. Plan from a PR or diff (`intake`)
```bash
parachute agent plan --file src/app/api/checkout/route.ts --flag pricing_v2 --json --brief
```
`--brief` prints only what you need (functions, `sideEffects`, commit point, risk, approval link) in about 150 tokens. Drop it only if you need the full PR-review markdown.
Or over MCP (`parachute mcp`):
- Tool `plan_release`: returns the `release()` Plan Card (`sideEffects: "yes" | "none"`, `ctx.commit()` locator, `shadowKind`, wrapper codemod, and Dashboard approval URL).

### 2. Hand Off Approval to the Human (Dashboard)
Never try to raise exposure yourself. Over MCP, `request_budget` returns the approval link; over the CLI, `agent apply` and `agent request-exposure` refuse without a human:
- Send the user the `approvalUrl` (`http://localhost:3001/?approve=<flag>`).
- In the Dashboard **Agent Inbox**, a human reviews *"what changes, for whom"*, clicks **Approve**, and issues a single-use `confirmationToken`.
- Only after approval does `agent apply` create the Flagsmith flag + metrics + experiment via the `flagsmith` CLI, set remote config to `shadow`, and open a **Draft PR** (never auto-merged).

### 3. Watch, Explain & Lower Risk
```bash
# Compact JSON status (~100 tokens)
parachute agent status --flag pricing_v2 --json

# Plain-English explanation of shadow mismatch groups, regressions & escalations
parachute agent explain --flag pricing_v2 --json

# Autonomous risk reduction if a problem appears
parachute agent lower-risk --flag pricing_v2 --action stop_segment --trait plan --value guest --reason "Guest mismatch/crash"
```

### 4. MCP Server Tools (`parachute mcp`)
Start stdio JSON-RPC 2.0 MCP server with `parachute mcp`. Exposed tools:
- `plan_release` — scan changed files/diffs and return a `release()` Plan Card + `approvalUrl`
- `request_budget` — ask a human for a passkey-signed budget or shadow approval; never changes exposure, returns the Dashboard approval URL
- `release_status` — compact token-efficient JSON status per flag or globally
- `explain` — plain-English telemetry explanation (optional cached LLM draft labeled `"AI draft, may be wrong"`)
- `explain_user` — which `pc_` flags an identity sees, which variant, and why (segment, quarantine, budget bucket)
- `lower_exposure` — lower the percentage or mode, quarantine an identity, or stop a segment immediately; refuses any raise

## SDK Wrapping Rules (TS `@parachute-dev/sdk` & Python `parachute-sdk`)
1. Always declare `sideEffects: "none"` OR `"yes"` explicitly (`shadow` refuses missing/unsafe side effects).
2. For side-effecting code (`sideEffects: "yes"`), isolate DB writes/payments/emails inside `await ctx.commit(async () => ...)` and validate before committing.
3. Wrap React client components with `<Release flag="..." current={Old} next={New} />` using the low-trust `"browser"` key scope.
