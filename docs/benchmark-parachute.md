# Parachute benchmark

> Generated 2026-11-29T02:45:19.316Z by `scripts/benchmark-parachute.ts` (`pnpm benchmark:parachute`). Wall clock 12 s. Raw numbers: [benchmark-parachute.json](./benchmark-parachute.json). Chart: ![chart](./benchmark-parachute.png)

## Headline

Users harmed, summed over the 7 real-bug scenarios x 5 runs (same traffic and seeds for every strategy):

| Strategy | Users harmed (total) | False alarms (control + 20 healthy runs) |
|---|---:|---:|
| (a) Plain % rollout + rollback | 6146 | 5 of 25 |
| (b) 5-in-a-row breaker | 12174 | 0 of 25 |
| **(c+) Parachute as designed (Rehearse -> Release -> Rescue)** | **26** | 0 of 25 |
| (c) Parachute without rehearsal (ablation) | 1150 | 0 of 25 |

(c+) uses the rehearsal run for the 5 scenarios where shadow applies and the plain Parachute run for post-commit and React (rehearsal is refused or not applicable there). Remaining harm for (c+): 26 users, all from the post-commit failure. After a commit point (payment captured, email sent) a fallback would repeat the side effect, so the SDK refuses it and the first failure per user cannot be saved; Parachute only limits the spread. Everything else is 0.

## Per scenario

Each cell is 5 runs. Detect and contain are simulated seconds from the first time the new code misbehaved for any user. "Detected" means the strategy took any control action; "contained" means it removed the bad code from the affected traffic (rollback, flag off, segment stop, mode lowered, or held in shadow). n/a means it never happened inside the 8-minute horizon (a miss).

| Scenario | Strategy | Users harmed (median / max) | Detected | Contained | Time to detect (median) | Time to contain (median) | False alarms | Replay test exported |
|---|---|---:|---:|---:|---:|---:|---:|---|
| Guest crash | (a) Plain % rollout + rollback | 27 / 27 | 5/5 | 5/5 | 59s | 59s | 0 | - |
| Guest crash | (b) 5-in-a-row breaker | 77 / 82 | 5/5 | 5/5 | 133s | 133s | 0 | - |
| Guest crash | (c) Parachute | 0 / 0 | 5/5 | 5/5 | 1s | 9s | 0 | 5/5, 1s after first failure (+1 ms to generate) |
| Guest crash | (c+) Parachute + 60 s rehearsal | 0 / 0 | 5/5 | 5/5 | 2s | 60s | 0 | 5/5, 2s after first failure (+1 ms to generate) |
| Rare new error (0.7% of requests) | (a) Plain % rollout + rollback | 33 / 33 | 0/5 | 0/5 | n/a | n/a | 0 | - |
| Rare new error (0.7% of requests) | (b) 5-in-a-row breaker | 33 / 33 | 0/5 | 0/5 | n/a | n/a | 0 | - |
| Rare new error (0.7% of requests) | (c) Parachute | 0 / 0 | 5/5 | 5/5 | 1s | 127s | 0 | 5/5, 1s after first failure (+0 ms to generate) |
| Rare new error (0.7% of requests) | (c+) Parachute + 60 s rehearsal | 0 / 0 | 5/5 | 5/5 | 5s | 57s | 0 | 5/5, 5s after first failure (+1 ms to generate) |
| iOS-only bug | (a) Plain % rollout + rollback | 26 / 26 | 5/5 | 5/5 | 58s | 58s | 0 | - |
| iOS-only bug | (b) 5-in-a-row breaker | 278 / 298 | 5/5 | 5/5 | 244s | 244s | 0 | - |
| iOS-only bug | (c) Parachute | 0 / 0 | 5/5 | 5/5 | 1s | 7s | 0 | 5/5, 1s after first failure (+0 ms to generate) |
| iOS-only bug | (c+) Parachute + 60 s rehearsal | 0 / 0 | 5/5 | 5/5 | 2s | 60s | 0 | 5/5, 2s after first failure (+1 ms to generate) |
| Slow path (3 s on large carts) | (a) Plain % rollout + rollback | 873 / 874 | 0/5 | 0/5 | n/a | n/a | 0 | - |
| Slow path (3 s on large carts) | (b) 5-in-a-row breaker | 873 / 874 | 0/5 | 0/5 | n/a | n/a | 0 | - |
| Slow path (3 s on large carts) | (c) Parachute | 0 / 0 | 5/5 | 5/5 | 1s | 3s | 0 | 5/5, 1s after first failure (+1 ms to generate) |
| Slow path (3 s on large carts) | (c+) Parachute + 60 s rehearsal | 0 / 0 | 5/5 | 5/5 | 66s | 72s | 0 | 5/5, 66s after first failure (+1 ms to generate) |
| Wrong price (logic) | (a) Plain % rollout + rollback | 225 / 226 | 0/5 | 0/5 | n/a | n/a | 0 | - |
| Wrong price (logic) | (b) 5-in-a-row breaker | 225 / 226 | 0/5 | 0/5 | n/a | n/a | 0 | - |
| Wrong price (logic) | (c) Parachute | 225 / 226 | 0/5 | 0/5 | n/a | n/a | 0 | 0/5 |
| Wrong price (logic) | (c+) Parachute + 60 s rehearsal | 0 / 0 | 5/5 | 5/5 | 5s | 60s | 0 | 5/5, 5s after first failure (+1 ms to generate) |
| Post-commit failure | (a) Plain % rollout + rollback | 33 / 35 | 5/5 | 5/5 | 59s | 59s | 0 | - |
| Post-commit failure | (b) 5-in-a-row breaker | 567 / 574 | 5/5 | 5/5 | 322s | 322s | 0 | - |
| Post-commit failure | (c) Parachute | 5 / 6 | 5/5 | 5/5 | 1s | 7s | 0 | 0/5 |
| React render crash | (a) Plain % rollout + rollback | 13 / 15 | 5/5 | 5/5 | 52s | 52s | 0 | - |
| React render crash | (b) 5-in-a-row breaker | 436 / 437 | 0/5 | 0/5 | n/a | n/a | 0 | - |
| React render crash | (c) Parachute | 0 / 0 | 5/5 | 5/5 | 1s | 9s | 0 | 5/5, 1s after first failure (+1 ms to generate) |
| Both-failed input error (control, no bug) | (a) Plain % rollout + rollback | 0 / 0 | 0/5 | 0/5 | n/a | n/a | 5 | - |
| Both-failed input error (control, no bug) | (b) 5-in-a-row breaker | 0 / 0 | 0/5 | 0/5 | n/a | n/a | 0 | - |
| Both-failed input error (control, no bug) | (c) Parachute | 0 / 0 | 0/5 | 0/5 | n/a | n/a | 0 | 0/5 |

