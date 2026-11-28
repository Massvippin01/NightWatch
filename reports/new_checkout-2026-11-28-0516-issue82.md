## 📋 Nightwatch Release Report — `new_checkout` (STOPPED)

**Summary:** Stopped `new_checkout` at Step 1/3 — protected **1,523** users (94.6% never saw the bug, ~**105** errors prevented).

- **Feature / Experiment:** `new_checkout` (#1) · mode: `autopilot` · outcome: **stopped**
- **GitHub Issue:** https://github.com/Massvippin01/Test/issues/82
- **Started:** `2026-11-28T05:14:51.239Z` · **Ended:** `2026-11-28T05:16:21.465Z`

### Timeline
- `2026-11-28T05:14:20.873Z` · **start** by `@cli` (cli) — Created experiment #1 at 0% rollout (steps=10,50,100)
- `2026-11-28T05:14:51.427Z` · **approve_plan:step1** by `@Massvippin01` (github) — comment (admin, ship=ask)
- `2026-11-28T05:16:18.827Z` · **auto_kill** by `@nightwatch-autopilot` (brake) — KILL TRIGGERED [New error type]: New error type seen only in new version (6 users): Cannot read properties of undefined (reading 'discount_code') @ .next/server/app/api/checkout/route.js:1
- `2026-11-28T05:16:20.380Z` · **kill_verified_live** by `@nightwatch-probe` (brake) — Treatment stopped reaching live checkout in 0.15s

### Measured Numbers
| Metric | Current version | New version |
|---|---|---|
| Exposed users | 96 | 87 |
| Guardrail errors | 0 (0.0%) | 6 (6.9%) |
| Success checkouts | 51 (53.1%) | 43 (49.4%) |

- **Users protected:** 1,523 (94.6%) · **Est. errors prevented:** ~105
- **Time to detect:** 16.66 s · **Time to stop:** 0 ms · **Live cutoff (users):** 154 ms

### 🔎 Evidence

- **Detector triggered:** New error type — **New error type seen only in new version (6 users): Cannot read properties of undefined (reading 'discount_code') @ .next/server/app/api/checkout/route.js:1**
- **Latency (new vs current version):** p95 1 ms vs 1 ms (1.0×), mean 1 ms vs 1 ms
- **Top error messages (new version):**
  1. `Cannot read properties of undefined (reading 'discount_code')` — **6** (100%)
- **Most common code location:** `app/api/checkout/route.ts:139` (6/6, 100%) — `const code = (discountConfig as any).discount_code;`
- **Cohort breakdown (event traits):** 100% of errors: guest users (6/6)
- **Error rate (current vs new version):** Current version **0%** (0/96) vs New version **6.9%** (6/87)
- **Error onset vs last ramp step:** +1m 3s (after step start) relative to Step 1 (5% new version)

### Final Flagsmith Results
- No completed 5-minute Flagsmith metric evaluations recorded yet (see live Postgres counts above).

<sub>🌙 Nightwatch · Self-driving releases for Flagsmith</sub>
