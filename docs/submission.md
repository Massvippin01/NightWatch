# Toggle Wars submission: ready-to-paste answers

Every number below is from this repo and can be reproduced (commands in the README). Placeholders in square brackets are filled by the human at submission time. Nothing has been submitted.

---

## Project title

Parachute: Every Flagsmith flag gets a parachute

## Tracks

- Track 2: AI Agents and Feature Flags (main track)
- Track 3: Self-hosted Flagsmith
- Track 4: Agent skill
- Track 1: Test Something Real (Experimentation): one pre-registered experiment, see the Track 1 answer

## Demo video

[PLACEHOLDER: upload the recorded video (max 2:45) and paste the URL]

## GitHub repository URL

https://github.com/Massvippin01/NightWatch

(The repo is private until the human makes it public.)

## Live demo URL

https://parachute-dashboard-ruby.vercel.app/demo (dashboard on Vercel, core on Render, state in Neon, Flagsmith Cloud). Website: https://massvippin01.github.io/NightWatch/ . Recorded replay (no backend): https://massvippin01.github.io/NightWatch/replay/ . The free Render core sleeps when idle; the first visit can take about a minute.

## What did you build, and what problem does it solve? Who would use it, and how does it work?

(about 235 words)

Parachute lets teams, and their AI coding agents, ship risky code without risking users. Rehearse. Release. Rescue.

**Problem.** Feature-flag tools wait until users fail, then turn the flag off, so the first users are already hurt. Proving a fix is safe takes hours, and AI coding agents ship faster than people can review.

**Who.** Teams shipping changes behind Flagsmith, especially teams that let coding agents open pull requests.

**How.** You wrap a risky function once with `release()` (Node or Python SDK). A companion Flagsmith flag `pc_<flag>` holds its config. *Rehearse:* the new code runs silently beside the old on copies of real traffic and is diffed; failures become replay tests; a proof gate checks every PR. *Release:* a who-moves preview shows which real users would change; a human signs an exposure budget with a WebAuthn passkey; our agent, Jumpmaster, steps up inside it, and anything beyond needs a fresh passkey (agents get a 403). *Rescue:* if the new code throws, times out or returns invalid output, the old code answers the same request, so the first user is saved. The user is quarantined with a Flagsmith identity override, the segment is contained, and Feature Health turns Unhealthy.

**Evidence.** `pnpm prove`: 7/7 guarantees pass live. Benchmark, 7 bug scenarios x 5 runs, simulated traffic, users harmed: plain rollout 6146, 5-failure breaker 12174, Parachute 26 (all post-commit failures).

## Which parts of Flagsmith did you use?

- **Feature flags and remote config:** one companion flag `pc_<flag>` per release holds mode, timeout, exposure and validators. App flags are never repurposed.
- **Flagsmith CLI:** every write after first-time bootstrap goes through the official CLI; the command is in the audit trail.
- **Local evaluation (Node and Python SDKs) with `use_identity_overrides_in_local_eval`:** no per-request API call; identity overrides apply locally.
- **Identity overrides:** per-user quarantine after a failure.
- **Segments and segment overrides:** containment, for example stop the new code for `user_type=guest` only.
- **Feature Health:** a webhook provider marks `pc_<flag>` Unhealthy or Healthy.
- **Experimentation:** events `checkout`, `parachute` and `mismatch` as metrics; one real experiment (docs/track1/experiment.md).
- **Flagsmith's evaluation engine:** the who-moves preview evaluates real recent identities under the proposed config.
- **Code references:** best-effort push of file and line references for `pc_<flag>`.

---

## Track 2 answer: AI Agents and Feature Flags

**The agent:** Jumpmaster, with the same rules behind a CLI (`parachute agent plan|apply|status|explain|lower-risk|request-exposure`), an HTTP API, and an MCP server (`parachute mcp`; tools `plan_release`, `request_budget`, `release_status`, `explain`, `explain_user`, `lower_exposure`).

**The job:** take a PR or diff, find the risky functions, propose the `release()` wrapper with `sideEffects` and the `ctx.commit()` point, set up the companion flag and shadow mode, watch telemetry, explain failures, open a fix PR linked to its replay test, and lower risk on its own when something breaks. It also opens stale-flag cleanup PRs and answers "which flags does this user see".

**Plan before act:** `plan_release` returns a plan card first; nothing changes until a human approves.

**Measured:** on 5 demo-app PR runs it produced an accurate plan 5/5 in 4 steps with 1 human click each; the 10 minutes saved per run is an estimate, not a stopwatch (docs/agent-eval.md). On 20 real open-source PRs (read-only) it found 94 risky functions and emitted 94 suggestion blocks, all parsing, 83 splicing cleanly into the PR (88.3%) (docs/field-test.md).

**Where a human approves:** applying shadow mode, raising exposure, un-quarantining. An agent may lower exposure, quarantine and stop a segment by itself. Raising exposure beyond a passkey-signed budget is refused (403 or `needs_human` with an approval link), for API keys, the CLI, MCP and chat alike; `pnpm prove` checks this live.

## Track 3 answer: Self-hosted Flagsmith

**How Flagsmith runs:** the official Flagsmith containers (API, task processor, Postgres) from `docker-compose.yml`, plus Parachute's core and dashboard and a demo shop. `docker-compose.quickstart.yml` runs prebuilt images from one file. Experimentation is enabled with `EXPERIMENTATION_ENABLED`.