## Healthy releases (false alarms)

20 runs per strategy, no bug, background noise of 0.3% of requests failing on both code paths.

| Strategy | False alarms | Users harmed |
|---|---:|---:|
| (a) Plain % rollout + rollback | 0/20 | 0 |
| (b) 5-in-a-row breaker | 0/20 | 0 |
| (c) Parachute | 0/20 | 0 |
| (c+) Parachute + 60 s rehearsal | 0/20 | 0 |

## How it was run (and what is compressed)

- **Simulated clock.** One tick is one simulated second, 30 requests per tick (14400 per run), 480 s horizon. `Date.now` is driven by the simulation, so the real core brain and SDK see simulated time. Nothing was slept in real time except the SDK timeout path (see below).
- **Compressed holds.** Every strategy ramps 5 -> 25 -> 50% with 120 s per stage and stops at 50%. Real rollouts hold for many minutes or hours; shorter holds make every strategy detect sooner than it would in production, and give the plain rollout fewer samples per check.
- **(a) Plain.** Canary-cohort error rate computed over a trailing 120 s window and checked every 30 s (minimum 100 requests, otherwise a single noisy request at a 5% canary trips a 2% threshold); rollback to 0% when it exceeds 2%. It sees every user-visible error (server errors and client render errors) but not wrong values or slow responses, as in a typical error-rate rollback.
- **(b) Breaker.** Same ramp; the flag turns off after 5 consecutive failed requests on the new code, evaluated per request.
- **(c) Parachute.** The real `ParachuteClient.release()` from `@parachute-dev/sdk` serves every request (fallback to current inside the request, commit points, timeout). Its events go to the real `processIngestEvents` brain (quarantine on first confirmed regression, segment stop or mode lowering after 3 distinct users). The harness plays Jumpmaster: it steps exposure 5 -> 25 -> 50% inside a signed budget capped at 50% (the signing itself is covered by `pnpm prove` G7, not re-run here). Quarantine, segment and mode changes reach the SDK 5 s after the brain decides, to model Flagsmith local-evaluation polling; in that window the in-request parachute still protects.
- **(c+) Parachute with rehearsal.** The same, preceded by 60 s of shadow mode on all traffic; any shadow mismatch or error holds the release at shadow. Shown for the scenarios where the new code can be exercised in shadow (not post-commit or React, where shadow is refused or not applicable).
- **Timeouts are scaled.** The SDK timeout fires after 15 real ms against a 120 real ms slow path; this stands for a 250 ms timeout against a 3 s slow path. A timed-out request costs the user about 250 ms plus the current path, inside the 2000 ms SLO, so it is not counted as harm.
- **Harm** is a distinct user who got an error caused by the new code, a wrong value, or a response slower than 2000 ms. Errors that current would also have raised (bad input, noise) are not harm for anyone and never count against a release (G6).
- **Time to replay test** is simulated seconds from the first failure until the real `exportRegressionTests` (vitest) first has a captured case to export, plus the real milliseconds to generate the file. The generated file was not executed in this benchmark.
- **React crash** is modelled as the new path throwing inside release() (the same fallback the <Release> error boundary performs); the React component itself is covered by the SDK tests, not driven here. Plain and breaker see client render errors as errors.
- **Rehearsal sampling.** Shadow runs on the SDK bounded concurrent sample (about 8 of every 30 requests here), not on every request. Slow responses in shadow are not failures, so rehearsal does not catch the slow path; the live timeout does.
- **Time resolution.** Parachute events are flushed to the brain once per simulated second, so detect, contain and export times include up to 1 s of batching.
- **Traffic is identical across strategies**: requests are a stateless hash of (seed, second, index), and exposure uses the same bucketing function, so any difference comes from the strategy.

