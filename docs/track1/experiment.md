# Track 1: one real Flagsmith Experimentation test

Run on 2026-11-29 on the local self-hosted Flagsmith stack (Docker Compose, Flagsmith with the task processor running). Script: [scripts/track1-experiment.ts](../../scripts/track1-experiment.ts). Raw Flagsmith output: [results.json](./results.json).

**The traffic is simulated.** A seeded script (seed 20261129) assigns 400 synthetic users through the real Flagsmith Node SDK (`getExperimentFlag`) and emits events with `trackEvent`. The conversion and failure rates below are chosen by the script, not measured from real shoppers. What is real is Flagsmith's assignment, event storage and results computation.

## Hypothesis

The new pricing raises checkout completion without raising failures.

## Setup

| Item | Value |
|---|---|
| Flag | `pc_pricing_v2` (Parachute companion-style flag) with one keyed multivariate option `treatment` |
| Variants | `control` = current pricing, `treatment` = new pricing |
| Split | 50 / 50, 100% of users in the experiment |
| Primary metric | `checkout` (occurrence, direction up) |
| Guardrail metrics | `parachute` (a parachute opened, direction down) and `mismatch` (shadow mismatch, direction down) |
| Experiment | id 2, started through the Flagsmith API (via the Flagsmith CLI) |

Simulated ground truth used by the script: checkout 30% (control) vs 38% (treatment); parachute 0.5% in both; mismatch 0% (control) vs 1.5% (treatment).

## Results (as computed by Flagsmith, not final)

| Metric | Control | Treatment | Flagsmith inference |
|---|---|---|---|
| Users exposed | 210 | 190 | no sample-ratio mismatch value yet |
| `checkout` (primary) | 69 / 210 (32.9%) | 78 / 190 (41.1%) | lift +24.9%, 95% interval -7.3% to +57.2%, chance to win 93.5% |
| `parachute` (guardrail) | 0 / 210 | 1 / 190 | too few events for inference |
| `mismatch` (guardrail) | 0 / 210 | 2 / 190 | too few events for inference |

## Reading it honestly

- The treatment looks better on checkout (chance to win 93.5%), but the interval includes zero, so this is **not** a significant win at the 95% level. The sample is small (400 users). We did not add users until it turned significant.
- The guardrails show 1 and 2 events in the treatment and none in control. With counts this small Flagsmith gives no inference, so "without raising failures" is **not established**; it is only not contradicted.
- The experiment is left running, not completed, and no rollout decision was made.
- Flagsmith UI screenshots were not captured in this run (the UI needs a login that was left to the human). The numbers above come from the Flagsmith results API.

## Friction hit

- `results/refresh/` is rate limited to once per 5 minutes.
- Results stay empty until the task processor container is running; with only the API container up, the refresh was accepted but nothing was computed.
