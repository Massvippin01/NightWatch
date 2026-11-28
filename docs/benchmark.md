# NightWatch Live Benchmark Report (Phase 12D)

> **Generated:** 2026-11-28T13:29:10.888Z  
> **Config:** `AI_ENABLED=false`, `ROLLOUT_MODE=autopilot`, `AUTOPILOT_SHIP=auto`, `HOLD_MINUTES=0.35`, `BRAKE_INTERVAL_SECONDS=5`, `ACCELERATOR_INTERVAL_SECONDS=12`  
> **Total Live Runs:** 70 (50 bug trials + 20 healthy trials)

![NightWatch Benchmark Chart](./benchmark-chart.png)

## Executive Summary

- **Overall Bug Catch Rate:** **40/50** (80.0%) across 5 fault classes
- **Healthy False-Alarm Rate:** **0/20** (0.0%)
- **Partial-Rollback Share:** **3/50** (6.0%) of all bug runs · **3/10** (30.0%) of `ios-only` runs

## Bug Scenarios: Preflight ON vs Preflight OFF

| Scenario | Mode | Caught | Caught By (Preflight / Live) | Median Detect | Worst Detect | Median Users Harmed | Max Users Harmed | Partial Rollback |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Guest crash** | Preflight ON | 5/5 | 5 pre / 0 live | 17.8s | 19.0s | **0** | **0** | 0/5 |
| Guest crash | Preflight OFF | 5/5 | 0 pre / 5 live | 78.8s | 81.3s | 8 | 12 | 0/5 |
| **Rare new error** | Preflight ON | 5/5 | 0 pre / 5 live | 14.9s | 19.1s | **4** | **4** | 0/5 |
| Rare new error | Preflight OFF | 5/5 | 0 pre / 5 live | 16.3s | 18.2s | 4 | 4 | 0/5 |
| **iOS-only bug** | Preflight ON | 3/5 | 0 pre / 3 live | 21.7s | 21.8s | **13** | **24** | 1/5 |
| iOS-only bug | Preflight OFF | 5/5 | 0 pre / 5 live | 21.7s | 27.2s | 13 | 19 | 2/5 |
| **Latency regression (slow)** | Preflight ON | 5/5 | 0 pre / 5 live | 26.0s | 26.6s | **0** | **0** | 0/5 |
| Latency regression (slow) | Preflight OFF | 5/5 | 0 pre / 5 live | 23.4s | 26.9s | 0 | 0 | 0/5 |
| **Conversion drop (wrong-price)** | Preflight ON | 1/5 | 0 pre / 1 live | 21.2s | 21.2s | **0** | **0** | 0/5 |
| Conversion drop (wrong-price) | Preflight OFF | 1/5 | 0 pre / 1 live | 20.0s | 20.0s | 0 | 0 | 0/5 |

## Healthy Baseline (False-Alarm Test)

| Scenario | Runs | False Alarms | Shipped Cleanly | Preflight Status |
| :--- | :---: | :---: | :---: | :---: |
| **Healthy (normal)** | 20 | **0/20** | 20/20 | Preflight ON |

## Honest Analysis: Preflight vs Live Detection Boundaries

- **Deterministic crash (`guest-crash`):** Preflight ON caught **5/5** before Step 1 with **max 0 real users harmed**, whereas Preflight OFF caught **5/5** in production with **8 median / 12 max real users harmed**.
- **Behavioral / runtime / statistical faults (`rare-new-error`, `ios-only`, `slow`, `wrong-price`):** With synthetic smoke flows, Preflight caught **0/20** before Step 1 (passing the generic smoke probe by design on non-crash/statistical regressions); live NightWatch detectors then caught **14/20** in the Preflight-ON runs.

### Recorded Bug Misses

