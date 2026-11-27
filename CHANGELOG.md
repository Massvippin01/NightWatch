# Changelog

All notable changes to Nightwatch are documented in this file.

## [1.1.0]

Product, Onboarding Wizard & Zero-Clone Quickstart release of **Nightwatch — Self-driving releases for Flagsmith**.

### Added
- **Unified Brand & Logo**: Moon + Shield SVG identity (`docs/logo.svg`, `site/logo.svg`, Dashboard header & favicon) and *"Self-driving releases for Flagsmith"* tagline across dashboard, README, landing page, and GitHub rollout comments.
- **Plain-English Dashboard UX (Phase 8A)**: Releases cards (`/`), centerpiece Story Timeline (`/releases/[id]`), plain status summaries, Light & Dark modes, and plain-English labels (`New version`, `Current version`, `Stopped`, `Safety checks`, `99% sure`).
- **5-Step Browser Onboarding Wizard (`/setup`, Phase 8B)**: Localhost-only, one-time setup code wizard storing credentials strictly in Nightwatch's data volume (never `.env` and never echoed back), with Flagsmith, GitHub, SDK snippets (`✅ Received from your app!`), and Guarded/Autopilot selection.
- **Landing Page (`/site`) & GitHub Pages Deploy**: Fast, responsive light/dark landing page deployed automatically to `https://massvippin01.github.io/NightWatch/`.
- **Single-File GHCR Quickstart (`docker-compose.quickstart.yml`)**: Prebuilt `nightwatch-core` and `nightwatch-dashboard` images published to `ghcr.io/massvippin01/*` on `v*` tags (`curl` one file + `docker compose up -d` + open wizard).

## [1.0.0]

Initial open-source release of **Nightwatch** — Asymmetric Guarded Rollouts for self-hosted Flagsmith.

### Added
- **Dual-Speed Control Loop (`@nightwatch/core`)**:
  - **Fast Brake (30s / configurable)**: Queries Flagsmith telemetry directly via a read-only Postgres user (`nightwatch_readonly`) with a 5-gate Bayesian statistical kill rule (`>= 50` exposed per variant, `>= 5` treatment errors, `>= 1.5x` control rate, `>= 95%` confidence, `2/2` consecutive breaches).
  - **False-Positive Shields**: Not-Your-Fault platform shield (pauses on `>= 3x` control error spike across both variants), Sample Ratio Mismatch (SRM) chi-squared alarm, and conversion drop guard.
  - **Careful Accelerator**: Advances rollouts across progressive steps (`10% → 50% → 100%` enrolled / `5% → 25% → 50%` treatment) gated by hold duration and official Flagsmith experiment evaluations.
- **Guarded & Autopilot Modes**:
  - Interactive per-step GitHub approvals (`👍` / `👎` / slash commands) with collaborator write-permission verification (`admin`, `maintain`, `write`), ignoring bots and the bot token's own user.
  - Single-👍 Autopilot mode (`ROLLOUT_MODE=autopilot`) with automatic step progression, auto-kill, configurable ship gate (`ship: ask | auto`), and instant `/pause` / `/kill` / `/resume` human overrides.
- **Deterministic Post-Kill `🔎 Evidence` & Release Reports (Zero LLM)**:
  - Pure SQL + stack-trace forensics + trait cohort breakdown (`top errors`, `file:line` source location, cohort attribution, error rate onset).
  - Flagsmith feature description live sync (`🌙 Guarded by Nightwatch · step X/3 · <state> · <issue URL>`) with automatic restore when rollouts end.
  - Closing GitHub Release Report + timestamped archive at `reports/<flag>-<YYYY-MM-DD-HHMM>-issue<N>.md`.
- **Developer Experience, Config & Multi-Language Support**:
  - Optional `nightwatch.yml` (`flag`, `steps`, `hold_minutes`, `mode`, `ship`, guardrail/success/view event names) with validation & CLI overrides.
  - `nightwatch doctor` 9-point pre-flight diagnostic with exact fix instructions and exit-code enforcement.
  - Node.js (`apps/demo-shop`) and Python (`examples/python-app`) examples using official Flagsmith SDKs.
  - PR-merge auto-start GitHub Action (`examples/github-action/nightwatch.yml`) with automatic multi-rollout queueing (`nightwatch-queued`).
- **Read-Only Dashboard (`apps/dashboard`) & Safety Hardening**:
  - Live chart, 5-gate checklist, kill propagation timer (`~1s` verified live cutoff), impact counter (`Users Protected`), Evidence card, and Release Report viewer.
  - CLI human-only guard, `405` write rejection on Core HTTP API, Flagsmith CLI mutation enforcement, and CI workflow (`.github/workflows/ci.yml`).