## Honest reading, including the misses

- **Guest crash:** plain harmed 133 (detected 5/5), breaker harmed 384 (detected 5/5), Parachute harmed 0 (detected 5/5, contained 5/5).
- **Rare new error (0.7% of requests):** plain harmed 164 (detected 0/5), breaker harmed 164 (detected 0/5), Parachute harmed 0 (detected 5/5, contained 5/5).
- **iOS-only bug:** plain harmed 129 (detected 5/5), breaker harmed 1409 (detected 5/5), Parachute harmed 0 (detected 5/5, contained 5/5).
- **Slow path (3 s on large carts):** plain harmed 4362 (detected 0/5), breaker harmed 4362 (detected 0/5), Parachute harmed 0 (detected 5/5, contained 5/5).
- **Wrong price (logic):** plain harmed 1124 (detected 0/5), breaker harmed 1124 (detected 0/5), Parachute harmed 1124 (detected 0/5, contained 0/5).
- **Post-commit failure:** plain harmed 166 (detected 5/5), breaker harmed 2553 (detected 5/5), Parachute harmed 26 (detected 5/5, contained 5/5).
- **React render crash:** plain harmed 68 (detected 5/5), breaker harmed 2178 (detected 0/5), Parachute harmed 0 (detected 5/5, contained 5/5).
- **Both-failed input error (control, no bug):** plain harmed 0 (detected 0/5), breaker harmed 0 (detected 0/5), Parachute harmed 0 (detected 0/5, contained 0/5).

- **Parachute misses and limits.** Wrong price with no rehearsal and no rule: harmed 1124 users, detected 0/5 runs. Only the rehearsal variant caught it (5/5, held at shadow, 0 harmed). Post-commit failures harm users even with Parachute (26 users): no fallback is allowed after a commit point, so the first failure per user cannot be saved; Parachute only limits the spread, and exports no replay test because capture is off for side-effecting code (0/5).
- **Rare error.** Parachute saved every affected user (0 harmed) but only contained the release after 127s (median), because release-level action needs 3 distinct failing users; until then each failing user is quarantined individually.
- **Plain and breaker.** Neither saw the slow path, the wrong price or the rare error (0 detections, every exposed user harmed). The breaker also missed the React crash (plain caught it), and was slowest on the bugs it did catch because failures are interleaved with successes. The plain rollout raised 5/5 false alarms on the both-failed control: bad input fails on current too, and a flat error-rate threshold cannot tell the difference. This depends on the 2% threshold chosen here; a relative threshold against a control cohort would avoid it.
- **Caveats.** This is a simulation with modelled traffic and modelled bugs, not production telemetry. Strategy parameters (2% threshold, 5-failure streak, 120 s holds) are reasonable defaults, not tuned for or against any strategy; different parameters change the plain and breaker numbers. Parachute (c) has the real SDK and brain in the loop, so its numbers reflect the shipped code under this harness.
