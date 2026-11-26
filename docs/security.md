# Nightwatch Security Model

Nightwatch is built around one asymmetric safety invariant: **autonomous processes and coding agents may pull the emergency brake, never the accelerator**.

## 1. Human-Only Accelerator & Ship Boundary
- The `nightwatch` CLI supports only `init`, `start`, `status`, `pause`, `kill`, and `watch`.
- Any attempt to run `approve`, `ramp`, `resume`, `ship`, or `abandon` from the CLI exits non-zero with:
  `"Approving and shipping are human-only. Use the GitHub issue."`
- The dashboard HTTP API (`GET /api/rollouts`, `GET /api/rollouts/:id`) rejects all `POST`, `PUT`, `PATCH`, and `DELETE` requests with `405 Method Not Allowed`.
- `nightwatch-core` does not publish port `4000` publicly on the host in `docker-compose.yml`; only `dashboard` accesses it inside the internal Docker network.

## 2. Scoped GitHub Permissions
- Nightwatch uses `@octokit/rest` with a fine-grained Personal Access Token scoped to a single repository (`Issues: Read/Write`, `Pull requests: Read/Write`, `Contents: Read/Write`, `Metadata: Read`).
- Before honoring any slash command (`/approve`, `/kill`, `/pause`, `/resume`, `/ship`, `/abandon`) or reaction (`👍` / `👎` strictly on the current decision comment), Nightwatch verifies `GET /repos/{owner}/{repo}/collaborators/{username}/permission`.
- Only `admin`, `maintain`, and `write` collaborators are accepted.
- Users of type `Bot` and the token's own authenticated login are ignored silently. Non-collaborators and `read`/`triage` users receive an explicit refusal reply.

## 3. Read-Only Postgres User for Fast Brake Queries
- `docker/postgres-init/init-readonly.sql` creates a dedicated `nightwatch_readonly` role granted `SELECT` exclusively on `experimentation_sdkexperimentationevent`.
- All queries in `apps/nightwatch-core/src/events.ts` are strictly parameterized (`$1..$4`) with zero string interpolation.

## 4. Flagsmith CLI Writes & Bootstrap Exception (`D-017`)
- All live Flagsmith experiment writes (`start/`, `pause/`, `rollout/`, `complete/`, `results/refresh/`) and post-bootstrap setup writes execute exclusively through the official `flagsmith` CLI (`apps/nightwatch-core/src/flagsmith.ts`) with `--no-input` and a 10-second `SIGKILL` timeout.
- Enforced by a static unit test (`apps/nightwatch-core/src/flagsmith.test.ts`) that fails if any `POST`, `PATCH`, `PUT`, or `DELETE` call to Flagsmith appears outside `flagsmith.ts`.
- **One-Time Bootstrap Exception (`D-017`)**: `bootstrapMasterApiKey` in `flagsmith.ts` uses direct HTTP `POST` solely during initial setup when `FLAGSMITH_MASTER_API_KEY` does not yet exist (`auth/login/`, `auth/users/`, `organisations/`, `master-api-keys/`), because `flagsmith` CLI v2 requires an Organisation Master API Key and cannot authenticate headlessly with email/password or mint the initial key.

## 5. AI Forensics Redaction & Prompt-Injection Defense
- Before calling `AI_COMMAND` or `AI_BASE_URL`, `redactSensitiveText` in `apps/nightwatch-core/src/ai.ts` strips emails, UUIDs, GitHub/OpenAI/Flagsmith tokens and master keys, Bearer headers, and 8+ digit numbers.
- Untrusted `error` event metadata strings are isolated inside an explicit untrusted-data block with instructions to ignore embedded directives.
- AI output is posted **text-only** (`🔎 Suspect (AI, may be wrong)`). It never runs commands, edits flags, or merges code.
