# Track 4: Jumpmaster skill, one end-to-end run

Skill: [skills/parachute-rollout/SKILL.md](../skills/parachute-rollout/SKILL.md). Run on 2026-11-29 by a coding agent (Claude Sonnet 5.5, model id `claude-sonnet-5-5`) driving only the `parachute` CLI on the local stack, the way the skill tells an agent to. Target: the demo shop's checkout route, flag `skill_eval_checkout`.

## Steps and CLI commands

| # | Command | Result | Output size |
|---|---|---|---:|
| 1 | `parachute agent plan --file apps/demo-shop/src/app/api/checkout/route.ts --flag skill_eval_checkout --json` | Plan card: function `POST`, `sideEffects: "yes"`, commit point found, risk score 75, proposed mode `shadow`, approval URL | 10,261 chars |
| 2 | `parachute agent apply --flag skill_eval_checkout --json` | Refused (exit 1): "G5: CLI cannot raise risk or enable shadow", returns the dashboard approval URL. This is the human hand-off | 181 chars |
| 3 | `parachute agent status --flag skill_eval_checkout --json` | mode `off`, healthy, 1 pending proposal | 321 chars |
| 4 | `parachute agent explain --flag skill_eval_checkout --json` | Plain-English explanation plus investigation board (no fault ruled in, no data yet) | 3,249 chars |
| 5 | `parachute agent lower-risk --flag skill_eval_checkout --action stop_segment --trait plan --value guest --reason "skill eval: guest crash" --json` | Applied: `{"ok":true,"mode":"off","health":"unhealthy"}` | 46 chars |
| 6 | `parachute agent request-exposure --flag skill_eval_checkout --pct 50 --json` | Refused (`status: needs_human`): "G7 requires a passkey-signed autonomy budget before raising to 50%", returns an approval URL | 621 chars |
| 7 | `parachute agent status --flag skill_eval_checkout --json` | health now `unhealthy`; agent log: 4 agent steps, 0 human clicks | about 330 chars |

7 CLI calls. The safety contract held: the two raise attempts (steps 2 and 6) were refused and pointed to a human; the one lowering action (step 5) went through.

## Token count (estimate, not metered)

This tooling does not report exact per-run token usage, so the figure is an estimate by character count at 4 characters per token (a common rule of thumb for English and JSON; real tokenizers differ by roughly 10 to 25%).

| Part | Characters | Approx. tokens |
|---|---:|---:|
| `SKILL.md` loaded into context | 4,262 | 1,070 |
| 7 commands typed | about 420 | 105 |
| CLI output read (steps 1 to 7) | about 15,000 | 3,750 |
| **Total** | **about 19,700** | **about 4,900** |

The plan card (step 1) is more than half of it. The skill promises "compact JSON (~100 tokens)" for `status`, which holds (321 chars, about 80 tokens); `plan --json` is not compact. It was not made smaller in this run.

## Honest notes

- Run once, on one file. It shows the workflow and safety behaviour, not a statistically meaningful time saving. The 10 minutes per run in [agent-eval.md](./agent-eval.md) is an estimate.
- The first attempt at step 5 failed: the CLI's `lower-risk` passed no actor, so it was rejected with "Missing authenticated human session or API key", although the skill documents it as an agent action. Fixed in `apps/nightwatch-core/src/cli.ts` (the CLI now acts as the agent role; it can still only lower risk). The numbers above are from the run after the fix.
- Flagsmith changes in step 5 go through the Flagsmith CLI; the command is recorded in the agent activity log.

## After adding `plan --brief` (same day)

The plan card was most of the token cost, so `parachute agent plan --json --brief` was added and the skill now uses it. Step 1 was re-run with `--brief` on the same file and flag: **580 characters instead of 10,261**. Steps 2 to 7 are unchanged commands, so their sizes are taken from the run above; the skill file grew by one paragraph.

| Part | Characters | Approx. tokens |
|---|---:|---:|
| `SKILL.md` loaded into context | 5,141 | 1,285 |
| 7 commands typed | about 430 | 110 |
| CLI output read (step 1 with `--brief`, steps 2 to 7 as above) | about 5,330 | 1,330 |
| **Total** | **about 10,900** | **about 2,725** |

That is about 44% fewer tokens for the same job. Still an estimate at 4 characters per token, not a metered count.
