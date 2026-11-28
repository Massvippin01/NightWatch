# Legacy Rollout Mode (Deprecated Percentage-Ramp + GitHub-👍 Flow)

> Parachute's primary workflow is documented in [MASTER.md](MASTER.md) (*Rehearse · Release · Rescue* with Jumpmaster, companion flags `pc_<flag>`, and passkey step-up). Legacy rollout mode is kept functional in the backend for backward compatibility and hidden from the main dashboard navigation and `README.md`.

## How Legacy Rollout Mode Works
- **Engine**: `apps/nightwatch-core/src/loop.ts`, `rules.ts`, `events.ts`, `github.ts`, `evidence.ts`, `preflight.ts`, `policy.ts`.
- **Flow**:
  1. PR merges trigger `examples/github-action/nightwatch.yml`, creating a `nightwatch-start` GitHub issue.
  2. Nightwatch watches Flagsmith Postgres experiment events (`experimentation_sdkexperimentationevent`), gates percentage ramps (`10% -> 50% -> 100%`) using `mode: guarded` or `mode: autopilot`, and requires a repository collaborator's `👍` / `/approve` / `/ship` on GitHub.
  3. If treatment error rates breach the 5 safety checks across 2 consecutive brake intervals, it cuts traffic to `0%` via the `flagsmith` CLI and posts a deterministic `🔎 Evidence` card.
- **CLI Commands Still Supported**:
  - `pnpm nightwatch init | doctor | start | status | pause | kill | watch | verify-safety`
  - `pnpm sim`, `pnpm demo`, `pnpm e2e`
- **Direct URLs (Hidden from Primary Navigation)**:
  - Rollout detail: `/rollouts/<id>` (`apps/dashboard/src/app/rollouts/[id]/page.tsx`)
  - Legacy rollout history: `/history` (`apps/dashboard/src/app/history/page.tsx`)
  - Legacy API proxy endpoints: `GET /api/rollouts`, `GET /api/rollouts/:id`, `GET /api/history`
