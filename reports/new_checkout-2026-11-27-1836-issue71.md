## 📋 Nightwatch Release Report — `new_checkout` (STOPPED)

**Summary:** Stopped `new_checkout` at Step 2/3 — protected **1,448** users (92.2% never saw the bug, ~**653** errors prevented).

- **Feature / Experiment:** `new_checkout` (#1) · mode: `autopilot` · outcome: **stopped**
- **GitHub Issue:** https://github.com/Massvippin01/Test/issues/71
- **Started:** `2026-11-27T18:35:05.238Z` · **Ended:** `2026-11-27T18:36:41.012Z`

### Timeline
- `2026-11-27T18:34:51.644Z` · **start** by `@cli` (cli) — Created experiment #1 at 0% rollout (steps=10,50,100)
- `2026-11-27T18:35:05.238Z` · **approve_plan:step1** by `@Massvippin01` (github) — reaction (admin, ship=ask)
- `2026-11-27T18:36:02.194Z` · **auto_advance:step2** by `@nightwatch-autopilot` (accelerator) — Control 58 (0 err, 20 chk) · Treatment 65 (0 err, 34 chk) · Hold 0.9m ≥ 0.5m · No brake alarm (Postgres verified telemetry)
- `2026-11-27T18:36:37.808Z` · **auto_kill** by `@nightwatch-autopilot` (brake) — KILL TRIGGERED [Browser JS errors (source=browser)]: New error type (browser JS) seen only in new version (55 users): TypeError: Cannot read properties of undefined (reading 'mount') @ app/components/CheckoutSubmitButton.tsx:48
- `2026-11-27T18:36:39.493Z` · **kill_verified_live** by `@nightwatch-probe` (brake) — Treatment stopped reaching live checkout in 1.68s

### Measured Numbers
| Metric | Current version | New version |
|---|---|---|
| Exposed users | 108 | 122 |
| Guardrail errors | 0 (0.0%) | 55 (45.1%) |
| Success checkouts | 39 (36.1%) | 58 (47.5%) |

- **Users protected:** 1,448 (92.2%) · **Est. errors prevented:** ~653
- **Time to detect:** 18.64 s · **Time to stop:** 0 ms · **Live cutoff (users):** 1.68 s

### 🔎 Evidence

- **Detector triggered:** Browser JS errors (source=browser) — **New error type (browser JS) seen only in new version (55 users): TypeError: Cannot read properties of undefined (reading 'mount') @ app/components/CheckoutSubmitButton.tsx:48**
- **Latency (new vs current version):** p95 1 ms vs 1 ms (1.0×), mean 1 ms vs 1 ms
- **Top error messages (new version):**
  1. `TypeError: Cannot read properties of undefined (reading 'mount')` — **55** (100%)
- **Most common code location:** `app/components/CheckoutSubmitButton.tsx:48` (55/55, 100%)
- **Cohort breakdown (event traits):** 76.4% of errors: authenticated users (42/55); 23.6% guest users (13/55)
- **Error rate (current vs new version):** Current version **0%** (0/108) vs New version **45.1%** (55/122)
- **Error onset vs last ramp step:** +2.3s (after step start) relative to Step 2 (25% new version)

### Final Flagsmith Results
- No completed 5-minute Flagsmith metric evaluations recorded yet (see live Postgres counts above).

<sub>🌙 Nightwatch · Self-driving releases for Flagsmith</sub>
