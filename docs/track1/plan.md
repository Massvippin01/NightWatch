# Track 1, run 2: pre-registered plan

Written and committed **before** run 2 started, so the git history shows the plan was fixed first. Run 1 (400 users, [experiment.md](./experiment.md)) was underpowered: it could not detect the effect it was looking for, which is why it ended "not significant". Run 2 fixes the sample size up front instead of adding users until something turns significant.

## Question

Does the new pricing (`pc_pricing_v2`, variant `treatment`) raise checkout completion without raising failures?

## Design

| Item | Value |
|---|---|
| Flag | `pc_pricing_v2`, Flagsmith multivariate, variants `control` (current pricing) and `treatment` (new pricing) |
| Assignment | Flagsmith Experimentation, 50 / 50, 100% of users enrolled, via the Node SDK `getExperimentFlag` |
| Primary metric | `checkout` events per user (occurrence, expected to increase) |
| Guardrails | `parachute` (the old code had to rescue a request) and `mismatch` (shadow mismatch), expected not to increase |
| Traffic | Simulated, seeded (seed 20261129): 1,400 synthetic users, events sent through the real SDK `trackEvent`. The simulated true rates are the same as run 1: checkout 30% vs 38%, parachute 0.5% vs 0.5%, mismatch 0% vs 1.5% |

## Sample size

To detect a lift from 30% to 38% checkout (8 points absolute) with a two-sided 5% significance level and 80% power, a two-proportion test needs **550 users per arm (1,100 total)**. We run **1,400** (power about 89%) so an uneven split still leaves enough in each arm. The number is fixed now and will not be changed after looking at results.

## Decision rule (fixed now)

1. **Ship the new pricing** only if both hold:
   - Primary: Flagsmith reports chance to win of at least 95% for `checkout` **and** a 95% interval for the lift that excludes zero.
   - Guardrails: each guardrail rate in `treatment` stays under **2% of users**. These events are too rare for a powered test at this size, so we use a fixed threshold, not inference.
2. If the primary fails, **keep current pricing**.
3. If the primary passes but a guardrail fails, **keep current pricing and investigate** the guardrail.
4. Shipping means raising exposure on the flag, which in Parachute always needs a human passkey (the agent cannot do it alone).

## What is real and what is not

Real: Flagsmith's assignment, the events stored by Flagsmith, and the results Flagsmith computes. Simulated: the users and their behaviour (allowed by the Track 1 rules). Results are copied from the Flagsmith results API into `results-run2.json` without editing.
