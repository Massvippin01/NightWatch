## 📋 Nightwatch Release Report — `new_checkout` (STOPPED)

**Summary:** Stopped `new_checkout` at Step 2/3 — protected **1,397** users (91.3% never saw the bug, ~**0** errors prevented).

- **Feature / Experiment:** `new_checkout` (#1) · mode: `autopilot` · outcome: **stopped**
- **GitHub Issue:** https://github.com/Massvippin01/Test/issues/67
- **Started:** `2026-11-27T18:17:42.488Z` · **Ended:** `2026-11-27T18:19:14.983Z`

### Timeline
- `2026-11-27T18:17:28.898Z` · **start** by `@cli` (cli) — Created experiment #1 at 0% rollout (steps=10,50,100)
- `2026-11-27T18:17:42.489Z` · **approve_plan:step1** by `@Massvippin01` (github) — reaction (admin, ship=ask)
- `2026-11-27T18:18:39.334Z` · **auto_advance:step2** by `@nightwatch-autopilot` (accelerator) — Control 65 (0 err, 33 chk) · Treatment 77 (0 err, 39 chk) · Hold 0.9m ≥ 0.5m · No brake alarm (Postgres verified telemetry)
- `2026-11-27T18:19:12.139Z` · **auto_kill** by `@nightwatch-autopilot` (brake) — KILL TRIGGERED [Latency regression (p95)]: Checkout latency p95 spiked: 441 ms vs 1 ms (441.0×, mean 216 ms vs 1 ms)
- `2026-11-27T18:19:13.857Z` · **kill_verified_live** by `@nightwatch-probe` (brake) — Treatment stopped reaching live checkout in 1.51s

### Measured Numbers
| Metric | Current version | New version |
|---|---|---|
| Exposed users | 113 | 133 |
| Guardrail errors | 0 (0.0%) | 0 (0.0%) |
| Success checkouts | 79 (69.9%) | 93 (69.9%) |

- **Users protected:** 1,397 (91.3%) · **Est. errors prevented:** ~0
- **Time to detect:** 16.72 s · **Time to stop:** 0 ms · **Live cutoff (users):** 1.51 s

### 🔎 Evidence

- **Detector triggered:** Latency regression (p95) — **Checkout latency p95 spiked: 441 ms vs 1 ms (441.0×, mean 216 ms vs 1 ms)**
- **Latency (new vs current version):** p95 441 ms vs 1 ms (441.0×), mean 216.1 ms vs 1 ms
- **Top error messages (new version):**
  - None captured in Postgres error events
- **Most common code location:** No stack trace location captured
- **Cohort breakdown (event traits):** No cohort traits captured
- **Error rate (current vs new version):** Current version **0%** (0/113) vs New version **0%** (0/133)
- **Error onset vs last ramp step:** Unavailable (Step 2)

### Final Flagsmith Results
- No completed 5-minute Flagsmith metric evaluations recorded yet (see live Postgres counts above).

<sub>🌙 Nightwatch · Self-driving releases for Flagsmith</sub>
