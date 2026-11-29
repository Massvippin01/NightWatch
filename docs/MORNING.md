# Morning checklist: what only a human can do

Everything below needs an account, a credential or a payment decision that the build agent is not allowed to make. Nothing has been deployed, no account was created, and no secret is in the repo. Full detail is in `docs/deploy.md`.

## 1. Accounts (all free tiers)

- [ ] Neon: create a project, copy the pooled connection string (becomes `DATABASE_URL`).
- [ ] Render: connect GitHub, create the Blueprint from `render.yaml`, fill every `sync: false` variable.
- [ ] Vercel: import the repo with Root Directory `apps/dashboard`; set `NIGHTWATCH_CORE_URL`, `PARACHUTE_PUBLIC_URL`, `NEXT_PUBLIC_PARACHUTE_HOSTED=true`.
- [ ] Flagsmith: Plan A Cloud free, or Plan B Oracle Always Free VM with `deploy/oracle-cloud-init.yaml`.
- [ ] GitHub: make the repository public only if you choose to (Actions minutes and Pages are free for public repos); enable Pages with source "GitHub Actions".
- [ ] (Optional) GitHub OAuth app and a fine-grained `GITHUB_TOKEN` for PR reviews.

## 2. First start

- [ ] Order: Neon, Flagsmith, core (Render), set `PARACHUTE_CORE_PUBLIC_URL` and `PARACHUTE_PUBLIC_URL`, dashboard (Vercel), demo shop (Render).
- [ ] Create the first owner using `PARACHUTE_BOOTSTRAP_SECRET` (shown in Render's environment tab).
- [ ] Open `<dashboard>/judge` and play the story once; sign the budget with a real passkey.
- [ ] Optional: set `KEEP_WARM_ENABLED=true`, `PARACHUTE_CORE_URL`, `PARACHUTE_SHOP_URL` repository variables while judging, then remove them.

## 3. Flagsmith Cloud spike (no `FLAGSMITH_CLOUD_*` credentials were in `.env`, so none of this was run)

Add `FLAGSMITH_CLOUD_API_URL`, `FLAGSMITH_CLOUD_MASTER_API_KEY`, `FLAGSMITH_CLOUD_PROJECT_ID`, `FLAGSMITH_CLOUD_CLIENT_KEY`, `FLAGSMITH_CLOUD_SERVER_SIDE_KEY` locally (never commit), then check and record the answer for each:

- [ ] Feature Health: can a health provider be created and does `Unhealthy` show on the flag (API and UI)?
- [ ] `use_identity_overrides_in_local_evaluation`: is it available on the free plan, and does a quarantine override reach a local-evaluation SDK within the 30-60 s refresh?
- [ ] Experimentation: is it enabled on the free plan (the `experimentation_enabled` doctor check)? If not, record that Track 1 needs plan B.
- [ ] Overrides via API: create and delete an identity override and a segment override with the master key; confirm the per-flag override cap in `doctor`.
- [ ] Request budget: run one demo shop with `FLAGSMITH_SDK_REFRESH_SECONDS=60` for an hour and compare the usage page with the `doctor` projection (about 43,200 per month per instance). If it will not fit, use plan B.
- Decision rule: any "no" on identity overrides or Feature Health means plan B (Oracle) for the live demo.

## 4. After deploying, verify and tell the build agent

- [ ] `pnpm parachute doctor` against the hosted core is green (including the "Flagsmith API request usage" line).
- [ ] The dashboard shows "Waking up" after the core has slept, then loads by itself.
- [ ] A passkey registered on the hosted dashboard works for signing (the rpID is the Vercel host).
- [ ] Re-record the replay from the hosted run if you want it to match: `python scripts/record_judge_replay.py` (needs local builds).
