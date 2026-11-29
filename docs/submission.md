# Toggle Wars Hackathon Submission — Ready-to-Paste Answers

> **STATUS: SNAPSHOT — will be updated in W7**
> Every statement below reflects **only features verified working and tested as of commit `5808a01` (tag `safe-submit-1` created on `c34521e`)**.

---

## Form Fields

### Project Title
Parachute — Every Flagsmith flag gets a parachute

### Tracks
- **Track 2:** Flagsmith Agent / Automation Integration *(Primary Track)*
- **Track 3:** Self-Hosted Flagsmith + Developer Dashboard + Docker Compose
- **Track 4:** Agent Skill via Flagsmith CLI, Safety Guards & Benchmarks

### Video URL
`[PLACEHOLDER — demo video to be recorded in Phase W7]`

### GitHub Repository URL
https://github.com/Massvippin01/NightWatch

### Live Demo URL
*(intentionally blank in S0 snapshot — hosted Judge Mode deployment scheduled for Phase W6)*

---

## What / Problem / Who / How *(168 words — strictly ≤ 250 words)*

**What:** Parachute wraps risky functions in a thin SDK (`@parachute-dev/sdk` / Python `parachute-sdk`) controlled by Flagsmith companion flags (`pc_<flag>`) and monitored by **Jumpmaster**, a workflow-first agent backed by the official Flagsmith CLI and WebAuthn passkeys.

**Problem:** Feature flags stop serving new code *after* a human notices broken metrics, meaning the first users still crash—and giving coding agents flag control risks exposing 100% of traffic without human sign-off.

**Who:** Full-stack engineering teams and developers delegating PRs to AI coding agents who need zero-harm production verification on Flagsmith.

**How:** Teams keep their existing app flags untouched while Parachute syncs settings to `pc_<flag>`. Before release, shadow execution (`sideEffects: "none"`), encrypted failure replay, and seeded fast-check/Hypothesis synthesis verify new code with zero production risk. For release, **Who-Moves** evaluates recent non-synthetic identities using `@flagsmith/nodejs`'s local-evaluation engine, humans sign a cryptographically bound WebAuthn autonomy budget (`%`, segments, proof gates, expiry), Jumpmaster steps safely inside it, and any confirmed regression rescues the failing request in-flight and revokes the budget.

---

## Flagsmith Parts Used
- **Companion Feature Flags (`pc_<flag>`)**: Stores Parachute runtime config (`mode`, `timeoutMs`, `exposurePct`, `allowedSegments`, `excludedSegments`, `validators`, `learnedContract`) via MV/feature state values without repurposing existing app flags.
- **Official Flagsmith CLI (`flagsmith.exe` v2.0.0)**: All runtime and control writes (`PATCH`/`POST`) route through `flagsmithCliApi`.
- **Local Evaluation Engine (`@flagsmith/nodejs` + `use_identity_overrides_in_local_eval`)**: Zero per-request API latency in SDKs, bounded memory, and pre-apply **Who-Moves** impact simulation in Core.
- **Identity Overrides & Segments**: Automatic per-user quarantine overrides (`24h` TTL) and priority-ordered segment kill switches.
- **Flagsmith Experimentation & Postgres Telemetry (`experimentation_sdkexperimentationevent`)**: Occurrence/conversion metrics (`parachute`, `mismatch`, `checkout`) and non-synthetic identity sampling.
- **Flagsmith Feature Health Webhooks**: Automatic `unhealthy` / `healthy` status annotations on `pc_<flag>`.
- **OSS Code References API**: Best-effort push of `pc_<flag>` file/line references verified against OSS Flagsmith's `code-references/` endpoints.

---

## Track-Specific Answers

### Track 2 (Primary — Agent Integration)
**Jumpmaster** orchestrates intake (`plan_release` diff analysis → `release()` wrapper codemod + `sideEffects`/`ctx.commit()` placement), shadow mismatch classification (noise cancellation vs regression + optional draft fix PRs), stale-flag cleanup PRs, and autonomous stepped rollouts. Safety is enforced server-side by **Guarantee G7**: no API key (`agent`, `admin`, `ingest`, `browser`), CLI flag, MCP tool, or chat message can raise exposure outside an active **WebAuthn passkey-signed autonomy budget** (`budgetHash` + `whoMovesPreviewHash` binding). Lowering risk (`off`, `shadow`, quarantine, segment stop) is immediate; any confirmed server regression revokes the active budget and drops exposure.

### Track 3 (Self-Hosted Infrastructure & Dashboard)
Includes a complete self-hosted `docker-compose.yml` (Flagsmith + Postgres + Task Processor + `@parachute-dev/core` + Next.js 14 Dashboard + Demo Shop + read-only `nightwatch_readonly` Postgres role), GHCR image workflows (`docker-compose.quickstart.yml`), 2-minute `/setup` Connect Wizard with live first-event check, 7-tab Release Room (`Live` SSE stream with HMAC stream tokens, `Shadow`, `Failures`, `Users`, `Settings` with live Flagsmith diff preview & 1-click undo, `History`, `Agent`), Budget Composer modal, team RBAC (`owner`/`approver`/`viewer`), and WebAuthn audit log.

### Track 4 (Agent Skill, Safety & Measured Evidence)
Exposes stdio JSON-RPC MCP tools (`plan_release`, `apply_shadow`, `release_status`, `explain`, `lower_risk`, `raise_risk`, `request_exposure`) plus CLI (`parachute agent plan|explain|lower-risk|request-exposure`, `parachute who-moves`, `parachute replay`, `parachute synth`) backed by deterministic heuristics first and an optional budgeted free LLM chain (`Gemini -> Groq -> OpenRouter -> Ollama -> none`, max 3 calls/release, disk cache, secret/PII redaction, `"AI draft, may be wrong"` label). Verified via automated TS Vitest suites (`41` SDK + `117` Core + `5` AI + `2` stats), `9` Python pytest/Hypothesis tests, `verify-safety`, and Chromium CDP WebAuthn Playwright suites.

---

## Honest Flagsmith Feedback (Real Friction Hit During Development)
1. **Self-hosted `eventsApiUrl` pitfall**: `@flagsmith/nodejs` defaults event flushing to `https://events.api.flagsmith.com/`. Without explicitly setting `eventProcessorConfig.eventsApiUrl` to `<FLAGSMITH_API_URL_ROOT>/api`, self-hosted stacks silently fail to record `$flag_exposure` rows in `experimentation_sdkexperimentationevent`.
2. **Unkeyed MV variant `key` silently drops exposures**: Creating `MultivariateFeatureOption` rows with `string_value` alone leaves `flag.variant` `undefined` in SDKs and records zero exposure events until `key` is explicitly populated.
3. **Hidden `use_identity_overrides_in_local_eval` environment flag**: Local-evaluation documents omit identity overrides unless `use_identity_overrides_in_local_eval` is enabled on the environment; surfacing this clearly in environment settings/docs would prevent silent failure for quarantine overrides.
4. **Headless CLI bootstrap gap**: Official `flagsmith` CLI v2 requires an Organisation Master API Key, yet offers no non-interactive login/token-mint command, forcing an initial HTTP `bootstrapMasterApiKey` sequence before delegating all subsequent operations to `flagsmith` CLI.
