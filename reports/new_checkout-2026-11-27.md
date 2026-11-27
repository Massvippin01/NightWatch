## 📋 Nightwatch Release Report — `new_checkout` (KILLED)

**Summary:** Killed `new_checkout` at Step 2/3 — protected **1,436** users (90.6% never saw the bug, ~**472** errors prevented).

- **Feature / Experiment:** `new_checkout` (#1) · mode: `autopilot` · outcome: **killed**
- **GitHub Issue:** https://github.com/Massvippin01/Test/issues/45
- **Started:** `2026-11-27T11:01:10.985Z` · **Ended:** `2026-11-27T11:03:03.754Z`

### Timeline
- `2026-11-27T11:01:01.026Z` · **start** by `@cli` (cli) — Created experiment #1 at 0% rollout (steps=10,50,100)
- `2026-11-27T11:01:10.985Z` · **approve_plan:step1** by `@Massvippin01` (github) — reaction (admin, ship=ask)
- `2026-11-27T11:02:25.304Z` · **auto_advance:step2** by `@nightwatch-autopilot` (accelerator) — Control 79 (0 err, 35 chk) · Treatment 64 (0 err, 26 chk) · Hold 1.2m ≥ 0.5m · No brake alarm (Flagsmith official results)
- `2026-11-27T11:03:00.513Z` · **auto_kill** by `@nightwatch-autopilot` (brake) — KILL TRIGGERED: Treatment error rate breached threshold on 2 consecutive checks. Auto-kill executed.
- `2026-11-27T11:03:02.446Z` · **kill_verified_live** by `@nightwatch-probe` (brake) — Treatment stopped reaching live checkout in 0.24s

### Measured Numbers
| Metric | Old (control) | New (treatment) |
|---|---|---|
| Exposed users | 160 | 149 |
| Guardrail errors | 0 (0.0%) | 49 (32.9%) |
| Success checkouts | 124 (77.5%) | 68 (45.6%) |

- **Users protected:** 1,436 (90.6%) · **Est. errors prevented:** ~472
- **Time to detect:** 18.90 s · **Time to kill:** 0 ms · **Live cutoff (users):** 245 ms

### 🔎 Evidence

- **Top error messages (new version):**
  1. `'NoneType' object has no attribute 'discount_code'` — **49** (100%)
- **Most common code location:** `app.py:30` (49/49, 100%)
- **Cohort breakdown (event traits):** 100% of errors: guest users (49/49)
- **Error rate (old vs new):** Old (control) **0%** (0/160) vs New (treatment) **32.9%** (49/149)
- **Error onset vs last ramp step:** +3.0s (after step start) relative to Step 2 (25% treatment)

### Final Flagsmith Results
- No completed 5-minute Flagsmith metric evaluations recorded yet (see live Postgres counts above).
