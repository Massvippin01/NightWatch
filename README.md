# 🌙 Nightwatch — Guarded Rollouts for Self-Hosted Flagsmith

**Brake fast, accelerate carefully.**  
**The agent can pull the brake, never the accelerator.**

Nightwatch turns every Flagsmith multivariate feature flag into an asymmetric, human-gated progressive rollout. A 30-second read-only Postgres brake stops buggy releases fast, while only human collaborators with repository write access can approve ramps or ship via GitHub issue reactions (`👍` / `👎`) and slash commands.

## Why Nightwatch
Coding agents now write and ship code behind feature flags autonomously. Flagsmith Experimentation computes Bayesian statistics (`chance_to_win`, `srm_p_value`) cleanly—but agents still shouldn't approve ramping their own code, and warehouse results refresh every 5 minutes while broken deploys burn users in seconds. Nightwatch separates **fast braking** from **human-gated acceleration**.

## Quick Start (5 Steps)

1. **Start Self-Hosted Stack**
   ```bash
   cp .env.example .env
   # Set GITHUB_TOKEN and GITHUB_REPO in .env
   docker compose up -d postgres flagsmith flagsmith-task-processor
   ```
2. **Initialize Flagsmith & Verify Pre-Flight**
   ```bash
   pnpm install && pnpm build
   pnpm run setup
   node apps/nightwatch-core/dist/cli.js init
   ```
3. **Wire 3 Lines in Your App** (see [docs/using-it-in-your-app.md](docs/using-it-in-your-app.md)):
   Initialize `@flagsmith/nodejs` with `eventProcessorConfig.eventsApiUrl`, call `getExperimentFlag` server-side where the feature renders, and emit `checkout_view`, `checkout`, and `error` events.
4. **Start Guarded Rollout & Services**
   ```bash
   docker compose up -d
   node apps/nightwatch-core/dist/cli.js start new_checkout
   ```
5. **Approve in GitHub**
   React `👍` in the opened GitHub issue to move `0% -> 5% -> 25% -> 50% -> ship`, or `👎` to pull the kill switch immediately.

> Open **Demo Shop** at `http://localhost:3000`, **Nightwatch Dashboard** at `http://localhost:3001`, and **Flagsmith** at `http://localhost:8000`.

## How It Works

```
Flagsmith Postgres (events) ──[30s SQL Brake: nightwatch_readonly]──▶ Kill Proposal / Not-Your-Fault Pause / SRM
                                                                            │
Flagsmith Task Processor   ──[5m official results/refresh]──────▶ Ready for Step N? ──▶ GitHub Issue (👍 / 👎)
```

| Actor | `start` / `status` | `pause` / `kill` (Brake) | `approve` / `resume` / `ship` / `abandon` |
|---|---|---|---|
| Coding agent / CLI / skill | Yes | Yes | **NO (Human-only)** |
| Repo collaborator (`admin` / `maintain` / `write`) | Yes | Yes | **Yes (via GitHub issue)** |
| Bots / read-only users / token self | No | No | No |

## Observed Engineering Benchmarks (So Far)
- **Live Flag Rollout Propagation** (10% → 50% / 50% → 100%, 2s SDK local-eval refresh): **`1.65 s` / `1.97 s`**
- **Live Bug Detection to `KILL PROPOSED`** (`sim --scenario bug`, Step 3, 10s loop interval in Audit 2A): **`~38 s`** after traffic start (2 consecutive breaches past 50 users/variant)
- *(End-to-end GitHub reaction timings and live dashboard kill GIF pending Phase 2B/3A live capture once `GITHUB_TOKEN` and `GITHUB_REPO` are configured.)*

## PR-Merge Auto-Start (No Public URL Required)

Copy [`examples/github-action/nightwatch.yml`](examples/github-action/nightwatch.yml) to `.github/workflows/nightwatch.yml` in your application repository.

When a merged PR adds a `getExperimentFlag("<flag>")` (Node) or `get_experiment_flag("<flag>")` (Python) call — or carries a `nightwatch:<flag>` label — GitHub Actions opens a rollout issue labelled `nightwatch-start`. Nightwatch Core detects it on its next GitHub poll, provisions the Flagsmith experiment at **0%**, posts the autopilot plan, and waits for a single human 👍 (if another rollout is already active, the new one queues automatically). The GitHub Action can only start — it can never approve or ship. See [examples/github-action/README.md](examples/github-action/README.md).

## Documentation & Security
- [PR Auto-Start GitHub Action](examples/github-action/README.md)
- [Runbook (Normal / Bug / Outage)](docs/runbook.md)
- [Using Nightwatch in Your App](docs/using-it-in-your-app.md)
- [Configuration Reference](docs/configuration.md)
- [Architecture & Design](docs/design.md)
- [Security Model](docs/security.md) (scoped tokens, collaborator write check, read-only DB user, no LLM in product, Flagsmith CLI write guard & bootstrap exception)
- [Coding Agent Skill](skill/SKILL.md)

## Known Limits
- Demo bug (`// PLANTED BUG (demo)`) and traffic (`pnpm sim`) are intentionally simulated for verification.
- Single active rollout at a time (one atomic JSON state file).
- Statistical gates require sufficient traffic (`>= 50` exposed identities per variant).

## Built On
- **Flagsmith**: Official Docker Compose stack, Flagsmith CLI (`flagsmith api`), `@flagsmith/nodejs` SDK, Next.js App Router pattern, and Bayesian engine ported from `api/experimentation/stats.py`.
- Progressive delivery architecture inspired by **Flagger**, **Argo Rollouts**, and **Kayenta** (credits only, original implementation).

## License
[MIT](LICENSE)
