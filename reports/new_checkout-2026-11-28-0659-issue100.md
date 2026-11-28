## 📋 Nightwatch Release Report — `new_checkout` (BLOCKED)

**Summary:** Blocked `new_checkout` during preflight before Step 1 — **0 real users affected**. (Preflight: 4 groups tested · ❌ guest users: crash at route.ts:149 · Release blocked · 0 real users affected)

- **Feature / Experiment:** `new_checkout` (#1) · mode: `autopilot` · outcome: **blocked**
- **GitHub Issue:** https://github.com/Massvippin01/Test/issues/100
- **Started:** `2026-11-28T06:58:49.867Z` · **Ended:** `2026-11-28T06:59:23.173Z`

### Timeline
- `2026-11-28T06:58:49.867Z` · **start** by `@cli` (cli) — Created experiment #1 at 0% rollout (steps=10,50,100)
- `2026-11-28T06:59:21.935Z` · **preflight_block** by `@Massvippin01` (system) — Preflight: 4 groups tested · ❌ guest users: crash at route.ts:149 · Release blocked · 0 real users affected

### Measured Numbers
| Metric | Current version | New version |
|---|---|---|
| Exposed users | 0 | 0 |
| Guardrail errors | 0 (0.0%) | 0 (0.0%) |
| Success checkouts | 0 (0.0%) | 0 (0.0%) |

- **Users protected:** 0 (100.0%) · **Est. errors prevented:** ~0
- **Time to detect:** — · **Time to stop:** — · **Live cutoff (users):** —

### 🔎 Evidence

- **Detector triggered:** Preflight synthetic probe — **Preflight blocked before Step 1 (guest users)**
- **Top error messages (new version):**
  1. `Cannot read properties of undefined (reading 'discount_code')` — **3** (100%)
- **Most common code location:** `app/api/checkout/route.ts:149` (3/3, 100%) — `const code = (discountConfig as any).discount_code;`
- **Cohort breakdown (event traits):** 100% of errors: guest users (3/3)
- **Error rate (current vs new version):** Current version **0%** (0/0) vs New version **25%** (3/12)
- **Error onset vs last ramp step:** +15.7s (after step start) relative to Step 0 (0% new version)

### Preflight Check
- **Status:** BLOCKED (4 groups tested, 12 synthetic runs deleted, source: `config_fallback`)
- ❌ **guest users** (`user_type=guest`): Checkout Failed: Cannot read properties of undefined (reading 'discount_code') @ app/api/checkout/route.ts:149
- ✅ **logged-in users** (`user_type=logged_in`): 6 steps OK
- ✅ **Web users** (`platform=web`): 6 steps OK
- ✅ **iOS users** (`platform=mobile_ios`): 6 steps OK

### Final Flagsmith Results
- No completed 5-minute Flagsmith metric evaluations recorded yet (see live Postgres counts above).

<sub>🌙 Nightwatch · Self-driving releases for Flagsmith</sub>
