## 📋 Nightwatch Release Report — `new_checkout` (STOPPED)

**Summary:** Stopped `new_checkout` at Step 2/3 — protected **1,548** users (90.5% never saw the bug, ~**96** errors prevented).

- **Feature / Experiment:** `new_checkout` (#1) · mode: `autopilot` · outcome: **stopped**
- **GitHub Issue:** https://github.com/Massvippin01/Test/issues/66
- **Started:** `2026-11-27T18:14:03.975Z` · **Ended:** `2026-11-27T18:15:37.022Z`

### Timeline
- `2026-11-27T18:13:50.541Z` · **start** by `@cli` (cli) — Created experiment #1 at 0% rollout (steps=10,50,100)
- `2026-11-27T18:14:03.975Z` · **approve_plan:step1** by `@Massvippin01` (github) — reaction (admin, ship=ask)
- `2026-11-27T18:15:00.964Z` · **auto_advance:step2** by `@nightwatch-autopilot` (accelerator) — Control 69 (0 err, 30 chk) · Treatment 74 (0 err, 32 chk) · Hold 0.9m ≥ 0.5m · No brake alarm (Postgres verified telemetry)
- `2026-11-27T18:15:34.188Z` · **auto_kill** by `@nightwatch-autopilot` (brake) — KILL TRIGGERED [Per-segment scan]: Only iOS users affected: 17.5% vs 0% (Platform=mobile_ios)
- `2026-11-27T18:15:35.916Z` · **kill_verified_live** by `@nightwatch-probe` (brake) — Treatment stopped reaching live checkout in 1.14s

### Measured Numbers
| Metric | Current version | New version |
|---|---|---|
| Exposed users | 161 | 162 |
| Guardrail errors | 0 (0.0%) | 10 (6.2%) |
| Success checkouts | 72 (44.7%) | 66 (40.7%) |

- **Users protected:** 1,548 (90.5%) · **Est. errors prevented:** ~96
- **Time to detect:** 17.05 s · **Time to stop:** 0 ms · **Live cutoff (users):** 1.14 s

### 🔎 Evidence

- **Detector triggered:** Per-segment scan — **Only iOS users affected: 17.5% vs 0% (Platform=mobile_ios)**
- **Latency (new vs current version):** p95 1 ms vs 1 ms (1.0×), mean 1 ms vs 1 ms
- **Top error messages (new version):**
  1. `TypeError: Cannot attach ApplePaySession token on iOS WebKit` — **10** (100%)
- **Most common code location:** `app/api/checkout/route.ts:86` (10/10, 100%) — `await emitLatency();`
- **Cohort breakdown (event traits):** 70% of errors: authenticated users (7/10); 30% guest users (3/10)
- **Error rate (current vs new version):** Current version **0%** (0/161) vs New version **6.2%** (10/162)
- **Error onset vs last ramp step:** +4.3s (after step start) relative to Step 2 (25% new version)

### Final Flagsmith Results
- No completed 5-minute Flagsmith metric evaluations recorded yet (see live Postgres counts above).

<sub>🌙 Nightwatch · Self-driving releases for Flagsmith</sub>
