<p align="center">
  <img src="docs/logo.svg" alt="Parachute logo" width="68" />
</p>

<h1 align="center">Parachute</h1>

<p align="center"><strong>Parachute lets teams — and their AI coding agents — ship risky code without risking users.<br/>Rehearse. Release. Rescue.</strong></p>

<p align="center">
  <a href="https://github.com/Massvippin01/NightWatch/actions/workflows/ci.yml"><img src="https://github.com/Massvippin01/NightWatch/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
</p>

<p align="center"><img src="docs/parachute-opening.gif" alt="The user river: each dot is a recent user; red means the new code failed, the parachute opens and they land safely on the current version" width="760" /></p>

<p align="center">
  <a href="https://massvippin01.github.io/NightWatch/"><strong>Website</strong></a> ·
  <a href="https://massvippin01.github.io/NightWatch/replay/">Recorded replay (no setup)</a> ·
  <a href="https://parachute-dashboard-ruby.vercel.app/demo"><strong>Live demo</strong></a> ·
  Video: <em>placeholder, added at submission</em> ·
  <a href="https://codespaces.new/Massvippin01/NightWatch">Open in Codespaces</a> ·
  <a href="#quickstart">One-command self-host</a>
</p>

Built for the WeMakeDevs x Flagsmith "Toggle Wars" hackathon. The agent is called **Jumpmaster**. Everything below is measured and reproducible from this repo; limits are listed honestly at the end.

---

## Judges: 3-minute tour

**What it is, in two lines.** You wrap a risky function once with `release()`. Parachute keeps the old code (`current`) and the new code (`next`) side by side behind a Flagsmith flag, tests the new code on copies of real traffic, and, if it still fails for a user, answers that same request with the old code.

**The rule:** *Exposure is the line.* Agents can lower exposure on their own. Raising exposure beyond a passkey-signed budget needs a human fingerprint. No API key, CLI flag, MCP tool or chat message can get around that (`403`).

**Track 2 at a glance** (each judging point, and where to check it)

| Judged on | What Parachute does | Check it |
|---|---|---|
| Uses the Flagsmith CLI, API or MCP | Jumpmaster runs through a CLI (`parachute agent plan\|apply\|status\|explain\|lower-risk\|request-exposure`), an HTTP API and an MCP server (`parachute mcp`: `plan_release`, `request_budget`, `release_status`, `explain`, `explain_user`, `lower_exposure`). Flagsmith changes go through the Flagsmith API and CLI. | `apps/nightwatch-core/src/cli.ts`, `src/parachute/agent/mcp.ts` |
| Saves real time | PR in, plan card out: 5 of 5 accurate plans in 4 steps with 1 human click (minutes saved are an estimate). On 20 real open-source PRs it found 94 risky functions and wrote a suggestion for each. | [docs/agent-eval.md](docs/agent-eval.md), [docs/field-test.md](docs/field-test.md) |
| A human approves changes | The agent may lower exposure on its own. Raising it past a passkey-signed budget is refused (`403` or `needs_human` with an approval link) on every interface. | `pnpm prove` (G7), [docs/release-budget.md](docs/release-budget.md) |
| Clear output | Plan card before acting, verified result after, `status --json` in about 80 tokens, a cause card with a fix PR linked to its replay test. | `pnpm parachute agent status --json` |
| Flagsmith does real work | Companion flags, identity overrides (per-user quarantine), segment overrides, Feature Health, Experimentation, local evaluation. | [How we use Flagsmith](#how-we-use-flagsmith) |

**The other tracks we enter**

| Track | In one line | Check it |
|---|---|---|
| 1. Test Something Real | Pre-registered pricing experiment (power calculation, 1,400 users) in Flagsmith Experimentation: checkout +29% with chance to win 99.8%, yet the `mismatch` guardrail (2.03% over a 2% limit) says keep the old pricing and investigate first. | [docs/track1/experiment.md](docs/track1/experiment.md), [plan](docs/track1/plan.md) |
| 3. Open-source Flagsmith | The whole product runs on self-hosted Flagsmith with one `docker compose up` (Flagsmith API, task processor, Postgres, Parachute core, dashboard, demo shop), or in Codespaces. | [Quickstart](#quickstart), [docs/deploy.md](docs/deploy.md) |
| 4. Agent Skills | [`skills/parachute-rollout/SKILL.md`](skills/parachute-rollout/SKILL.md) takes a coding agent through plan, hand-off, watch, explain and lower risk with the CLIs; a human must approve any raise. About 2,630 tokens for the whole job (estimate). | [docs/skill-eval.md](docs/skill-eval.md) |

**How it differs.** Guarded rollouts (LaunchDarkly, and several entries here) stop a rollout after users fail. Parachute rescues the failing request itself with the old code, so the first user is saved. It also bounds the agent with a cryptographic, passkey-signed budget rather than a chat-style "approve?" prompt.

**The three wows**

1. **The first user is saved, not the fifth.** A crash in the new code opens the parachute inside the request: the old code answers and the user still gets a 200. The animation shows the user river ([docs/parachute-opening.gif](docs/parachute-opening.gif)); the live run is `pnpm video-demo`.
2. **A human signs a budget with a passkey; the agent works inside it.** Jumpmaster advances exposure step by step while proof holds; an attempt to go past the budget is refused.
3. **A wrong-price bug is found with 0 users exposed.** Shadow mode runs the new code silently, diffs it against the old, and exports the failing case as a replay test.

**Benchmark headline** (7 bug scenarios x 5 runs, simulated traffic, same seeds for every strategy), users harmed:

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

## How we use Flagsmith

| Flagsmith feature | What Parachute does with it |
|---|---|
| Feature flags | One companion flag `pc_<flag>` per release (never repurposes your app flags); its remote config holds mode, timeout, exposure and validators |
| Flagsmith CLI | Every write after first-time bootstrap goes through the official CLI, and the command is in the audit trail |
| Local evaluation (Node and Python SDKs) | Zero per-request API calls; the same engine powers the who-moves preview |
| Identity overrides (`use_identity_overrides_in_local_eval`) | Per-user quarantine after a failure |
| Segments and segment overrides | Containment (for example stop for `guest` only) |
| Feature Health | Webhook provider marks `pc_<flag>` Unhealthy / Healthy |
| Experimentation | Events `checkout`, `parachute`, `mismatch` as metrics; one real test in [docs/track1/experiment.md](docs/track1/experiment.md) |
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
- Nothing is deployed yet; the hosted live demo (`/demo`) was verified locally only. Full table: [docs/SPEC.md](docs/SPEC.md).

## Roadmap

Flag-combination forensics, an explain-user history timeline, an editor extension, status pages, and more languages for the SDK. Not built yet.

## Credits

Built on [Flagsmith](https://flagsmith.com) (flags, local evaluation, identity overrides, segments, Feature Health, Experimentation, CLI). Ideas borrowed with thanks: shadow/dark launching and replay testing from traffic-mirroring practice, always-valid sequential testing (mixture SPRT) from the A/B testing literature, and WebAuthn passkeys for human approval.

Docs: [docs/MASTER.md](docs/MASTER.md) · [docs/SPEC.md](docs/SPEC.md) · [docs/GAP.md](docs/GAP.md) · [CHANGELOG.md](CHANGELOG.md) · [LICENSE](LICENSE) (MIT)
