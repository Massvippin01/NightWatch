## 📋 Nightwatch Release Report — `new_checkout` (STOPPED)

**Summary:** Stopped `new_checkout` at Step 3/3 — protected **1,355** users (86.3% never saw the bug, ~**25** errors prevented).

- **Feature / Experiment:** `new_checkout` (#1) · mode: `autopilot` · outcome: **stopped**
- **GitHub Issue:** https://github.com/Massvippin01/Test/issues/65
- **Started:** `2026-11-27T18:10:27.198Z` · **Ended:** `2026-11-27T18:12:01.159Z`

### Timeline
- `2026-11-27T18:10:11.046Z` · **start** by `@cli` (cli) — Created experiment #1 at 0% rollout (steps=10,50,100)
- `2026-11-27T18:10:27.198Z` · **approve_plan:step1** by `@Massvippin01` (github) — reaction (admin, ship=ask)
- `2026-11-27T18:11:08.234Z` · **auto_advance:step2** by `@nightwatch-autopilot` (accelerator) — Control 56 (0 err, 17 chk) · Treatment 52 (0 err, 26 chk) · Hold 0.7m ≥ 0.5m · No brake alarm (Postgres verified telemetry)
- `2026-11-27T18:11:43.637Z` · **auto_advance:step3** by `@nightwatch-autopilot` (accelerator) — Control 56 (0 err, 17 chk) · Treatment 52 (0 err, 26 chk) · Hold 0.6m ≥ 0.5m · No brake alarm (Flagsmith official results)
- `2026-11-27T18:11:58.054Z` · **auto_kill** by `@nightwatch-autopilot` (brake) — KILL TRIGGERED [New error type]: New error type seen only in new version (4 users): RangeError: Loyalty tax bucket overflow for currency=JPY @ app/api/checkout/route.ts:68
- `2026-11-27T18:11:59.901Z` · **kill_verified_live** by `@nightwatch-probe` (brake) — Treatment stopped reaching live checkout in 0.29s

### Measured Numbers
| Metric | Current version | New version |
|---|---|---|
| Exposed users | 188 | 215 |
| Guardrail errors | 0 (0.0%) | 4 (1.9%) |
| Success checkouts | 60 (31.9%) | 99 (46.0%) |

- **Users protected:** 1,355 (86.3%) · **Est. errors prevented:** ~25
- **Time to detect:** 18.10 s · **Time to stop:** 0 ms · **Live cutoff (users):** 287 ms

### 🔎 Evidence

- **Detector triggered:** New error type — **New error type seen only in new version (4 users): RangeError: Loyalty tax bucket overflow for currency=JPY @ app/api/checkout/route.ts:68**
- **Latency (new vs current version):** p95 1 ms vs 1 ms (1.0×), mean 1 ms vs 1 ms
- **Top error messages (new version):**
  1. `RangeError: Loyalty tax bucket overflow for currency=JPY` — **4** (100%)
- **Most common code location:** `app/api/checkout/route.ts:68` (4/4, 100%) — `traits,`
- **Cohort breakdown (event traits):** 75% of errors: authenticated users (3/4); 25% guest users (1/4)
- **Error rate (current vs new version):** Current version **0%** (0/188) vs New version **1.9%** (4/215)
- **Error onset vs last ramp step:** -19.7s (before step start) relative to Step 3 (50% new version)

### Final Flagsmith Results
- No completed 5-minute Flagsmith metric evaluations recorded yet (see live Postgres counts above).

<sub>🌙 Nightwatch · Self-driving releases for Flagsmith</sub>
