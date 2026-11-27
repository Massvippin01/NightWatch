## 📋 Nightwatch Release Report — `new_checkout` (ABANDONED)

**Summary:** Abandoned `new_checkout` at Step 2/3 and reverted 100% of users to current version.

- **Feature / Experiment:** `new_checkout` (#1) · mode: `autopilot` · outcome: **abandoned**
- **GitHub Issue:** https://github.com/Massvippin01/Test/issues/70
- **Started:** `2026-11-27T18:31:34.970Z` · **Ended:** `2026-11-27T18:33:02.948Z`

### Timeline
- `2026-11-27T18:31:21.860Z` · **start** by `@cli` (cli) — Created experiment #1 at 0% rollout (steps=10,50,100)
- `2026-11-27T18:31:34.970Z` · **approve_plan:step1** by `@Massvippin01` (github) — reaction (admin, ship=ask)
- `2026-11-27T18:32:30.597Z` · **auto_advance:step2** by `@nightwatch-autopilot` (accelerator) — Control 72 (0 err, 32 chk) · Treatment 67 (0 err, 31 chk) · Hold 0.9m ≥ 0.5m · No brake alarm (Postgres verified telemetry)
- `2026-11-27T18:32:46.346Z` · **pause_checkout_drop** by `@nightwatch-brake` (brake) — Checkout completion dropped: 28.2% vs 48.9% (100% sure)
- `2026-11-27T18:33:01.635Z` · **abandon** by `@Massvippin01` (github) — comment (admin)

### Measured Numbers
| Metric | Current version | New version |
|---|---|---|
| Exposed users | 137 | 142 |
| Guardrail errors | 0 (0.0%) | 0 (0.0%) |
| Success checkouts | 67 (48.9%) | 40 (28.2%) |

- **Users protected:** 1,504 (91.4%) · **Est. errors prevented:** ~0
- **Time to detect:** — · **Time to stop:** — · **Live cutoff (users):** —

### Final Flagsmith Results
- No completed 5-minute Flagsmith metric evaluations recorded yet (see live Postgres counts above).

<sub>🌙 Nightwatch · Self-driving releases for Flagsmith</sub>
