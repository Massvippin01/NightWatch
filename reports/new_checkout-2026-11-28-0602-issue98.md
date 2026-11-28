## 📋 Nightwatch Release Report — `new_checkout` (STOPPED)

**Summary:** Stopped `new_checkout` at Step 1/3 — protected **673** users (95.1% never saw the bug, ~**250** errors prevented).

- **Feature / Experiment:** `new_checkout` (#1) · mode: `autopilot` · outcome: **stopped**
- **GitHub Issue:** https://github.com/Massvippin01/Test/issues/98
- **Started:** `2026-11-28T06:01:54.835Z` · **Ended:** `2026-11-28T06:02:35.924Z`

### Timeline
- `2026-11-28T06:01:41.867Z` · **start** by `@cli` (cli) — Created experiment #1 at 0% rollout (steps=10,50,100)
- `2026-11-28T06:01:55.125Z` · **approve_plan:step1** by `@Massvippin01` (github) — reaction (admin, ship=ask)
- `2026-11-28T06:02:32.408Z` · **auto_kill** by `@nightwatch-autopilot` (brake) — KILL TRIGGERED [New error type]: New error type seen only in new version (13 users): Cannot read properties of undefined (reading 'discount_code') @ .next/server/app/api/checkout/route.js:1
- `2026-11-28T06:02:34.469Z` · **kill_verified_live** by `@nightwatch-probe` (brake) — Treatment stopped reaching live checkout in 0.27s

### Measured Numbers
| Metric | Current version | New version |
|---|---|---|
| Exposed users | 31 | 35 |
| Guardrail errors | 0 (0.0%) | 13 (37.1%) |
| Success checkouts | 31 (100.0%) | 22 (62.9%) |

- **Users protected:** 673 (95.1%) · **Est. errors prevented:** ~250
- **Time to detect:** 18.39 s · **Time to stop:** 0 ms · **Live cutoff (users):** 268 ms

### 🔎 Evidence

- **Detector triggered:** New error type — **New error type seen only in new version (13 users): Cannot read properties of undefined (reading 'discount_code') @ .next/server/app/api/checkout/route.js:1**
- **Latency (new vs current version):** p95 1 ms vs 1 ms (1.0×), mean 1 ms vs 1 ms
- **Top error messages (new version):**
  1. `Cannot read properties of undefined (reading 'discount_code')` — **13** (100%)
- **Most common code location:** `app/api/checkout/route.ts:139` (13/13, 100%) — `const code = (discountConfig as any).discount_code;`
- **Cohort breakdown (event traits):** 100% of errors: guest users (13/13)
- **Error rate (current vs new version):** Current version **0%** (0/31) vs New version **37.1%** (13/35)
- **Error onset vs last ramp step:** +5.4s (after step start) relative to Step 1 (5% new version)

### Final Flagsmith Results
- No completed 5-minute Flagsmith metric evaluations recorded yet (see live Postgres counts above).

<sub>🌙 Nightwatch · Self-driving releases for Flagsmith</sub>
