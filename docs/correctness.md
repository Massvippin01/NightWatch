# Parachute Correctness Matrix (`docs/correctness.md`)

> Verified against [docs/SPEC.md](./SPEC.md) · **149/149** automated tests green (`@parachute-dev/sdk`: `37/37`, `sdk-python`: `6/6`, `@parachute-dev/core`: `99/99`, `@parachute-dev/ai`: `5/5`, `@parachute-dev/stats`: `2/2`).

---

## 1. SPEC Honest Bug Table Coverage (`12 / 12` Rows)

| # | Bug Type (`SPEC.md` §1) | Expected Outcome | Test Case | Result |
|---:|---|---|---|---|
| 1 | Crash (`next` throws) | Falls back to `current()` in same request | `correctness.test.ts` Row 1 (`regression_recovered`) + `demo_bugs.test.ts` #1 | ✅ Pass |
| 2 | Async error inside call | Rejected promise triggers `current()` fallback | `correctness.test.ts` Row 2 (`regression_recovered`) | ✅ Pass |
| 3 | Too slow (`timeoutMs`) | `AbortSignal` aborts `next(ctx)` and falls back to `current()` | `correctness.test.ts` Row 3 + `demo_bugs.test.ts` #3 + Python `test_async_timeout_and_chaos_unreachable` | ✅ Pass |
| 4 | Invalid result | `validate()`, declarative `validators`, or `learnedContract` triggers `current()` fallback | `correctness.test.ts` Row 4 (`nonNegativeFields`, `SchemaContractLearner`) | ✅ Pass |
| 5 | Wrong result in a refactor | Shadow mode returns `current()` (`0` exposed) and logs `shadow_mismatch` | `correctness.test.ts` Row 5 + `demo_bugs.test.ts` #2 (`LOYALTY10` + guest `$999.99`) | ✅ Pass |
| 6 | UI crash (React) | `<Release>` ErrorBoundary catches render throw and renders `<Current />` | `correctness.test.ts` Row 6 + `demo_bugs.test.ts` #5 (`ReleaseErrorBoundary`) | ✅ Pass |
| 7 | Error after call returns | `AsyncLocalStorage` (`captureAsyncError`) attributes background failure to flag & identity | `correctness.test.ts` Row 7 (`async_post_return_error`) | ✅ Pass |
| 8 | Gradual problems | Execution telemetry streamed for statistical brake/drop-off detectors | `correctness.test.ts` Row 8 (`execution`) | ✅ Pass |
| 9 | Plausible wrong result in new feature | Passes `behaviour_change` without invariant; caught when `validate` invariant defined | `correctness.test.ts` Row 9 (pass w/o rule vs caught with `total <= sumItems`) | ✅ Pass |
| 10 | Data already written wrongly (post-commit) | Not undone / not double-run after `ctx.commit()`; rethrows & logs `post_commit_failure` | `correctness.test.ts` Row 10 + `demo_bugs.test.ts` #4 + Python `test_commit_point` | ✅ Pass |
| 11 | Process freeze / sync hang | Bounded synchronously only in aggregate; unknown flags safely run `current()` | `correctness.test.ts` Row 11 | ✅ Pass |
| 12 | Code not wrapped in `release()` | Invisible to Parachute (`0` events emitted) | `correctness.test.ts` Row 12 | ✅ Pass |

---

## 2. Guarantees G1–G6 Verification

| Guarantee | Statement (`SPEC.md` §3) | Test Verification | Result |
|---|---|---|---|
| **G1** | User is never shown an error caused by `next` when `current` works (except post-commit) | `correctness.test.ts` G1 (`sync/async/timeout/validator` → `current()` returned) | ✅ Pass |
| **G2** | `release()` never throws its own error and never alters return value in shadow mode | `correctness.test.ts` G2 (bad JSON config, throwing `onEvent`, shadow with `sideEffects="yes"` refused via `ParachuteConfigError` / runtime safe fallback) | ✅ Pass |
| **G3** | Code marked with side effects (`ctx.commit`) never runs twice | `correctness.test.ts` G3 & Row 10 + `demo_bugs.test.ts` #4 + Python `test_commit_point_never_runs_twice_and_blocks_fallback` | ✅ Pass |
| **G4** | Unknown or unreachable configuration always yields `current()` (or cached last-known) | `correctness.test.ts` G4 (Flagsmith throws → warm cache used / cold flag returns `current`) + Python G4 check | ✅ Pass |
| **G5** | Client SDK cannot raise risk (only humans promote; automatic actions lower risk / revert) | `correctness.test.ts` G5 (`ParachuteClient` exposes no promote/ship/raiseRisk API; core server enforces read-only HTTP & human GitHub auth) | ✅ Pass |
| **G6** | Regression counted ONLY when `current()` succeeds on the same request (`both_failed` counts 0) | `correctness.test.ts` G6 + Python `test_differential_failure_and_both_failed` | ✅ Pass |

