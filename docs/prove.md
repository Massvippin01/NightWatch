# `pnpm prove`

Live PASS/FAIL for guarantees G1 to G7 ([SPEC.md](./SPEC.md) section 3). It exits non-zero if any check fails and takes about 30 seconds once the Docker images are present (well under the 5-minute budget; a cold start that pulls images takes longer).

```
pnpm build        # once: prove uses the built SDK, core and dashboard
pnpm prove
```

What it does:

1. `docker compose up -d postgres migrate-db flagsmith`, then waits for Flagsmith to be healthy. If the environment in `.env` is missing or the database is empty it runs the idempotent `pnpm --filter @parachute-dev/core run setup` first.
2. **G1, G2, G3, G4, G6** run the real `@parachute-dev/sdk` against the live Flagsmith container. The release config is the companion flag `pc_prove_checkout`, created through the Flagsmith CLI and read back by the official Flagsmith Node SDK (local evaluation). Each check runs hundreds of requests, for example 300 requests where the new code throws, rejects, times out or returns invalid data.
3. **G5 and G7** run `scripts/prove_passkeys.py`: a real core and dashboard, and Playwright's virtual WebAuthn authenticator for real passkey ceremonies. G5 tries an agent key, the removed `/confirmations` path and a logged-in owner without a passkey (all refused), then raises risk with a passkey and reverses an automatic action. G7 signs a 25% budget with a passkey, lets the agent step 5, 10, 25%, refuses 50%, and shows 3 confirmed regressions revoking the budget.

Each row prints one evidence line with the measured numbers.

Scope and honest limits:

- Flagsmith and Postgres run from `docker-compose.yml`. The core and dashboard for G5 and G7 run as local processes against a throwaway database, not as compose services, because the passkey origin has to be the dashboard.
- G4 covers a flag with no companion, an unreachable Flagsmith, and a live Flagsmith that rejects the key. It does not stop the Flagsmith container mid-run.
- G7 uses the demo release seeded by `apps/dashboard/e2e/boot_w2_backend.mjs`; the Flagsmith write is mocked there, the authorization logic is the real one.
- Needs Docker and Python with `playwright` (Chromium installed).
