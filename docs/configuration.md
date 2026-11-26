# Configuration Reference

All Nightwatch configuration lives in `.env` (see `.env.example` for defaults).

## Flagsmith & Database
- `FLAGSMITH_API_URL`: Self-hosted Flagsmith API base (`http://localhost:8000/api/v1/`).
- `FLAGSMITH_CLIENT_KEY`: Environment client-side key (populated by `pnpm run setup`).
- `FLAGSMITH_SERVER_SIDE_KEY`: Server-side SDK key for local evaluation (populated by `pnpm run setup`).
- `FLAGSMITH_MASTER_API_KEY`: Organisation Master API Key used by `flagsmith` CLI (`flagsmith.exe`).
- `FLAGSMITH_CLI_TIMEOUT_MS`: Subprocess timeout for Flagsmith CLI writes (default `10000`).
- `POSTGRES_READONLY_USER` / `POSTGRES_READONLY_PASSWORD`: Read-only Postgres role (`nightwatch_readonly`).

## GitHub Control Plane
- `GITHUB_TOKEN`: Fine-grained PAT scoped to one repository (`Issues R/W`, `Pull requests R/W`, `Contents R/W`, `Metadata Read`).
- `GITHUB_REPO`: Target repository slug (`owner/repo`).

## Decision Rules & Loop Timings
- `AUTO_KILL`: `false` (default: propose kill and wait for `👎`) or `true` (auto-kill on 2nd consecutive breach).
- `HOLD_MINUTES`: Minimum hold time per step before proposing advance (default `3` for demo).
- `BRAKE_INTERVAL_SECONDS`: Brake + GitHub poll interval in seconds (default `30`).
- `KILL_CONFIDENCE`: Minimum Bayesian error confidence (default `0.95`).
- `KILL_MIN_RATIO`: Minimum treatment/control error rate multiplier (default `1.5`).
- `MIN_IDENTITIES_PER_VARIANT`: Minimum exposed users per variant before braking/advancing (default `50`).
- `MIN_ERROR_IDENTITIES`: Minimum treatment error identities to trigger kill (default `5`).
- `NOT_YOUR_FAULT_RATIO`: Control spike multiplier triggering platform pause (default `3.0`).
- `SRM_P_THRESHOLD`: Chi-squared p-value threshold for traffic split alarm (default `0.001`).
- `ACCEL_MAX_WORSE_CHANCE`: Maximum allowed probability treatment has more errors before advancing (default `0.20`).

## Dashboard & Optional AI Forensics
- `NIGHTWATCH_PORT`: Core read-only HTTP API port (default `4000`).
- `NIGHTWATCH_CORE_URL`: Internal URL used by `apps/dashboard` (`http://nightwatch-core:4000` in Docker, `http://127.0.0.1:4000` locally).
- `STATE_FILE_PATH`: Atomic JSON state path (`/data/state.json` in Docker, `.nightwatch-state.json` locally).
- `APP_SOURCE_DIR`: Root source directory scanned (`+-40` lines around flag references) for AI forensics.
- `AI_COMMAND`: Optional shell command reading prompt on stdin (e.g., `gemini -p`).
- `AI_BASE_URL` / `AI_API_KEY` / `AI_MODEL`: Optional OpenAI-compatible HTTP fallback (30s timeout).
