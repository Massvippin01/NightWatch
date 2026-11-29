# Historical Build Ledger (Archived v1/v2 Plan -> Superseded by [docs/MASTER.md](docs/MASTER.md))

> **ARCHIVED / SUPERSEDED NOTICE**: The authoritative single source of truth is now **[docs/MASTER.md](docs/MASTER.md)** (*PARACHUTE — MASTER PLAN v3*).
> Older pre-v3 planning prose that contradicted MASTER PLAN v3 has been archived to [docs/archive/PLAN-v1-v2.md](docs/archive/PLAN-v1-v2.md); below are preserved Phase Gate records and the technical Decision Log (`D-001`–`D-017`).

---

## Preserved Milestones & Decision Log

*(Historical sections 0–4 of the v1/v2 Nightwatch brief were archived verbatim in [docs/archive/PLAN-v1-v2.md](docs/archive/PLAN-v1-v2.md). Legacy percentage-ramp + GitHub-👍 rollout mode is documented in [docs/legacy.md](docs/legacy.md).)*

---

## 5. PHASES & ACCEPTANCE CRITERIA

- **Phase 0 — Spike**: PASSED. Confirmed all Section 3 facts, verified events table and Postgres warehouse, ported stats engine with 13/13 passing tests, captured real response JSONs.
- **Phase 0B — Clean REST Setup**: PASSED. Verified end-to-end setup script (`docs/spike/setup.ts`) on fresh wiped stack using only REST API, verified multivariate option `key="treatment"`, verified experiment start and automatic results computation without any manual DB edits. Idempotency verified.

**PHASE 0B: PASSED**

---

## Phase 1 Task List

- [x] 1. Monorepo scaffold (`pnpm-workspace.yaml`, root `package.json`, `tsconfig.base.json`, `.gitignore`, `.env.example`).
- [x] 2. Core packages:
  - `packages/shared`: types, schemas, constants.
  - `packages/stats`: ported stats functions with Vitest tests passing against `stats_fixtures.json`.
  - `packages/flagsmith-client`: typed REST/CLI client for Flagsmith experiments and resources.
- [x] 3. Setup CLI command (`pnpm setup`): automated REST setup based on verified `docs/spike/setup.ts`.
- [x] 4. Postgres read-only user setup script for `experimentation_sdkexperimentationevent`.
- [x] 5. `apps/demo-shop`: Next.js App Router store with cookie identity, server-side `getExperimentFlag` on `/checkout`, planted bug `// PLANTED BUG (demo)`, `OUTAGE_MODE`, and event tracking.
- [x] 6. `simulator`: script (`pnpm sim`) driving realistic HTTP shopping journeys with configurable scenario, users, rate, seed.
- [x] 7. `apps/nightwatch-core`: CLI binary implementing `nightwatch start <feature>` and temporary `nightwatch dev-approve`.
- [x] 8. `docker-compose.yml`: full composition uniting Flagsmith, postgres with readonly user init, demo-shop, and nightwatch-core.
- [x] 9. End-to-end verification of Phase 1 acceptance criteria.

**PHASE 1: PASSED**

---

## Phase 2a Task List (Lifecycle, Brake, Rules, State, Loop)

- [x] 1. `apps/nightwatch-core/src/flagsmith.ts`: all live writes routed through `flagsmith` CLI wrapper (start, rollout PATCH, pause, complete, kill = treatment weight 0).
- [x] 2. `apps/nightwatch-core/src/events.ts`: parameterised SQL with read-only user (`nightwatch_readonly`), 30s windows, extracting exposed, error, checkout identities per variant and total `checkout_view` identities.
- [x] 3. `apps/nightwatch-core/src/stats.ts`: stats port with 13 fixtures verified by Vitest unit tests.
- [x] 4. `apps/nightwatch-core/src/rules.ts`: pure functions for all Section 7 decision rules with `.env` configurable thresholds.
- [x] 5. `apps/nightwatch-core/src/state.ts`: atomic JSON state management (`.nightwatch-state.json`) with safe resume on restart.
- [x] 6. `apps/nightwatch-core/src/loop.ts`: background watch loop running 30s brake cycle and 5min accelerator cycle.
- [x] 7. Unit tests in `apps/nightwatch-core/src/rules.test.ts`: test kill (all conditions + 2 checks in a row), not-your-fault pause, SRM alarm, checkout drop pause, accelerator requiring human approval.
- [x] 8. End-to-end integration:
  - Run all tests green (11/11 tests pass across stats and rules).
  - Step 3 + `sim --scenario bug` -> loop logs "KILL PROPOSED" within 2 min (verified live in log).
  - `sim --scenario outage` -> loop logs "PAUSE (not your fault)" (verified live in log).
- [x] 9. Write `PHASE 2A: PASSED` in PLAN.md, STOP and report.

**PHASE 2A: PASSED**

---

## Audit 2A

Audit against `PLAN.md` Sections 0, 2, and 7:

| File:Line | Problem | Severity | Status |
|---|---|---|---|
| `packages/flagsmith-client/src/index.ts:55-354` | Direct HTTP `POST`/`PUT`/`PATCH` writes to Flagsmith API used by `setup.ts` and exported as client write methods instead of CLI-only writes. | High | Fixed (client restricted to `GET`-only reads; writes moved to `apps/nightwatch-core/src/flagsmith.ts` CLI wrapper; enforced by `apps/nightwatch-core/src/flagsmith.test.ts`). |
| `apps/nightwatch-core/src/setup.ts:17-86` | `setup.ts` performed Flagsmith writes via HTTP `FlagsmithApiClient` and failed under `node --experimental-strip-types` due to `.js` relative import resolution; also printed unmasked raw keys. | High | Fixed (`setup.ts` now routes project/env/key/warehouse/metric/feature/mv-option writes through `flagsmith.ts` CLI wrapper, masks logged keys, and builds via `tsc && node dist/setup.js`). |
| `apps/nightwatch-core/src/flagsmith.ts:94-98` | `spawnSync` lacked `--no-input` and `timeout`, risking an indefinite hang blocking the watch loop if CLI stalls or prompts. | High | Fixed (added `--no-input`, `timeout: 10000` / `FLAGSMITH_CLI_TIMEOUT_MS`, `killSignal: "SIGKILL"`, and structured error logging + tests). |
| `apps/nightwatch-core/src/rules.ts:220` | `PAUSE_CHECKOUT_DROP` evaluated with only `>= 2` exposed per variant; fired prematurely during live ramp (`42` vs `44` users) before hitting the 50-identity floor, blocking `KILL PROPOSED`. | High | Fixed (now requires `hasMinExposed`, i.e. `>= MIN_IDENTITIES_PER_VARIANT` per variant; verified in unit tests and live `sim --scenario bug`). |
| `apps/nightwatch-core/src/cli.ts:95,129` | Dev-only bypass commands (`dev-approve` and `dev-step`) bypass human GitHub approval without printing loud `DEV ONLY` warnings (`dev-step` printed none). | Medium | Fixed (added loud `[DEV ONLY]` warning banners and help-text markers; kept temporarily until R2 / Phase 2B). |
| `apps/nightwatch-core/src/cli.ts:187` | `watch` defaulted `--interval` to `10`s instead of `BRAKE_INTERVAL_SECONDS` (`30`s) from `.env` / Section 8. | Low | Fixed (defaults to `process.env.BRAKE_INTERVAL_SECONDS \|\| "30"`). |
| `apps/nightwatch-core/src/loop.ts:14` | Unused `patchRollout` import in watch loop module; `executeAcceleratorCycle` reads SQL instead of Flagsmith official `results/` endpoint (official endpoint planned for Phase 2B/3). | Low | Removed unused import; official `results/` wiring deferred to Phase 2B/3. |
| `apps/nightwatch-core/src/flagsmith.ts:58` & `state.ts:35` & `loop.ts:62-119` | Earlier `b1cbc67` audit fixes verified: removed hardcoded master API key fallback, added `CorruptStateError` halt on malformed `.nightwatch-state.json`, scoped `updateState` inside CLI `try` blocks so failed CLI writes leave flags/state `running`. | High | Verified fixed (`b1cbc67`) and covered by Vitest (`state.test.ts`, `flagsmith.test.ts`). |

**Dev-only bypasses (temporary, to be deleted in R2 / Phase 2B):**
- `dev-approve` (`apps/nightwatch-core/src/cli.ts:cmdDevApprove`): starts experiment and ramps to Step 1 (10% rollout) with `[DEV ONLY]` warning.
- `dev-step <0-3>` (`apps/nightwatch-core/src/cli.ts:cmdDevStep`): jumps rollout to steps 0–3 with `[DEV ONLY]` warning.

**AUDIT 2A: PASSED** — All Flagsmith writes (except initial 1-time user/org/master-key bootstrap in `flagsmith.ts:bootstrapMasterApiKey` required because Flagsmith CLI v2 requires an Org Master API Key) execute via `flagsmith.exe` with `--no-input` and 10s timeout; `packages/flagsmith-client` is strictly `GET`-only; 16/16 Vitest unit tests (including static HTTP-write guard) and live `sim --scenario bug` (`KILL PROPOSED` in ~38s after `>50` users/variant) passed.

---

## Phase 2B Evidence (Live GitHub Control Plane)
- **Control Plane Issue**: `https://github.com/Massvippin01/Test/issues/5` (`zappyzap01` bot account; `@Massvippin01` admin approver)
- **Timestamps**:
  - Issue #5 opened (`0%` waiting): `2026-11-26T17:31:20Z`
  - Step 1 (`10%` enrolled / `5%` treatment, `👍` reaction `485079431` by `@Massvippin01`): `2026-11-26T17:36:44.035Z`
  - Mid-rollout `nightwatch-core` restart (`17:38:22Z`): resumed on status comment `7199161772`, `processedReactionIds` preserved, Step 1 not re-applied
  - Step 2 (`50%` enrolled / `25%` treatment, `/approve` comment `7199518389` by `@Massvippin01`): `2026-11-26T17:43:41.409Z`
  - Step 3 (`100%` enrolled / `50%` treatment, `/approve` comment `7199540476` by `@Massvippin01`): `2026-11-26T17:44:14.630Z`
  - First breach (`sim --scenario bug --seed 44`): `2026-11-26T17:45:48.452Z`
  - Kill proposed (`KILL_PROPOSED`, comment `7199617101`): `2026-11-26T17:46:19.889Z`
  - Human `👎` reaction (`485089589` at `17:48:04Z`) → Kill applied (`killAppliedAt`, comment `7199686437`): `2026-11-26T17:48:29.437Z`
- **Measured Metrics**:
  - Time to detect (`firstBreachAt` → `killProposedAt`, `30s` brake interval): **`31.4 s`** (`31437 ms`)
  - Time to kill (`killProposedAt` → `killAppliedAt`): **`129.5 s`** (`129548 ms`; `25.4 s` from `👎` reaction to 30s GitHub poll)
  - Treatment cutoff after kill: **`0 / 20` checkout requests** served `Treatment: New Checkout Flow` post-kill (`<= 2.0 s` SDK local-eval refresh)
  - Users protected: **`1,067`** (`87.1%` of `1,225` checkout views; **`~304`** errors prevented; Treatment `45/158`, Control `0/161`, `100%` guest cohort)
  - Refusal check (`Read` collaborator `/approve`): **covered by unit tests** (`apps/nightwatch-core/src/github.test.ts`; no third GitHub account available)

**PHASE 2B: PASSED**

---

## Phase 5A Evidence (Autopilot Mode — Live Verification)
- **Run 1 — Autopilot Normal (`5% → 25% → 50% → auto-ship`)**:
  - Issue: `https://github.com/Massvippin01/Test/issues/7` (`ROLLOUT_MODE=autopilot`, `ship: auto`, `HOLD_MINUTES=0.5`, brake interval `30s`)
  - Plan approved by single 👍 (`@Massvippin01`): `2026-11-26T18:20:29.112Z` (comment `7200344761`)
  - Auto-advanced Step 1 → Step 2 (`25%`): `2026-11-26T18:22:37.102Z` (`Control 75 / Treatment 51`, `0` errors)
  - Auto-advanced Step 2 → Step 3 (`50%`): `2026-11-26T18:23:09.926Z` (`Flagsmith official results`)
  - Auto-shipped (`complete/` on `variant`, `100%` treatment): `2026-11-26T18:23:43.134Z` (zero clicks after plan 👍)
- **Run 2 — Autopilot Bug (`auto-kill` with zero clicks after plan 👍)**:
  - Issue: `https://github.com/Massvippin01/Test/issues/8` (`ROLLOUT_MODE=autopilot`, `ship: auto`, `HOLD_MINUTES=0.5`, brake interval `30s`)
  - Plan approved by single 👍 (`@Massvippin01`): `2026-11-26T18:27:31.577Z` (comment `7200486060`)
  - Bug traffic (`1400` users, `0.45` guest share): Treatment `32/70` errors (`45.7%`) vs Control `0/98` (`0.0%`), `100%` confidence, `2/2` checks
  - Auto-killed (`🛑 Autopilot Auto-Killed`, comment `7200545847`): `2026-11-26T18:30:42.161Z`
  - Measured metrics:
    - Time to detect: **`32.0 s`** (`31987 ms`, `30s` brake interval)
    - Time to kill (auto-kill on breach 2): **`0.0 s`** (`0 ms`)
    - Seconds until kill reached users (`probeTreatmentStopped` + `0/20` checkout probe): **`0.047 s`** (`47 ms`; comment `7200546117`)
    - Users protected: **`1,330`** (`95.0%` of `1,400` sessions never saw the bug; `~608` errors prevented)
- **Unit & Safety Tests**: `38/38` passing (`apps/nightwatch-core/src/autopilot.test.ts` covers plan approval gating, rule-gated auto-advance, auto-kill on brake, `/pause` halting until `/resume`, `/abort`, and CLI `approve-plan` refusal).

**PHASE 5A AUTOPILOT: PASSED**

---

## Phase 2C Evidence (Automated E2E Suite & 100ms Kill Propagation Probe)
- **Runner**: `pnpm e2e` (`scripts/e2e.ts`), fresh `docker compose down -v` per run, `HOLD_MINUTES=0.5`, `BRAKE_INTERVAL_SECONDS=15`, `ACCELERATOR_INTERVAL_SECONDS=30`, using test-only `HUMAN_TEST_TOKEN` (`@Massvippin01`) as GitHub human collaborator and `@zappyzap01` bot control plane.
- **Kill-Propagation Measurement**: Before `killExperiment()`, `findTreatmentProbeIdentities` locates up to 3 confirmed treatment-bucketed user identities; `startedAtMs = Date.now()` begins immediately when the kill PATCH returns; `probeTreatmentStopped` polls `/checkout` every `100ms` until none receive treatment (`0.85s`–`1.71s`, matching the `2s` SDK local-eval refresh). Unmeasurable states return `null` (never claiming `"0.0s"`).
- **Product Safety Guard**: Added unit test in `apps/nightwatch-core/src/github.test.ts` verifying no product source file references `HUMAN_TEST_TOKEN` (`38/38` + `2/2` unit tests pass).

