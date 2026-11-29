# Parachute Release Autonomy & Who-Moves (`docs/release-budget.md`)

**Phase W2 Status:** Implemented, unit/integration-tested, and end-to-end browser-verified with Chromium CDP WebAuthn virtual authenticator.

## Architecture Summary

1. **Who-Moves Simulator (`apps/nightwatch-core/src/parachute/who_moves.ts`)**:
   - Samples up to `5,000` non-synthetic recent real identities (last 7 days from Flagsmith's Postgres `experimentation_sdkexperimentationevent` + Core telemetry cache; synthetic `nw-synth-*` / `nightwatch_synthetic=true` excluded).
   - Evaluates EVERY sampled identity under **CURRENT** and **PROPOSED** targeting (`mode`, `exposurePct`, `allowedSegments`, `excludedSegments`, active `quarantines`, `segmentStops`) using **Flagsmith's local evaluation engine** (`@flagsmith/nodejs` `getEvaluationResult`).
   - Returns total moving to new code, per-segment breakdown (`<= 5` sample identities per group), who stays, and post-apply exposure verification (`"expected N, moved M, converging|matched|mismatch"`).

2. **Passkey-Signed Autonomy Budget & Guarantee G7 (`apps/nightwatch-core/src/parachute/budget.ts`, `webauthn.ts`, `routes.ts`)**:
   - Budget spec (`{ id, flag, maxExposurePct, allowedSegments, excludedSegments, startsAt, expiresAt, stepPolicy, requiredProof, autoStop, strictMode }`) is canonically serialized (`computeBudgetHash`), SHA-256 hashed, and signed via WebAuthn step-up (`action: "sign_budget"`) bound to **both** `budgetHash` and `whoMovesPreviewHash`.
   - **Single Enforcement Gate (`requestExposure` with `withFlagExposureLock` per-flag atomic mutex)**: every interface (`HTTP /exposure`, `CLI agent request-exposure`, `MCP request_exposure` / `raise_risk`, Dashboard chat, and autonomous Jumpmaster steps) routes through `requestExposure`.
   - Lowering exposure always succeeds immediately.
   - Any attempt to exceed `maxExposurePct`, loosen segments, act under `strictMode`, or act with an expired/revoked/tampered budget fails closed (`403` / `needs_human`) and posts a `budget_request` proposal.
   - Confirmed server-side regressions (or corroborated browser+server regressions) immediately mark the budget `revoked` and lower exposure via Flagsmith CLI. Forged `browser`-key events (`500` synthetic browser errors) alone never revoke the budget.

3. **Hosting & Streaming Security (`apps/nightwatch-core/src/parachute/webauthn.ts`, `routes.ts`, `api.ts`)**:
   - When `PARACHUTE_PUBLIC_URL` is configured, WebAuthn `rpID` and `expectedOrigins` derive **strictly** from `PARACHUTE_PUBLIC_URL` (`Host` / `Origin` / `X-Forwarded-Host` / `X-Nightwatch-Client-Host` headers are completely ignored; `NODE_ENV=production` throws `500` if unset).
   - SSE live streams (`/api/parachute/releases/:flag/stream`) require short-lived HMAC-signed stream tokens (`POST /api/parachute/stream-token`), disable `withCredentials`, auto-reconnect with exponential backoff, and lock `Access-Control-Allow-Origin` to `resolveAllowedDashboardOrigin()` (never `*` on `/api/parachute/*`).

4. **Flagsmith OSS Code References (`apps/nightwatch-core/src/flagsmith.ts`, `flagsmith_sync.ts`)**:
   - Inspected `docker.flagsmith.com/flagsmith/flagsmith:latest` (`projects/code_references/`) and confirmed OSS Flagsmith exposes `POST /api/v1/projects/<id>/code-references/` with `VIEW_PROJECT` permission.
   - Implemented `pushFlagsmithCodeReferences` via `flagsmithCliApi` and wired `sync.pushCodeReferences` into `applyApprovedShadowSetup` targeting companion flag `pc_<flag>`.

## Measured Verification Numbers

- **SDK Exposure Tests**: `packages/sdk/src/budget_exposure.test.ts` (1 test) + `sdk-python/tests/test_parachute.py` (`test_exposure_pct_and_segment_boundaries`) verify `excludedSegments`, `allowedSegments`, and deterministic FNV-1a `exposurePct` routing (~25% of logged-in users, 0% of guests).
- **Core G7 & Security Suite (`apps/nightwatch-core/src/parachute/w2_budget.test.ts`)**:
  - `who-moves` evaluated `60` non-synthetic identities (`40` `logged_in`, `20` `guest`, ignored `nw-synth-999`) via `flagsmith-engine`.
  - Refused unauthorized increase requests across HTTP (`admin`, `agent`, `ingest`, `browser` keys), CLI, MCP, Chat, and `viewer` passkey (`403`).
  - Rejected tampered `budgetHash`, replayed WebAuthn assertions, wrong-budget assertions (`25%` signed, `60%` submitted), and expired/strictMode autonomous raises (`403` / `needs_human`).
  - Protected parallel `Promise.all([15%, 25%, 50%])` via `withFlagExposureLock` (`15%` & `25%` applied, `50%` refused, final exposure `<= 25%`).
  - Proven immune to `500` forged `browser`-key events while immediately revoking budget + lowering exposure on confirmed server regressions.
  - Verified `PARACHUTE_PUBLIC_URL=https://dash.example.com` WebAuthn binding against header spoofing and HMAC token + exact CORS origin enforcement on SSE `/stream`.
- **Playwright Chromium Virtual Authenticator E2E (`apps/dashboard/e2e/test_w2_release_budget.py`, 14.33s)**:
  - Owner registered passkey -> signed `25%` `logged_in`-only budget (Who-Moves preview: `6 move · 42 stay` across `48` sampled identities) -> Jumpmaster stepped `5% -> 10% -> 25%` autonomously (`inside budget (did it alone)`, `expected 3, moved 3, matched`) -> `50%` blocked (`needs you 🔐` + `budget_request` card) -> confirmed regression revoked budget (`REVOKED`, lowered to `5% / 25% cap`).
  - Captured media: [docs/w2-budget-composer.png](w2-budget-composer.png), [docs/w2-budget-revoked.png](w2-budget-revoked.png), and [docs/w2-budget-signing.gif](w2-budget-signing.gif).
