## 📋 Parachute Release Report — `new_checkout` (BLOCKED)

**Summary:** Blocked `new_checkout` during preflight before Step 1 — **0 real users affected**. (Preflight: 4 groups tested · ❌ guest users: crash at route.ts:56 · Release blocked · 0 real users affected)

- **Feature / Experiment:** `new_checkout` (#10) · mode: `autopilot` · outcome: **blocked**
- **GitHub Issue:** https://github.com/org/repo/issues/42
- **Started:** `` · **Ended:** `2026-11-29T02:10:47.737Z`

### Timeline
- `2026-11-29T02:10:47.721Z` · **preflight_block** by `@alice` (system) — Preflight: 4 groups tested · ❌ guest users: crash at route.ts:56 · Release blocked · 0 real users affected

### Measured Numbers
| Metric | Current version | New version |
|---|---|---|
| Exposed users | 0 | 0 |
| Guardrail errors | 0 (0.0%) | 0 (0.0%) |
| Success checkouts | 0 (0.0%) | 0 (0.0%) |

- **Users harmed:** 0 (distinct real users affected) · **Users protected:** 0 (100.0%) · **Est. errors prevented:** ~0
- **Time to detect:** — · **Time to stop:** — · **Live cutoff (users):** —

### Preflight Check
- **Status:** BLOCKED (4 groups tested, 12 synthetic runs deleted, source: `default`)
- ❌ **guest users** (`user_type=guest`): Cannot read properties of undefined @ app/api/checkout/route.ts:56

### Final Flagsmith Results
- Official Flagsmith warehouse results were not populated within this run window (Postgres read-only SQL metrics above reflect full live telemetry).

<sub>🪂 Parachute · Every Flagsmith flag gets a parachute</sub>
