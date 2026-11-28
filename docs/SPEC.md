# Parachute — Specification (source of truth)

Every Flagsmith flag gets a parachute. Developers wrap risky code once:
`release(flag, { current, next, validate?, compare?, sideEffects }, { identity, traits })`
Parachute decides what happens when the new code fails, using Flagsmith for control.

## 1. What Parachute catches (honest bug table)

| Bug type | Example | Response | Protected? |
|---|---|---|---|
| Crash (`next` throws) | `discount_code` undefined | Run `current()` in the same request | Yes, that user is protected |
| Async error inside the call | rejected promise | Same as crash | Yes |
| Too slow | `next` takes 4 s | Timeout (`AbortSignal`) → `current()` | Yes, if the code is async |
| Invalid result | negative or missing total | `validate()` or learned contract fails → `current()` | Yes |
| Wrong result in a refactor | ₹999 instead of ₹99 | Shadow mode compares with `current` before anyone is exposed | Yes, caught before release |
| UI crash (React) | new checkout component throws | Error boundary renders the old component | Yes |
| Error after the call returns | background job fails later | Attributed to the flag (`AsyncLocalStorage`), counted, risk lowered automatically | Detected, that request not saved |
| Gradual problems | memory leak, conversion drop, hidden button | Statistical detectors → risk lowered automatically | Detected, not prevented |
| Plausible wrong result in a NEW feature | subtly wrong new pricing rule | Only caught if an invariant is defined (e.g. `total ≤ sum of items`) | Not caught without rules |
| Data already written wrongly | bad rows saved | A flag cannot undo data | Not undone |
| Process freeze (sync infinite loop, OOM) | server hangs | Only visible in aggregate | Not that request |
| Code not wrapped in `release()` | — | Invisible to Parachute | No |

Claim: Parachute protects every user from crashes, timeouts and invalid results on the first occurrence, catches wrong results before release with shadow mode, and detects the rest statistically. It states exactly what it cannot do.

## 2. Core mechanisms

1. Differential failure: if `next()` fails, run `current()`. If `current` succeeds → CONFIRMED regression (one occurrence is proof). If `current` also fails → not the new code's fault (bad input, outage): rethrow `current`'s error, count nothing against the release.
2. Commit points: side effects go through `ctx.commit(fn)`. Failure before commit → fallback allowed. Failure after commit → no fallback (would double the side effect): rethrow, quarantine the user, lower risk. Shadow is refused for `sideEffects "yes"`.
3. Noise-cancelled shadow diff: run `current`-vs-`current` on a sample to learn naturally noisy fields (timestamps, ids, ordering) and ignore them automatically; plus configurable ignore paths, numeric tolerance, unordered arrays.
4. Two shadow kinds: `"refactor"` (should behave identically: any mismatch is a bug) and `"behaviour change"` (differences expected: judge only failures, invariants and latency).
5. Learned contract: in shadow, learn field names, types and null rates of `current()`'s results; in live, a `next()` result that breaks the contract counts as a failure and falls back.
6. Fail-safe: protection runs inside the request with no network needed; if Parachute's server is down the parachute still works; if Flagsmith is down the SDK uses the last known config; unknown always means `current`; the SDK never throws its own errors. Until a quarantine or segment override propagates through Flagsmith local evaluation, the in-request parachute still protects every individual request by falling back to `current()` on failure.
7. Asymmetric control: lowering risk (`live` → `shadow` → `off`, quarantine a user, stop a segment) is automatic; raising risk (`shadow` → `live` → `released`, unquarantining, loosening thresholds/timeouts/samples) always requires a logged-in human (`owner` or `approver`) verified with a fresh, single-use WebAuthn passkey assertion (`userVerification: "required"`, TTL ≤ 2 min) cryptographically bound via SHA-256 to the exact change (`flag`, `from → to`, settings diff). `localhost` origin, API keys (`admin`/`agent`), and unverified `approver` names grant zero risk-raising privilege. Every automatic action is logged, reversible and time-limited.

## 3. Guarantees (each backed by a test in `docs/correctness.md`)

- **G1**: a user is never shown an error caused by `next` when `current` would have worked (except failures after a commit point).
- **G2**: `release()` never throws an error of its own and never changes the returned value in shadow mode.
- **G3**: code marked with side effects never runs twice.
- **G4**: if anything is unknown or unreachable, users get `current`.
- **G5**: only passkey-verified humans (`owner`/`approver` accounts via WebAuthn step-up bound to the exact diff) raise risk — never `localhost`, API keys, or `viewer` accounts; every automatic action can be undone.
- **G6**: a regression is only counted when `current` succeeds on the same request.
- **G7**: agents can only increase exposure within a passkey-signed budget; anything beyond it requires a fresh passkey; any confirmed regression revokes the budget.

