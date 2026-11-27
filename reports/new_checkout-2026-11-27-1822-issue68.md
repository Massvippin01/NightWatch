## 📋 Nightwatch Release Report — `new_checkout` (ABANDONED)

**Summary:** Abandoned `new_checkout` at Step 2/3 and reverted 100% of users to current version.

- **Feature / Experiment:** `new_checkout` (#1) · mode: `autopilot` · outcome: **abandoned**
- **GitHub Issue:** https://github.com/Massvippin01/Test/issues/68
- **Started:** `2026-11-27T18:21:17.219Z` · **Ended:** `2026-11-27T18:22:47.179Z`

### Timeline
- `2026-11-27T18:21:03.945Z` · **start** by `@cli` (cli) — Created experiment #1 at 0% rollout (steps=10,50,100)
- `2026-11-27T18:21:17.219Z` · **approve_plan:step1** by `@Massvippin01` (github) — reaction (admin, ship=ask)
- `2026-11-27T18:22:13.383Z` · **auto_advance:step2** by `@nightwatch-autopilot` (accelerator) — Control 66 (0 err, 28 chk) · Treatment 60 (0 err, 24 chk) · Hold 0.9m ≥ 0.5m · No brake alarm (Postgres verified telemetry)
- `2026-11-27T18:22:30.500Z` · **pause_checkout_drop** by `@nightwatch-brake` (brake) — Checkout completion dropped: 17.8% vs 52.3% (100% sure)
- `2026-11-27T18:22:45.820Z` · **abandon** by `@Massvippin01` (github) — comment (admin)

### Measured Numbers
| Metric | Current version | New version |
|---|---|---|
| Exposed users | 149 | 157 |
| Guardrail errors | 0 (0.0%) | 0 (0.0%) |
| Success checkouts | 78 (52.3%) | 28 (17.8%) |

- **Users protected:** 1,513 (90.6%) · **Est. errors prevented:** ~0
- **Time to detect:** — · **Time to stop:** — · **Live cutoff (users):** —

### Final Flagsmith Results
- No completed 5-minute Flagsmith metric evaluations recorded yet (see live Postgres counts above).

<sub>🌙 Nightwatch · Self-driving releases for Flagsmith</sub>
