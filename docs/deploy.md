# Free deployment guide ($0)

Nothing in this repository deploys itself. Every step below is done by a person, with their own accounts. Do not paste secrets into the repo; they go into each host's dashboard.

```
Browser ──► Vercel (dashboard, same-origin /api proxy) ──► Render core ──► Neon Postgres
   │                                                          │    └────► Flagsmith (Cloud free, or Oracle VM)
   └── live stream: direct SSE to the core, signed short-lived token, CORS = dashboard origin only
Render demo shop ──► Flagsmith (SDK polls every 30-60 s) and ──► core /ingest
GitHub Pages: landing site + recorded replay of the live demo (always on, no backend)
```

## 0. Rules the code enforces in hosted mode

- All browser API calls go through the dashboard's own `/api/*` proxy, so the session cookie is first-party (HttpOnly, SameSite=Strict, and `Secure` when `PARACHUTE_PUBLIC_URL` is https).
- WebAuthn `rpID` and origin come only from `PARACHUTE_PUBLIC_URL` (the dashboard URL). Request headers are never trusted. In production the core refuses to start passkey flows without it.
- The only direct browser-to-core request is the live SSE stream. It needs a signed token that expires in 5 minutes and is bound to one flag. The core allows only the dashboard origin (CORS plus an `Origin` check) and the browser reconnects automatically, including after a cold start.
- `PARACHUTE_BOOTSTRAP_SECRET` must be sent with the very first owner sign-up, so a stranger cannot claim a fresh deployment.
- Live demo accounts (created in one click on `/demo`) are sandbox-only: they can act on `judge_*` releases and never see keys, settings or the audit log.

## Region

Put everything in **Singapore**, the closest free region to India: Neon "AWS Asia Pacific (Singapore)", Render "Singapore" (pinned in `render.yaml`), Vercel functions `sin1` (pinned in `apps/dashboard/vercel.json`). The dashboard proxies every API call to the core, and the core queries the database on every request, so keeping the three together matters more than anything else for speed.

## 1. Neon (state)

1. Create a free Neon project and copy the pooled connection string (it ends in `sslmode=require`).
2. That string is `DATABASE_URL` for the core. On first start the core creates the tables itself (migrations table `parachute_migrations`). Without `DATABASE_URL` the core keeps using the JSON file.

Parity between the JSON file and Postgres is covered by `apps/nightwatch-core/src/parachute/pg_storage.test.ts` (needs a local Postgres: `docker run -d -p 127.0.0.1:55432:5432 -e POSTGRES_PASSWORD=parachute postgres:15.5-alpine`; the test skips itself, loudly, if none is reachable).

## 2. Flagsmith

**Plan A, Flagsmith Cloud free.** Create an account and an organisation, then a project and environment. Copy the environment keys (client and server-side) and a master API key. Set the SDK refresh to 60 seconds (hosted mode clamps 30-60). `pnpm parachute doctor` prints a projected monthly request count: one SDK instance polling every 60 s is about 43,200 requests per month, close to a 50,000 free quota, so keep one SDK instance and check the usage page in Flagsmith. In Flagsmith, turn on identity overrides in local evaluation for the environment, and check Feature Health and Experimentation are available.

**Plan B, self-hosted on Oracle Always Free.** Create an Always Free VM (Ubuntu 22.04), paste `deploy/oracle-cloud-init.yaml` as the cloud-init script, open TCP 8000 in the VCN security list, and use `http://<vm-ip>:8000/api/v1/` as `FLAGSMITH_API_URL`. Put Caddy or a Cloudflare Tunnel in front if you need https (browsers block an http API from an https page only for browser calls; the core and shop call it server to server, so plain http works for them). Run `pnpm --filter @parachute-dev/core run setup` against it once to create the environment and keys.

## 3. Render (core and demo shop)

1. In Render choose New, Blueprint, pick this repo. `render.yaml` defines `parachute-core` and `parachute-demo-shop` as free, long-running Docker web services.
2. Fill the `sync: false` variables (see section 6). `PARACHUTE_PUBLIC_URL` is the Vercel URL, `PARACHUTE_CORE_PUBLIC_URL` is the core's own `onrender.com` URL.
3. The free plan sleeps after about 15 minutes idle and the disk is not persistent (that is why state is in Neon). First request after sleep takes about a minute; the dashboard shows "Waking up the free server".
4. Optional keep-warm during judging: set repository variables `KEEP_WARM_ENABLED=true` and `PARACHUTE_CORE_URL` (and `PARACHUTE_SHOP_URL`). The workflow `.github/workflows/keep-warm.yml` is off until you do. Turn it off afterwards.

