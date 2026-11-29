# Overnight report: phases S0 and W0 to W7

Written at the end of phase W7. Source of truth for scope: [MASTER.md](./MASTER.md) sections 12 and 14, [SPEC.md](./SPEC.md), PLAN.md. Nothing has been deployed, submitted or made public.

## Phase table

| Phase | Status | Evidence | Measured numbers | PARTIAL, and why |
|---|---|---|---|---|
| S0 snapshot | PASSED | Safe submission snapshot of the earlier Nightwatch build (tag `safe-submit-1`) | n/a | n/a |
| W0 master plan | PASSED | [MASTER.md](./MASTER.md) | n/a | n/a |
| W1 proof engine | PASSED | Case store, replay, seeded synth, test export, proof gate; tests in `apps/nightwatch-core/src/parachute/proof.test.ts` | n/a | n/a |
| W2 release (budget) | PASSED | Signed autonomy budget, who-moves, passkey step-up; [release-budget.md](./release-budget.md) | G7 checked live by `pnpm prove` | n/a |
| W3 Jumpmaster | PASSED | CLI, API and MCP agent, PR review, fix PRs | [agent-eval.md](./agent-eval.md): 5/5 accurate plans, 4 steps, 1 human click each | Minutes saved (10 per run) is an estimate |
| W4 UI | PARTIAL | Sky design system, Inbox, flight deck, connect wizard, axe-clean pages ([design-system.md](./design-system.md)) | 62 screenshots in `docs/ui/` | Runs, settings, audit, explain-user and legacy tabs were only re-themed; a legacy seeded release without a signed budget still shows "100% / 0% cap"; no "Download test" file route (UI downloads captured cases JSON and shows the CLI command) |
| W5 value | PARTIAL | `pnpm prove` 7/7 PASS ([prove.md](./prove.md)); benchmark ([benchmark-parachute.md](./benchmark-parachute.md)) | Users harmed (7 scenarios x 5 runs): plain 6146, 5-failure breaker 12174, Parachute as designed 26, Parachute without rehearsal 1150. False alarms: plain 5/25, others 0/25 | Benchmark is simulated traffic with a compressed clock, not production telemetry. Misses are stated: wrong-price logic bug uncaught without rehearsal (0/5), post-commit failures not saved (26 users) |
| W6 hosting | PARTIAL | Postgres adapter (parity tests pass against a local Postgres), Judge Mode, hosted-mode e2e, replay page, `render.yaml`, `vercel.json`, Pages and keep-warm workflows, devcontainer, Oracle cloud-init | pytest e2e 5 passed | Nothing deployed, so Render, Vercel, Neon, Flagsmith Cloud and Oracle are unchecked. Flagsmith Cloud spike not run (no credentials). Doctor API usage line is a projection |
| W7 launch pack | PARTIAL | This report; README, landing page, Track 1, Track 4, video script and demo, submission answers | See below | Video not recorded (needs a real passkey and the human); nothing deployed; Track 1 result not significant and no Flagsmith UI screenshots; token count is an estimate |

### W7 details

