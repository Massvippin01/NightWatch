## 📋 Nightwatch Release Report — `new_checkout` (SHIPPED)

**Summary:** Shipped `new_checkout` cleanly to 100% of users at Step 3/3 (New version errors 0.0% vs Current version 0.0%; 544 exposed users).

- **Feature / Experiment:** `new_checkout` (#1) · mode: `autopilot` · outcome: **shipped**
- **GitHub Issue:** https://github.com/Massvippin01/Test/issues/99
- **Started:** `2026-11-28T06:04:54.474Z` · **Ended:** `2026-11-28T06:07:29.847Z`

### Timeline
- `2026-11-28T06:04:41.554Z` · **start** by `@cli` (cli) — Created experiment #1 at 0% rollout (steps=10,50,100)
- `2026-11-28T06:04:54.688Z` · **approve_plan:step1** by `@Massvippin01` (github) — reaction (admin, ship=auto)
- `2026-11-28T06:05:51.801Z` · **auto_advance:step2** by `@nightwatch-autopilot` (accelerator) — Control 77 (0 err, 27 chk) · Treatment 79 (0 err, 40 chk) · Hold 1.0m ≥ 0.5m · No brake alarm (Postgres verified telemetry)
- `2026-11-28T06:06:25.338Z` · **auto_partial_kill** by `@nightwatch-autopilot` (brake) — Stopped new version for iOS users only (platform=mobile_ios; 14.1% vs 0.0%). Other users continue rollout.
- `2026-11-28T06:06:45.552Z` · **auto_advance:step3** by `@nightwatch-autopilot` (accelerator) — Control 77 (0 err, 27 chk) · Treatment 79 (0 err, 40 chk) · Hold 0.9m ≥ 0.5m · No brake alarm (Flagsmith official results)
- `2026-11-28T06:07:20.414Z` · **auto_ship** by `@nightwatch-autopilot` (accelerator) — Control 77 (0 err, 27 chk) · Treatment 79 (0 err, 40 chk) · Hold 0.6m ≥ 0.5m · No brake alarm (Flagsmith official results)

### Measured Numbers
| Metric | Current version | New version |
|---|---|---|
| Exposed users | 258 | 286 |
| Guardrail errors | 0 (0.0%) | 0 (0.0%) |
| Success checkouts | 98 (38.0%) | 111 (38.8%) |

- **Users protected:** 1,848 (86.6%) · **Est. errors prevented:** ~0
- **Time to detect:** — · **Time to stop:** — · **Live cutoff (users):** —

### Partial Rollbacks
- `2026-11-28T06:06:25.337Z` · Stopped **iOS users** only (`platform=mobile_ios`) via autopilot — KILL TRIGGERED [Per-segment scan]: Only iOS users affected: 14.1% vs 0% (Platform=mobile_ios)

### Final Flagsmith Results
- No completed 5-minute Flagsmith metric evaluations recorded yet (see live Postgres counts above).

<sub>🌙 Nightwatch · Self-driving releases for Flagsmith</sub>
