## 📋 Nightwatch Release Report — `new_checkout` (SHIPPED)

**Summary:** Shipped `new_checkout` cleanly to 100% of users at Step 3/3 (New version errors 0.0% vs Current version 0.0%; 226 exposed users).

- **Feature / Experiment:** `new_checkout` (#1) · mode: `guarded` · outcome: **shipped**
- **GitHub Issue:** https://github.com/Massvippin01/Test/issues/85
- **Started:** `2026-11-28T05:18:32.476Z` · **Ended:** `2026-11-28T05:20:59.916Z`

### Timeline
- `2026-11-28T05:18:12.754Z` · **start** by `@cli` (cli) — Created experiment #1 at 0% rollout (steps=10,50,100)
- `2026-11-28T05:18:33.387Z` · **approve:stage1** by `@Massvippin01` (github) — internal (is_internal=true, hold 1m, approval: human) · reaction (admin)
- `2026-11-28T05:18:52.612Z` · **approve:stage2** by `@Massvippin01` (github) — 10% rollout (5% new version, hold 1m, approval: human) · comment (admin)
- `2026-11-28T05:20:05.991Z` · **approve:stage3** by `@Massvippin01` (github) — 50% rollout (25% new version, hold 1m, approval: human) · comment (admin)
- `2026-11-28T05:20:23.525Z` · **approve:stage4** by `@Massvippin01` (github) — 100% rollout (50% new version, hold 1m, approval: human) · comment (admin)
- `2026-11-28T05:20:43.666Z` · **ship** by `@Massvippin01` (github) — comment (admin)
- `2026-11-28T05:20:58.985Z` · **cleanup_pr** by `@nightwatch` (system) — Opened draft cleanup PR #86 (https://github.com/Massvippin01/Test/pull/86) — never auto-merges

### Measured Numbers
| Metric | Current version | New version |
|---|---|---|
| Exposed users | 109 | 117 |
| Guardrail errors | 0 (0.0%) | 0 (0.0%) |
| Success checkouts | 49 (45.0%) | 63 (53.8%) |

- **Users protected:** 1,436 (92.5%) · **Est. errors prevented:** ~0
- **Time to detect:** — · **Time to stop:** — · **Live cutoff (users):** —

### Audience & Targeting
- **Stages:** 1. internal (is_internal=true) → 2. 10% → 3. 50% → 4. 100% [current]

### PR Risk Check
- **Level:** **High** (score 8)
- **Reasons:** Touched sensitive path(s): src/billing/complex_switch.ts, src/checkout/pricing.ts; Large change (258 lines changed); No test files modified
- **Policy applied:** Switched to guarded mode (human approves every step); Increased hold time to 1 min per stage; Added internal users stage first (is_internal=true)

### Cleanup Draft PR
- **PR:** [#86](https://github.com/Massvippin01/Test/pull/86) (`nightwatch/cleanup-new_checkout-1795843252827`)
- **Flagsmith archive:** pending merge

### Final Flagsmith Results
- No completed 5-minute Flagsmith metric evaluations recorded yet (see live Postgres counts above).

<sub>🌙 Nightwatch · Self-driving releases for Flagsmith</sub>
