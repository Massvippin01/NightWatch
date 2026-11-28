# Contributing to Parachute

Thank you for helping improve Parachute ("Every Flagsmith flag gets a parachute")!

## Core Safety Invariant

Every pull request must preserve Parachute's asymmetric safety boundary:

> **Autonomous processes, coding agents, CLI commands, and CI workflows may start, inspect, pause, or pull the emergency brake on a rollout — they may never approve, advance traffic, or ship.**

Specifically:
- Do not add `approve`, `ramp`, `resume`, `ship`, or `abandon` subcommands to the CLI.
- Keep `apps/nightwatch-core/src/api.ts` strictly read-only (`GET` / `HEAD` only; `405` on writes).
- Route all runtime Flagsmith mutations through the official `flagsmith` CLI (`apps/nightwatch-core/src/flagsmith.ts`).
- Keep `nightwatch_readonly` database queries strictly parameterized in `apps/nightwatch-core/src/events.ts`.
- Keep rollout analysis and `🔎 Evidence` generation 100% deterministic with zero LLM/AI inference calls.
- Never reference `HUMAN_TEST_TOKEN` in `apps/` or `packages/`.

## Local Development

```bash
pnpm install
pnpm build
pnpm test
pnpm nightwatch verify-safety
```

To verify full Docker & Flagsmith integration locally:

```bash
cp .env.example .env
docker compose up -d
pnpm run setup
pnpm nightwatch doctor
pnpm e2e
```

## Pull Request Checklist

- [ ] Added or updated Vitest unit tests (`pnpm test` passes)
- [ ] Workspace builds cleanly (`pnpm build` passes)
- [ ] `pnpm nightwatch -- verify-safety` passes with exit code `0`
- [ ] Updated relevant documentation in `README.md` or `docs/` without adding AI attribution or generated-by banners