| Scenario | Round | Result | Time to Detect | Time to Kill | Seconds Until Kill Reaches Users | Users Protected | Brake Interval | Hold Time | Issue |
|---|---|---|---|---|---|---|---|---|---|
| `guarded-normal` | 1/2 | PASS | — | — | — | `1329` | `15s` | `0.5m` | https://github.com/Massvippin01/Test/issues/23 |
| `guarded-normal` | 2/2 | PASS | — | — | — | `1348` | `15s` | `0.5m` | https://github.com/Massvippin01/Test/issues/24 |
| `guarded-bug` | 1/2 | PASS | `17.5s` | `17.5s` | `0.89s` | `127 (48.8%)` (~53 err saved) | `15s` | `0.5m` | https://github.com/Massvippin01/Test/issues/25 |
| `guarded-bug` | 2/2 | PASS | `17.6s` | `13.6s` | `1.26s` | `126 (48.5%)` (~45 err saved) | `15s` | `0.5m` | https://github.com/Massvippin01/Test/issues/26 |
| `autopilot-normal` | 1/2 | PASS | — | — | — | `1371` | `15s` | `0.5m` | https://github.com/Massvippin01/Test/issues/27 |
| `autopilot-normal` | 2/2 | PASS | — | — | — | `1356` | `15s` | `0.5m` | https://github.com/Massvippin01/Test/issues/28 |
| `autopilot-bug` | 1/2 | PASS | `18.5s` | `0.0s` (auto-kill) | `1.71s` | `1314 (93.9%)` (~611 err saved) | `15s` | `0.5m` | https://github.com/Massvippin01/Test/issues/29 |
| `autopilot-bug` | 2/2 | PASS | `18.2s` | `0.0s` (auto-kill) | `0.85s` | `1235 (94.4%)` (~524 err saved) | `15s` | `0.5m` | https://github.com/Massvippin01/Test/issues/30 |
| `outage` | 1/2 | PASS | — | paused (no kill) | — | `164` | `15s` | `0.5m` | https://github.com/Massvippin01/Test/issues/31 |
| `outage` | 2/2 | PASS | — | paused (no kill) | — | `195` | `15s` | `0.5m` | https://github.com/Massvippin01/Test/issues/32 |

**PHASE 2C: PASSED**

---

