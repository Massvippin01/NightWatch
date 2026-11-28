## 📋 Nightwatch Release Report — `new_checkout` (STOPPED)

**Summary:** Stopped `new_checkout` at Step 1/3 — protected **1,772** users (94.8% never saw the bug, ~**325** errors prevented).

- **Feature / Experiment:** `new_checkout` (#1) · mode: `autopilot` · outcome: **stopped**
- **GitHub Issue:** https://github.com/Massvippin01/Test/issues/94
- **Started:** `2026-11-28T05:53:22.941Z` · **Ended:** `2026-11-28T05:55:13.795Z`

### Timeline
- `2026-11-28T05:52:51.555Z` · **start** by `@cli` (cli) — Created experiment #1 at 0% rollout (steps=10,50,100)
- `2026-11-28T05:53:23.236Z` · **approve_plan:step1** by `@Massvippin01` (github) — comment (admin, ship=ask)
- `2026-11-28T05:55:10.521Z` · **auto_kill** by `@nightwatch-autopilot` (brake) — KILL TRIGGERED [Browser JS errors (source=browser)]: New error type (browser JS) seen only in new version (18 users): TypeError: Cannot read properties of undefined (reading 'mount') @ app/components/CheckoutSubmitButton.tsx:48
- `2026-11-28T05:55:12.086Z` · **kill_verified_live** by `@nightwatch-probe` (brake) — Treatment stopped reaching live checkout in 1.26s

### Measured Numbers
| Metric | Current version | New version |
|---|---|---|
| Exposed users | 103 | 98 |
| Guardrail errors | 0 (0.0%) | 18 (18.4%) |
| Success checkouts | 45 (43.7%) | 41 (41.8%) |

- **Users protected:** 1,772 (94.8%) · **Est. errors prevented:** ~325
- **Time to detect:** 16.89 s · **Time to stop:** 0 ms · **Live cutoff (users):** 1.26 s

### 🔎 Evidence

- **Detector triggered:** Browser JS errors (source=browser) — **New error type (browser JS) seen only in new version (18 users): TypeError: Cannot read properties of undefined (reading 'mount') @ app/components/CheckoutSubmitButton.tsx:48**
- **Latency (new vs current version):** p95 1 ms vs 1 ms (1.0×), mean 1 ms vs 1 ms
- **Top error messages (new version):**
  1. `TypeError: Cannot read properties of undefined (reading 'mount')` — **18** (100%)
- **Most common code location:** `app/components/CheckoutSubmitButton.tsx:48` (18/18, 100%)
- **Cohort breakdown (event traits):** 77.8% of errors: authenticated users (14/18); 22.2% guest users (4/18)
- **Error rate (current vs new version):** Current version **0%** (0/103) vs New version **18.4%** (18/98)
- **Error onset vs last ramp step:** +1m 14s (after step start) relative to Step 1 (5% new version)

### Final Flagsmith Results
- No completed 5-minute Flagsmith metric evaluations recorded yet (see live Postgres counts above).

<sub>🌙 Nightwatch · Self-driving releases for Flagsmith</sub>
