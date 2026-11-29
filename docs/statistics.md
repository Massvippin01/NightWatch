# Always-Valid Sequential Rate Monitoring (`docs/statistics.md`)

Parachute replaces fixed-threshold rate checks (`ratePct > regressionRatePct`) in `apps/nightwatch-core/src/parachute/brain.ts` with an **Anytime-Valid Mixture SPRT supermartingale** (`alwaysValidRateTest` in `packages/stats/src/index.ts`).

Because `brain.ts` inspects live error rates on every ingest batch, naive fixed-horizon z-tests or unadjusted percentage rules suffer severe alpha inflation under continuous peeking. Under $H_0: p \le p_0$, the mixture likelihood ratio $E_n$ over $(p_0, 1]$ is a nonnegative supermartingale with $\mathbb{E}[E_\tau] \le 1$ at arbitrary stopping times $\tau$, guaranteeing $\mathbb{P}(\exists n \ge 1 : E_n \ge 1/\alpha) \le \alpha$ by Ville's inequality.

## Simulation Results (1,000 Healthy Runs, Checked Every Event $n=1\dots 500$)

| Scenario | True Rate | Null Cap $p_0$ | Target $\alpha$ | SPRT False Alarms ($/1000$) | Observed False-Alarm Rate | Naive Fixed-Z False Alarms ($/1000$) |
|---|---:|---:|---:|---:|---:|---:|
| Boundary healthy | 5.0% | 5.0% | 0.01 | 9 | **0.90%** (<= 1.0%) | 141 (14.10%) |
| Boundary healthy ($\alpha=0.05$) | 5.0% | 5.0% | 0.05 | 27 | **2.70%** (<= 5.0%) | 305 (30.50%) |
| Strict healthy ($p=3\% < 5\%$) | 3.0% | 5.0% | 0.01 | 2 | **0.20%** (<= 1.0%) | 17 (1.70%) |

## True Regression Detection Power ($p = 20\%$ vs $p_0 = 5\%$, $\alpha = 0.01$, 200 Runs)

- Detected: **200/200** (100.0%)
- Mean events to alarm: **42.7** events

Generated from `scripts/generate_w3_statistics.mjs` using `@parachute-dev/stats`.