## Phase 3C Evidence (Zero LLM + Deterministic `🔎 Evidence` Card)
- **AI Removal**: Deleted `apps/nightwatch-core/src/ai.ts`, `apps/nightwatch-core/src/ai.test.ts`, and `apps/dashboard/src/components/SuspectForensicsCard.tsx`; removed `AI_COMMAND`/`AI_BASE_URL`/`AI_API_KEY`/`AI_MODEL` from `.env.example`, `docker-compose.yml`, `README.md`, `docs/configuration.md`, and `docs/security.md`. Enforced `noLlmGuard` in `verify-safety` and strict zero-`fetch` check outside `flagsmith.ts` in `flagsmith.test.ts`.
- **Deterministic Evidence Card**: Added `apps/nightwatch-core/src/evidence.ts` (+ 4 unit tests in `evidence.test.ts`), `apps/dashboard/src/components/EvidenceCard.tsx`, and event `traits` emission (`cohort`, `user_type`) in `apps/demo-shop/src/app/api/checkout/route.ts`.
- **Live Verification (`pnpm e2e autopilot-bug`)**:
  - Issue: `https://github.com/Massvippin01/Test/issues/35` (`18.4s` detect, `0.0s` auto-kill, `1.12s` live cutoff, `1341` / `95.8%` users protected)
  - Posted once (`1` Evidence comment on issue #35) and exposed at `GET /api/rollouts/new_checkout`:
    - Top error: ``Cannot read properties of undefined (reading 'discount_code')`` — **26** (`100%`)
    - Code location: `app/api/checkout/route.ts:56` (`26/26`, `100%`) — `const code = (discountConfig as any).discount_code;`
    - Cohort breakdown (event traits): `100% of errors: guest users (26/26)`
    - Error rate old vs new: Old (control) `0%` (`0/68`) vs New (treatment) `44.1%` (`26/59`)
    - Onset: `+4.4s` after Step 1 started (`5%` treatment)
- **Unit Tests**: `40/40` (`@nightwatch/core`) + `2/2` (`@nightwatch/stats`) passing.

**PHASE 3C: PASSED**

---

## Phase 6A Connect Evidence (`nightwatch.yml`, `doctor`, & Python Example)
- **`nightwatch.yml` Config & Validation**: Added `apps/nightwatch-core/src/config.ts` (+ 3 unit tests in `config.test.ts`) supporting optional `nightwatch.yml` / `NIGHTWATCH_CONFIG` (`flag`, `steps`, `hold_minutes`, `mode`, `ship`, `guardrail_events`, `success_event`, `view_event`), clear validation messages, safe defaults with no file, CLI overrides (`--flag`, `--steps`, `--hold-minutes`, `--mode`, `--ship`, `--guardrail`, `--success-event`, `--view-event`), and automatic Flagsmith metric creation + SQL queries from configured event names across `setup.ts`, `cli.ts`, `events.ts`, and `loop.ts`.
- **`nightwatch doctor` + `init` Integration**: Added `apps/nightwatch-core/src/doctor.ts` (+ 3 mocked unit test suites in `doctor.test.ts` covering all 9 checks):
  - All 9 checks `✅` on local & Docker setup (`EXIT=0`, `3,126` events verified in last 10 min, `@zappyzap01` push access verified and separate from owner `@Massvippin01`).
  - Removing `GITHUB_TOKEN` produces clear `❌` + actionable `Fix:` lines (`EXIT=1`).
  - `nightwatch init` prints SDK snippet and runs `doctor` at the end (`EXIT=0`).
- **Python SDK Example (`examples/python-app/`)**: Added `app.py` (using official `flagsmith` Python SDK `get_experiment_flag` + `track_event` to self-hosted `/api`), `requirements.txt`, `Dockerfile`, and `python` profile in `docker-compose.yml`.
- **Live Python E2E (`pnpm e2e python-app`)**:
  - Issue: `https://github.com/Massvippin01/Test/issues/36`
  - Behavior: Approved once (`👍`) → ramped Step 1 (`5%`) to Step 2 (`25%`) on healthy traffic → hit discount bug → auto-killed (`18.6s` detect, `0.0s` auto-kill, `1.61s` live cutoff, `0/20` post-kill treatment, `1,414` / `89.2%` protected) → `🔎 Evidence` pointed at `app.py:30` and `100% of errors: guest users (49/49)`.
- **Unit Tests**: `46/46` (`@nightwatch/core`) + `2/2` (`@nightwatch/stats`) passing.

**PHASE 6A CONNECT: PASSED**

---

## Phase 6B Evidence (Flagsmith Guarded Description + Release Report + Screenshot)
- **Flagsmith Guarded Description (`flagsmith.ts`, `report.ts`, `cli.ts`, `loop.ts`)**:
  - Saves original flag description at `start` (`originalFlagDescription`) and updates via `flagsmith` CLI only on state changes:
    ``🌙 Guarded by Nightwatch · step X/3 · <healthy|paused|killed|shipped> · <issue URL>``
  - Restores the original description cleanly when a rollout ends (`shipped` / `killed` / `abandoned`).
  - Live screenshot captured at Step 1/3 in Flagsmith UI: [`docs/flagsmith-guarded.png`](docs/flagsmith-guarded.png).
- **Release Report & Issue Closing (`report.ts`, `github.ts`, `api.ts`, `ReleaseReportCard.tsx`)**:
  - Generates deterministic Release Report (summary line, full timeline, measured numbers, embedded `🔎 Evidence` card when killed, and Flagsmith official results).
  - Posts it as the closing comment on GitHub, writes `reports/<flag>-<date>.md`, exposes `releaseReport` & `releaseReportPath` in Dashboard API/detail page, and closes the GitHub issue automatically.
- **E2E Verification (all 6 scenarios verified for active guarded description, post-rollout restore, `reports/new_checkout-2026-11-27.md`, closing comment, and auto-closed issue)**:
  - `guarded-normal`: https://github.com/Massvippin01/Test/issues/39 (shipped)
  - `guarded-bug`: https://github.com/Massvippin01/Test/issues/40 (killed: `17.4s` detect, `15.0s` kill, `1.47s` cutoff)
  - `autopilot-normal`: https://github.com/Massvippin01/Test/issues/41 (auto-shipped)
  - `autopilot-bug`: https://github.com/Massvippin01/Test/issues/43 (auto-killed: `19.0s` detect, `0.0s` kill, `0.77s` cutoff)
  - `outage`: https://github.com/Massvippin01/Test/issues/44 (paused with `· paused ·` description → `/abandon` → report + closed)
  - `python-app`: https://github.com/Massvippin01/Test/issues/45 (ramped 5→25%, auto-killed: `18.9s` detect, `0.24s` cutoff)
- **Unit Tests**: `49/49` (`@nightwatch/core`, incl. `report.test.ts`) + `2/2` (`@nightwatch/stats`) passing.

**PHASE 6B FLAGSMITH+REPORT: PASSED**

---

## Phase 5B Auto-Start Evidence (Housekeeping + PR-Merge Auto-Start + Queueing)
- **Housekeeping (Report Naming & Dashboard Link)**:
  - Updated `saveReleaseReportFile` (`apps/nightwatch-core/src/report.ts`) and `finalizeRolloutRelease` (`apps/nightwatch-core/src/loop.ts`) so reports are named `reports/<flag>-<YYYY-MM-DD-HHMM>-issue<N>.md` and never overwrite each other.
  - Added read-only `GET /api/rollouts/:id/report` endpoint (`apps/nightwatch-core/src/api.ts`), Next.js proxy route `apps/dashboard/src/app/api/rollouts/[id]/report/route.ts`, and clickable Markdown link in `apps/dashboard/src/components/ReleaseReportCard.tsx`.
- **Core Auto-Start & Queueing (`autostart.ts`, `flagsmith.ts`, `github.ts`, `state.ts`, `loop.ts`)**:
  - Added `pollAndHandleAutoStartIssues` and `drainNextQueuedStart` (`apps/nightwatch-core/src/autostart.ts`), plus `ensureFeatureReady` (`apps/nightwatch-core/src/flagsmith.ts`) and `listAutoStartIssues` / `swapAutoStartIssueLabels` / flag extraction helpers (`apps/nightwatch-core/src/github.ts`).
  - `runWatchLoop` polls open `nightwatch-start` issues even when idle/completed/killed, provisions any newly-merged Flagsmith flag + metrics + experiment at 0%, sets the guarded Flagsmith description, and posts the autopilot plan awaiting one human `👍`. If a rollout is already active, additional `nightwatch-start` issues queue (`nightwatch-queued` + comment) and start automatically when the active rollout finishes.
- **GitHub Action (`.github/workflows/nightwatch.yml` in `Massvippin01/Test` & `examples/github-action/nightwatch.yml`)**:
  - Triggers strictly on merged PRs (`pull_request: [closed]` with `merged == true`), detects added `getExperimentFlag("<flag>")` / `get_experiment_flag("<flag>")` calls or `nightwatch:<flag>` labels, and opens a start-only `nightwatch-start` issue (can never approve or ship).
  - Documented in `examples/github-action/README.md` and `README.md`.
- **Live E2E Verification (`checkout_v2`)**:
  - Merged PR: https://github.com/Massvippin01/Test/pull/46 (added `getExperimentFlag("checkout_v2", userId)`)
  - Auto-created Rollout Issue: https://github.com/Massvippin01/Test/issues/47
  - Behavior: GitHub Action opened Issue #47 automatically -> Nightwatch Core created `checkout_v2` in Flagsmith at 0% and posted the Autopilot plan -> one human `👍` started the ramp -> autopilot ramped Steps 1->2->3 (`10% -> 50% -> 100%`) -> auto-shipped (`674` exposed users, `114` vs `150` checkouts, `0` errors) -> posted closing release report, saved `reports/checkout_v2-2026-11-27-1258-issue47.md`, restored Flagsmith description, and closed Issue #47.
- **Unit Tests**: `52/52` (`@nightwatch/core`, incl. `autostart.test.ts` & updated `report.test.ts`) + `2/2` (`@nightwatch/stats`) passing.

**PHASE 5B AUTO-START: PASSED**

---

## Phase 4A Evidence (Open-Source Polish, Docs, Media & `v1.0.0` Release)
- **README Overhaul (`README.md`)**: Ordered cleanly from pitch + CI/license/version badges + auto-kill GIF (`docs/nightwatch-autokill.gif`, `11.01s`, `1.29 MB`) through 3-minute Judges tour, Why, The Flow, 6-command Quick Start, `nightwatch.yml` + Node & Python SDKs + PR auto-start GitHub Action, Guarded vs Autopilot, Safety table (stating zero AI calls), Measured Results, ordered Screenshots (`docs/flagsmith-guarded.png` first), Architecture Diagram (`docs/architecture.png`), Honest Limits, Roadmap, Built On / Credits, and MIT License.
- **Visual Assets (`docs/`)**: Generated `docs/nightwatch-autokill.gif` (`11.01s`, `1.29 MB`), `docs/dashboard-kill.png`, `docs/evidence-card.png`, `docs/release-report.png`, `docs/github-issue.png`, and `docs/architecture.png` alongside existing `docs/flagsmith-guarded.png`.
- **Open-Source Community & Security Docs**:
  - Updated `docs/security.md` covering D-017 bootstrap HTTP exception, scoped GitHub PAT + collaborator check, `nightwatch_readonly` Postgres user, human-only plan approval, start-only GitHub Action, test-only `HUMAN_TEST_TOKEN`, and zero-LLM deterministic Evidence/reports.
  - Added `CONTRIBUTING.md`, `CHANGELOG.md` (`1.0.0`), `.github/ISSUE_TEMPLATE/bug_report.yml`, and `.github/ISSUE_TEMPLATE/feature_request.yml`.
  - Verified zero `(started 2026-11-26)` strings remain across docs.
- **Safety & Unit Checks**: `pnpm build`, `pnpm test` (`52/52` `@nightwatch/core` + `2/2` `@nightwatch/stats`), and `pnpm nightwatch verify-safety` all pass; tagged `v1.0.0` and published GitHub release.

**PHASE 4A: PASSED**

---

## Phase 4 Fresh-Clone Verification (`NightWatch-fresh2`) & Final README Fixes
- **Removed Synthetic GitHub Render**: Deleted `render_issue.py`, `issue48.html`, and `issue48.json` from scratch; retained real captures in `docs/` (`flagsmith-guarded.png`, `dashboard-overview.png`, `dashboard-kill.png`, `evidence-card.png`, `release-report.png`, `nightwatch-autokill.gif`, custom owned `architecture.png`, and user-supplied `github-issue.png`).
- **Fresh Clone Verification**: Cloned `Massvippin01/NightWatch` into a brand-new empty folder (`NightWatch-fresh2`) with `.env` created solely from `.env.example` + GitHub credentials (`GITHUB_TOKEN`, `GITHUB_REPO`, `HUMAN_TEST_TOKEN`), followed `README.md` Quick Start:
  - `pnpm nightwatch doctor`: all 9/9 checks `✅` (`EXIT=0`).
  - `pnpm demo` (Issue #50): `16.5s` detect, `16.4s` kill, `1,277` (`82.8%`) protected at `15s` brake / `0.5m` hold.
  - `pnpm demo --auto-approve`: unattended demo run passed end-to-end (`18.6s` detect, `15.9s` kill, `1,238` / `80.3%` protected, `~273` errors prevented at `15s` brake / `0.5m` hold).
  - `pnpm e2e`: verified `guarded-normal` (#53, #54), `guarded-bug` (#55, #56), `autopilot-normal` (#57, #58), `autopilot-bug` (#59, #60), `outage` (#61, #62), and `python-app` (#63: `19.2s` detect, `0.0s` auto-kill, `1.27s` cutoff, `1,408` / `88.8%` protected at `15s` brake / `0.5m` hold).
- **Bugs & README Clarity Fixes Applied**:
  1. Ordered `README.md` Quick Start & Judges tour cleanly: start Postgres + Flagsmith first, build + `pnpm run setup`, start `demo-shop` / `nightwatch-core` / `dashboard` once keys exist, run `pnpm sim -- --users 25 --rate 2` before `nightwatch doctor` (spanning the SDK's 10s event flush window), and documented `pnpm demo --auto-approve`.
  2. Verified every measured number in `README.md` states the `15s` brake interval and `0.5m` hold time it was measured with, and replaced approximate `1,400+` with exact measured `1,414 (89.2%)`.
  3. Added `FlagsmithApiClient.checkHealth()` readiness wait (`waitForFlagsmithReady`) to `apps/nightwatch-core/src/setup.ts` so `pnpm run setup` never races container startup.
  4. Updated `scripts/demo.ts`: added `waitHttpHealthy` for Flagsmith & Demo Shop, recreated `dashboard` alongside `demo-shop`/`nightwatch-core`, sized step traffic cleanly (`1200` / `400` / `300` users) for `>= 50` exposed/variant at Step 1, added `--auto-approve` (reading `HUMAN_TEST_TOKEN` strictly inside `scripts/`), and tore down `--profile python` cleanly.
  5. Fixed issue-close race in `apps/nightwatch-core/src/loop.ts` (`releaseReportPosted: true` persisted after `postComment` & `closeIssue`) and added 20s closure polling in `scripts/e2e.ts` + `--profile python down -v` teardown.
  6. Isolated `REPORTS_DIR` in `apps/nightwatch-core/src/autopilot.test.ts` so unit tests never write report artifacts into `reports/`.

**PHASE 4: PASSED**

---

## Phase 8A UX Evidence (5-Second Plain-English Dashboard & Terminology Redesign)
- **Plain-English Vocabulary Across Stack (`github.ts`, `report.ts`, `evidence.ts`, `loop.ts`, `README.md`, Dashboard)**:
  - Replaced internal experimentation jargon across user-facing copy: Treatment → `New version`, Control → `Current version`, Canary/rollout rail → `Rollout`, Killed → `Stopped`, 5-Gate Brake Logic → `Safety checks`; removed `"Trt"`, `"∞x relative risk"`, `"Kill Approval 0 ms"`, `"Bayesian Conf."`; rendered confidence plainly as `"99% sure"`.
- **Dashboard Redesign (`apps/dashboard/src/`)**:
  - **Typography & Theme**: Loaded `Inter` globally (`apps/dashboard/src/app/layout.tsx`, `globals.css`; monospace reserved strictly for code snippets), restrained palette to 3 semantic colors (Green healthy/shipped, Amber waiting for approval, Red stopped) + clean neutrals across full **Light AND Dark modes** (`ThemeToggle.tsx`).
  - **Releases List (`/`, `apps/dashboard/src/app/page.tsx`)**: Clean cards with plain feature names (`New Checkout`, `Checkout v2`), single status pill (`Waiting for approval` / `Rolling out` / `Healthy` / `Stopped` / `Shipped`), single-sentence status summary, key number (`users protected` / `users reached`), direct `"Waiting for your approval → Approve in GitHub"` CTA linking to the exact decision comment, and empty state with `"Start your first guarded release"` button linking to `/setup`.
  - **Release Detail (`/releases/[id]`, `ReleaseDetailView.tsx`, `/rollouts/[id]` alias)**: Status sentence + 3 big numbers (`Time to detect`, `Users protected`, `Human actions`), Story Timeline (`What happened`) as the centerpiece, Error-rate chart (`Current version vs New version`), plain Evidence card (`Cause: route.ts:56 · only guest users · 'discount_code undefined'`), and collapsed-by-default `"Show details"` drawer for `Safety checks`, version comparison, and full release report.
- **Screenshots (`docs/`)**: Captured both Light and Dark mode screenshots of `/` and `/releases/[id]` for shipped & stopped releases (`docs/releases-list.png`, `docs/release-shipped.png`, `docs/release-stopped.png` + `-dark.png` variants).
- **Verification**: `pnpm build`, `pnpm test` (`52/52` `@nightwatch/core` + `2/2` `@nightwatch/stats`), and `pnpm nightwatch verify-safety` all pass.

**PHASE 8A UX: PASSED**

---

## Phase 8B Onboarding Evidence (5-Step `/setup` Wizard & Security Guards)
- **5-Step Wizard UI (`apps/dashboard/src/app/setup/page.tsx`, `apps/dashboard/src/app/page.tsx`)**:
  - Automatically redirects `/` -> `/setup` when `configured === false`; progress bar (`Step X of 5`) with Back/Next controls:
    1. **Connect Flagsmith**: URL + API key -> `"Test connection"` -> ✅/❌ reusing existing `doctor.ts` checks (`flagsmith_reachable`, `cli_authenticated`, `experimentation_enabled`) plus optional fresh local bootstrap helper.
    2. **Connect GitHub**: Repo + bot token -> checks list (`Token works`, `Token user is not the repo owner`, `Repo push access`) with plain fixes and one-sentence explanation of why a separate bot account is required.
    3. **Add to your app**: Node.js / Python snippet tabs pre-filled with user's exact key, URL, and flag name + Copy button + live `"Waiting for your first event…"` panel polling until `"✅ Received from your app!"`.
    4. **Choose how it runs**: `Guarded` (approve every step) vs `Autopilot` (approve once + optional auto-ship) with one-line explanations and copyable GitHub Action workflow snippet.
    5. **Done**: `"Start your first guarded release"` button + `"View Releases"` completion.
- **Security Boundaries (`apps/nightwatch-core/src/wizard.ts`, `apps/nightwatch-core/src/api.ts`, `apps/dashboard/src/app/api/setup/[...path]/route.ts`)**:
  - Configuration written strictly to the Nightwatch data volume (`/data/nightwatch-config.json`, never `.env`); secrets are never returned by any endpoint after saving.
  - Setup endpoints (`/api/setup/*`) strictly reject non-localhost requests (`403 Forbidden`) and require the one-time setup code printed in `nightwatch-core` startup logs (`401 Unauthorized` if missing/invalid/replayed); rest of dashboard API (`/api/rollouts*`, `/health`) remains read-only (`405`).
- **Verification**:
  - `pnpm build`, `pnpm test` (`54/54` `@nightwatch/core` + `2/2` `@nightwatch/stats`, including `src/wizard.test.ts`), and `pnpm nightwatch verify-safety` all pass.
  - Verified on a clean `docker compose --profile python down -v` stack with `.env` = `.env.example`: opened `http://localhost:3001` -> auto-redirected to `/setup` -> completed Steps 1–5 to `"✅ Received from your app!"` and burned the one-time setup code (`setupCodeRequired: false`) without editing `.env`.
  - Recorded `14.00s` (`319 KiB`) onboarding GIF in `docs/nightwatch-onboarding.gif`.

**PHASE 8B ONBOARDING: PASSED**

---

## Phase 8C Product Evidence (Brand, Landing Page, GHCR Quickstart & Release v1.1.0)
- **Consistent Brand Identity**:
  - Name **Nightwatch**, tagline **Self-driving releases for Flagsmith**, Moon + Shield SVG logo (`docs/logo.svg`, `site/logo.svg`, `apps/dashboard/src/components/NightwatchLogo.tsx`, `apps/dashboard/src/app/icon.svg`), unified across Dashboard header, README, landing page, and GitHub comments/release reports (`github.ts`, `report.ts`).
- **Landing Page Deployed on GitHub Pages (`/site`, `.github/workflows/pages.yml`)**:
  - Live at `https://massvippin01.github.io/NightWatch/` (`HTTP 200`, verified light & dark modes, responsive layout, both onboarding & auto-stop GIFs, 3-step How It Works, safety boundary, measured results, Node/Python/REST SDK tabs, `"Get started in 5 minutes"` CTA).
- **GHCR Docker Images & Single-File Quickstart (`docker-compose.quickstart.yml`, `.github/workflows/docker-publish.yml`)**:
  - Published `ghcr.io/massvippin01/nightwatch-core` and `ghcr.io/massvippin01/nightwatch-dashboard` (`latest` + `v1.1.0`).
  - Verified from an empty folder containing **only** `docker-compose.quickstart.yml`: anonymous GHCR pull succeeded, `nightwatch_readonly` role initialized cleanly (`SELECT` on `experimentation_sdkexperimentationevent`), `nightwatch-core` printed its one-time setup code, and `http://localhost:3001` opened `/setup`.
- **README & Tag `v1.1.0`**:
  - Updated `README.md` top (logo, tagline, landing page link, GIFs, single-file Quick Start), bumped `package.json` to `1.1.0`, documented release notes in `CHANGELOG.md`, pushed tag `v1.1.0`, and published GitHub Release `v1.1.0`.

**PHASE 8C PRODUCT: PASSED**

---

## Spike: Flagsmith Targeting, Overrides, Audiences & Mean Metrics (`docs/spike/targeting/verify_targeting.mjs`)

Verified live against self-hosted Flagsmith (`http://localhost:8000`) + `flagsmith_postgres` (`@flagsmith/nodejs` with `enableLocalEvaluation: true`, `environmentRefreshIntervalSeconds: 1`, `flushInterval: 400ms`). **No product code was modified.**

### Measured Results
1. **Segment Overrides & Evaluation Priority Order**:
   - **Verified priority order (highest → lowest):**
     1. **Identity override** (`environments/{envKey}/identities/{id}/featurestates/`) — always wins over all segments and experiments (`pin-internal-ctrl` with `is_internal: "true"` still received `"control"` while `Internal Team` served `"treatment"` and Experiment served 50/50).
     2. **Segment overrides + Experiment rollout segment override (`experiment-<id>-rollout`), ordered by ascending `priority` integer (`0` beats `1`, `1` beats `2`)** — Flagsmith's `apply_experiment_rollout` implements the experiment rollout as a system-managed segment override (`SegmentManagedBy.EXPERIMENT`) assigned `get_next_segment_override_priority()` on creation, placing it **below** any pre-existing segment overrides.
     3. **Environment default state** (when no identity or matching segment applies).
   - **Observed proof:**
     - `Internal Team` (`is_internal=true`, `priority: 0`) vs Experiment (`priority: 1`): **10/10** employees got `"treatment"` with `experiment.inExperiment === false` and **0** `$flag_exposure` rows in Postgres.
     - Reordering priorities via `POST /api/v1/features/feature-segments/update-priorities/` (`exp` → `0`, `Internal Team` → `1`): **20/20** `is_internal=true` users entered the experiment (`13 control / 7 treatment`, `inExperiment: true`).
2. **Identity Overrides While Experiment Runs & Exposures**:
   - Pinned identities (`pin-trt`, `pin-ctrl`, `pin-internal-ctrl`) received their exact pinned values (`"treatment"` / `"control"`) while the experiment ran, returned `experiment: undefined` (`inExperiment: false`), and generated **0 `$flag_exposure` rows** in Postgres (`experimentation_sdkexperimentationevent` recorded only unpinned `regular-exp`). Pinned overrides never contaminate experiment statistics.
3. **Experiment Audience Constraints & Staged Rollout Design**:
   - Creating an experiment with 2 audience segments `[segBeta, segPro]` failed with **HTTP `400`** (`Ensure this field has no more than 1 elements.`).
   - Mutating `audience.segment_ids` while rollout `enabled: true` (before start) returned **HTTP `400`** (`Cannot change the audience while the rollout is enabled and serving traffic. Disable the rollout first.`).
   - Mutating `audience.segment_ids` after `/start/` returned **HTTP `400`** (`Cannot change the audience of a running experiment.`).
   - Ramping `rollout_percentage` (`50% → 100%`) after `/start/` with `audience` omitted succeeded (**HTTP `200`**).
4. **Live Partial Rollback (Higher-Priority Segment Override for Guest Cohort)**:
   - Pre-rollback (`30` each): `17/30` `user_type=guest` and `14/30` `user_type=logged_in` received `"treatment"`.
   - Added `Partial Rollback Guests` (`user_type == "guest"`, forcing `"control"` / `0%` MV) and set its `feature_segment` priority to `0` (`update-priorities/`, higher than `experiment-<id>-rollout`).
   - Measured cutoff latency: **`287 ms`** (well below `2s`).
   - Post-rollback (`30` each): **`0/30` guests received `"treatment"` and `0` guest `$flag_exposure` rows were recorded**, while **`16/30` logged-in users continued receiving `"treatment"` with `30/30` `$flag_exposure` rows**.
5. **Mean Latency Metric (`lower is better`) & Event Traits Cohort Grouping**:
   - Created `checkout_latency_ms` metric with `aggregation: "mean"`, `direction: "down"` (`expected_direction: "not_increase"`).
   - Flagsmith official results (`GET /experiments/{id}/results/`) computed `control` (`n=62, sum=7532, mean=121.5ms`) vs `treatment` (`n=58, sum=13958, mean=240.7ms`), reporting `lift: +0.981` (`+98.1%`), `CI: [0.549, 1.413]`, **`chance_to_win: 0.00000436`** (confirming `direction: "down"` treats higher latency as regression).
   - Postgres query note: both `traits` and `value` columns on `experimentation_sdkexperimentationevent` are `TEXT` and require casts (`(ev.traits::jsonb)->>'platform'`, `ev.value::numeric`). Grouping by `(variant, platform, user_type, country)` isolated the exact regressed cohort (`treatment | mobile_ios | guest | IN -> 636.3ms` vs `119.4ms–138.8ms`).

### Recommended Design for Each Control
- **Dogfood / Internal Allowlist (`is_internal=true`, `@company.com`)**: Create segment override with **priority `0`** (created *before* experiment or kept strictly lower integer than `experiment-<id>-rollout`). Serves `100%` new version to staff immediately without recording `$flag_exposure` events.
- **Explicit Identity Pins (VIP opt-in / forced opt-out)**: Use environment identity featurestates (`identities/{id}/featurestates/`). Highest precedence — overrides both segments and active experiments cleanly with zero exposure pollution.
- **Staged Audiences (Simplest Correct Design)**:
  - Keep **one audience ring via Segment Overrides BEFORE experiment start** for non-measured dogfooders (Internal / Staff), **OR** run **one sequential Flagsmith Experiment per measured audience stage** (e.g., Stage 1 experiment scoped to `beta_users`, Stage 2 experiment scoped to `all_users` once Stage 1 passes). Never try to mutate `audience.segment_ids` mid-experiment.
- **Cohort Partial Rollback (Surgical Stop)**: Instead of killing an entire rollout when forensics (`traits->>'user_type'` / `traits->>'platform'`) isolate a failure to one cohort, create a rollback segment override (`user_type == "guest"`) forcing `"control"` (`0%` treatment) and push it to `priority: 0` via `/api/v1/features/feature-segments/update-priorities/`. Preserves experiment velocity for unaffected cohorts with sub-second cutoff (`~287 ms`).
- **Numeric Guardrail Metrics & Trait Forensics**: Define Flagsmith `Mean` metrics with `direction: "down"` + `expected_direction: "not_increase"`, pass `traits: { platform, user_type, country }` + numeric `value` in SDK `trackEvent()`, and cast `(traits::jsonb)` / `(value::numeric)` in Postgres SQL forensics queries.

**SPIKE TARGETING: DONE**

---

## Phase 10A Detection Evidence (Multi-Signal Pure Bug Detectors)
- **Pure Unit-Tested Detectors (`apps/nightwatch-core/src/detectors.ts`, `rules.ts`, `detectors.test.ts`)**:
  - **New error types (`detectNewErrorType`, `fingerprintError`)**: Normalizes message + top non-internal stack frame; triggers `"new error type"` when seen in `0` control users and `>= 3` distinct new-version users across `>= 2` checks.
  - **Per-segment scan (`detectFailingSegment`)**: Scans configurable trait values (`user_type`, `platform`, `country`) using Bonferroni-adjusted confidence (`1 - alpha / k`) across tested segments; surfaces human-readable headline (`"Only iOS users affected: 17.5% vs 0%"`).
  - **Latency (`detectLatencyRegression`, `computePercentile`)**: Tracks `latency_ms` per checkout request; compares mean and p95 per version and stops when p95 is `>= 1.5x` and `>= 200 ms` worse across `>= 2` checks.
  - **Drop-off (`detectDropoff`)**: Compares per-variant `checkout_view -> checkout` completion (`>= 99%` confidence, `>= 40%` relative drop); **pauses and asks humans (`PAUSE_CHECKOUT_DROP`, never auto-kills)**.
  - **Browser JS errors (`apps/demo-shop/src/app/api/client-error/route.ts`, `CheckoutSubmitButton.tsx`)**: Captures client-side JS errors on `/checkout` as `"error"` events with `source=browser`.
- **Thresholds Configurable in `nightwatch.yml` (`apps/nightwatch-core/src/config.ts`, `config.test.ts`)**: Added validated settings for all detector thresholds with safe defaults.
- **Verification (`15s` brake interval / `0.5m` hold time)**:
  - `pnpm build`, `pnpm test` (`13` test files / `61` tests in `@nightwatch/core` + `2/2` in `@nightwatch/stats`), and `pnpm nightwatch verify-safety` all pass.
  - All 5 new scenarios verified live in `pnpm e2e`: `rare-new-error` (`18.1s`, `1,355` protected, `#65`), `ios-only` (`17.1s`, `1,548` protected, `#66`), `slow` (`16.7s`, `1,397` protected, `#67`), `wrong-price` (paused cleanly never killed, `1,504` protected, `#70`), `browser-crash` (`18.6s`, `1,448` protected, `#71`).
  - Verified **0 false alarms** across **3 full normal rollout runs** (`autopilot-normal` #1–#3, issues `#72`, `#73`, `#74`).

**PHASE 10A DETECTION: PASSED**

---

## Phase 10B Control Evidence (Staged Audiences, Pinned/Excluded Targeting & Partial Rollback)
- **`nightwatch.yml` Targeting Schema (`apps/nightwatch-core/src/config.ts`, `config.test.ts`)**:
  - Extended strict YAML parser & validator to support multi-stage `stages:` (`internal` segment rule -> `beta` segment -> `percentages: [10, 50, 100]`, each with `hold_minutes` and `approval: auto | human`), `pinned:` identities (always on new version), and `excluded:` identities/segments (always on current version).
- **Flagsmith CLI Targeting & End-of-Release Cleanup (`apps/nightwatch-core/src/flagsmith.ts`, `targeting.ts`, `flagsmith.test.ts`)**:
  - All targeting mutations (`getOrCreateSegment`, `createSegmentOverride`, `updateSegmentPriorities`, `promoteFeatureSegmentToHighestPriority`, `getOrCreateIdentity`, `setIdentityOverride`, and `cleanupNightwatchTargeting`) execute strictly via `flagsmithCliApi`.
  - Nightwatch records every created segment, segment override, and identity override in `RolloutState.flagsmithCleanup` and removes them at end of rollout (`finalizeRolloutRelease`).
- **Staged Rollouts, Stats Exclusion & Partial Rollback (`loop.ts`, `events.ts`, `rules.ts`, `github.ts`, `report.ts`)**:
  - Pre-experiment segment stages serve `100%` new version via priority-0 segment overrides (`0` `$flag_exposure` rows) and advance after stage `holdMinutes` without waiting for A/B sample sizes, honoring per-stage `approval: auto | human`.
  - Pinned and excluded identities/segments use Flagsmith identity and priority-0 segment overrides (`inExperiment: false`, `0` `$flag_exposure` rows).
  - Per-segment failures (`detectFailingSegment`) propose **`👍` Stop for `<segment>` only** vs **`👎` Stop for everyone** in guarded mode, and **auto-stop only the failing segment** via priority-0 `"control"` segment override in autopilot when Bonferroni-confident so unaffected cohorts continue and ship (`events.ts` excludes rolled-back segment users from subsequent brake checks).
- **Dashboard Audience Plan & Timeline (`apps/dashboard/src/components/AudiencePlanCard.tsx`, `ReleaseDetailView.tsx`, `lib/plain.ts`)**:
  - Displays configured stages (`Done` / active / `Pending`), `Pinned`, `Excluded`, and any partial-rollback actions in plain language, alongside Story Timeline entries and `/api/rollouts/[id]` fields.
- **Verification**:
  - `pnpm build`, `pnpm test`, and `pnpm nightwatch verify-safety` pass (`66` tests in `@nightwatch/core` + `2/2` in `@nightwatch/stats`).
  - Live E2E scenarios (`15s` brake interval / `0.5m` default hold):
    - `staged-normal` (#75): PASSED (`internal` -> `beta` -> `10%` -> `50%` -> `100%` auto-shipped + Flagsmith cleaned).
    - `pinned-excluded` (#76 / #77): PASSED (`4/4` pinned treatment, `0/4` excluded/enterprise control, `0` `$flag_exposure` rows in Postgres, Flagsmith cleaned).
    - `partial-rollback` (#79): PASSED (`mobile_ios` stopped via priority-0 segment override -> `0/12` iOS treatment within ~2s while `web` continued -> shipped `100%`, `1878` protected, documented in Release Report, Flagsmith cleaned).
    - `ios-only` (#80): PASSED (guarded mode proposed `👍` iOS-only vs `👎` everyone -> `👎` stopped in `16.2s` detect / `0.28s` live cutoff / `264 (73.3%)` protected).
  - Live Flagsmith UI screenshot saved at `docs/flagsmith-targeting-overrides.png` showing Nightwatch-created segment & identity overrides.

**PHASE 10B CONTROL: PASSED**

---

## Phase 10C Policy & Two-Tier Gemini AI Evidence (Release Windows, PR Risk Score, Affected Users & Cleanup PR)
- **Release Windows (`apps/nightwatch-core/src/policy.ts`, `config.ts`, `loop.ts`)**:
  - Configurable `release_windows` (`timezone`, `blocked: [{ start, end, reason }]`) in `nightwatch.yml` evaluated cleanly via `evaluateReleaseWindow`.
  - When a scheduled ramp step or auto-ship falls inside a blocked window, Accelerator holds at `WAITING_RELEASE_WINDOW` with a clear GitHub comment; `executeBrakeCycle` (errors / latency / segment brake) ALWAYS runs unhindered.
- **Rule-Based PR Diff Risk Score (`policy.ts`, `github.ts`, `autostart.ts`, `cli.ts`)**:
  - Zero-AI deterministic PR diff scoring (`evaluatePrRisk`) checks configurable `sensitive_paths` (`checkout|payment|auth|billing`), changed lines, file count, and missing test files (`Low` / `Medium` / `High`).
  - `High` risk automatically upgrades policy (`applyHighRiskPolicyToConfig`): switches `autopilot` -> `guarded`, prepends an `internal` (`is_internal=true`) stage, and raises hold times; displayed with exact reasons in both GitHub plan comments and the Dashboard Risk card.
- **Affected Users View & CSV Export (`events.ts`, `api.ts`, `apps/dashboard/src/components/AffectedUsersCard.tsx`, `/api/rollouts/[id]/affected-users`)**:
  - Queries Postgres directly (`getAffectedUsersReport`) for treatment-exposed users and error-affected users with masked identifiers (`maskUserId`), grouped by segment/trait (`platform`, `user_type`, `country`), plus `?format=csv` export (`formatAffectedUsersCsv`) for support teams.
- **Post-Ship Draft Cleanup PR & Flag Archival (`cleanup.ts`, `flagsmith.ts`, `loop.ts`, `github.ts`)**:
  - `transformFlagFile` and `planFlagCleanupChanges` strip simple `if/else` and ternary flag checks in TS/JS and Python (keeping the new branch, validating TS/JS syntax via TypeScript AST, and listing complex files like `switch` or multi-branch helpers under `skippedFiles`).
  - Opens an unmerged **Draft** PR on a clean `nightwatch/cleanup-...` branch (`never auto-merges`), then detects human merge on poll (`pollPendingCleanupPrs`) and archives the feature in Flagsmith via `flagsmith` CLI (`archiveFeature`).
- **Two-Tier Gemini AI Integration & Bake-Off (`packages/ai/`, `scripts/ai-bakeoff.ts`, `docs/ai-eval.md`, `.env.example`)**:
  - Added `@nightwatch/ai` with strictly env-configured model IDs (`AI_MODEL_STRONG` + `AI_MODEL_STRONG_FALLBACKS` at 5 RPM / 20 RPD per model; `AI_MODEL_FAST` + `AI_MODEL_FAST_FALLBACKS` at 15 RPM / 500 RPD per model), disk quota tracking (`ai-quota.json`), SHA-256 input-hash disk cache (`ai-cache/`), and `AI_ENABLED=false` / `AI_CACHE_ONLY=true` benchmark guards.
  - 5-planted-bug TypeScript bake-off (`docs/ai-eval.md`): **`gemini-4-hydrogen` won 4/5** (5/5 strict TypeScript compile, **10,129 ms** avg latency) vs `gemini-3.8-flash` (3/5, 52,921 ms avg latency, HTTP 503 + 120s timeout on harder bugs); updated `AI_MODEL_STRONG=gemini-4-hydrogen` in `.env` while keeping `AI_ENABLED=false` for deterministic benchmarks.
- **Verification (`.dockerignore` rebuilt images + full 4-scenario live E2E)**:
  - Added `.dockerignore` (`.env*`, `node_modules`, `.next`, `dist`, `.nightwatch-data`, `reports`, `docs/spike`, `*.log`) and rebuilt `nightwatch-core` (`18.77kB` context), `demo-shop` (`58.51kB`), and `dashboard` (`236.96kB`).
  - `pnpm build`, `pnpm test`, and `pnpm nightwatch verify-safety` pass cleanly (`policy.test.ts`, `cleanup.test.ts`, `packages/ai/src/index.test.ts`).
  - Live E2E (`AI_ENABLED=false`, `--rounds 1`, all 4 scenarios passing in single run):
    - `policy-window` (#94): PASSED — Accelerator held inside frozen window (`WAITING_RELEASE_WINDOW`) while Brake auto-killed `browser-crash` in `16.9s` detect / `1.26s` live cutoff, protecting `1,772 (94.8%)` users.
    - `policy-risk-and-ship` (#96): PASSED — High-Risk PR upgraded to `guarded` + `internal` stage + longer hold; Affected Users API & CSV matched SQL; post-ship Draft Cleanup PR (`src/checkout/pricing.ts`) compiled cleanly with zero TS diagnostics; merging triggered Flagsmith CLI archival (`is_archived: true`), `1,727` protected.
    - `autopilot-bug` (#98): PASSED (regression) — Auto-killed `discount_code` regression in `18.4s` detect / `0.27s` live cutoff, protecting `673 (95.1%)` users (`New error type`).
    - `partial-rollback` (#99): PASSED (regression) — Auto-isolated `mobile_ios` cohort via priority-0 Flagsmith segment override while remaining cohorts shipped `100%` (`1,848` protected).

**PHASE 10C POLICY: PASSED - All policy gates (release windows, PR risk score, affected-users SQL + CSV, draft cleanup PR + flag archival) and regressions (autopilot-bug, partial-rollback) passed end-to-end against rebuilt .dockerignore images.**

---

## Phase 11A Health Evidence (Flagsmith OSS Feature-Health Webhook Integration)
- **Webhook Provider Provisioning (`apps/nightwatch-core/src/flagsmith.ts`, `setup.ts`, `doctor.ts`, `wizard.ts`, `.env.example`, `docker-compose.yml`)**:
  - Added `getOrCreateFeatureHealthProvider` using Flagsmith CLI (`GET`/`POST /api/v1/projects/<id>/feature-health/providers/` with `{"name": "Webhook"}`) across `setup`, `doctor` (10th pre-flight check), and the onboarding `wizard`, storing `FLAGSMITH_HEALTH_WEBHOOK_URL`.
- **Payload Mapping & Plain Reason Formatting (`apps/nightwatch-core/src/health.ts`, `health.test.ts`)**:
  - `buildFeatureHealthWebhookPayload` maps `{ feature, environment, status: "healthy"|"unhealthy", reason }` to Flagsmith OSS's `WebhookEvent` schema (`reason.text_blocks` + `reason.url_blocks`), with origin resolution (`resolveFeatureHealthWebhookUrl` for Docker `flagsmith:8000` vs host `localhost:8000`) and log masking (`maskWebhookUrl`).
  - `formatBrakeHealthReason` generates crisp human-readable reasons (e.g. `iOS only: 31% errors vs 0.4% · route.ts:56`).
- **Lifecycle Wiring & Description Preservation (`loop.ts`, `cli.ts`, `doctor.ts`, `state.ts`)**:
  - Posts `"unhealthy"` on early check 1/2 brake breaches, full stops (`auto_kill`, human `/kill`, CLI `kill`), partial stops (`executePartialRollback` auto & human `👍`), guardrail/SRM/drop pauses, and preflight blocks (`doctor` failure / `start` preflight error).
  - Posts `"healthy"` on brake recovery (`consecutiveKillBreaches === 0` clearing previous `"unhealthy"` state), `/resume`, and rollout ship (`finalizeRolloutRelease(..., "shipped")`), while preserving the `🌙 Guarded by Nightwatch` description lifecycle.
- **Verification**:
  - `pnpm build`, `pnpm test` (`81/81` in `@nightwatch/core` including `health.test.ts` & `doctor.test.ts`, `3/3` `@nightwatch/ai`, `2/2` `@nightwatch/stats`), and `pnpm nightwatch verify-safety` passed.
  - Live Flagsmith verification: `pnpm run setup` registered `"Webhook"` provider (`FLAGSMITH_HEALTH_WEBHOOK_URL`); `pnpm nightwatch doctor` passed all 10 checks; Flagsmith API & UI confirmed `new_checkout` transitioned **Unhealthy** (`docs/flagsmith-health-unhealthy.png`, showing `Unhealthy` badge, `Incident Insights -> Nightwatch Brake: iOS only: 31% errors vs 0.4% · route.ts:56`, `Release Issue` link, and `🌙 Guarded by Nightwatch` description) → **Healthy** (`docs/flagsmith-health-healthy.png`, clearing the `Unhealthy` tag cleanly).

**PHASE 11A HEALTH: PASSED**

---

## Phase 12A Preflight Spike (Verified Live)
- **Script**: [docs/spike/preflight/spike-preflight.ts](file:///C:/Users/massv/Desktop/NightWatch/docs/spike/preflight/spike-preflight.ts) against live Flagsmith (`localhost:8000`), Demo Shop (`localhost:3000`), and Postgres (`experimentation_sdkexperimentationevent`).
- **Identity overrides before Step 1 (0% waiting experiment)**:
  - With the experiment at `0%` (`status: "waiting"`, `started_at: null`, zero real traffic enrolled), `setIdentityOverride` (`100% MV`) forced `"treatment"` cleanly for `nw-synth-spike-...` (`synth=treatment`), while `10/10` real users saw `"control"` (`real_treatment=0/10`).
- **Traits & SQL / Flagsmith isolation**:
  - `POST /api/v1/environments/<key>/identities/<id>/traits/` accepts `{"trait_key": "nightwatch_synthetic", "value_type": "unicode", "string_value": "true"}` (plus `user_type`, `platform`).
  - `@flagsmith/nodejs` `getExperimentFlag` with an active identity override emitted `0` `$flag_exposure` rows (`results: null` on the Flagsmith experiment — zero pollution).
  - Because `experimentation_sdkexperimentationevent.traits` is `TEXT` (not `jsonb`), every SQL query must safely guard JSON parsing (`COALESCE(CASE WHEN traits IS NOT NULL AND left(ltrim(traits), 1) = '{' THEN traits::jsonb->>'nightwatch_synthetic' ELSE '' END, '') <> 'true' AND identifier NOT LIKE 'nw-synth-%'`). Verified `0` leaked errors and `0` leaked exposures.
- **Deletion cleanup**: `DELETE /api/v1/environments/<key>/identities/<id>/` deletes both the synthetic identity and all its overrides (`0` remaining).

### Phase 12A Preflight Implementation & Verification
- **Cohort Discovery & SQL Isolation (`apps/nightwatch-core/src/events.ts`, `preflight.ts`, `config.ts`)**:
  - `discoverCohortsFromEvents` queries non-synthetic events from the last 7 days for distinct configured trait values (default `user_type`, `platform`), falling back to `preflight.cohorts` in `nightwatch.yml` or defaults.
  - All SQL queries (`getBrakeEventsData`, `getKillErrorRows`, `getAffectedUsersReport`, `getPreflightSyntheticErrorRows`) apply `nonSyntheticSqlPredicate` (`nightwatch_synthetic <> 'true'` + `identifier NOT LIKE 'nw-synth-%'`).
- **Synthetic Flow Runner & Always-Clean Shutdown (`apps/nightwatch-core/src/preflight.ts`, `flagsmith.ts`, `loop.ts`, `cli.ts`, `demo-shop`)**:
  - Provisions 3 temporary synthetic identities per cohort (`nw-synth-*`, trait `nightwatch_synthetic=true`), attaches Flagsmith identity overrides -> `treatment`, runs `preflight.flows` HTTP steps (`Cookie` for demo shop; optional `X-Nightwatch-Test` HMAC header outside production), computes per-cohort `✅/❌` verdicts + deterministic `EvidenceReport`, and deletes every synthetic identity in `finally` plus `sweepOrphanedSyntheticIdentities` on watch-loop startup and `kill`.
  - Wired `executePreflightGateBeforeStep1` ahead of `startExperiment` / `patchRollout` on both `/approve-plan` and `/approve`: any `❌` blocks at `0%` (`status: "blocked"`, GitHub comment `"Preflight: ... Release blocked · 0 real users affected"`, Dashboard `PreflightCard` + `Blocked` pill, Feature Health `"unhealthy"`).
- **Dashboard & Docs (`apps/dashboard/src/components/PreflightCard.tsx`, `ReleaseDetailView.tsx`, `lib/plain.ts`, `ui/primitives.tsx`, `docs/configuration.md`, `docs/using-it-in-your-app.md`)**:
  - Added Dashboard Preflight card (`Blocked before Step 1` / `All cohorts passed`, cohort source, cleaned counts, per-cohort table), `Blocked` status badge, timeline entries, and configuration docs.
- **Verification**:
  - `pnpm build`, `pnpm test` (`18` test files, `87` tests passing including `preflight.test.ts` and `config.test.ts`), and `pnpm nightwatch verify-safety` passed.
  - Live E2E (`AI_ENABLED=false`, rebuilt Docker images):
    - `preflight-block` (`https://github.com/Massvippin01/Test/issues/100`): PASSED in `17.2s` — guest bug caught at `app/api/checkout/route.ts:149`, blocked before Step 1 (`rolloutPercentage: 0`, Postgres SQL real `$flag_exposure = 0`, `12/12` synthetic identities deleted, `0` remaining in Flagsmith, Feature Health `unhealthy`, Dashboard [docs/preflight-blocked-dashboard.png](file:///C:/Users/massv/Desktop/NightWatch/docs/preflight-blocked-dashboard.png)).
    - `preflight-pass` (`https://github.com/Massvippin01/Test/issues/101`): PASSED — `4/4` cohorts passed in `16.3s` (`12/12` synthetic identities deleted), shipped `100%` protecting `1,742` users with `0` synthetic leaks in SQL / Affected Users ([docs/preflight-passed-dashboard.png](file:///C:/Users/massv/Desktop/NightWatch/docs/preflight-passed-dashboard.png)).

**PHASE 12A PREFLIGHT: PASSED**

---

## Phase 12B Optional AI Layer (Implemented & Verified)
- **OpenAI-Compatible Provider Chain, Quotas, Cache & Redaction (`packages/ai/src/index.ts`, `.env.example`, `doctor.ts`)**:
  - Added unified OpenAI-compatible `/chat/completions` provider chain in strict order (`Gemini AI_GEMINI_KEY -> Groq AI_GROQ_KEY -> OpenRouter AI_OPENROUTER_KEY -> Ollama AI_OLLAMA_URL -> none`) reading model names strictly from `.env` with zero hard-coded IDs.
  - Enforces max `3` live AI calls per release, SHA-256 disk cache (`ai-cache/<hash>.json`, re-runs cost `0` calls), single retry on `429`/timeout before falling back, secret/PII redaction (`redactSecretsAndPii`), input size caps (`capAiInput`), `"AI draft, may be wrong"` labelling, and optional `doctor` status reporting (`providers` + `calls used today`).
- **Four Optional AI Capabilities (`apps/nightwatch-core/src/ai_assist.ts`, `cli.ts`, `policy.ts`, `preflight.ts`, `github.ts`, `loop.ts`, `report.ts`, `apps/dashboard`)**:
  1. `nightwatch preflight draft`: reads local route/handler files + merged PR diff -> drafts per-cohort flows into `nightwatch.preflight.draft.yml`, dry-runs against CURRENT (`control`) version dropping failing flows, and waits for human `👍` on GitHub (`approve_preflight_draft`) before Preflight uses them.
  2. PR risk hints (`policy.ts`): up to 3 `"what could break, for whom"` hints from PR diff; shown in the rollout plan comment (`AI draft, may be wrong`) and sorted first by `discoverPreflightCohorts`.
  3. Verified minimal fix Draft PR (`proposeAiFixAfterStopOrBlock`): from deterministic `EvidenceReport` + ±40 source lines only, proposes minimal patch -> verifies in isolated TypeScript sandbox (`tsc` diagnostics + optional test command) -> opens Draft PR on a new branch (`nightwatch/ai-fix-...`) only if checks pass, else posts as text; never merges or pushes to `main`.
  4. 3-sentence plain-English incident summary (`generateAiIncidentSummary`) for PMs/support in the release report and Dashboard (`AI draft, may be wrong`), keeping `🔎 Evidence` 100% deterministic.
- **Verification**:
  - `pnpm build`, `pnpm test` (`@nightwatch/core` `19` files / `90` tests including `ai_assist.test.ts` & `doctor.test.ts`, `@nightwatch/ai` `5/5`, `@nightwatch/stats` `2/2`, mocked providers only with zero network), and `pnpm nightwatch verify-safety` passed.
  - Live E2E (`phase-12b-ai`, issue `https://github.com/Massvippin01/Test/issues/109`): PASSED — fresh config with zero flows ran `nightwatch preflight draft --pr 108` (`kept 2/3` valid flows, dropped broken control probe `POST /api/nonexistent-control`, wrote `nightwatch.preflight.draft.yml`) -> human `👍` approved drafted flows -> Preflight prioritized `guest users` first, blocked guest crash at `app/api/checkout/route.ts:149` in `17.6s` (`0` real exposures), posted 3-sentence AI incident summary, passed `tsc` verification, and opened verified Fix Draft PR `https://github.com/Massvippin01/Test/pull/110` (`nightwatch/ai-fix-new_checkout-...`, never merged, never pushed to `main`); Dashboard captured in [docs/phase-12b-ai-dashboard.png](file:///C:/Users/massv/Desktop/NightWatch/docs/phase-12b-ai-dashboard.png).

**PHASE 12B AI: PASSED**

---

## Phase 12C Users Harmed, Release Memory & Dashboard History (Implemented & Verified)
- **`Users harmed` Metric (`rules.ts`, `state.ts`, `loop.ts`, `api.ts`, `github.ts`, `report.ts`, Dashboard)**:
  - Computed via `computeUsersHarmed` from distinct real (non-synthetic) users who received the new version AND hit a guardrail error/failed flow (`0` when blocked in preflight before Step 1).
  - Displayed as a headline KPI right next to `Users protected` on the Dashboard release detail page ([ReleaseDetailView.tsx](file:///C:/Users/massv/Desktop/NightWatch/apps/dashboard/src/components/ReleaseDetailView.tsx)), Dashboard release list cards ([page.tsx](file:///C:/Users/massv/Desktop/NightWatch/apps/dashboard/src/app/page.tsx)), GitHub status comments ([github.ts](file:///C:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/github.ts)), and Markdown release reports ([report.ts](file:///C:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/report.ts)).
- **Persistent Release Memory & Deterministic Plan Hardening (`apps/nightwatch-core/src/memory.ts`, `policy.ts`, `cli.ts`, `autostart.ts`, `loop.ts`)**:
  - `recordFinishedReleaseToMemory` appends each finished release idempotently to `release-memory.json` (`featureName`, `prFiles`, `outcome`, `detector`, `cohort`, `topCodeLocation`, `timeToDetectMs`, `usersHarmed`, `usersProtected`, `startedAt`, `finishedAt`).
  - `applyReleaseMemoryToPlan` / `assessAndApplyPrRisk` / `assessMemoryRiskForPlan` deterministically inspect historical stops: matching risky code areas make Preflight mandatory (`preflight.enabled = true`), prepend `internal` (`is_internal=true`) as Stage 1, double hold times, and emit clear reasons (e.g. `"checkout/route.ts caused 2 of the last 5 stops"`).
- **Dashboard History Page (`/history` & `/api/history`)**:
  - Added read-only `GET /api/history` endpoint ([api.ts](file:///C:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/api.ts)), Next.js proxy ([route.ts](file:///C:/Users/massv/Desktop/NightWatch/apps/dashboard/src/app/api/history/route.ts)), nav link ([layout.tsx](file:///C:/Users/massv/Desktop/NightWatch/apps/dashboard/src/app/layout.tsx)), and [history/page.tsx](file:///C:/Users/massv/Desktop/NightWatch/apps/dashboard/src/app/history/page.tsx) displaying releases over time, `Users harmed per release` trend chart, and riskiest code areas.
- **Verification**:
  - `pnpm build` (including Next.js `/history` & `/api/history`), `pnpm test` (`@nightwatch/core` `20` files / `93` tests including [memory.test.ts](file:///C:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/memory.test.ts), `@nightwatch/ai` `5/5`, `@nightwatch/stats` `2/2`), and `pnpm nightwatch verify-safety` all passed.

**PHASE 12C MEMORY: PASSED**

---

## Phase 12D Benchmark (Implemented & Verified Live Across 70 Clean Runs)
- **Harness (`scripts/benchmark.ts`, `package.json`)**:
  - `pnpm benchmark` executed **70 live Docker runs** from clean Flagsmith/Postgres state (`AI_ENABLED=false`, `ROLLOUT_MODE=autopilot`, `AUTOPILOT_SHIP=auto`, `HOLD_MINUTES=0.35`, `BRAKE_INTERVAL_SECONDS=5`, `ACCELERATOR_INTERVAL_SECONDS=12`) using `HUMAN_TEST_TOKEN` for plan approvals/aborts: 5 bug classes × 5 runs × 2 (Preflight ON & OFF) = 50 bug runs + 20 healthy runs.
  - Full report & ledger saved in [docs/benchmark.md](file:///C:/Users/massv/Desktop/NightWatch/docs/benchmark.md) and visual chart rendered to [docs/benchmark-chart.png](file:///C:/Users/massv/Desktop/NightWatch/docs/benchmark-chart.png).

| Scenario | Mode | Caught | Caught By (Preflight / Live) | Median Detect | Worst Detect | Median Users Harmed | Max Users Harmed | Partial Rollback |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Guest crash** | Preflight ON | `5/5` | `5 pre / 0 live` | `17.8s` | `19.0s` | **`0`** | **`0`** | `0/5` |
| Guest crash | Preflight OFF | `5/5` | `0 pre / 5 live` | `78.8s` | `81.3s` | `8` | `12` | `0/5` |
| **Rare new error** | Preflight ON | `5/5` | `0 pre / 5 live` | `14.9s` | `19.1s` | `4` | `4` | `0/5` |
| Rare new error | Preflight OFF | `5/5` | `0 pre / 5 live` | `16.3s` | `18.2s` | `4` | `4` | `0/5` |
| **iOS-only bug** | Preflight ON | `3/5` | `0 pre / 3 live` | `21.7s` | `21.8s` | `13` | `24` | `1/5` |
| iOS-only bug | Preflight OFF | `5/5` | `0 pre / 5 live` | `21.7s` | `27.2s` | `13` | `19` | `2/5` |
| **Latency regression (`slow`)** | Preflight ON | `5/5` | `0 pre / 5 live` | `26.0s` | `26.6s` | `0` | `0` | `0/5` |
| Latency regression (`slow`) | Preflight OFF | `5/5` | `0 pre / 5 live` | `23.4s` | `26.9s` | `0` | `0` | `0/5` |
| **Conversion drop (`wrong-price`)** | Preflight ON | `1/5` | `0 pre / 1 live` | `21.2s` | `21.2s` | `0` | `0` | `0/5` |
| Conversion drop (`wrong-price`) | Preflight OFF | `1/5` | `0 pre / 1 live` | `20.0s` | `20.0s` | `0` | `0` | `0/5` |
| **Healthy (`normal`)** | Preflight ON | — | `0/20` false alarms | — | — | `0` | `0` | `0/20` |

- **Key Takeaways & Honest Misses**:
  - **Overall Catch Rate:** `40/50` (`80.0%`); **Healthy False Alarms:** `0/20` (`0.0%`); **Partial-Rollback Share:** `3/50` (`6.0%`) of bug runs (`3/10` / `30.0%` of `ios-only` runs).
  - **Preflight vs Live:** Preflight blocked `5/5` `guest-crash` faults before Step 1 (`0` real users harmed vs `8` median / `12` max harmed without Preflight), while generic smoke flows passed `0/20` runtime/statistical faults (`rare-new-error`, `ios-only`, `slow`, `wrong-price`), leaving live detectors (`14/20`) responsible in production. Under fast `0.35m` (`21s`) holds, `wrong-price` missed `4/5` per mode and `ios-only` (Preflight ON) missed `2/5` runs.

**PHASE 12D BENCHMARK: PASSED**

---

## Phase P0 Spec & Parachute Rebrand (Implemented & Verified)
- **Single Source of Truth Specification ([docs/SPEC.md](file:///C:/Users/massv/Desktop/NightWatch/docs/SPEC.md))**:
  - Locked exact Parachute specification: `release(flag, { current, next, validate?, compare?, sideEffects }, { identity, traits })`, honest bug-type table, 7 core mechanisms (differential failure, commit points, noise-cancelled shadow diff, refactor vs behaviour-change shadow, learned contract, fail-safe, asymmetric control), guarantees **G1–G6**, modes (`off`, `shadow`, `live`, `released`), existing capabilities kept, and Phase 12D 70-run benchmark baseline (`guest-crash: 0` harmed with preflight vs `8` median / `12` max without; `rare-new-error`: `5/5` live catch / `4` harmed, `0/5` generic preflight).
- **npm Scope & Workspace Rename (`@parachute-dev/*`)**:
  - Verified on npm registry: `parachute` is taken (`1.0.0-beta.2`); `@parachute-dev/sdk` is available (`404 Not Found`). Renamed workspace packages to `@parachute-dev/shared`, `@parachute-dev/stats`, `@parachute-dev/ai`, `@parachute-dev/flagsmith-client`, `@parachute-dev/core`, `@parachute-dev/dashboard`, `@parachute-dev/demo-shop`, `@parachute-dev/simulator`, root `"parachute"` (`pnpm parachute`), and Dockerfile filter (`@parachute-dev/core...`).
- **Product Rebrand ("Parachute — Every Flagsmith flag gets a parachute")**:
  - Updated logos ([docs/logo.svg](file:///C:/Users/massv/Desktop/NightWatch/docs/logo.svg), [site/logo.svg](file:///C:/Users/massv/Desktop/NightWatch/site/logo.svg), [icon.svg](file:///C:/Users/massv/Desktop/NightWatch/apps/dashboard/src/app/icon.svg), [NightwatchLogo.tsx](file:///C:/Users/massv/Desktop/NightWatch/apps/dashboard/src/components/NightwatchLogo.tsx)), Dashboard UI (`layout.tsx`, `page.tsx`, `setup/page.tsx`, `AudiencePlanCard.tsx`), Demo Shop (`apps/demo-shop`), GitHub issue/comment/PR headers (`github.ts`, `autostart.ts`, `loop.ts`), release reports & Flagsmith status description (`report.ts`), landing page ([site/index.html](file:///C:/Users/massv/Desktop/NightWatch/site/index.html)), [README.md](file:///C:/Users/massv/Desktop/NightWatch/README.md), [CONTRIBUTING.md](file:///C:/Users/massv/Desktop/NightWatch/CONTRIBUTING.md), [docs/security.md](file:///C:/Users/massv/Desktop/NightWatch/docs/security.md), and [skill/SKILL.md](file:///C:/Users/massv/Desktop/NightWatch/skill/SKILL.md). Keep full git history intact; `loop.ts` untouched except label rebrand strings.

**PHASE P0 SPEC: PASSED**

---

## Phase P1 Spike (Flagsmith Remote Config, Size Limit, Quarantine Latency & Occurrence Metrics)
Verified live against self-hosted Flagsmith + Postgres (`@flagsmith/nodejs@9.5.0`):
1. **Remote-config JSON + ~2s SDK refresh**: Stored `{ mode, shadowSample, shadowKind, compare, timeoutMs, validators, thresholds, version }` in `feature_state_value`; `@flagsmith/nodejs` (`enableLocalEvaluation: true`, `environmentRefreshIntervalSeconds: 2`) picked up patched `v2` in **`2,193 ms`** (`~2.2 s`). Note: `enableEvents: true` is required whenever `eventProcessorConfig` is configured.
2. **Exact flag value size limit**: Accepted up to **`19,998` chars** (`200 OK`); rejected `20,498` chars with `400 {"string_value":["Ensure this field has no more than 20000 characters."]}` — hard cap is **`20,000` characters**.
3. **Remote-evaluated identity override latency**: Identity + quarantine override written in `372 ms`; remote `getIdentityFlags(uid)` reflected `{ mode: "off", quarantine: true }` in **`19 ms`**.
4. **Custom `"parachute"` & `"mismatch"` Occurrence metrics**: Created `aggregation: "occurrence"`, `direction: "down"` metrics (`parachute_regressions` id `3`, `parachute_mismatch` id `4`), verified `POST /experiments/` (`201 Created`) with `expected_direction: "not_increase"`, and tracked both events via `sdk.trackEvent(...)`.

## Phase P1 SDK (`@parachute-dev/sdk`, `sdk-python/`, `docs/correctness.md`, `apps/demo-shop`)
- **TypeScript SDK ([packages/sdk](file:///C:/Users/massv/Desktop/NightWatch/packages/sdk/package.json))**:
  - Modules: `types.ts`, `redact.ts` (recursive PII/secret scrubbing), `compare.ts` (`diffValues`, `NoiseCalibrator`, `SchemaContractLearner`, `verifyLearnedContract`, `runDeclarativeValidators`), `config.ts` (`FlagConfigStore`, `ParachuteConfigError` refusing shadow on `sideEffects: "yes"`), `transport.ts` (`ParachuteEventQueue` batched HTTP ingest + Flagsmith `"parachute"`/`"mismatch"` tracking), `release.ts` (`ParachuteClient`, `release()`, `AbortSignal` timeouts, `ctx.commit()` one-shot guard, `AsyncLocalStorage` post-return error attribution), `react.tsx` (`<Release>` / `ReleaseErrorBoundary`).
- **Python SDK ([sdk-python](file:///C:/Users/massv/Desktop/NightWatch/sdk-python/pyproject.toml))**:
  - `parachute_sdk` parity (`release`, `async_release`, `ReleaseContext.commit`, `SchemaContractLearner`, `contextvars` post-return attribution, noise-cancelled diff, PII redaction, batched ingest).
- **Correctness Matrix ([docs/correctness.md](file:///C:/Users/massv/Desktop/NightWatch/docs/correctness.md)) & Demo Shop**:
  - **26/26** `@parachute-dev/sdk` Vitest checks passing (`correctness.test.ts`: 12/12 SPEC bug rows, G1–G6, 120 randomized property trials, 3 chaos scenarios; `demo_bugs.test.ts`: `5/5` wrapped demo-shop bugs).
  - **4/4** `sdk-python` `pytest` checks passing (`sdk-python/tests/test_parachute.py`).
  - Wired `@parachute-dev/sdk` into [apps/demo-shop](file:///C:/Users/massv/Desktop/NightWatch/apps/demo-shop/src/lib/parachute.ts) (`pricing_v2`, `checkout_commit`, `<ExpressBanner />` React `<Release>` boundary) for `guest-crash`, `wrong-price` (`LOYALTY10` + guest), `slow`, `post-commit`, and `react-crash`.

**PHASE P1 SDK: PASSED**

---

## Phase P1.1 SDK Hardening (`packages/sdk` + `sdk-python/`)
Closed 6 correctness/latency holes discovered during SDK review, each verified with failing-before-fix and passing-after-fix tests across TS and Python (`docs/correctness.md` Section 4):
1. **Commit after timeout (`late_commit_refused`)**: `ctx.commit()` checks fallback/timeout state and throws `"commit refused: fallback already chosen"` without running `fn` (`charge === 0`).
2. **Unhandled late rejection (`late_failure_after_timeout`)**: Early rejection/done handlers catch post-timeout rejections (`0` Node `unhandledRejection` / Python task exceptions) and report `late_failure_after_timeout`.
3. **Strict `sideEffects` check**: Shadow mode runs `next()` only when `sideEffects === "none"` explicitly; missing/`undefined`/`"yes"`/typo emits `config_refused` and returns `current()`. Python `side_effects` is a required keyword-only argument with no default.
4. **Non-blocking config resolution + measured overhead**: Prefers `getEnvironmentFlags`, refreshes stale cache in background (stale-while-revalidate), and bounds cold config fetch with `configTimeoutMs` (`50ms` default). Warm `release()` success-path overhead (`N = 2,000`): **`p50 = 3.1µs`**, **`p99 = 17.4µs`**.
5. **Learned contract false-positive protection**: Enforces only at `>= 200` samples on `100%`-present single-type fields, requires `>= 1,000` samples before checking missing/`nullRate`, and skips `shadowKind === "behaviour_change"` unless explicitly enabled.
6. **Internal error isolation (`parachute_internal_error`)**: Validator, contract, and comparer exceptions fall back safely to `current()` and record `parachute_internal_error` without counting regressions or triggering quarantine.

**PHASE P1.1 HARDEN: PASSED**

---

## Phase P2 Scale Fixes & Parachute Brain (`apps/nightwatch-core/src/parachute/`, `packages/sdk`, `sdk-python`, `apps/dashboard`)
- **Scale Fixes & Local Evaluation**:
  - Enabled `use_identity_overrides_in_local_eval` in [flagsmith.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/flagsmith.ts), [setup.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/setup.ts), and [wizard.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/wizard.ts); added `local_eval_identity_overrides` and `quarantine_override_cap` checks in [doctor.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/doctor.ts).
  - Removed unbounded per-identity caching in [config.ts](file:///c:/Users/massv/Desktop/NightWatch/packages/sdk/src/config.ts) & [release.py](file:///c:/Users/massv/Desktop/NightWatch/sdk-python/parachute_sdk/release.py); verified `100,000` distinct identities with in-memory local evaluation (`0` remote per-identity calls, `O(flags)` cache size).
  - Added queue-full `droppedCount` counters (`getDroppedCount()` / `get_dropped_count()`), delta reporting on flush, and Dashboard alert banner ([apps/dashboard/src/app/page.tsx](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/src/app/page.tsx)).
  - Measured live Docker Flagsmith + `@flagsmith/nodejs` local-eval quarantine propagation: **`1,803 ms`** end to end (`1.9 ms` in-request protection, `1,057.9 ms` CLI override write, `12` retries protected while propagating). Noted fail-safe protection during propagation in [docs/SPEC.md](file:///c:/Users/massv/Desktop/NightWatch/docs/SPEC.md).
- **Parachute Brain & Scoped Ingest API (`apps/nightwatch-core/src/parachute/`)**:
  - Dedicated modular files (`types.ts`, `store.ts`, `auth.ts`, `flagsmith_sync.ts`, `brain.ts`, `routes.ts`), keeping `loop.ts` untouched.
  - Per-project scoped API keys (`ingest`, `agent`, `admin`) with server-side **G5** enforcement (`agent` keys rejected `403` on any risk-raising action), versioned Parachute DB settings pushed via `flagsmith` CLI (`<= 20,000` chars) with one-click undo, `24h` expiring / `1,000`-capped identity quarantines, reuse of `detectors.ts` + `targeting.ts` + `rules.ts` for segment isolation (`user_type=guest`) or mode downgrade (`live -> shadow`), Flagsmith Feature Health & Experimentation metrics (`parachute`, `mismatch`), shadow analytics (rate, trait groups, `5` redacted diffs, noise report), and full E2E verification (`148/148` green across TS + Python).

**PHASE P2 BRAIN: PASSED**

---

## Phase P2.1 Trust Boundaries, Confirmation Token & Live Docker E2E
- **Ingest Trust Boundary ([auth.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/auth.ts), [brain.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/brain.ts), [routes.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/routes.ts))**:
  - Added `"browser"` key scope with single-identity-only quarantine (`0` segment/global escalation across 500 forged fake identities unless corroborated by server events on the same flag within `10m`), per-identity (`30/min` → `429`) and per-key (`2,000/min`) rate limiting, and `projectId` / `allowedFlags` flag-ownership enforcement (`403`).
- **Confirmation-Token Risk-Raising Gate & Dashboard Approve UI ([apps/dashboard/src/components/ParachuteApprovePanel.tsx](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/src/components/ParachuteApprovePanel.tsx), [apps/dashboard/src/app/api/parachute/[...path]/route.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/src/app/api/parachute/%5B...path%5D/route.ts))**:
  - `admin` key alone returns `403` when raising risk without a one-time `confirmationToken` from the Dashboard `Approve` flow (records approver name, previews "what changes, for whom", single-use 5m TTL).
- **Live Docker Compose E2E & Flagsmith UI Screenshots**:
  - Ran `wrong-price` (`0` harmed, `182ms`), `guest-crash` (`0` harmed, `3,031ms`, quarantine + `guest`-only stop + Flagsmith Feature Health `unhealthy`), `slow` (`0` harmed, `938ms`), `post-commit` (`chargesCount=1`, `1` harmed, `1,430ms`), `react-crash` (`200` fallback banner, `browser` key quarantined user only, `0` harmed, `1,383ms`), and `both-failed` (`0` harmed/counted, `23ms`).
  - Saved live screenshots: [flagsmith-health-ui.png](file:///c:/Users/massv/Desktop/NightWatch/docs/flagsmith-health-ui.png), [flagsmith-quarantine-ui.png](file:///c:/Users/massv/Desktop/NightWatch/docs/flagsmith-quarantine-ui.png), [flagsmith-identity-overrides.png](file:///c:/Users/massv/Desktop/NightWatch/docs/flagsmith-identity-overrides.png), [parachute-dashboard-approve.png](file:///c:/Users/massv/Desktop/NightWatch/docs/parachute-dashboard-approve.png).

**PHASE P2.1 TRUST+LIVE: PASSED**

---

## Phase P3 Parachute Agent (`apps/nightwatch-core/src/parachute/agent/`, `apps/dashboard`, `skill/SKILL.md`, `docs/agent-eval.md`)
- **End-to-End Parachute Agent ([intake.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/agent/intake.ts), [core.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/agent/core.ts), [cleanup.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/cleanup.ts))**:
  - **INTAKE**: Scans PRs, local diffs, or coding-agent changed files (`analyzeChangedFilesForIntake`), classifies `sideEffects` (`"yes"` with `ctx.commit()` locator vs `"none"` with `shadowKind`), generates `release()` wrapper codemods, and emits Plan Cards.
  - **SETUP (G5 gated)**: Provisioning Flagsmith flags, metrics, and experiments via the `flagsmith` CLI plus opening a Draft wrapper PR (`draft: true, merged: false`) executes strictly after human approval with a Dashboard one-time confirmation token.
  - **WATCH / EXPLAIN / PROPOSE / LOWER RISK**: Summarizes shadow mismatch groups, regressions, and escalations deterministically (with optional free-chain LLM Gemini → Groq → OpenRouter → Ollama → none, cached to disk, PII/secrets redacted, max 3 calls/release, labeled `"AI draft, may be wrong"`), proposes `mark_noise` / verified `draft_fix` (verified before Draft PR creation) / `go_live`, and lowers risk autonomously when unmitigated live regressions occur.
  - **CLEAN UP**: Extends [cleanup.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/cleanup.ts) to unwrap `release()` wrappers after `released` for N regression-free days and archives the flag via Flagsmith CLI once merged.
- **Interfaces ([cli.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/cli.ts), [mcp.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/agent/mcp.ts), [AgentInboxPanel.tsx](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/src/components/AgentInboxPanel.tsx), [ReleaseDetailView.tsx](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/src/components/ReleaseDetailView.tsx), [SKILL.md](file:///c:/Users/massv/Desktop/NightWatch/skill/SKILL.md))**:
  - CLI `parachute agent plan|apply|status|explain|lower-risk` & `parachute mcp` (stdio JSON-RPC 2.0 exposing `plan_release`, `apply_shadow`, `release_status`, `explain`, `lower_risk`, `raise_risk` — strictly non-raising without human Dashboard confirmation tokens).
  - Dashboard **Agent Inbox**, per-release **Agent** tab, Time Saved banner, pending proposal Approve/Reject flow, Flagsmith CLI audit trail, and interactive grounded Agent Chat.
- **Verification & Benchmarks**:
  - Automated tests ([agent.test.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/agent/agent.test.ts)) verify G5 enforcement across CLI, MCP, HTTP keys (`agent` & `admin` alone → `403`), and chat, plus full workflow with LLM disabled and mocked LLM fallback/caching/redaction.
  - 5-run Demo-App Agent Evaluation ([docs/agent-eval.md](file:///c:/Users/massv/Desktop/NightWatch/docs/agent-eval.md)): **5/5 (100%)** accurate plans both with LLM disabled (`0` tokens) and mocked LLM (`1,798` total tokens), **20** agent steps, **5** human clicks, **50 min** estimated saved across 5 runs.
  - Live Docker Compose E2E (`pricing_v2`): real Flagsmith provisioning -> shadow catches `LOYALTY10 + guest` mismatch (`116.99` vs `999.99`, `100%` mismatch) -> fix reviewed -> human promotes live -> guest crash triggers parachute (`3` saved, `0` harmed, `3` guests quarantined, `user_type=guest` Flagsmith segment stopped while `logged_in` stays healthy) -> Time Saved banner `Agent did 9 steps · you did 2 clicks (~10 s)` + screenshots [agent-inbox-feed.png](file:///c:/Users/massv/Desktop/NightWatch/docs/agent-inbox-feed.png) and [agent-release-chat.png](file:///c:/Users/massv/Desktop/NightWatch/docs/agent-release-chat.png).

**PHASE P3 AGENT: PASSED**

---

## Phase P3 Dashboard (`apps/dashboard/`, `apps/nightwatch-core/src/parachute/`)
- **Information Architecture & Shell ([AppHeader.tsx](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/src/components/AppHeader.tsx), [layout.tsx](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/src/app/layout.tsx), [page.tsx](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/src/app/page.tsx), [ParachuteOverviewSection.tsx](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/src/components/ParachuteOverviewSection.tsx))**:
  - Top-level Overview (`/`), Connect Wizard (`/setup`), Project Settings (`/settings`), Audit Log (`/audit`), History (`/history`), light/dark toggle, skeleton loaders, teaching empty states, keyboard shortcuts (`g o`, `g c`, `g s`, `g a`, `t`, `?`, `1–7`), and active human session switcher (`owner` / `approver` / `viewer`).
- **Release Room (`/releases/[id]`, [ReleaseDetailView.tsx](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/src/components/ReleaseDetailView.tsx), [release-room/](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/src/components/release-room/ReleaseLiveTab.tsx))**:
  - **Live**: SSE real-time stream (`/api/parachute/releases/:flag/stream`) + SVG Parachute opening animation, 4 animated counters, asymmetric mode switcher (1-click risk lowering; risk raising gated by logged-in `owner`/`approver` + confirmation summary; `viewer` blocked with `403`).
  - **Shadow**: mismatch rate, grouped trait combinations (`coupon=..., user_type=...`), up to 5 redacted diffs per group, noise report with 1-click field ignore, and learned contract schema view.
  - **Failures**: grouped failure fingerprints + post-commit / async post-return / G6 uncounted both-failed counters.
  - **Users**: active segment stops, quarantined identities table with expiry & logged-in unquarantine action.
  - **Settings**: exposes every SPEC release setting (`mode`, `timeoutMs`, `shadowKind`, `shadowSample`, `calibrationSample`, `compare.*`, `validators.*`, `learnedContract.*`, `autoActions.*`, `quarantineTtlSeconds`, `quarantineCap`, watched `segmentTraits`, per-flag `notifications`), inline validation, live *"What changes, for whom"* preview, Flagsmith sync status (**"Live in Flagsmith ✓"**), versioning & one-click Undo.
  - **History & Agent**: release settings versions + escalations timeline, plus Agent Inbox & interactive chat.
- **Project Settings (`/settings`), 2-Min Connect Wizard (`/setup`, [ConnectFlagCard.tsx](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/src/components/ConnectFlagCard.tsx)), & Audit Log (`/audit`)**:
  - Flagsmith Cloud/self-hosted connection, environment switcher, scoped API keys (`browser`, `ingest`, `agent`, `admin`) with revoke, team roles (`owner`/`approver`/`viewer`), optional Slack/Email/GitHub notifications + test, flag-specific TS/React/Python snippets with live first-event verification, and searchable Audit Log.
- **Playwright E2E UI Tests, Page Screenshots & Recorded GIFs ([test_dashboard_ui.py](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/e2e/test_dashboard_ui.py))**:
  - Verified every page, tab, control, role gate, validation error, Flagsmith sync badge, Undo, and responsive mobile layout (`390x844`, 0 page errors, 0 HTTP 500s).
  - Recorded GIFs: [parachute-opening.gif](file:///c:/Users/massv/Desktop/NightWatch/docs/parachute-opening.gif), [shadow-diff.gif](file:///c:/Users/massv/Desktop/NightWatch/docs/shadow-diff.gif), [settings-live.gif](file:///c:/Users/massv/Desktop/NightWatch/docs/settings-live.gif).
  - Page screenshots saved in `docs/`: [page-overview.png](file:///c:/Users/massv/Desktop/NightWatch/docs/page-overview.png), [page-connect-wizard.png](file:///c:/Users/massv/Desktop/NightWatch/docs/page-connect-wizard.png), [page-project-settings.png](file:///c:/Users/massv/Desktop/NightWatch/docs/page-project-settings.png), [page-audit-log.png](file:///c:/Users/massv/Desktop/NightWatch/docs/page-audit-log.png), [page-release-live.png](file:///c:/Users/massv/Desktop/NightWatch/docs/page-release-live.png), [page-release-shadow.png](file:///c:/Users/massv/Desktop/NightWatch/docs/page-release-shadow.png), [page-release-failures.png](file:///c:/Users/massv/Desktop/NightWatch/docs/page-release-failures.png), [page-release-users.png](file:///c:/Users/massv/Desktop/NightWatch/docs/page-release-users.png), [page-release-settings.png](file:///c:/Users/massv/Desktop/NightWatch/docs/page-release-settings.png), [page-release-history.png](file:///c:/Users/massv/Desktop/NightWatch/docs/page-release-history.png).

**PHASE P3 DASHBOARD: PASSED**

---

## Phase P3.1 Human-Proof Security (`apps/nightwatch-core/src/parachute/`, `apps/dashboard/`)
- **Removed `localhost` & `approver`-Name Spoofing ([auth.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/auth.ts), [routes.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/routes.ts), [brain.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/brain.ts))**:
  - Removed all `isLocalhostRequest` checks from `/api/parachute/*` and deleted `activeMemberId` / dashboard role switcher.
  - Legacy `/api/parachute/releases/:flag/confirmations` returns `403 Forbidden`; risk-raising actions (`promote`, `raise_risk`, `unquarantine`, raising mode, loosening timeouts/samples/auto-action thresholds/TTLs, risk-raising undo, `setup_shadow`, `go_live`, `release`) require BOTH an authenticated `owner`/`approver` session and a fresh WebAuthn passkey assertion.
- **Real Accounts, `HttpOnly; SameSite=Strict` Sessions & CSRF ([webauthn.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/webauthn.ts), [login/page.tsx](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/src/app/login/page.tsx), [settings/page.tsx](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/src/app/settings/page.tsx))**:
  - Added owner bootstrap (`POST /api/parachute/auth/bootstrap`), password login + WebAuthn passkey login, passkey registration, `HttpOnly; SameSite=Strict` session cookies (`parachute_session`), and `x-parachute-csrf` header verification; role assignment & member creation strictly restricted to `owner` sessions.
- **Bound WebAuthn Step-Up (`@simplewebauthn/server@14.1.0` + `@simplewebauthn/browser@14.0.0`, [PasskeyStepUpModal.tsx](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/src/components/PasskeyStepUpModal.tsx))**:
  - Single-use challenges (`≤ 2 min` TTL, `userVerification: "required"`) cryptographically bound via SHA-256 `bindingHash` to `{ flag, actionType, fromMode, toMode, settingsPatch, identity }`.
  - Agent/MCP (`apply_shadow`, `raise_risk`) and CLI (`parachute agent apply|promote`) always refuse execution and return the Dashboard approval URL; `DEMO_MODE=true` renders an explicit `"Demo mode"` banner without weakening passkey checks.
- **Verification**:
  - Added real P-256 COSE WebAuthn unit/integration test suite ([webauthn_test_helper.test.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/webauthn_test_helper.test.ts), [brain.test.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/brain.test.ts), [agent.test.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/agent/agent.test.ts)) covering all required assertions `(a)`–`(g)`: legacy `/confirmations` & localhost -> `403`/`401`, `admin` key alone -> `403`, session without passkey -> `403`, cross-change assertion mismatch -> `403`, replayed assertion -> `403`, `viewer` with registered passkey -> `403`, `owner`/`approver` with bound passkey -> `200` applied & audited (`owner+passkey`).
  - Playwright Chromium CDP Virtual Authenticator E2E ([test_dashboard_ui.py](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/e2e/test_dashboard_ui.py)) verified `DEMO_MODE=true` banner, owner bootstrap, passkey registration, viewer block, passkey login, passkey step-up approval, settings undo passkey step-up, audit log, and recorded [passkey-approve.gif](file:///c:/Users/massv/Desktop/NightWatch/docs/passkey-approve.gif).
  - Updated [SPEC.md](file:///c:/Users/massv/Desktop/NightWatch/docs/SPEC.md) (Mechanism 7, G5) and [security.md](file:///c:/Users/massv/Desktop/NightWatch/docs/security.md).

**PHASE P3.1 HUMAN-PROOF: PASSED**

---

## Phase W0 Master Plan, Spec G7, Companion Flags (`pc_<flag>`) & Cleanup
- **Single Source of Truth**: Wrote [docs/MASTER.md](docs/MASTER.md) (*MASTER PLAN v3* verbatim); archived pre-v3 plan sections to [docs/archive/PLAN-v1-v2.md](docs/archive/PLAN-v1-v2.md).
- **Guarantee G7**: Added `G7` and companion flag `pc_<flag>` specification to [docs/SPEC.md](docs/SPEC.md).
- **Gap Analysis**: Wrote verified [docs/GAP.md](docs/GAP.md) marking every item in `docs/MASTER.md` sections 3–12 as `DONE`, `PARTIAL`, or `MISSING` with implementing file paths.
- **Companion Flags (`pc_<flag>`)**: Updated `@parachute-dev/sdk` ([config.ts](file:///c:/Users/massv/Desktop/NightWatch/packages/sdk/src/config.ts)), Python SDK ([release.py](file:///c:/Users/massv/Desktop/NightWatch/sdk-python/parachute_sdk/release.py)), Core ([flagsmith_sync.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/flagsmith_sync.ts)), and demo shop ([parachute.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/demo-shop/src/lib/parachute.ts), [layout.tsx](file:///c:/Users/massv/Desktop/NightWatch/apps/demo-shop/src/app/layout.tsx)) so Flagsmith config/overrides always target `pc_<flag>` without repurposing existing app flags; verified with unit & Python tests (`scale.test.ts`, `test_parachute.py`, `brain.test.ts`).
- **Legacy Mode & Jumpmaster Naming**: Moved legacy percentage-ramp + GitHub-👍 documentation to [docs/legacy.md](docs/legacy.md), hid legacy rollout views from primary nav ([AppHeader.tsx](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/src/components/AppHeader.tsx)) and main overview ([page.tsx](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/src/app/page.tsx)), updated `README.md` to eliminate contradictions, and renamed the agent to **Jumpmaster** across UI, CLI help, MCP descriptions, and prompts.

**PHASE W0 MASTER: PASSED**

---

## Phase W1 Proof Engine (Rehearse: Capture, Encrypted Case Store, Replay, Seeded Synth, Export & Gate)
- **SDK Input Capture ([packages/sdk/src/release.ts](file:///c:/Users/massv/Desktop/NightWatch/packages/sdk/src/release.ts), [redact.ts](file:///c:/Users/massv/Desktop/NightWatch/packages/sdk/src/redact.ts), [sdk-python/parachute_sdk/release.py](file:///c:/Users/massv/Desktop/NightWatch/sdk-python/parachute_sdk/release.py))**:
  - Added backward-compatible optional `input` argument, `capture` release policy (`enabled: false` default, `fieldAllowlist`, `8192`-byte `maxBytes`, PII/secret redaction, non-`"none"` `sideEffects` guard), capturing exclusively on failures and shadow mismatches.
- **Encrypted Case Store & Proof Store ([case_store.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/case_store.ts), [store.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/store.ts), [routes.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/routes.ts))**:
  - Implemented Postgres-ready `CaseStorageDriver` (`JsonCaseStorageDriver`), AES-256-GCM encryption at rest (`PARACHUTE_CASE_ENCRYPTION_KEY`), `fingerprint + inputHash` dedupe, `500`/flag cap, `7d` TTL purge, read-only `/api/parachute/releases/:flag/cases` + Dashboard `Failures` tab view, and `/api/parachute/proofs`.
- **Function Map, Isolated Replay, Seeded Synth & Test Export ([function_map.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/function_map.ts), [replay.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/replay.ts), [synth.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/synth.ts), [export_tests.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/export_tests.ts), [cli.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/cli.ts))**:
  - Added `parachute.functions.json` (generated by Jumpmaster and checked in `doctor.ts`), crash/timeout/OOM-isolated Node & Python child workers (`--ref`, side-effect refusal without `--mock`), deterministic seeded synthesis (learned-shape mutations + `ts-morph` → `fast-check` + Python `hypothesis` + optional schema-validated AI hints), and `vitest`/`pytest` export.
- **CI Proof Gate & Passkey Override ([action.yml](file:///c:/Users/massv/Desktop/NightWatch/.github/actions/parachute-proof/action.yml), [parachute-proof-gate.yml](file:///c:/Users/massv/Desktop/NightWatch/.github/workflows/parachute-proof-gate.yml), [brain.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/brain.ts), [PasskeyStepUpModal.tsx](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/src/components/PasskeyStepUpModal.tsx))**:
  - Exposure-raising actions return `403` when latest proof failed unless an authenticated `owner` supplies a written `overrideReason` + fresh bound WebAuthn passkey (`proof_gate_override` audited).
- **Verification & Live Demo ([docs/proof-engine.md](file:///c:/Users/massv/Desktop/NightWatch/docs/proof-engine.md))**:
  - `pnpm -r build`, full `pnpm test` (`capture.test.ts`, `proof.test.ts` — including child `process.exit` isolation, AES encryption, TTL/dedupe, failing→passing exported Vitest & pytest, and Proof Gate block/override), and `pytest` (`8/8`) all passed.
  - Live Docker Compose demo (`checkout_proof` wrong-price + `fresh_zero_traffic` 0-traffic synth catch): `2/2` real (`135 ms`) · `500` synthetic · `0` mismatches (`465 ms`), fresh flag caught `168` mismatches in `491 ms`, live PR comment (`Massvippin01/Test#110` `#issuecomment-7244419250`), screenshots saved in [docs/pr-proof-comment.png](docs/pr-proof-comment.png) and [docs/proof-dashboard.png](docs/proof-dashboard.png).

**PHASE W1 PROOF: PASSED**

---

## Phase W2 Release (Who-Moves, Signed Autonomy Budget G7, Hosting Security & Code References)
- **Who-Moves Simulator ([who_moves.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/who_moves.ts))**:
  - Samples up to `5,000` recent non-synthetic real identities from Postgres `experimentation_sdkexperimentationevent` + Core telemetry cache (`recordObservedRealIdentity`).
  - Evaluates EVERY sampled identity under **CURRENT** and **PROPOSED** configs via **Flagsmith's local-evaluation engine** (`@flagsmith/nodejs` `getEvaluationResult`), computing per-segment counts (`<= 5` sample identities per group), `movingToNextCount`, `stayingCount`, and post-apply exposure verification (`"expected N, moved M, matched|converging|mismatch"`).
- **SDK Exposure Targeting ([packages/sdk/src/release.ts](file:///c:/Users/massv/Desktop/NightWatch/packages/sdk/src/release.ts), [config.ts](file:///c:/Users/massv/Desktop/NightWatch/packages/sdk/src/config.ts), [sdk-python/parachute_sdk/release.py](file:///c:/Users/massv/Desktop/NightWatch/sdk-python/parachute_sdk/release.py))**:
  - Added deterministic FNV-1a `exposurePct` bucketing alongside `allowedSegments` and `excludedSegments` parity across TS & Python SDKs (`budget_exposure.test.ts`, `test_parachute.py`).
- **Signed Autonomy Budget G7 & Atomic Mutex ([budget.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/budget.ts), [webauthn.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/webauthn.ts), [routes.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/routes.ts), [agent/mcp.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/agent/mcp.ts), [cli.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/cli.ts))**:
  - Canonical SHA-256 `budgetHash` + `whoMovesPreviewHash` bound into WebAuthn passkey step-up (`sign_budget`).
  - Single server-side path `requestExposure()` with `withFlagExposureLock` per-flag atomic mutex enforced across HTTP routes, CLI, MCP, Jumpmaster, and Dashboard chat; blocks tampered budgets, replayed/wrong-budget assertions, viewer passkeys, expired budgets, `strictMode`, and concurrent overshoots; confirmed server regressions immediately revoke active budgets and lower exposure (immune to `500` forged `browser`-key events).
- **Hosting Security & SSE Stream Tokens ([webauthn.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/webauthn.ts), [routes.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/routes.ts), [api.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/api.ts), [ReleaseLiveTab.tsx](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/src/components/release-room/ReleaseLiveTab.tsx))**:
  - `resolveRpContext` derives `rpID` and `expectedOrigins` strictly from `PARACHUTE_PUBLIC_URL` when set (throwing `500` if unset in production).
  - `/stream` verifies HMAC-signed short-lived stream tokens (`POST /api/parachute/stream-token`), disables `withCredentials`, reconnects with exponential backoff, and locks `Access-Control-Allow-Origin` to the configured Dashboard origin.
- **Dashboard Budget UI & Media ([BudgetComposer.tsx](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/src/components/BudgetComposer.tsx), [ReleaseDetailView.tsx](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/src/components/ReleaseDetailView.tsx), [AgentInboxPanel.tsx](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/src/components/AgentInboxPanel.tsx), [ParachuteOverviewSection.tsx](file:///c:/Users/massv/Desktop/NightWatch/apps/dashboard/src/components/ParachuteOverviewSection.tsx))**:
  - Built Budget Bar, Budget Composer modal with live Who-Moves preview & passkey signing, `budget_request` inbox cards, and `inside budget (did it alone)` / `needs you 🔐` badges.
- **Flagsmith OSS Code References ([flagsmith.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/flagsmith.ts), [flagsmith_sync.ts](file:///c:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/flagsmith_sync.ts))**:
  - Verified OSS Flagsmith endpoint `POST /api/v1/projects/<id>/code-references/` in container source and wired `pushFlagsmithCodeReferences` via `flagsmithCliApi`.
- **Verification ([docs/release-budget.md](docs/release-budget.md))**:
  - `pnpm -r build`, `pnpm test` (`packages/stats` 2/2, `packages/sdk` 41/41, `packages/ai` 5/5, `apps/nightwatch-core` 117/117), `pytest sdk-python/tests/test_parachute.py` (9/9), and `pytest apps/dashboard/e2e/test_w2_release_budget.py` (1/1 in `14.33s` with Chromium CDP WebAuthn virtual authenticator) all passed; captured [docs/w2-budget-composer.png](docs/w2-budget-composer.png), [docs/w2-budget-revoked.png](docs/w2-budget-revoked.png), and [docs/w2-budget-signing.gif](docs/w2-budget-signing.gif).

**PHASE W2 RELEASE: PASSED**

---

## Phase S0 Snapshot & Toggle Wars Draft
- **Safe Submit Tag**: Created and pushed annotated tag `safe-submit-1` on pre-W2 `main` (`c34521e`).
- **Submission Draft ([docs/submission.md](docs/submission.md))**: Captured ready-to-paste Toggle Wars submission fields grounded strictly in implemented, verified functionality (`SNAPSHOT — will be updated in W7`), word-counted summary (`168` words `<= 250`), Flagsmith features, Track 2/3/4 answers, and real Flagsmith friction points (`eventsApiUrl`, unkeyed MV variant `key`, `use_identity_overrides_in_local_eval`, CLI master-key bootstrap).

**PHASE S0 SNAPSHOT: PASSED**

---

## Phase W3 Jumpmaster (Unified Policy, Plan-Before-Act Runs, SPRT, Investigation Board, PR Review & Explain User)
- **Single Exposure Policy Module ([exposure_policy.ts](apps/nightwatch-core/src/parachute/exposure_policy.ts))**:
  - Used consistently across Dashboard HTTP (`routes.ts`), CLI (`cli.ts`), MCP (`agent/mcp.ts`), Chat (`agent/core.ts`), and GitHub Action. Lowering risk is always permitted autonomously; raising exposure is allowed only within a passkey-signed autonomy budget or with a fresh bound passkey.
- **Plan-Before-Act, Recorded Runs, AI Usage & 👍/👎 Repo Learnings ([agent/core.ts](apps/nightwatch-core/src/parachute/agent/core.ts), [agent/types.ts](apps/nightwatch-core/src/parachute/agent/types.ts), [runs/page.tsx](apps/dashboard/src/app/runs/page.tsx), [AgentInboxPanel.tsx](apps/dashboard/src/components/AgentInboxPanel.tsx), [settings/page.tsx](apps/dashboard/src/app/settings/page.tsx))**:
  - Every Jumpmaster intake/watch/cleanup run creates an inspectable plan (steps, budget needed, exact Flagsmith CLI commands), records execution steps/decisions/durations and `$0` free-tier token counts, attaches explicit confidence (`certain` | `statistical` | `abstain` `"Not enough evidence yet — watching"` below sample thresholds), and persists 👍/👎 feedback into editable repo learnings.
- **5-Hypothesis Investigation Board ([investigation.ts](apps/nightwatch-core/src/parachute/investigation.ts), [ReleaseShadowFailuresUsersTabs.tsx](apps/dashboard/src/components/release-room/ReleaseShadowFailuresUsersTabs.tsx))**:
  - Evaluates `new_code_regression`, `upstream_or_db_outage` (`bothFailedCount`), `traffic_or_load_spike`, `segment_specific_scope`, and `other_flag_or_config_change` deterministically on cause cards & Failures tab.
- **Always-Valid Sequential Rate Statistics ([packages/stats/src/index.ts](packages/stats/src/index.ts), [brain.ts](apps/nightwatch-core/src/parachute/brain.ts), [docs/statistics.md](docs/statistics.md))**:
  - Replaced fixed percentage rate checks in `brain.ts` with Mixture SPRT (`alwaysValidRateTest` + time-uniform confidence sequences).
  - 1,000 continuously peeked healthy runs ($n=1\dots 500$, null $5\%$): `9/1000` (`0.90%` <= `1.0%` at $\alpha=0.01$ vs naive `14.10%`), `27/1000` (`2.70%` <= `5.0%` at $\alpha=0.05$ vs naive `30.50%`), `200/200` (`100%`) true `20%` regressions detected in `42.7` events mean.
- **PR Review, Suggestion Blocks & Stale-Flag Cleanup ([agent/pr_review.ts](apps/nightwatch-core/src/parachute/agent/pr_review.ts), [cleanup.ts](apps/nightwatch-core/src/cleanup.ts))**:
  - Emits Walkthrough Table, syntax-verified TS/Python `release()` GitHub suggestion blocks (`ctx.commit` on side effects), updated `parachute.functions.json`, respects dismissed repo learnings, and archives stale `pc_` flags cleanly via Flagsmith CLI after merge.
  - Read-only 20-PR OSS Field Test ([scripts/field_test_prs.mjs](scripts/field_test_prs.mjs), [docs/field-test.md](docs/field-test.md)) in `44.6s`: `94` changed functions -> `94/94` (`100.0%`) syntax-valid suggestions, `83/94` (`88.3%`) clean span splices & standalone TS transpile / Python AST passes.
- **Explain User, MCP Tools & Judge Mode Backend ([explain_user.ts](apps/nightwatch-core/src/parachute/explain_user.ts), [explain-user/page.tsx](apps/dashboard/src/app/explain-user/page.tsx), [agent/mcp.ts](apps/nightwatch-core/src/parachute/agent/mcp.ts), [judge_pr.ts](apps/nightwatch-core/src/parachute/judge_pr.ts))**:
  - Added CLI `parachute explain-user`, Dashboard `/explain-user`, MCP toolset `[plan_release, request_budget, release_status, explain, explain_user, lower_exposure]` (zero exposure-raising tools), and read-only cached/rate-limited `POST /api/parachute/judge/review-pr`.
- **Verification**: `pnpm -r build`, `pnpm test` (`packages/stats` 3/3, `packages/sdk` 41/41, `packages/ai` 5/5, `apps/nightwatch-core` 121/121 across 26 files including `w3_jumpmaster.test.ts` 4/4), `pytest sdk-python/tests/test_parachute.py` (9/9), and `pnpm nightwatch verify-safety --json` (`ok: true`) all passed.

**PHASE W3 JUMPMASTER: PASSED**

---

- **Phase 1 — Foundations**: PASSED. Monorepo scaffolded; shared, stats, and flagsmith-client packages built and tested; demo-shop running on port 3000 with cookie identity and server-side flag evaluation; simulator ran 200 users leaving exactly 5.5% (~5%) on treatment; Postgres read-only user query verified `$flag_exposure`, `checkout_view`, `checkout`, and `error` events.
- **Phase 2 — The Guard**: Watch loop, SQL brake, stats port + tests, rules + tests, kill, ramp, ship, pause, abandon, GitHub commands/reactions with permission check, status comment with sparklines, not-your-fault, SRM alarm, state file + resume.
- **Phase 3 — Wow**: Dashboard (2 pages), CLI polish (`init`, `status --json`), agent skill, impact numbers, time-to-decision estimate, AI explanation with redaction & provider chain.
- **Phase 4 — Polish & Submission**: AI draft fix PR (optional), README with GIF, docs, measured numbers, `.env.example`, fresh-clone verification.

---

*(Archived historical v1/v2 enhancement notes live in [docs/archive/PLAN-v1-v2.md](docs/archive/PLAN-v1-v2.md).)*

---

## DECISION LOG

| ID | Date | Area | Decision / Observation | Rationale / Evidence |
|---|---|---|---|---|
| D-001 | 2026-11-23 | Environment | Node v24.13.0, pnpm 9.15.9 via script wrapper | Windows Device Guard blocked pnpm native binary in AppData; pnpm@9 pure-JS runner works reliably. |
| D-002 | 2026-11-24 | Statistics | TypeScript port of `stats.py` validated | Generated 13 test fixtures across `compare_to_control` and `srm_p_value` directly from Flagsmith's Python source. All 13 test cases pass in TypeScript with diffs <= 1e-8. |
| D-003 | 2026-11-24 | Database Schema | Confirmed events table and columns from Flagsmith source | Table is `experimentation_sdkexperimentationevent`. Columns match: `id, environment_key, event, feature_name, timestamp, collected_at, identifier, value, traits, metadata, sdk_language, sdk_version`. Dialect sets table name directly from model. |
| D-004 | 2026-11-24 | Warehouse | Self-hosted postgres connection config | Config for Flagsmith's own DB is `{"source": "flagsmith_database"}`. |
| D-005 | 2026-11-24 | Environment / Host | Docker Desktop operational with WSL 3.0.5.0 | Installed WSL update MSI (`wsl.3.0.5.0.x64.msi`); Docker Desktop 4.100.1 engine started successfully. Flagsmith compose stack running healthy (postgres:5432, flagsmith:8000, task-processor:8001). |
| D-006 | 2026-11-24 | SDK / Events | Self-hosted `eventsApiUrl` required in Node SDK | Node SDK defaults `eventProcessorConfig.eventsApiUrl` to Flagsmith Cloud (`https://events.api.flagsmith.com/`). For self-hosted setups, `eventProcessorConfig: { eventsApiUrl: "<FLAGSMITH_API_URL_ROOT>/api" }` must be configured so events target local `/api/v1/events`. |
| D-007 | 2026-11-24 | Experiments / SDK | Multivariate Option `key` field required | `MultivariateFeatureOption` requires `key="treatment"` (not just `string_value`). Without `key`, the variant is unkeyed, resulting in `flag.variant = undefined` and dropped exposure events. |
| D-008 | 2026-11-24 | Experiments / Rollout | Measured Rollout PATCH propagation latency | Measured live: 10% -> 50% propagated in 1.65s; 50% -> 100% propagated in 1.97s (both <= 2s polling interval). Confirmed user traffic split matches specification. |
| D-009 | 2026-11-24 | Statistics / Results | Verified Results API against TypeScript stats port | Called `results/refresh/` and `compute_experiment_results`. Live Flagsmith API output saved to `docs/spike/results.json`. TS stats output matches live Flagsmith API (`lift: 0.7729729729729731`, `ci_low: 0.1342255590710656`, `ci_high: 1.4117203868748804`, `chance_to_win: 0.9911498428232954`). |
| D-010 | 2026-11-24 | Experiments Lifecycle | End-to-end API lifecycle verified | Verified `start/` (sets `started_at`), `rollout/` PATCH, `results/` GET, and `complete/` POST (`{"rollout_decision": "control"}`). Real response JSON contracts captured in `docs/spike/`. |
| D-011 | 2026-11-24 | Next.js App Router | Middleware-based Cookie Identity Generation | Next.js App Router Server Components cannot modify cookies (`cookies().set()` throws). Implemented `middleware.ts` to attach `nightwatch_user_id` on request/response cleanly. |
| D-012 | 2026-11-24 | Postgres Security | Read-Only User for Brake Queries | Created `nightwatch_readonly` role with `SELECT` grant exclusively on `experimentation_sdkexperimentationevent` table. Verified query execution via read-only credentials. |
| D-013 | 2026-11-24 | Flagsmith CLI | Master API Key and Host Scoping | Official Go-based Flagsmith CLI 2.0.0 requires an Organisation Master API key (`POST /api/v1/organisations/{id}/master-api-keys/`) for headless machine use, and scopes environment variables by host (`FLAGSMITH_API_KEY_localhost_8000`). All rollout write operations are routed through `flagsmith.exe api <path>`. |
| D-014 | 2026-11-24 | Decision Rules | Priority of Kill vs Checkout Drop | When treatment throws errors, checkout conversions also drop. Evaluated the error kill rule before the checkout drop check so that severe bugs trigger "KILL PROPOSED" rather than pausing silently on checkout drop. |
| D-015 | 2026-11-24 | Decision Rules | Recent 30s Time Windows for Platform Checks | "Not your fault" evaluation bounds window selection to the most recent 2 discrete windows within the active time horizon (last 90s) to accurately catch live platform error surges without dilution from dormant periods. |
| D-016 | 2026-11-24 | Monorepo Structure | Authoritative Layout Clarification | Authoritative layout confirmed: core daemon & CLI reside in `apps/nightwatch-core`, domain logic in `packages/shared`, `packages/stats`, and `packages/flagsmith-client`. Removed duplicate stats port to maintain a single source of truth in `@nightwatch/stats`. |
| D-017 | 2026-11-25 | Security / Flagsmith CLI | Bootstrap HTTP Exception | `bootstrapMasterApiKey` in `apps/nightwatch-core/src/flagsmith.ts` is the sole direct HTTP `POST` path for Flagsmith writes, invoked only during one-time initial setup when `FLAGSMITH_MASTER_API_KEY` is absent/invalid (`auth/users/`, `auth/login/`, `organisations/`, `master-api-keys/`). Official `flagsmith` CLI v2 cannot log in headlessly via email/password or mint the initial Org Master API Key. All post-bootstrap setup and runtime writes route strictly through `flagsmith.exe`. Must be documented in `docs/security.md` in Phase 4. |


**PHASE W4 UI: PARTIAL - shell, Sky design system + /design, Inbox hero + decision cards, flight deck (stage bar, user river, health line, segment heat, Proof tab), 3-step connect wizard, tour, palette and chat drawer are done; evidence: pnpm build OK, pnpm test 170 passed (sdk 41, stats 3, ai 5, core 121), Playwright 3 passed incl. new test_w4_ui.py (axe WCAG A/AA clean in light and dark on all pages, 0 console errors, no 390px overflow, passkey sign flow), 62 screenshots in docs/ui/. Not done: runs, settings, audit, explain-user and legacy tabs were only re-themed, not redesigned; a legacy seeded release (live mode with no signed budget) still shows "100% / 0% cap" in the budget bar; no "Download test" file route exists in core (UI downloads captured cases JSON plus a copyable CLI command).**

**PHASE W5 VALUE: PARTIAL - `pnpm prove` 7/7 PASS (G1-G7, 30s, live Flagsmith container + real passkey ceremonies; core/dashboard for G5/G7 run as local processes, not compose services) and benchmark done (docs/benchmark-parachute.md; simulated clock, real SDK + core brain). Users harmed over 7 bug scenarios x 5 runs: plain 6146, breaker 12174, Parachute 1150. Honest misses: Parachute does not catch a wrong-price logic bug without a rehearsal (1124 harmed, 0/5 detected; rehearsal variant 5/5, 0 harmed) and cannot save users on post-commit failures (26 harmed, no replay test). Evidence: pnpm build OK, pnpm test 172 passed (sdk 41, stats 3, ai 5, core 123), pytest e2e 3 passed. Partial because the benchmark is simulated traffic with compressed holds, not production telemetry.**

**PHASE W6 HOSTING: PARTIAL - nothing is deployed, so nothing was checked on Render, Vercel, Neon, Flagsmith Cloud or Oracle. Done and verified locally: Postgres adapter (DATABASE_URL, migrations for all core state, JSON-vs-Postgres parity tests against a local container), Judge Mode (scripted story on the real brain with a passkey-signed budget, sandbox accounts confined to judge_* flags, rate limits, hourly reset, PR box, wake screen), hosted-mode e2e on different origins (production builds, virtual passkey, same-origin proxy, signed stream token + CORS, SSE reconnect), recorded replay page with no backend, render.yaml, vercel.json, Pages workflow, keep-warm workflow (off by default), devcontainer, Oracle cloud-init, docs/deploy.md and docs/MORNING.md. Evidence: pnpm build OK, pnpm test 177 passed (sdk 41, stats 3, ai 5, core 128), pnpm prove 7/7 PASS, pytest e2e 5 passed. Not done: Flagsmith Cloud spike (no FLAGSMITH_CLOUD_* credentials; checklist in docs/MORNING.md), Docker image builds for render.yaml were not run, the doctor API usage line is a projection not a measured count, Judge Mode story traffic is scripted and the story is one shared sandbox.**

**PHASE W7 LAUNCH: PARTIAL - launch pack written and verified locally; remains for the human: record the video with a real passkey (`pnpm video-demo`, docs/video-script.md), deploy (nothing is deployed), upload video, fill live-demo/video placeholders, make repo public, submit. Done: README for judges, Sky landing page, Docker builds (core, demo shop, dashboard) with a `.dockerignore` fix (local .env/state files were being copied into images; core now answers health 200 on $PORT), OAuth placeholder removed from docs (no such route exists), Track 1 real experiment (not significant: chance to win 93.5%, interval includes 0; no Flagsmith UI screenshots), Track 4 skill run (7 CLI calls, ~4,900 tokens estimated; fixed `agent lower-risk` auth bug), video demo script run end to end with a scratch stand-in for the passkey (identical results twice), submission.md, OVERNIGHT-REPORT.md. Evidence: pnpm build OK, pnpm test 177 passed (sdk 41, stats 3, ai 5, core 128 incl. 2 Postgres parity), pnpm prove 7/7 PASS, pytest e2e 5 passed. Secrets scan: spike Flagsmith keys found in history (removed from HEAD, history not rewritten).**
