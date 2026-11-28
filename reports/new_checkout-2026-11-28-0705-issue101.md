## 📋 Nightwatch Release Report — `new_checkout` (SHIPPED)

**Summary:** Shipped `new_checkout` cleanly to 100% of users at Step 3/3 (New version errors 0.0% vs Current version 0.0%; 621 exposed users).

- **Feature / Experiment:** `new_checkout` (#1) · mode: `autopilot` · outcome: **shipped**
- **GitHub Issue:** https://github.com/Massvippin01/Test/issues/101
- **Started:** `2026-11-28T07:03:05.751Z` · **Ended:** `2026-11-28T07:05:17.450Z`

### Timeline
- `2026-11-28T07:02:33.808Z` · **start** by `@cli` (cli) — Created experiment #1 at 0% rollout (steps=10,50,100)
- `2026-11-28T07:03:04.726Z` · **preflight_pass** by `@Massvippin01` (system) — Preflight: 4 groups tested · ✅ All passed · 0 real users affected
- `2026-11-28T07:03:06.037Z` · **approve_plan:step1** by `@Massvippin01` (github) — reaction (admin, ship=auto)
- `2026-11-28T07:04:00.585Z` · **auto_advance:step2** by `@nightwatch-autopilot` (accelerator) — Control 75 (0 err, 28 chk) · Treatment 68 (0 err, 28 chk) · Hold 0.9m ≥ 0.5m · No brake alarm (Postgres verified telemetry)
- `2026-11-28T07:04:34.483Z` · **auto_advance:step3** by `@nightwatch-autopilot` (accelerator) — Control 75 (0 err, 28 chk) · Treatment 68 (0 err, 28 chk) · Hold 0.6m ≥ 0.5m · No brake alarm (Flagsmith official results)
- `2026-11-28T07:05:07.329Z` · **auto_ship** by `@nightwatch-autopilot` (accelerator) — Control 75 (0 err, 28 chk) · Treatment 68 (0 err, 28 chk) · Hold 0.5m ≥ 0.5m · No brake alarm (Flagsmith official results)

### Measured Numbers
| Metric | Current version | New version |
|---|---|---|
| Exposed users | 313 | 308 |
| Guardrail errors | 0 (0.0%) | 0 (0.0%) |
| Success checkouts | 139 (44.4%) | 154 (50.0%) |

- **Users protected:** 1,742 (85.0%) · **Est. errors prevented:** ~0
- **Time to detect:** — · **Time to stop:** — · **Live cutoff (users):** —

### Preflight Check
- **Status:** PASSED (4 groups tested, 12 synthetic runs deleted, source: `config_fallback`)
- ✅ **guest users** (`user_type=guest`): 6 steps OK
- ✅ **logged-in users** (`user_type=logged_in`): 6 steps OK
- ✅ **Web users** (`platform=web`): 6 steps OK
- ✅ **iOS users** (`platform=mobile_ios`): 6 steps OK

### Final Flagsmith Results
- No completed 5-minute Flagsmith metric evaluations recorded yet (see live Postgres counts above).

<sub>🌙 Nightwatch · Self-driving releases for Flagsmith</sub>