- `ios-only__pf-on__r2`: outcome=`completed`, harmed=15, notes=Missed iOS regression
- `ios-only__pf-on__r3`: outcome=`completed`, harmed=12, notes=Missed iOS regression
- `wrong-price__pf-on__r1`: outcome=`completed`, harmed=0, notes=Missed bug and shipped
- `wrong-price__pf-on__r2`: outcome=`completed`, harmed=0, notes=Missed bug and shipped
- `wrong-price__pf-on__r3`: outcome=`completed`, harmed=0, notes=Missed bug and shipped
- `wrong-price__pf-on__r4`: outcome=`completed`, harmed=0, notes=Missed bug and shipped
- `wrong-price__pf-off__r1`: outcome=`completed`, harmed=0, notes=Missed bug and shipped
- `wrong-price__pf-off__r2`: outcome=`completed`, harmed=0, notes=Missed bug and shipped
- `wrong-price__pf-off__r4`: outcome=`completed`, harmed=0, notes=Missed bug and shipped
- `wrong-price__pf-off__r5`: outcome=`completed`, harmed=0, notes=Missed bug and shipped

## Raw Per-Run Ledger

<details>
<summary>Click to expand all 70 measured runs</summary>

| Run ID | Scenario | Preflight | Outcome | Caught By | Detect Time | Users Harmed | Protected | Notes |
| :--- | :--- | :---: | :--- | :--- | :---: | :---: | :---: | :--- |
| `guest-crash__pf-on__r1` | guest-crash | ON | blocked | preflight | 19.0s | 0 | 0 | Preflight: 4 groups tested · ❌ guest users: crash at route.ts:149 · Release blocked · 0 real users affected |
| `guest-crash__pf-on__r2` | guest-crash | ON | blocked | preflight | 17.3s | 0 | 0 | Preflight: 4 groups tested · ❌ guest users: crash at route.ts:149 · Release blocked · 0 real users affected |
| `guest-crash__pf-on__r3` | guest-crash | ON | blocked | preflight | 18.5s | 0 | 0 | Preflight: 4 groups tested · ❌ guest users: crash at route.ts:149 · Release blocked · 0 real users affected |
| `guest-crash__pf-on__r4` | guest-crash | ON | blocked | preflight | 17.8s | 0 | 0 | Preflight: 4 groups tested · ❌ guest users: crash at route.ts:149 · Release blocked · 0 real users affected |
| `guest-crash__pf-on__r5` | guest-crash | ON | blocked | preflight | 17.0s | 0 | 0 | Preflight: 4 groups tested · ❌ guest users: crash at route.ts:149 · Release blocked · 0 real users affected |
| `guest-crash__pf-off__r1` | guest-crash | OFF | killed | live_brake | 81.3s | 6 | 245 | Live brake stopped rollout (New error type) |
| `guest-crash__pf-off__r2` | guest-crash | OFF | killed | live_brake | 77.5s | 12 | 319 | Live brake stopped rollout (New error type) |
| `guest-crash__pf-off__r3` | guest-crash | OFF | killed | live_brake | 78.8s | 9 | 291 | Live brake stopped rollout (New error type) |
| `guest-crash__pf-off__r4` | guest-crash | OFF | killed | live_brake | 78.8s | 6 | 421 | Live brake stopped rollout (New error type) |
| `guest-crash__pf-off__r5` | guest-crash | OFF | killed | live_brake | 78.8s | 8 | 181 | Live brake stopped rollout (New error type) |
| `rare-new-error__pf-on__r1` | rare-new-error | ON | killed | live_brake | 17.3s | 4 | 1547 | Caught by New error type |
| `rare-new-error__pf-on__r2` | rare-new-error | ON | killed | live_brake | 19.1s | 4 | 1607 | Caught by New error type |
| `rare-new-error__pf-on__r3` | rare-new-error | ON | killed | live_brake | 14.9s | 4 | 1516 | Caught by New error type |
| `rare-new-error__pf-on__r4` | rare-new-error | ON | killed | live_brake | 14.9s | 4 | 1551 | Caught by New error type |
| `rare-new-error__pf-on__r5` | rare-new-error | ON | killed | live_brake | 14.9s | 4 | 1719 | Caught by New error type |
| `rare-new-error__pf-off__r1` | rare-new-error | OFF | killed | live_brake | 17.0s | 4 | 1623 | Caught by New error type |
| `rare-new-error__pf-off__r2` | rare-new-error | OFF | killed | live_brake | 15.6s | 4 | 1590 | Caught by New error type |
| `rare-new-error__pf-off__r3` | rare-new-error | OFF | killed | live_brake | 14.5s | 4 | 1597 | Caught by New error type |
| `rare-new-error__pf-off__r4` | rare-new-error | OFF | killed | live_brake | 18.2s | 4 | 1619 | Caught by New error type |
| `rare-new-error__pf-off__r5` | rare-new-error | OFF | killed | live_brake | 16.3s | 4 | 1550 | Caught by New error type |
| `ios-only__pf-on__r1` | ios-only | ON | killed | live_brake | 21.8s | 13 | 1683 | Full stop instead of partial rollback (Overall error rate) |
| `ios-only__pf-on__r2` | ios-only | ON | completed | none | — | 15 | 1550 | Missed iOS regression |
| `ios-only__pf-on__r3` | ios-only | ON | completed | none | — | 12 | 1508 | Missed iOS regression |
| `ios-only__pf-on__r4` | ios-only | ON | killed | live_brake | 21.7s | 11 | 1560 | Full stop instead of partial rollback (Overall error rate) |
| `ios-only__pf-on__r5` | ios-only | ON | partial_rollback_shipped | partial_rollback | 19.9s | 24 | 1675 | Partial rollback stopped mobile_ios; healthy cohorts shipped |
| `ios-only__pf-off__r1` | ios-only | OFF | partial_rollback_shipped | partial_rollback | 20.3s | 19 | 1808 | Partial rollback stopped mobile_ios; healthy cohorts shipped |
| `ios-only__pf-off__r2` | ios-only | OFF | killed | live_brake | 21.7s | 10 | 1536 | Full stop instead of partial rollback (New error type) |
| `ios-only__pf-off__r3` | ios-only | OFF | killed | live_brake | 21.3s | 13 | 1783 | Full stop instead of partial rollback (Overall error rate) |
| `ios-only__pf-off__r4` | ios-only | OFF | killed | live_brake | 21.7s | 13 | 1617 | Full stop instead of partial rollback (Overall error rate) |
| `ios-only__pf-off__r5` | ios-only | OFF | partial_rollback_shipped | partial_rollback | 27.2s | 16 | 1905 | Partial rollback stopped mobile_ios; healthy cohorts shipped |
| `slow__pf-on__r1` | slow | ON | killed | live_brake | 26.0s | 0 | 1567 | Caught by Latency regression (p95) |
| `slow__pf-on__r2` | slow | ON | killed | live_brake | 26.4s | 0 | 1583 | Caught by Latency regression (p95) |
| `slow__pf-on__r3` | slow | ON | killed | live_brake | 24.2s | 0 | 1580 | Caught by Latency regression (p95) |
| `slow__pf-on__r4` | slow | ON | killed | live_brake | 24.5s | 0 | 1577 | Caught by Latency regression (p95) |
| `slow__pf-on__r5` | slow | ON | killed | live_brake | 26.6s | 0 | 1623 | Caught by Latency regression (p95) |
| `slow__pf-off__r1` | slow | OFF | killed | live_brake | 22.2s | 0 | 1560 | Caught by Latency regression (p95) |
| `slow__pf-off__r2` | slow | OFF | killed | live_brake | 26.9s | 0 | 1526 | Caught by Latency regression (p95) |
| `slow__pf-off__r3` | slow | OFF | killed | live_brake | 24.5s | 0 | 1535 | Caught by Latency regression (p95) |
| `slow__pf-off__r4` | slow | OFF | killed | live_brake | 23.4s | 0 | 1530 | Caught by Latency regression (p95) |
| `slow__pf-off__r5` | slow | OFF | killed | live_brake | 22.7s | 0 | 1586 | Caught by Latency regression (p95) |
| `wrong-price__pf-on__r1` | wrong-price | ON | completed | none | — | 0 | 1723 | Missed bug and shipped |
| `wrong-price__pf-on__r2` | wrong-price | ON | completed | none | — | 0 | 1748 | Missed bug and shipped |
| `wrong-price__pf-on__r3` | wrong-price | ON | completed | none | — | 0 | 1753 | Missed bug and shipped |
| `wrong-price__pf-on__r4` | wrong-price | ON | completed | none | — | 0 | 1738 | Missed bug and shipped |
| `wrong-price__pf-on__r5` | wrong-price | ON | paused | live_dropoff_pause | 21.2s | 0 | 1757 | Paused on checkout_drop -> /abandon |
| `wrong-price__pf-off__r1` | wrong-price | OFF | completed | none | — | 0 | 1658 | Missed bug and shipped |
| `wrong-price__pf-off__r2` | wrong-price | OFF | completed | none | — | 0 | 1703 | Missed bug and shipped |
| `wrong-price__pf-off__r3` | wrong-price | OFF | paused | live_dropoff_pause | 20.0s | 0 | 1734 | Paused on checkout_drop -> /abandon |
| `wrong-price__pf-off__r4` | wrong-price | OFF | completed | none | — | 0 | 1646 | Missed bug and shipped |
| `wrong-price__pf-off__r5` | wrong-price | OFF | completed | none | — | 0 | 1694 | Missed bug and shipped |
| `healthy__pf-on__r1` | healthy | ON | completed | none | — | 0 | 1919 | Shipped 100% cleanly |
| `healthy__pf-on__r2` | healthy | ON | completed | none | — | 0 | 1849 | Shipped 100% cleanly |
| `healthy__pf-on__r3` | healthy | ON | completed | none | — | 0 | 1845 | Shipped 100% cleanly |
| `healthy__pf-on__r4` | healthy | ON | completed | none | — | 0 | 1910 | Shipped 100% cleanly |
| `healthy__pf-on__r5` | healthy | ON | completed | none | — | 0 | 1894 | Shipped 100% cleanly |
| `healthy__pf-on__r6` | healthy | ON | completed | none | — | 0 | 1790 | Shipped 100% cleanly |
| `healthy__pf-on__r7` | healthy | ON | completed | none | — | 0 | 1763 | Shipped 100% cleanly |
| `healthy__pf-on__r8` | healthy | ON | completed | none | — | 0 | 1761 | Shipped 100% cleanly |
| `healthy__pf-on__r9` | healthy | ON | completed | none | — | 0 | 1862 | Shipped 100% cleanly |
| `healthy__pf-on__r10` | healthy | ON | completed | none | — | 0 | 1863 | Shipped 100% cleanly |
| `healthy__pf-on__r11` | healthy | ON | completed | none | — | 0 | 1904 | Shipped 100% cleanly |
| `healthy__pf-on__r12` | healthy | ON | completed | none | — | 0 | 1867 | Shipped 100% cleanly |
| `healthy__pf-on__r13` | healthy | ON | completed | none | — | 0 | 1860 | Shipped 100% cleanly |
| `healthy__pf-on__r14` | healthy | ON | completed | none | — | 0 | 1680 | Shipped 100% cleanly |
| `healthy__pf-on__r15` | healthy | ON | completed | none | — | 0 | 1762 | Shipped 100% cleanly |
| `healthy__pf-on__r16` | healthy | ON | completed | none | — | 0 | 1913 | Shipped 100% cleanly |
| `healthy__pf-on__r17` | healthy | ON | completed | none | — | 0 | 1909 | Shipped 100% cleanly |
| `healthy__pf-on__r18` | healthy | ON | completed | none | — | 0 | 1955 | Shipped 100% cleanly |
| `healthy__pf-on__r19` | healthy | ON | completed | none | — | 0 | 1753 | Shipped 100% cleanly |
| `healthy__pf-on__r20` | healthy | ON | completed | none | — | 0 | 1818 | Shipped 100% cleanly |

</details>