| Item | Result |
|---|---|
| Docker builds (the Dockerfiles in `render.yaml`) | core and demo shop build. During this check we found the build context copied untracked local files (`.env`, state files) into the core image and the container listened on the wrong port; fixed in `.dockerignore`; all three images (core, demo shop, dashboard) rebuilt; the core container then answered `/api/parachute/health` with 200 on `$PORT`. Not run: the demo shop and dashboard containers, and any real Render deploy |
| OAuth callback in docs | There is no OAuth route in the code. The placeholder callback was removed from [deploy.md](./deploy.md) and MORNING.md |
| README, landing page | Rewritten in the agreed order; Sky theme; every relative link and image resolves (checked by script); no TODO or FIXME in shipped code |
| Track 1 | Real experiment run on the local stack: checkout 32.9% vs 41.1%, lift +24.9%, interval -7.3% to +57.2%, chance to win 93.5%: **not significant**. Guardrail events 1 and 2 in treatment: too few. Simulated traffic. No UI screenshots. See [track1/experiment.md](./track1/experiment.md) |
| Track 4 | One end-to-end skill run, 7 CLI calls, about 4,900 tokens (estimate, 4 characters per token). Found and fixed a bug: `parachute agent lower-risk` was rejected as unauthenticated. See [skill-eval.md](./skill-eval.md) |
| Video demo | `pnpm video-demo` (seed 42) ran end to end with a stand-in for the human passkey in a scratch harness that is not in the repo; two runs gave identical numbers (26 shadow mismatches, 26/26 real cases, 400/400 requests answered, 0 harmed, 3 quarantined, health Unhealthy). The committed script waits for a real passkey and has no virtual authenticator. [video-script.md](./video-script.md) has the 2:45 shot list |
| Tests | `pnpm build` OK; `pnpm test`: sdk 41, stats 3, ai 5, core 128 (126 plus 2 Postgres parity tests that need a local Postgres, run separately and passing) = 177; `pnpm prove` 7/7; pytest e2e 5 passed |
| Secrets scan (full history, regex for common key formats) | No GitHub, Google, OpenAI, Groq, Slack, AWS or private-key patterns. Found: a local Flagsmith user token, environment key and server-side key (`ser.` prefix) committed in `docs/spike/*.ts` for a throwaway local Flagsmith. They were removed from the current files (now read from the environment); **they remain in git history** (not rewritten, as instructed). Test fixtures contain obviously fake keys. `.env` is not tracked |

## Needs the human (in order)

1. **Make the secrets decision.** The spike keys in history belong to a local Flagsmith instance, but if that instance's database was ever reused, rotate them (recreate the Flagsmith org or revoke the user token). Decide whether to squash history before going public (this report did not rewrite anything).
2. **Create the deploy accounts** and deploy by [deploy.md](./deploy.md) and [MORNING.md](./MORNING.md): Flagsmith (Cloud free or the Oracle VM), Neon, Render (core, demo shop), Vercel (dashboard), GitHub Pages. Then run the Flagsmith Cloud spike and a cold-start check; fill the live demo URL.
3. **Take the Flagsmith UI screenshots for Track 1** (experiment id 2 on the local stack, or rerun `scripts/track1-experiment.ts`), up to 3, into `docs/track1/`. Decide whether to enter Track 1 at all (result was not significant).
4. **Record the video** with `pnpm video-demo` and [video-script.md](./video-script.md): use your REAL passkey (untick both Segment Boundaries boxes in the budget composer), keep it at or under 2:45, end on "Zero-harm releases". Be ready with three windows.
5. **Upload the video** and paste the URL into [submission.md](./submission.md) and the README link line.
6. **Make the repo public** (the Pages workflow, Actions proof gate and Codespaces link need it). Check the README badge and the Pages URL resolve after that.
7. **Fill and submit the form** from [submission.md](./submission.md): title, tracks, video, repo, live demo, the answers. Check the form's word counters.

## The 5 biggest risks

1. **No live demo yet.** Judges may open a dead link. The recorded replay on Pages is the backup, but it needs the repo to be public and Pages enabled. Hosted mode is only verified locally; a cold Render start was never measured.
2. **The video depends on a real passkey on camera.** If Windows Hello or the browser misbehaves, a take is lost. Practise once; the script is repeatable (seed 42, cleans up the previous run's Flagsmith flag).
3. **Simulated evidence.** The benchmark (6146 vs 12174 vs 26) and Track 1 use simulated traffic and a compressed clock. We say so everywhere, but a judge may still discount it; the field test on real PRs and the live `pnpm prove` are the counterweights.
4. **Track 1 is weak.** One run, 400 users, not significant, no UI screenshots. Entering it could cost more than it earns; the honest option is to drop it.
5. **Secrets in git history and a private repo going public.** Old spike keys are in history; going public also exposes every old commit. Scan again (a dedicated tool such as gitleaks) before flipping visibility, and review `.env.example` and docs for personal details.
