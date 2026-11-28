# PARACHUTE — MASTER PLAN v3 (single source of truth; supersedes all earlier versions)

## 1. Pitch
Parachute lets teams — and their AI coding agents — ship risky code without risking users.
Its AI agent, **JUMPMASTER**, **REHEARSES** every change on real traffic and real failures, **RELEASES** it only within a risk budget a human signed with a passkey, and if anything still breaks, the parachute **RESCUES** the very first user inside the same request.
*Rehearse. Release. Rescue.* North-star metric: **Zero-harm releases** (releases that reached target exposure with 0 users harmed).

## 2. Problem
- Every existing tool (including many hackathon entries) waits for users to fail, then turns the flag off.
- Reproducing a production bug and proving a fix is safe takes hours.
- AI coding agents ship code faster than humans review it; nothing stops an agent from exposing users.

## 3. The three stages

### REHEARSE — "Is the new code right before anyone sees it?"
- **Shadow**: new code runs silently on sampled real traffic (side-effect-free code only); results diffed against current with noise cancellation; refactor vs behaviour-change kinds.
- **Replay**: real failures and shadow mismatches are captured (opt-in, allowlisted, redacted, encrypted, TTL) and become regression tests; fixes must pass them.
- **Synthesize**: deterministic inputs from types and learned shapes (AI edge cases optional), so code with zero traffic can be rehearsed.
- **Proof gate (GitHub Action, free)**: replay + synthesize on every PR touching protected functions; posts `"Proof: N/N real cases · M synthetic · 0 mismatches"`.
- **PR review by Jumpmaster**: walkthrough table + GitHub suggestion blocks that wrap risky functions in `release()`; per-repo learnings from dismissed suggestions.

### RELEASE — "Who gets it, and who allowed it?"
- **Who moves**: real recent identities evaluated with Flagsmith's own engine under the proposed config → counts per segment + samples; verified after every change.
- **Signed autonomy budget (default)**: a human signs with a passkey `{flag, max exposure %, allowed/excluded segments, duration, required proof, auto-stop rules}`; the assertion is bound to the budget hash. Inside it Jumpmaster increases exposure step by step when proof holds; any confirmed regression revokes it; anything beyond needs a fresh passkey. Strict mode = passkey per step.
- **Exposure is the line**: agents may do anything that does not show new code to more real users; raising exposure beyond a signed budget always needs a human passkey.

### RESCUE — "What if it still breaks?"
- **Parachute SDK**: `release(flag, {input?, current, next, validate?, compare?, sideEffects})` — on throw/timeout/invalid/contract violation, `current` answers the same request (differential proof), commit points prevent double side effects.
- Quarantine via Flagsmith identity overrides (local evaluation), segment containment via segment overrides, Feature Health unhealthy, cause card with an investigation board (hypotheses tested and ruled in/out), confidence, fix PR linked to its replay test.

## 4. Jumpmaster (the agent) — design
- Workflow-first agent: deterministic decisions; AI only where it writes or explains (`"AI writes · math decides · humans approve"`); verified result after every action; plan shown before acting; every run recorded and step-through-able; confidence on every proposal; AI usage shown per run (calls, tokens, `$0` on free tiers); 👍/👎 feedback → repo learnings.
- **Interfaces** (same core, same rules): dashboard (Inbox, runs, chat), CLI, MCP server for external coding agents (raise-exposure tools return an approval link), GitHub Action (proof gate + PR review), optional Slack/Discord webhooks with mobile passkey links.
- Covers all five Track 2 ideas: PR reviewer that wraps risky code · PR/feature → flagged rollout · roll out after human approval · stale-flag cleanup PRs · explain which flags a user sees (`explain-user`).

## 5. Guarantees (each tested; `pnpm prove` checks them live)
- **G1** no user sees an error from `next` when `current` would have worked (except after a commit point)
- **G2** `release()` never throws its own errors and never changes the returned value in shadow
- **G3** side-effect code never runs twice
- **G4** unknown or unreachable → `current`
- **G5** only humans raise risk; every automatic action is reversible
- **G6** a regression counts only when `current` succeeded on the same request
- **G7** agents increase exposure only within a passkey-signed budget; beyond it needs a fresh passkey; any confirmed regression revokes the budget

Honest limits: the SPEC bug table; Replay/Synthesize need code that is a function of its input; captured data is opt-in; data already written wrongly cannot be undone; code not wrapped is invisible.

