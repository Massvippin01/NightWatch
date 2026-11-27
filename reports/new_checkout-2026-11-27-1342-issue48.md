## 📋 Nightwatch Release Report — `new_checkout` (KILLED)

**Summary:** Killed `new_checkout` at Step 1/3 — protected **1,327** users (94.8% never saw the bug, ~**654** errors prevented).

- **Feature / Experiment:** `new_checkout` (#1) · mode: `autopilot` · outcome: **killed**
- **GitHub Issue:** https://github.com/Massvippin01/Test/issues/48
- **Started:** `2026-11-27T13:41:25.740Z` · **Ended:** `2026-11-27T13:42:45.709Z`

### Timeline
- `2026-11-27T13:41:10.497Z` · **start** by `@cli` (cli) — Created experiment #1 at 0% rollout (steps=10,50,100)
- `2026-11-27T13:41:25.741Z` · **approve_plan:step1** by `@Massvippin01` (github) — reaction (admin, ship=ask)
- `2026-11-27T13:42:41.409Z` · **auto_kill** by `@nightwatch-autopilot` (brake) — KILL TRIGGERED: Treatment error rate breached threshold on 2 consecutive checks. Auto-kill executed.
- `2026-11-27T13:42:43.922Z` · **kill_verified_live** by `@nightwatch-probe` (brake) — Treatment stopped reaching live checkout in 1.70s

### Measured Numbers
| Metric | Old (control) | New (treatment) |
|---|---|---|
| Exposed users | 77 | 73 |
| Guardrail errors | 0 (0.0%) | 36 (49.3%) |
| Success checkouts | 77 (100.0%) | 37 (50.7%) |

- **Users protected:** 1,327 (94.8%) · **Est. errors prevented:** ~654
- **Time to detect:** 19.45 s · **Time to kill:** 0 ms · **Live cutoff (users):** 1.70 s

### 🔎 Evidence

- **Top error messages (new version):**
  1. `Cannot read properties of undefined (reading 'discount_code')` — **36** (100%)
- **Most common code location:** `app/api/checkout/route.ts:56` (36/36, 100%) — `const code = (discountConfig as any).discount_code;`
- **Cohort breakdown (event traits):** 100% of errors: guest users (36/36)
- **Error rate (old vs new):** Old (control) **0%** (0/77) vs New (treatment) **49.3%** (36/73)
- **Error onset vs last ramp step:** +5.4s (after step start) relative to Step 1 (5% treatment)

### Final Flagsmith Results
- No completed 5-minute Flagsmith metric evaluations recorded yet (see live Postgres counts above).
