## 📋 Nightwatch Release Report — `new_checkout` (KILLED)

**Summary:** Killed `new_checkout` at Step 1/3 — protected **0** users (100.0% never saw the bug, ~**0** errors prevented).

- **Feature / Experiment:** `new_checkout` (#10) · mode: `autopilot` · outcome: **killed**
- **GitHub Issue:** N/A
- **Started:** `2026-11-26T10:00:00Z` · **Ended:** `2026-11-27T13:43:47.165Z`

### Timeline
- `2026-11-27T13:43:47.117Z` · **pause** by `@alice` (github) — comment (admin)
- `2026-11-27T13:43:47.127Z` · **resume** by `@alice` (github) — comment (admin)
- `2026-11-27T13:43:47.136Z` · **abort** by `@alice` (github) — comment (admin)

### Measured Numbers
| Metric | Old (control) | New (treatment) |
|---|---|---|
| Exposed users | 0 | 0 |
| Guardrail errors | 0 (0.0%) | 0 (0.0%) |
| Success checkouts | 0 (0.0%) | 0 (0.0%) |

- **Users protected:** 0 (100.0%) · **Est. errors prevented:** ~0
- **Time to detect:** — · **Time to kill:** — · **Live cutoff (users):** —

### 🔎 Evidence

- **Top error messages (new version):**
  - None captured in Postgres error events
- **Most common code location:** No stack trace location captured
- **Cohort breakdown (event traits):** No cohort traits captured
- **Error rate (old vs new):** Old (control) **0%** (0/0) vs New (treatment) **0%** (0/0)
- **Error onset vs last ramp step:** Unavailable (Step 1)

### Final Flagsmith Results
- Official Flagsmith warehouse results were not populated within this run window (Postgres read-only SQL metrics above reflect full live telemetry).
