## 📋 Nightwatch Release Report — `new_checkout` (SHIPPED)

**Summary:** Shipped `new_checkout` cleanly to 100% of users at Step 3/3 (New version errors 0.0% vs Current version 0.0%; 448 exposed users).

- **Feature / Experiment:** `new_checkout` (#1) · mode: `autopilot` · outcome: **shipped**
- **GitHub Issue:** https://github.com/Massvippin01/Test/issues/73
- **Started:** `2026-11-27T18:43:09.933Z` · **Ended:** `2026-11-27T18:45:15.438Z`

### Timeline
- `2026-11-27T18:42:56.377Z` · **start** by `@cli` (cli) — Created experiment #1 at 0% rollout (steps=10,50,100)
- `2026-11-27T18:43:09.933Z` · **approve_plan:step1** by `@Massvippin01` (github) — reaction (admin, ship=auto)
- `2026-11-27T18:44:03.509Z` · **auto_advance:step2** by `@nightwatch-autopilot` (accelerator) — Control 56 (0 err, 24 chk) · Treatment 53 (0 err, 18 chk) · Hold 0.9m ≥ 0.5m · No brake alarm (Postgres verified telemetry)
- `2026-11-27T18:44:39.631Z` · **auto_advance:step3** by `@nightwatch-autopilot` (accelerator) — Control 56 (0 err, 24 chk) · Treatment 53 (0 err, 18 chk) · Hold 0.6m ≥ 0.5m · No brake alarm (Flagsmith official results)
- `2026-11-27T18:45:13.278Z` · **auto_ship** by `@nightwatch-autopilot` (accelerator) — Control 56 (0 err, 24 chk) · Treatment 53 (0 err, 18 chk) · Hold 0.6m ≥ 0.5m · No brake alarm (Flagsmith official results)

### Measured Numbers
| Metric | Current version | New version |
|---|---|---|
| Exposed users | 232 | 216 |
| Guardrail errors | 0 (0.0%) | 0 (0.0%) |
| Success checkouts | 90 (38.8%) | 96 (44.4%) |

- **Users protected:** 1,524 (87.6%) · **Est. errors prevented:** ~0
- **Time to detect:** — · **Time to stop:** — · **Live cutoff (users):** —

### Final Flagsmith Results
- Official Flagsmith warehouse results were not populated within this run window (Postgres read-only SQL metrics above reflect full live telemetry).

<sub>🌙 Nightwatch · Self-driving releases for Flagsmith</sub>