---

## 3. Property, Chaos & Cross-Language Suites

- **Property-Based Randomized Suite (`correctness.test.ts`, 120 trials)**: Seeded PRNG varying modes (`off`, `shadow`, `live`, `released`), `sideEffects` (`none`/`yes`), random throws, slow delays (`> timeoutMs`), and both-failing inputs verified across all 120 runs that return values ALWAYS come from `current()` or `next()`, `shadow`/`off` NEVER return `next()`, and `ctx.commit()` NEVER executes more than once.
- **Chaos Suite (`correctness.test.ts` + Python)**:
  - Parachute ingest returning HTTP `500` with tight `50ms` timeout → `0` unhandled errors, users protected.
  - Parachute ingest connection refused (`ECONNREFUSED`) → queue drains safely without throwing.
  - Flagsmith SDK failing (`getEnvironmentFlags` rejects, `trackEvent` rejects) → falls back cleanly to cache / `current()`.
- **Noise-Cancelled Shadow & PII Redaction**: Verified `current`-vs-`current` auto-calibration discovering nondeterministic timestamps, `ignorePaths`, `numericTolerance`, `unorderedArrays`, learned schema contract inference (`SchemaContractLearner`), and automatic scrubbing of emails, Bearer tokens, JWTs, card numbers, and `apiKey`/`password` fields.
- **Python SDK (`sdk-python/`)**: `5/5` `pytest` tests passing covering differential failure, `both_failed`, commit-point guard, shadow `side_effects="yes"`/`"maybe"` refusal + noise-cancelled diff, required keyword `side_effects` (no default), async `asyncio` timeout + late-commit/late-rejection guards, fast config-timeout fallback, `verify_learned_contract` thresholds, and dead-ingest chaos.
- **Demo Shop Wrappers (`apps/demo-shop`)**: `5/5` tests in `packages/sdk/src/demo_bugs.test.ts` + Next.js production build verifying wrapped pricing (`guest-crash`, `LOYALTY10` + `guest` `wrong-price`, `slow` `AbortSignal` timeout), commit-point checkout (`post-commit`), and `<ExpressBanner />` React `<Release>` ErrorBoundary (`ui_crash_recovered`).

---

## 4. P1.1 Hardening Holes & Warm-Path Latency (`packages/sdk/src/hardening.test.ts` + `sdk-python`)

| # | Hardening Hole | Guarantee / Behavior Verified | Test Case | Result |
|---:|---|---|---|---|
| H1 | Commit after timeout (`late_commit_refused`) | Once timeout fires or fallback starts, `ctx.commit(fn)` throws `"commit refused: fallback already chosen"` without running `fn` and emits `late_commit_refused` | `hardening.test.ts` Hole 1 (`chargeCount === 0`, `current` ran once) + Python `_async_late_holes` | ✅ Pass |
| H2 | Unhandled late rejection (`late_failure_after_timeout`) | Rejected `next()` promise settling after timeout is caught by early rejection handler (`0` `unhandledRejection` events) and recorded as `late_failure_after_timeout` | `hardening.test.ts` Hole 2 (`unhandled === []`) + Python `_async_late_holes` | ✅ Pass |
| H3 | Unsafe `sideEffects` default | Shadow mode runs `next()` ONLY when `sideEffects === "none"` explicitly; missing/`undefined`/`"yes"`/typo refuses shadow, returns `current()`, logs `config_refused`; Python `side_effects` is required keyword arg with no default | `hardening.test.ts` Hole 3 + Python `inspect.signature` & `sh_typo` | ✅ Pass |
| H4 | Bounded config fetch latency & local-eval stale-while-revalidate | Never blocks request path: prefers `getEnvironmentFlags`, refreshes stale cache in background, enforces hard `configTimeoutMs` (`50ms` default) returning `"off"` immediately on hanging Flagsmith | `hardening.test.ts` Hole 4 (`< 180ms` vs `5000ms` hang) + Python `config_timeout_ms=30` | ✅ Pass |
| H5 | Learned contract false-positive guards | Enforced only after `>= 200` samples (configurable), only for `100%`-present single-type fields, never checks missing/`nullRate` below `1000` samples, and disabled by default when `shadowKind === "behaviour_change"` | `hardening.test.ts` Hole 5 + Python `verify_learned_contract` checks | ✅ Pass |
| H6 | Internal error isolation (`parachute_internal_error`) | Validator, learned-contract, and shadow comparer exceptions fall back to `current()` and emit `parachute_internal_error` WITHOUT recording a regression or Flagsmith tracking event | `hardening.test.ts` Hole 6 (live validator + shadow comparer) + Python `_broken_validator` | ✅ Pass |