## 6. Flagsmith usage (all real work)
- Companion flags `pc_<flag>` (never repurpose app flags) with remote config holding the mode/config
- Identity overrides as per-user circuit breakers
- `use_identity_overrides_in_local_eval`
- Segment overrides for containment
- Feature Health webhook provider
- Experimentation metrics (`parachute`, `mismatch`, `checkout`)
- Code References (if available in OSS)
- Node + Python SDKs
- Flagsmith CLI for every write
- Flagsmith's evaluation engine for who-moves

## 7. Experience
- Theme **"Sky"** (daylight / night-sky navy; safety orange for parachute moments; green healthy; amber needs-you; red real harm only).
- Left nav: `Inbox · Releases · Jumpmaster runs · Explain user · Settings`; `⌘K` palette; `⌘J` chat.
- Every release shows the Rehearse → Release → Rescue stage bar, the live budget bar, the user river, the health line.
- Plain English first, details one click away; every number clickable to evidence; WCAG AA; light/dark; mobile; zero console errors.

## 8. Credibility pack
- `pnpm prove` (G1–G7 live PASS/FAIL)
- Correctness matrix
- Always-valid statistics for rate signals
- Benchmark: plain % rollout vs 5-strike breaker vs Parachute (users harmed, time to detect, time to tested fix)
- Field test of Jumpmaster's PR review on ~20 real open-source PRs

## 9. Adoption pack
- Zero migration (companion flags)
- One wrapper written by Jumpmaster's PR suggestion
- 2-minute connect with live first-event check
- Node and Python SDKs
- GitHub Codespaces button
- One-click free deploy (Vercel + Render + Neon)
- Docker Compose self-hosted

## 10. Free deployment (all $0)
- **GitHub Pages**: landing page + recorded Judge Mode replay (always on).
- **Vercel Hobby**: dashboard. ALL browser API traffic goes through the dashboard's same-origin proxy (session cookies stay first-party); WebAuthn `rpID`/`origin` = dashboard URL from config (`PARACHUTE_PUBLIC_URL`), never from headers.
- **Live stream**: browser connects directly to the core's SSE endpoint with a short-lived signed stream token (no cookies; CORS = dashboard origin only); auto-reconnect (incl. after cold start).
- **Render free (Docker, long-running)**: core (ingest, brain, Jumpmaster API, Flagsmith CLI) AND the demo shop (long-running so SDK polling is controlled). Cold starts: `"Waking up (~1 min)"` UI + a scheduled GitHub Actions ping during judging.
- **Neon free Postgres**: all hosted core state (accounts, sessions, passkeys, budgets, releases, cases, runs, audit). Render disk is not persistent.
- **Flagsmith**: Plan A Flagsmith Cloud free (hosted mode refresh 30–60 s, quota shown in doctor); Plan B self-hosted Flagsmith on an Oracle Cloud Always Free VM (no quota, all features). Day-1 spike decides.
- **GitHub Actions (free, public repo)**: proof gate, PR review, keep-warm ping.
- **AI**: Gemini Flash Lite (500/day) for Judge Mode and reviews, stronger Gemini models for fixes (cached), then Groq → Ollama → deterministic fallback. Per-PR cache and per-visitor rate limits.
- **Track 3**: self-hosted `docker compose` + Codespaces.

## 11. Judge experience
- Live demo with Judge Mode: `"▶ Play the story"` (real system, guided captions, pause/inspect any step), `"Paste any public GitHub PR"` (read-only Jumpmaster review), register a passkey on a sandbox project to try signing a budget.
- Recorded replay on GitHub Pages as a backup.

## 12. Tracks
- **Track 2 (main)**: Jumpmaster via CLI + API + MCP; measured time saved; signed budget + passkey; clear outputs.
- **Track 3**: self-hosted Flagsmith, integration + dashboard + agent + template; reusable via compose, images, Codespaces.
- **Track 1**: hypothesis `"new pricing raises checkout completion without raising failures"`; current vs new behind a Parachute flag, 50/50; metrics `checkout` (primary), `parachute` and `mismatch` (guardrails); Flagsmith Experimentation results.
- **Track 4**: Jumpmaster skill; whole workflow via CLIs; safety rules; measured token count.

## 13. Out of scope (roadmap only)
Flag-combination forensics, explain-user history timeline, editor extension, autonomous free-form coding, status pages, legacy percentage-ramp + GitHub-👍 flow (kept as hidden legacy mode).

## 14. Definition of done (submission)
Every guarantee proven by `pnpm prove`; benchmark + field test published; live demo works from a cold start within ~1 minute; recorded replay online; README in the agreed structure; video `≤2:45` with three chapters (Rehearse, Release, Rescue) ending on `"Zero-harm releases"`; every form field answered with measured numbers.
