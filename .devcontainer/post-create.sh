#!/usr/bin/env bash
# Codespaces bootstrap: install deps, create .env from the example, and tell the user how to start the full self-hosted stack.
set -euo pipefail
corepack enable
corepack prepare pnpm@9.15.9 --activate
pnpm install --frozen-lockfile
[ -f .env ] || { [ -f .env.example ] && cp .env.example .env || touch .env; }
cat <<'MSG'

Parachute is ready.
  1. docker compose up -d --build        # Flagsmith + Postgres + core + dashboard + demo shop
  2. pnpm --filter @parachute-dev/core run setup   # one-time Flagsmith bootstrap (writes keys to .env)
  3. Open the forwarded "Parachute dashboard" port (3001) and visit /judge
Everything runs inside this Codespace; nothing is deployed anywhere else.
MSG
