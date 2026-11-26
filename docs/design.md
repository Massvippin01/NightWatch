# Nightwatch Architecture & Design

## Dual-Speed Safety Loop: Brake Fast, Accelerate Carefully

```
Flagsmith Postgres (events) ──(30s parameterised SQL, nightwatch_readonly)──▶ Brake Rules
                                                                                 │
   ┌─────────────────────────────────────────────────────────────────────────────┘
   ▼
[Kill / Pause / SRM / Not-Your-Fault] ──(flagsmith CLI)──▶ Flagsmith API ──(2s SDK poll)──▶ App

Flagsmith Task Processor ──(5m results/refresh + GET results)──▶ Accelerator Rules
                                                                       │
                                              Human 👍 / 👎 via GitHub ◀──┘
```

## False-Positive Shields
1. **5-Gate Kill Rule**: Requires `>= 50` exposed/variant, `>= 5` treatment errors, `>= 1.5x` control error rate, `>= 95%` Bayesian confidence, and `2/2` consecutive checks.
2. **Not-Your-Fault Platform Shield**: If Control's error rate spikes `>= 3x` its rollout baseline in the latest 2 windows, Nightwatch pauses rather than killing the feature.
3. **Sample Ratio Mismatch (SRM) Alarm**: Pauses when total identities `>= 100` and chi-squared `srm_p_value < 0.001`.
4. **Checkout Drop Guard**: Pauses for human review on statistically significant conversion drops (never auto-kills on conversion alone).

## Prior Art & Credits
- **Statistical Engine**: Direct TypeScript port of Flagsmith's Python `api/experimentation/stats.py` (`compare_to_control`, `srm_p_value`) verified against 13 Python parity fixtures, extended with closed-form `Beta(1, 1)` zero-control inference in `rules.ts`.
- **Progressive Delivery Design**: Inspired by **Flagger**, **Argo Rollouts**, and **Kayenta** (canary analysis, automated rollback gates, and metric-driven progressive promotion). All implementation code in Nightwatch is original.