**What we built around it:** an integration (SDKs reading a companion flag by local evaluation), a dashboard (Inbox, release rooms, user river, budget composer, who-moves, audit log), an agent (Jumpmaster), a 2-minute connect wizard with a live first-event check, passkey sign-in and roles (owner, approver, viewer), a read-only Postgres role for event queries, a GitHub Action proof gate, a recorded replay page with no backend, and a Postgres storage adapter for hosted use.

**How to reuse it:** `docker compose up` for the stack; the Codespaces button in the README for a browser-only setup; Dockerfiles for core and demo shop that build locally (`docker build`, verified) and a Render blueprint plus Vercel config for a free hosted deploy (docs/deploy.md; the hosted deploy itself has not been done).

## Track 1 answer: Test Something Real

**Hypothesis:** the new pricing raises checkout completion without raising failures.

**Setup:** current vs new pricing behind the flag `pc_pricing_v2`, assigned 50/50 by Flagsmith Experimentation through the Node SDK. Primary metric `checkout`; guardrails `parachute` (old code had to rescue a request) and `mismatch` (new price differs from old for the same cart). Traffic is simulated (seeded users, real SDK events), which the track allows.

**Done properly:** a first 400-user run could not detect the effect (not significant), so we did not keep adding users. We wrote and committed a plan first (docs/track1/plan.md): a power calculation (550 per arm for 30% to 38% at 5% significance, 80% power), 1,400 users, and the decision rule, then ran once.

**Result, as computed by Flagsmith:** checkout 29.1% vs 37.5%, lift +29.0%, 95% interval +9.6% to +48.3%, chance to win 99.8%, no sample-ratio mismatch (p = 0.52). But the `mismatch` guardrail hit 2.03% in treatment, over the 2% limit set in advance.

**Decision:** keep the current pricing and investigate the mismatching prices, exactly as the rule says, even though conversion clearly went up. The next step is Parachute's own shadow mode on `pricing_v2`; shipping would need a human passkey. Details: docs/track1/experiment.md.

## Track 4 answer: Agent skill

The skill is `skills/parachute-rollout/SKILL.md` (folder named after the skill, as the Agent Skills spec requires). It tells a coding agent to run the whole workflow through the Parachute and Flagsmith CLIs, with a safety contract (agents plan, explain and lower risk; only a human raises it). One end-to-end run by a coding agent (Claude Sonnet 5.5) used 7 CLI calls: plan, apply (refused, hand-off to a human), status, explain, lower-risk (applied), request-exposure beyond a budget (refused), status.

**Token count:** about 2,630 tokens for the whole job, an **estimate** at 4 characters per token (the tooling did not report exact usage). The first run measured about 4,900, more than half of it one 10 KB plan card; we added `plan --json --brief` (580 characters) and the skill now uses it, cutting the run by about 46%. `status --json` is about 80 tokens. See docs/skill-eval.md.

---

## Feedback on Flagsmith

**What we liked.** Local evaluation with identity overrides gave us zero-latency checks plus per-user quarantine. Segment overrides, identity overrides and Feature Health mapped directly onto "contain it, quarantine it, mark it". The OSS stack ran on a laptop with one compose file, and the Experimentation results API computed lift and chance to win for us.

**Real friction we hit.**

1. **Self-hosted events URL defaults to the cloud.** The Node SDK sends events to `https://events.api.flagsmith.com/` unless `eventProcessorConfig.eventsApiUrl` is set; on a self-hosted stack exposure and custom events silently go nowhere until you set it to `<your host>/api`.
2. **Unkeyed multivariate options record no exposures.** A multivariate option created with only a string value has no `key`; the SDK then returns no variant and records no exposure events. Nothing warns you.
3. **`use_identity_overrides_in_local_eval` is hidden.** Local-evaluation documents leave out identity overrides unless this environment setting is on, so per-user quarantine silently does not apply in local mode.
4. **The CLI needs a master API key, with no headless way to get one.** The v2 CLI cannot log in non-interactively or mint the first Organisation master key, so we needed a one-time HTTP bootstrap before we could use the CLI for everything else. It also scopes the key by host in an environment variable name, which is easy to miss.
5. **Experiment results need the task processor and a 5-minute refresh limit.** With only the API container up, `results/refresh/` returned success but results stayed empty; and the refresh endpoint is limited to once every 5 minutes, which makes iterating slow.
6. **Inconsistent direction names.** Metrics take `up` / `down`, while experiment metric links take `increase` / `not_increase`; the 400 error only says the value "is not a valid choice".
7. **Creating a segment override twice is a 400** ("already overridden"), not an idempotent success, which makes safe retries awkward.
8. **v2 feature versioning changes the write API without warning.** New Flagsmith Cloud environments use v2 versioning, so `PATCH .../featurestates/<id>/` and `.../create-segment-override/` return 400 ("use the environment feature version endpoint instead"). The replacement `POST /api/v1/environments/<id>/features/<id>/versions/` takes the numeric environment id, not the environment key the old endpoints use (a key gives a bare 404 page). We now fall back to versions automatically.
9. **Organisation id vs project id are easy to mix up** when copying from the UI; a project-scoped call with an organisation id returns "No Project matches the given query" with no hint.
10. **Feature Health webhook timeouts** happened once during a run; the call is non-blocking for us, but the failure had no detail.

---

## Notes for the human before pasting

- Fill the two placeholders (video, live demo). Do not claim a live demo until a deploy has been checked.
- The benchmark is simulated traffic with a compressed clock; say so if asked.
- Word limits: the "what did you build" answer is about 235 words; check the form's own counter.
