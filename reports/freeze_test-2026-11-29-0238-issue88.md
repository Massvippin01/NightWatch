## 📋 Parachute Release Report — `freeze_test` (STOPPED)

**Summary:** Stopped `freeze_test` at Step 1/3 — protected **100** users (50.0% never saw the bug, ~**30** errors prevented).

- **Feature / Experiment:** `freeze_test` (#1) · mode: `autopilot` · outcome: **stopped**
- **GitHub Issue:** N/A
- **Started:** `2026-11-28T14:58:00.000Z` · **Ended:** `2026-11-29T02:38:27.837Z`

### Timeline
- `2026-11-29T02:38:27.798Z` · **auto_kill** by `@nightwatch-autopilot` (brake) — KILL TRIGGERED [Overall error rate]: New version error rate 30.0% vs 0.0%

### Measured Numbers
| Metric | Current version | New version |
|---|---|---|
| Exposed users | 100 | 100 |
| Guardrail errors | 0 (0.0%) | 30 (30.0%) |
| Success checkouts | 50 (50.0%) | 45 (45.0%) |

- **Users harmed:** 30 (distinct real users affected) · **Users protected:** 100 (50.0%) · **Est. errors prevented:** ~30
- **Time to detect:** — · **Time to stop:** 0 ms · **Live cutoff (users):** —

### 🔎 Evidence

- **Detector triggered:** Overall error rate — **New version error rate 30.0% vs 0.0%**
- **Top error messages (new version):**
  - None captured in Postgres error events
- **Most common code location:** No stack trace location captured
- **Cohort breakdown (event traits):** No cohort traits captured
- **Error rate (current vs new version):** Current version **0%** (0/100) vs New version **30%** (30/100)
- **Error onset vs last ramp step:** Unavailable (Step 1)

### Final Flagsmith Results
- Official Flagsmith warehouse results were not populated within this run window (Postgres read-only SQL metrics above reflect full live telemetry).

<sub>🪂 Parachute · Every Flagsmith flag gets a parachute</sub>
