# Nightwatch Security Model

Nightwatch is built around one asymmetric safety invariant: **autonomous processes, CLI tooling, and CI workflows can start or pull the emergency brake on a rollout — never approve a rollout or push traffic forward.**

## 1. Human-Only Plan Approval & Shipping
- The `nightwatch` CLI accepts only `init`, `doctor`, `start`, `status`, `pause`, `kill`, `watch`, and `verify-safety`.
- Any attempt to run `approve`, `approve-plan`, `ramp`, `resume`, `ship`, or `abandon` from the CLI exits with status `1` and:
  `"Approving and shipping are human-only. Use the GitHub issue."`
- In `guarded` mode, humans must approve each step (`👍` / `/approve`) and shipping (`👍` / `/ship`). In `autopilot` mode, a rollout remains frozen at `0%` (`waiting`) until an authorized human collaborator approves the autopilot plan once (`👍` / `/approve-plan`), and humans can `/pause`, `/kill`, or `/abort` at any time.
- The Nightwatch Core HTTP server (`apps/nightwatch-core/src/api.ts`) is strictly read-only (`GET` / `HEAD` only; rejects `POST`, `PUT`, `PATCH`, `DELETE` with `405 Method Not Allowed`) and is not exposed on a public host port in `docker-compose.yml`.

## 2. Scoped GitHub Tokens & Collaborator Verification
- Nightwatch uses `@octokit/rest` with a repository-scoped Personal Access Token (`GITHUB_TOKEN` -> `GITHUB_REPO`). Recommended fine-grained scopes on `GITHUB_REPO`: **Issues (Read/Write)**, **Pull requests (Read)**, **Metadata (Read)**.
- Before honoring any slash command or reaction (`👍` / `👎` strictly on the current decision comment ID), Nightwatch verifies `GET /repos/{owner}/{repo}/collaborators/{username}/permission` (`apps/nightwatch-core/src/github.ts`).
- Only **`admin`**, **`maintain`**, and **`write`** collaborators are accepted.
- Users of type `Bot`, `[bot]` suffixes, and `GITHUB_TOKEN`'s own authenticated login are ignored silently so Nightwatch can never self-approve its own issue comments. Using a separate bot GitHub account for `GITHUB_TOKEN` is checked by `nightwatch doctor`.

## 3. GitHub Action Can Only Start (`nightwatch-start`)
- The PR-merge workflow ([`examples/github-action/nightwatch.yml`](../examples/github-action/nightwatch.yml)) requests minimal token permissions (`contents: read`, `pull-requests: read`, `issues: write`).
- On PR merge, the Action can **only** create a GitHub issue labelled `nightwatch-start`. It never posts `👍`, never comments `/approve` or `/approve-plan`, and never calls Flagsmith directly.

## 4. Test-Only `HUMAN_TEST_TOKEN` Isolation
- `HUMAN_TEST_TOKEN` exists solely for automated end-to-end tests (`scripts/e2e.ts`) to simulate a human collaborator pressing `👍` / `/approve` / `👎` during test runs.
- Enforced by `apps/nightwatch-core/src/github.test.ts`, which fails if any source file under `apps/` or `packages/` references `HUMAN_TEST_TOKEN`.

## 5. Read-Only Postgres User for Fast Brake Queries
- `docker/postgres-init/init-readonly.sql` creates the dedicated `nightwatch_readonly` Postgres role granted **`SELECT` exclusively** on `experimentation_sdkexperimentationevent`.
- All queries in `apps/nightwatch-core/src/events.ts` use parameterized bindings (`$1..$4`) with zero string interpolation of untrusted inputs.

## 6. Flagsmith CLI Writes & Bootstrap Exception (`D-017`)
- All live experiment mutations (`start/`, `pause/`, `rollout/`, `complete/`, `results/refresh/`, feature creation, metric creation, and guarded description sync/restore) run through the official `flagsmith` CLI (`apps/nightwatch-core/src/flagsmith.ts`) with `--no-input` and a `10000ms` `SIGKILL` timeout.
- Enforced by a static unit test (`apps/nightwatch-core/src/flagsmith.test.ts`) checking that no other file in `apps/` or `packages/` issues `fetch()` or Flagsmith HTTP write calls.
- **One-Time Bootstrap Exception (`D-017`):** `bootstrapMasterApiKey` in `apps/nightwatch-core/src/flagsmith.ts` makes direct HTTP `POST` calls solely during initial `pnpm run setup` when `FLAGSMITH_MASTER_API_KEY` is missing or invalid (`auth/users/`, `auth/login/`, `organisations/`, `master-api-keys/`), because `flagsmith` CLI v2 requires an Organisation Master API Key and cannot authenticate with email/password non-interactively.

## 7. No LLM in the Product (Deterministic Forensics)
- Nightwatch makes **zero LLM or external inference API calls**.
- Failure attribution (`🔎 Evidence` in `apps/nightwatch-core/src/evidence.ts`) and release reports (`apps/nightwatch-core/src/report.ts`) compute everything deterministically from Flagsmith's data, parameterized SQL event counts, trait cohort breakdown, stack-trace regex grouping, and local Bayesian statistics (`@parachute-dev/stats`), verified by `pnpm nightwatch verify-safety`.
