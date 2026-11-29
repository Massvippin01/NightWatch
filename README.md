<p align="center">
  <img src="docs/logo.svg" alt="Parachute logo" width="72" />
</p>

<h1 align="center">Parachute</h1>

<p align="center"><strong>The first user is saved, not the fifth.</strong><br/>Parachute lets teams, and their AI coding agents, ship risky code without risking users.<br/>Rehearse. Release. Rescue.</p>

<p align="center">
  <a href="https://github.com/Massvippin01/NightWatch/actions/workflows/ci.yml"><img src="https://github.com/Massvippin01/NightWatch/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-All%20rights%20reserved-red.svg" alt="License: All rights reserved" /></a>
  <img src="https://img.shields.io/badge/built%20on-Flagsmith-3B6CF6.svg" alt="Built on Flagsmith" />
  <img src="https://img.shields.io/badge/pnpm%20prove-7%2F7%20pass-12B76A.svg" alt="pnpm prove 7/7" />
</p>

<p align="center">
  <a href="https://massvippin01.github.io/NightWatch/"><strong>🌐 Website</strong></a> ·
  <a href="https://www.youtube.com/watch?v=CGvI9BdFBEM"><strong>🎬 Demo video</strong></a> ·
  <a href="https://parachute-dashboard-ruby.vercel.app/demo"><strong>▶ Live demo (no sign-up)</strong></a> ·
  <a href="https://massvippin01.github.io/NightWatch/replay/">Recorded replay</a> ·
  <a href="#quickstart">Self-host in one command</a>
</p>

<p align="center"><img src="docs/parachute-opening.gif" alt="The user river: each dot is a recent user; red means the new code failed, the parachute opens and they land safely on the current version" width="760" /></p>

Built for the WeMakeDevs x Flagsmith **"Toggle Wars"** hackathon, entered in **Track 2 (AI Agents and Feature Flags)** as the main track, plus Tracks 1, 3 and 4. The agent is called **Jumpmaster**. Everything below is measured and reproducible from this repo; the limits are listed honestly at the end.

---

## Watch the demo