## 4. Vercel (dashboard)

1. Import the repo, set **Root Directory** to `apps/dashboard` (it contains `vercel.json`).
2. Environment variables: `NIGHTWATCH_CORE_URL` (the core's Render URL), `PARACHUTE_PUBLIC_URL` (this site's URL), `NEXT_PUBLIC_PARACHUTE_HOSTED=true` (turns on the wake screen).
3. Deploy. Visit `/demo`. If the page says the live demo is not switched on, set `JUDGE_MODE=true` on the core (the blueprint already does).

## 5. GitHub: Pages and OAuth app

- Landing to dashboard: after the dashboard is live, add the repository variable `PARACHUTE_DASHBOARD_URL` (for example `https://<your-app>.vercel.app`, https only) and re-run the Pages workflow. The landing page then shows "Sign in", "Open the dashboard" and "Try the live demo" (`/demo`). Without it those buttons stay hidden on Pages; viewed from localhost they point at `http://localhost:3001`.
- Pages: Settings, Pages, Source = GitHub Actions. `.github/workflows/pages.yml` publishes `site/` (landing) and `site/replay/` (the recorded replay, rebuilt from the committed `replay.json`). Re-record with `python scripts/record_judge_replay.py` (after building core and dashboard), then `node apps/dashboard/replay/build.mjs`.
- GitHub OAuth app: not needed and not implemented. The code has no OAuth callback route (an earlier draft of this doc listed a placeholder `/api/auth/callback/github`; it never existed). Sign-in is by passkey only. The only GitHub integration is the token below.
- `GITHUB_TOKEN` (a fine-grained token with Issues and Pull requests read/write on one repo) is used by Jumpmaster for PR reviews; never commit it.

## 6. Environment variable reference

| Where | Variable | Meaning |
|---|---|---|
| core | `NODE_ENV=production` | enables the strict hosted checks |
| core | `PARACHUTE_PUBLIC_URL` | dashboard URL; sole source of WebAuthn rpID/origin and the stream CORS origin |
| core | `PARACHUTE_CORE_PUBLIC_URL` | core's own URL, used as the SSE base returned to browsers |
| core | `DATABASE_URL` | Neon Postgres; absent means JSON file |
| core | `PARACHUTE_CASE_ENCRYPTION_KEY` | 32-byte key for captured cases (required in production; generated by the blueprint) |
| core | `PARACHUTE_STREAM_SECRET` | HMAC secret for stream tokens |
| core | `PARACHUTE_BOOTSTRAP_SECRET` | needed once to create the first owner |
| core | `JUDGE_MODE=true` | enables the sandbox story, sandbox accounts and the PR box |
| core, shop | `PARACHUTE_HOSTED=true` | SDK refresh clamped to 30-60 s, doctor budget check |
| core, shop | `FLAGSMITH_SDK_REFRESH_SECONDS` | 30-60 in hosted mode (default 60) |
| core | `FLAGSMITH_API_URL`, `FLAGSMITH_CLIENT_KEY`, `FLAGSMITH_SERVER_SIDE_KEY`, `FLAGSMITH_MASTER_API_KEY`, `FLAGSMITH_PROJECT_ID` | Flagsmith connection |
| core | `GITHUB_TOKEN`, `GITHUB_REPO`, `GEMINI_API_KEY` | PR reviews and AI (all optional; deterministic fallback) |
| dashboard | `NIGHTWATCH_CORE_URL`, `PARACHUTE_PUBLIC_URL`, `NEXT_PUBLIC_PARACHUTE_HOSTED` | proxy target, own URL, wake screen |

## 7. Codespaces (self-hosted everything)

Open the repo in a Codespace. `.devcontainer/` installs dependencies; run `docker compose up -d --build`, then `pnpm --filter @parachute-dev/core run setup`, and open the forwarded dashboard port.

## 8. What was verified locally

`apps/dashboard/e2e/test_w6_hosted.py` runs production builds of the dashboard (`http://localhost:3101`) and the core (`http://127.0.0.1:4101`) on different origins with `NODE_ENV=production`, a real browser and a virtual passkey: story, passkey signing, first-party cookies, the only direct core request being the SSE stream, stream token and CORS rules, and reconnect after the core restarts. Not verified: anything on Render, Vercel, Neon or Flagsmith Cloud, because nothing is deployed.