- **Measured warm `release()` success-path overhead** (`packages/sdk/src/hardening.test.ts`, `N = 2,000` iterations, `getEnvironmentFlags` cached): **`p50 = 3.1µs` (`0.0031ms`)**, **`p99 = 14.7µs` (`0.0147ms`)**.

---

## 5. Scale Fixes, Local-Eval Quarantine Propagation & Phase P2 Brain (`scale.test.ts` + `brain.test.ts` + Live Flagsmith)

- **Bounded Memory & Local-Eval Identity Config (`scale.test.ts` + Python)**:
  - Removed the unbounded `identityKnown` per-user map; `FlagConfigStore` resolves per-identity overrides & segment stops in-memory from Flagsmith's local-eval environment document (`use_identity_overrides_in_local_eval = true`, `enableLocalEvaluation: true`) without per-identity HTTP requests (`0` remote calls when disabled).
  - Verified **`100,000` distinct identities** in `scale.test.ts` (`493ms`): cache size stays `<= 1` (`O(flags)`), heap delta stays bounded (`< 64 MB`), and quarantined/segment-stopped users hit `current()` cleanly.
- **Quarantine Expiry & Per-Flag Cap (`store.ts` + `brain.ts` + `doctor.ts`)**:
  - Default `24h` TTL (`86400s`) cleaned automatically by expiry sweep or on transition to `"released"`; per-flag override cap defaults to `1,000` (beyond cap, Brain escalates to segment/global action instead of adding more per-user overrides).
  - `parachute doctor` verifies `use_identity_overrides_in_local_eval=true` (`local_eval_identity_overrides`) and warns when overrides approach the cap (`quarantine_override_cap` at `>= 80%`).
- **Queue Dropped Counter (`transport.ts` + `release.py` + Dashboard)**:
  - Both TS (`ParachuteClient.getDroppedCount()`) and Python (`get_dropped_count()`) count queue-overflow drops, report delta once per flush batch, surface `droppedEvents` via `/api/rollouts`, and display an amber alert banner in the Dashboard when `> 0`.
- **Live End-to-End Quarantine Propagation (Self-Hosted Flagsmith Docker + `@flagsmith/nodejs` `environmentRefreshIntervalSeconds: 2`)**:
  - Flagsmith CLI provisioned `use_identity_overrides_in_local_eval: true` and pushed remote-config JSON to `feature_state_value`.
  - Pod A regression in-request protection latency: **`1.9 ms`** (`0` harmed); Brain CLI override write: **`1,057.9 ms`**; independent Pod B local-eval detection latency: **`1,803 ms`** (protecting `12` retries in-request during propagation with `0` harmed).
- **Phase P2 Scoped Auth (`G5`), Escalation & Planted-Bug E2E (`apps/nightwatch-core/src/parachute/brain.test.ts`)**:
  - Per-project keys (`ingest`, `agent`, `admin`): `agent` keys strictly enforced server-side to risk-lowering actions only (`403 G5 violation` on promote/raise/unquarantine/loosen); `both_failed` counts `0` (**G6**).
  - `guest-crash`: **`0` harmed**, `guest-1` quarantined & 3rd distinct guest isolated `user_type=guest` only (`30.1 ms`); `wrong-price`: **`0` harmed** in shadow with `5` redacted diffs & trait groups (`40.0 ms`); `slow`: **`0` harmed** (`54.0 ms`); `post-commit`: `0` double-charges, mode lowered `live -> shadow`, **`2` harmed** (`12.3 ms`); `react-crash`: **`0` harmed** (`18.3 ms`); `both-failed`: **`0` harmed** (`48.9 ms`).

