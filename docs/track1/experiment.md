# Track 1: one real Flagsmith Experimentation test

## Run 2 (pre-registered, the one to judge)

**Plan first.** Before running, we committed [plan.md](./plan.md): hypothesis, metrics, a sample size from a power calculation (550 users per arm to detect 30% to 38% at 5% significance and 80% power; we chose 1,400 users, about 89% power), and the decision rule. The git history shows the plan commit before the results commit. Run 1 (below) was completed in Flagsmith with the decision "keep control" before run 2 started, because Flagsmith allows one active experiment per flag.

**Result, as computed by Flagsmith** (experiment 9, raw output in [results-run2.json](./results-run2.json)):

| Metric | Control | Treatment | Flagsmith inference | Pre-registered rule | Outcome |
|---|---|---|---|---|---|
| Users | 712 | 688 | split check: chi-square p = 0.52, no sample-ratio mismatch | | OK |
| `checkout` (primary) | 207 (29.1%) | 258 (37.5%) | lift **+29.0%**, 95% interval **+9.6% to +48.3%**, chance to win **99.8%** | chance to win at least 95% and interval excludes zero | **Pass** |
| `parachute` (guardrail) | 4 (0.56%) | 1 (0.15%) | too few events for inference | treatment under 2% | **Pass** |
| `mismatch` (guardrail) | 0 (0%) | 14 (**2.03%**, 95% interval 1.2% to 3.4%) | too few events for inference | treatment under 2% | **Fail** |

**Decision, by the rule fixed in advance: keep the current pricing and investigate the mismatches.** The new pricing clearly sells more, but in 2% of treatment users the new price differs from what the old code would charge for the same cart. A conversion win does not settle whether those prices are correct.

**Reading it honestly**
- The traffic is simulated. The simulated mismatch rate is 1.5%, under our threshold; the observed 2.03% is sampling noise pushing it over. We apply the rule to what we observed, as we said we would, and do not change the threshold after seeing the data.
- The next step is exactly what Parachute is for: run `pricing_v2` in shadow mode, group the mismatching carts, fix or accept them, then re-test. Shipping would mean raising exposure, which needs a human passkey.
- Experiment 9 is left running so the result can be shown in the Flagsmith UI; completing it with "keep control" is the human's click.

---

## Run 1 (exploratory, underpowered)

Run on 2026-11-29 on the local self-hosted Flagsmith stack (Docker Compose, Flagsmith with the task processor running). Script: [scripts/track1-experiment.ts](../../scripts/track1-experiment.ts). Raw Flagsmith output: [results.json](./results.json).

**The traffic is simulated.** A seeded script (seed 20261129) assigns 400 synthetic users through the real Flagsmith Node SDK (`getExperimentFlag`) and emits events with `trackEvent`. The conversion and failure rates below are chosen by the script, not measured from real shoppers. What is real is Flagsmith's assignment, event storage and results computation.

### Hypothesis

The new pricing raises checkout completion without raising failures.

### Setup

| Item | Value |
|---|---|
| Flag | `pc_pricing_v2` (Parachute companion-style flag) with one keyed multivariate option `treatment` |
| Variants | `control` = current pricing, `treatment` = new pricing |
| Split | 50 / 50, 100% of users in the experiment |
| Primary metric | `checkout` (occurrence, direction up) |
| Guardrail metrics | `parachute` (a parachute opened, direction down) and `mismatch` (shadow mismatch, direction down) |
| Experiment | id 2, started through the Flagsmith API (via the Flagsmith CLI) |

Simulated ground truth used by the script: checkout 30% (control) vs 38% (treatment); parachute 0.5% in both; mismatch 0% (control) vs 1.5% (treatment).

### Results (as computed by Flagsmith, not final)

| Metric | Control | Treatment | Flagsmith inference |
|---|---|---|---|
| Users exposed | 210 | 190 | no sample-ratio mismatch value yet |
| `checkout` (primary) | 69 / 210 (32.9%) | 78 / 190 (41.1%) | lift +24.9%, 95% interval -7.3% to +57.2%, chance to win 93.5% |
| `parachute` (guardrail) | 0 / 210 | 1 / 190 | too few events for inference |
| `mismatch` (guardrail) | 0 / 210 | 2 / 190 | too few events for inference |

### Reading it honestly

- The treatment looks better on checkout (chance to win 93.5%), but the interval includes zero, so this is **not** a significant win at the 95% level. The sample is small (400 users). We did not add users until it turned significant.
- The guardrails show 1 and 2 events in the treatment and none in control. With counts this small Flagsmith gives no inference, so "without raising failures" is **not established**; it is only not contradicted.
- Completed in Flagsmith later the same day with the decision "keep control", so that the pre-registered run 2 could start (one active experiment per flag).
- Flagsmith UI screenshots were not captured in this run (the UI needs a login that was left to the human). The numbers above come from the Flagsmith results API.

### Friction hit

- `results/refresh/` is rate limited to once per 5 minutes.
- Results stay empty until the task processor container is running; with only the API container up, the refresh was accepted but nothing was computed.