## 4. Modes

`off` (`current` only) · `shadow` (`current` returned, `next` run on a sample and compared) · `live` (`next` with parachute) · `released` (`next` with parachute armed until cleanup).
Mode and all release settings live in Parachute's companion flag `pc_<flag>` remote-config value in Flagsmith and are edited from the dashboard; Parachute never repurposes a flag the app already reads.

---

## 5. Existing capabilities kept

Parachute builds directly on the Flagsmith rollout engine and safety stack already verified in this repo (new Parachute work lives in small dedicated `sdk`, `ingest`, `brain`, and `agent` modules without growing `apps/nightwatch-core/src/loop.ts` further):

- **Statistical detectors & safety shields** (`detectors.ts`, `rules.ts`, `@parachute-dev/stats`): Flagsmith `compare_to_control` Bayesian/binomial confidence, Sample Ratio Mismatch (`SRM`), Not-Your-Fault platform outage shield, novel error stack fingerprinting, tail p95 latency regression, browser JS errors, conversion drop-off pause, and per-segment isolation.
- **Deterministic Evidence & targeting** (`evidence.ts`, `targeting.ts`, `health.ts`): Stack trace & trait forensics, pinned/excluded identities & segments, staged rollouts, per-segment partial rollback, and Flagsmith Feature Health Webhook updates (`healthy`/`unhealthy`) preserving flag descriptions.
- **Preflight, policies & memory** (`preflight.ts`, `policy.ts`, `cleanup.ts`, `memory.ts`): Pre-Step-1 synthetic cohort probes with automatic cleanup (`nightwatch_synthetic=true` excluded from SQL), release freeze windows, rule-based PR risk scoring, masked affected-users CSV export, post-ship cleanup draft PRs, persistent release memory, and optional budget-capped AI helpers (`@parachute-dev/ai`, `AI_ENABLED=false` safe fallback).
- **Flagsmith CLI enforcement & Setup Wizard** (`flagsmith.ts`, `wizard.ts`, `doctor.ts`): Runtime Flagsmith writes routed strictly through the `flagsmith` CLI; secret-safe onboarding wizard & `doctor` diagnostics.
- **Benchmark harness & npm naming**: Reproducible 70-trial Docker benchmark ([scripts/benchmark.ts](../scripts/benchmark.ts)); npm registry checked (`parachute` is already taken at `1.0.0-beta.2`, `@parachute-dev/sdk` is available and adopted as the scoped namespace `@parachute-dev/*`).

### Phase 12D Baseline Benchmark Summary (70 Live Clean Runs, `AI_ENABLED=false`)

Measured against self-hosted Flagsmith + Postgres (`HOLD_MINUTES=0.35`, `BRAKE_INTERVAL_SECONDS=5`, `ACCELERATOR_INTERVAL_SECONDS=12`; full ledger in [docs/benchmark.md](./benchmark.md) and [docs/benchmark-chart.png](./benchmark-chart.png)):

- **Guest crash (`PLANTED_BUG=true`)**: **0 users harmed** (`0` median / `0` max) with Preflight ON (`5/5` caught before Step 1, `17.8s` median) vs **`8` median / `12` max users harmed** without Preflight (`5/5` caught live, `78.8s` median).
- **Rare new error (`rare-new-error`)**: `0/5` caught by generic preflight smoke flows; live novel-error brake caught `5/5` (Preflight ON, `14.9s` median) and `5/5` (Preflight OFF, `16.3s` median) with **`4` median / `4` max users harmed** in both modes.
- **iOS-only bug (`ios-only`)**: `3/5` caught with Preflight ON (`1/5` partial rollback, `2` honest misses) and `5/5` with Preflight OFF (`2/5` partial rollback); `13` median / `24` max harmed (Preflight ON) vs `13` median / `19` max harmed (Preflight OFF).
- **Latency regression (`slow`)**: `5/5` caught in both modes (`26.0s` / `23.4s` median), `0` error-harmed.
- **Conversion drop (`wrong-price`)**: `1/5` caught per mode under `21s` holds (`4/5` honest misses per mode under short hold windows), `0` error-harmed.
- **Healthy baseline (`normal`)**: **`0/20` false alarms** (`20/20` shipped cleanly).