---

## 6. P2.1 Trust Boundaries, Human Confirmation Flow & Live Docker Compose E2E

- **Ingest Trust Boundary (`browser` scope, rate limiting, project ownership)**:
  - `browser` keys can only quarantine that single identity (`0` segment/global escalation across **500 forged fake browser identities** in [brain.test.ts](file:///C:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/brain.test.ts)), unless corroborated by a server-side failure on the same flag within `10 minutes`.
  - Per-identity (`30 events/min/identity` → `429`) and per-key (`2,000 events/min/key`) rate limiting plus `projectId` / `allowedFlags` flag-ownership checks (`403`) enforced on `/api/parachute/ingest`.
- **Human Confirmation Boundary (`admin` key alone → `403`)**:
  - Raising risk (setting/promoting mode, loosening safety thresholds, unquarantine, or risk-raising undo) is rejected `403` for **any** API key alone — including `admin`. Requires the two-step Dashboard `Approve` flow (`/confirmations` previewing "what changes, for whom" + one-time `confirmationToken`, tested both in `brain.test.ts` and against live Docker containers).

### Live Docker Compose Results Table (Flagsmith + Postgres + Demo Shop + Dashboard + Core)

| Scenario | Unit / In-Memory Outcome | Live Docker HTTP E2E Outcome | Users Harmed (Live) | Live Time |
|---|---|---|---:|---:|
| **`guest crash`** (`pricing_v2`) | Guest #1 quarantined, #3 → stopped `user_type=guest` only | `live-auth-1` → `next`; `guest-1..3` → `current` (`200`), 3 identity overrides + `parachute_stop_pricing_v2_user_type_guest` segment stop + Feature Health `unhealthy` visible in Flagsmith UI; unseen `guest-4` → `current` | **0** | **3,031 ms** |
| **`wrong price`** (`pricing_v2` shadow) | Shadow `current()` (`$116.99`), `5` diffs captured | `POST /api/checkout` returned `116.99` (`current`, `200`), `1` mismatch group captured (`mismatchRate: 1`) | **0** | **182 ms** |
| **`slow`** (`slow_live_flag`) | `AbortSignal` triggers `current()` fallback | `POST /api/checkout` aborted `next` at `250ms` timeout, returned `current` (`200`) | **0** | **938 ms** |
| **`post-commit`** (`checkout_commit`) | `commit()` ran once; rethrew; quarantined | `POST /api/checkout` returned `500` with **`chargesCount: 1`** (single charge), quarantined `live-pc-1` | **1** | **1,430 ms** |
| **`React crash`** (`checkout_ui_banner`) | `<ReleaseErrorBoundary>` rendered `<Current />` | `GET /checkout` returned `200` rendering `<OldExpressBanner />`; `/api/client-error` (`browser` key) quarantined `live-rc-user-1` with **`0`** segment/global escalations | **0** | **1,383 ms** |
| **`both failed`** (**G6**, `both_fail_flag`) | Rethrew caller error; `0` regressions counted | `POST /api/checkout` returned `500`, `bothFailedCount: 1`, `usersSaved: 0`, `quarantined: 0` | **0** | **23 ms** |

- **Captured Live UI Screenshots**:
  - [flagsmith-health-ui.png](./flagsmith-health-ui.png) — Flagsmith `pricing_v2` Health tab showing `Unhealthy Events` (`Parachute Escalation`: `"Only guest users affected: 100% vs 0% (User_type=guest)"`)
  - [flagsmith-quarantine-ui.png](./flagsmith-quarantine-ui.png) — Flagsmith `Segment Overrides` (`parachute_stop_pricing_v2_user_type_guest`)
  - [flagsmith-identity-overrides.png](./flagsmith-identity-overrides.png) — Flagsmith `Identity Overrides` (`live-guest-1`, `live-guest-2`, `live-guest-3` quarantined)
  - [parachute-dashboard-approve.png](./parachute-dashboard-approve.png) — Parachute Dashboard Overview showing the `Parachute Release Protection & Human Approve Flow` card