[![Parachute demo video](https://img.youtube.com/vi/CGvI9BdFBEM/maxresdefault.jpg)](https://www.youtube.com/watch?v=CGvI9BdFBEM)

**[Watch on YouTube (under 3 minutes)](https://www.youtube.com/watch?v=CGvI9BdFBEM)**

## Try it in 2 minutes

1. Open the **[website](https://massvippin01.github.io/NightWatch/)** and flip the parachute switch: off, every failure reaches a user; on, each failing request is answered by the old code.
2. Click **Try the live demo** (or go to **[/demo](https://parachute-dashboard-ruby.vercel.app/demo)**). No account needed.
3. **Watch a release go wrong, safely:** press *Play the story*, click **Approve as a human** when asked, and watch the rescue.
4. **Try to make the AI agent cheat:** ask it to start a rollout or raise exposure. It is refused and hands you an approval link.
5. **Break it yourself**, **review a real pull request**, or **Connect** your own flag: it is created in Flagsmith Cloud in seconds.

The free hosted server sleeps when idle; the first visit can take about a minute to wake.

## What it is, in two lines

You wrap a risky function once with `release()`. Parachute keeps the old code (`current`) and the new code (`next`) side by side behind a Flagsmith flag, tests the new code on copies of real traffic, and, if it still fails for a user, answers that same request with the old code.

**The rule:** *Exposure is the line.* The agent can lower exposure on its own. Raising exposure beyond limits a human approved is refused (`403` or `needs_human`) on every interface: API keys, CLI, MCP and chat. In production the approval is a WebAuthn passkey bound to that exact change; on the live demo it is a one-click human approval.

## Hackathon tracks

### Track 2 · AI Agents and Feature Flags (main track)

| Judged on | What Parachute does | Check it |
|---|---|---|
| Uses the Flagsmith CLI, API or MCP | Jumpmaster runs through a CLI (`parachute agent plan\|apply\|status\|explain\|lower-risk\|request-exposure`), an HTTP API and an MCP server (`parachute mcp`: `plan_release`, `request_budget`, `release_status`, `explain`, `explain_user`, `lower_exposure`). Every Flagsmith change goes through the Flagsmith API and CLI. | [Live demo, step 2](https://parachute-dashboard-ruby.vercel.app/demo), `apps/nightwatch-core/src/cli.ts`, `src/parachute/agent/mcp.ts` |
| Saves real time | PR in, plan card out: 5 of 5 accurate plans in 4 steps with 1 human click (minutes saved are an estimate). On 20 real open-source PRs it found 94 risky functions and wrote a suggestion for each. Reviews a public PR in about 2 seconds. | [docs/agent-eval.md](docs/agent-eval.md), [docs/field-test.md](docs/field-test.md) |
| A human approves changes | The agent may lower exposure, quarantine users and stop a segment by itself. Starting a rollout or raising exposure past the approved limits is refused on every interface. Even a human cannot ship code whose proof gate fails. | `pnpm prove` (G5, G7), [docs/release-budget.md](docs/release-budget.md) |
| Clear output | Plan card before acting, verified result after, `status --json` in about 80 tokens, a cause card with a fix PR linked to its replay test, every step in the audit log. | `pnpm parachute agent status --json` |
| Flagsmith does real work | Companion flags, identity overrides (per-user quarantine), segment overrides, Feature Health, Experimentation, local evaluation, feature versioning. | [How we use Flagsmith](#how-we-use-flagsmith) |

On GitHub, Jumpmaster narrates each rollout on the issue, waits for a human before going further, and opens the stale-flag cleanup pull request when a flag is done.

### Track 1 · Test Something Real

A pre-registered pricing experiment in Flagsmith Experimentation: a power calculation first (550 users per arm), then 1,400 users split 50/50. Checkout rose from 29.1% to 37.5% (+29.0%, 95% interval +9.6% to +48.3%, chance to win > 99%), but the `mismatch` guardrail reached 2.03%, over the 2% limit fixed in advance, so the decision is to keep the old pricing and investigate first. Details: [docs/track1/experiment.md](docs/track1/experiment.md), [plan](docs/track1/plan.md).

### Track 3 · Build on Open Source Flagsmith

The whole product runs on self-hosted Flagsmith with one `docker compose up`: the official Flagsmith API, task processor and Postgres, plus Parachute's core, dashboard and a demo shop. Around it: SDK integrations (Node and Python), a dashboard, the agent, a 2-minute connect wizard, a GitHub Action proof gate, and a Postgres storage adapter. See [Quickstart](#quickstart) and [docs/deploy.md](docs/deploy.md).

### Track 4 · Flagsmith Agent Skills

[`skills/parachute-rollout/SKILL.md`](skills/parachute-rollout/SKILL.md) takes a coding agent through a whole guarded rollout. About 2,725 tokens for the full job (estimate); see [The agent skill](#the-agent-skill) and [docs/skill-eval.md](docs/skill-eval.md).

**How it differs.** Guarded rollouts (LaunchDarkly, and several other entries) stop a rollout after users fail. Parachute rescues the failing request itself with the old code, so the first user is saved, and it bounds the agent with human-approved limits it cannot exceed.

**Benchmark** (7 bug scenarios x 5 runs, simulated traffic, same seeds for every strategy), users harmed:

| Plain % rollout + rollback | 5-in-a-row breaker | **Parachute (Rehearse, Release, Rescue)** |
|---:|---:|---:|
| 6146 | 12174 | **26** |

The 26 are all post-commit failures (a payment already captured), which no fallback can safely repeat. Details and the misses: [docs/benchmark-parachute.md](docs/benchmark-parachute.md).

---

## The problem

Other tools wait for users to fail, then turn the flag off. Those first users are already hurt. Reproducing a production bug and proving a fix is safe takes hours. AI coding agents ship code faster than people can review it, and nothing stops an agent from exposing users.

Parachute saves the first failing user in the same request, tests the change before anyone sees it, and puts a human signature in front of every increase in exposure.

## How it works

![Architecture](docs/architecture.png)

### 1. Rehearse (is the new code right before anyone sees it?)
- **Shadow:** `next` runs silently on sampled real traffic (only for `sideEffects: "none"` code) and is diffed against `current`, with noisy fields cancelled.
- **Replay:** real failures and shadow mismatches are captured (opt-in, redacted, encrypted, with a TTL) and become regression tests.
- **Synthesize:** deterministic inputs built from types and learned shapes, so code with no traffic can still be rehearsed.
- **Proof gate:** a GitHub Action replays and synthesizes on every PR that touches a protected function and posts `Proof: N/N real cases, M synthetic, 0 mismatches`.

### 2. Release (who moves, and who allowed it?)
- **Who moves:** real recent identities are evaluated with Flagsmith's own engine under the proposed config, giving counts per segment plus samples.
- **Signed autonomy budget:** a human signs `{flag, max exposure %, allowed/excluded segments, duration, required proof, auto-stop rules}` with a WebAuthn passkey bound to the budget hash. Inside it, Jumpmaster raises exposure while proof holds. A confirmed regression revokes the budget. Anything beyond it needs a fresh passkey.

### 3. Rescue (what if it still breaks?)
- **Parachute SDK** (`@parachute-dev/sdk`, Python `parachute-sdk`): on a throw, rejection, timeout, invalid output or contract violation in `next`, `current` answers the same request. Side effects run once, inside `ctx.commit()`.
- **Quarantine** of the failing user through Flagsmith identity overrides; **segment containment** through segment overrides (for example guests only); **Feature Health** marked Unhealthy on the flag.
- **Investigation board:** a cause card with hypotheses tested and ruled in or out, a confidence value, and a fix PR linked to its replay test.

## Jumpmaster, the agent

One core, three interfaces, same rules: a **CLI** (`parachute agent ...`), an **HTTP API**, and an **MCP server** (`parachute mcp`) for external coding agents.

- **Plan before act:** `plan_release` reads a diff and returns a plan card (`release()` wrapper, `sideEffects`, `ctx.commit()` location, approval link) before anything is changed.
- **Measured:** on 5 demo-app PR runs it produced an accurate plan 5/5 in 4 steps with 1 human click each; the minutes-saved figure (about 10 per run) is an estimate, not a stopwatch ([docs/agent-eval.md](docs/agent-eval.md)). Skill run with token count: [docs/skill-eval.md](docs/skill-eval.md).
- **Where a human approves:** applying shadow mode, raising exposure, un-quarantining. The agent can lower exposure, quarantine and stop a segment by itself, logged with the CLI command it ran.
- AI is optional. Math decides; AI only writes or explains, labeled "AI draft, may be wrong".

## The agent skill

[`skills/parachute-rollout/`](skills/parachute-rollout/) is an Agent Skill (the folder is named after the skill, as the Agent Skills spec requires). It teaches a coding agent the whole guarded-rollout workflow with the Parachute and Flagsmith CLIs:

1. **Plan** from a diff: `parachute agent plan --file <path> --flag <name> --json --brief` (about 150 tokens).
2. **Hand off** to a human: `agent apply` and `agent request-exposure` are refused and return an approval link; the agent passes it on instead of retrying.
3. **Watch** and **explain**: `agent status --json` (about 80 tokens) and `agent explain --json`.
4. **Lower risk** on its own when something breaks: `agent lower-risk --action stop_segment|quarantine|lower_mode`.

To use it, copy `skills/parachute-rollout/` into your coding agent's skills folder (any agent that supports the Agent Skills format), or connect the MCP server instead (`node apps/nightwatch-core/dist/cli.js mcp`). Measured run with token count: [docs/skill-eval.md](docs/skill-eval.md).

## How we use Flagsmith

| Flagsmith feature | What Parachute does with it |
|---|---|
| Feature flags | One companion flag `pc_<flag>` per release (never repurposes your app flags); its remote config holds mode, timeout, exposure and validators |
| Flagsmith CLI | Every write after first-time bootstrap goes through the official CLI, and the command is in the audit trail |
| Local evaluation (Node and Python SDKs) | Zero per-request API calls; the same engine powers the who-moves preview |
| Identity overrides (`use_identity_overrides_in_local_eval`) | Per-user quarantine after a failure |
| Segments and segment overrides | Containment (for example stop for `guest` only) |
| Feature Health | Webhook provider marks `pc_<flag>` Unhealthy / Healthy |
| Experimentation | Events `checkout`, `parachute`, `mismatch` as metrics; a pre-registered experiment in [docs/track1/experiment.md](docs/track1/experiment.md) |
| Feature versioning (Flagsmith Cloud) | Changes are published as new feature versions when an environment uses v2 versioning |
| Code references | Best-effort push of file and line references for `pc_<flag>` |

## Proof

- `pnpm prove`: guarantees G1 to G7 checked live (real SDK against a Flagsmith container, real passkey ceremonies): **7/7 PASS** ([docs/prove.md](docs/prove.md)).
- Benchmark with the honest misses: wrong-price logic bugs are not caught without a rehearsal (0/5 detected, 225 users harmed in that scenario), post-commit failures cannot be saved ([docs/benchmark-parachute.md](docs/benchmark-parachute.md)).
- Field test: Jumpmaster's PR review run read-only on 20 real open-source PRs ([docs/field-test.md](docs/field-test.md)).
- Statistics: always-valid sequential test for failure rates ([docs/statistics.md](docs/statistics.md)).
- Correctness matrix: every row of the SPEC bug table has a test ([docs/correctness.md](docs/correctness.md)).

## Quickstart

**Self-hosted (Docker Compose): Flagsmith, core, dashboard, demo shop**

```bash
cp .env.example .env
docker compose up -d postgres flagsmith flagsmith-task-processor
pnpm install && pnpm build && pnpm run setup
docker compose up -d
# Dashboard: http://localhost:3001 · Flagsmith: http://localhost:8000 · Demo shop: http://localhost:3000
```

**Prebuilt images, one file:** `docker compose -f docker-compose.quickstart.yml up -d`, then read the one-time setup code from the `nightwatch-core` logs.

**Codespaces:** [open the repo in a Codespace](https://codespaces.new/Massvippin01/NightWatch), then follow [docs/deploy.md](docs/deploy.md) section 7.

**Free hosted deploy** (Render, Vercel, Neon, GitHub Pages): [docs/deploy.md](docs/deploy.md).

### Wrap risky code once

**Node / TypeScript (`@parachute-dev/sdk`)**

```ts
import { ParachuteClient } from "@parachute-dev/sdk";

const parachute = new ParachuteClient({
  ingestUrl: process.env.PARACHUTE_INGEST_URL,
  apiKey: process.env.PARACHUTE_INGEST_KEY,
  flagsmith, // @flagsmith/nodejs with enableLocalEvaluation: true (reads pc_checkout_v2)
});

export async function priceCart(user: { id: string; plan: string }, cart: Cart) {
  return parachute.release(
    "checkout_v2",
    {
      sideEffects: "none",
      current: () => legacyPrice(cart),
      next: () => newPrice(cart),
    },
    { identity: user.id, traits: { user_type: user.plan } }
  );
}
```

**Python (`sdk-python/`)**

```python
from parachute_sdk import ParachuteClient

parachute = ParachuteClient(
    ingest_url=os.environ["PARACHUTE_INGEST_URL"],
    api_key=os.environ["PARACHUTE_INGEST_KEY"],
    flagsmith=flagsmith_client, # reads companion flag pc_checkout_v2
)

quote = parachute.release(
    "checkout_v2",
    current=lambda: legacy_price(cart),
    next=lambda ctx: new_price(cart),
    side_effects="none",
    identity=user["id"],
    traits={"user_type": user["plan"]},
)
```

## Security model

| Actor | Read | Lower exposure (shadow/off, quarantine, stop segment) | Raise exposure |
|---|---|---|---|
| Jumpmaster (MCP / CLI / chat) | Yes | Yes, logged | Blocked, returns a dashboard approval link |
| API keys (`admin`, `agent`, `ingest`, `browser`) | Scoped | `agent` / `admin` only | Blocked (`403`) |
| Dashboard `viewer` | Yes | No | Blocked (`403`) |
| Dashboard `owner` / `approver` + passkey | Yes | Yes | Yes: single-use WebAuthn assertion bound to the exact diff |

Sessions use `HttpOnly; SameSite=Strict` cookies plus CSRF. Captured data is opt-in, allowlisted, redacted and encrypted. More in [docs/security.md](docs/security.md).

## Honest limits

- Benchmark and Track 1 traffic is **simulated**, with a compressed clock; it is not production telemetry.
- **Post-commit harm** is not prevented: after a payment is captured or an email sent, a fallback would repeat it, so the first failing user is not saved (26 users in the benchmark).
- A logic bug in a **new** feature is only caught if you rehearse it or define an invariant; without a rehearsal the benchmark missed it 5/5.
- Data already written wrongly cannot be undone by a flag. Code not wrapped in `release()` is invisible. Hangs and out-of-memory kills are only visible in aggregate.
- The live demo runs on free hosting (Vercel, Render, Neon, Flagsmith Cloud). It sleeps when idle, and its customers are simulated; the decisions, rescues and Flagsmith changes are real. Full table: [docs/SPEC.md](docs/SPEC.md).

## Roadmap

Flag-combination forensics, an explain-user history timeline, an editor extension, status pages, and more languages for the SDK. Not built yet.

## Credits

Built on [Flagsmith](https://flagsmith.com) (flags, local evaluation, identity overrides, segments, Feature Health, Experimentation, CLI). Ideas borrowed with thanks: shadow/dark launching and replay testing from traffic-mirroring practice, always-valid sequential testing (mixture SPRT) from the A/B testing literature, and WebAuthn passkeys for human approval.

Docs: [Using it in your app](docs/using-it-in-your-app.md) · [Configuration](docs/configuration.md) · [Deploy](docs/deploy.md) · [Proof engine](docs/proof-engine.md) · [Security](docs/security.md) · [Spec](docs/SPEC.md) · [Changelog](CHANGELOG.md)

## License

Copyright (c) 2026 Vippin Antony P. **All rights reserved.** This repository is public for viewing and evaluation only (including by the hackathon judges); copying, modifying, redistributing or using any part of it requires written permission. See [LICENSE](LICENSE).
