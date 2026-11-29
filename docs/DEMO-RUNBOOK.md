# Demo runbook (verified 2026-11-29, 20:50 IST)

Every step below was run tonight and worked. Target length: about 3 minutes.

## Before you press record (5 minutes)

1. **Docker Desktop is running** (it stopped twice tonight). In a terminal:
   ```powershell
   docker compose up -d postgres flagsmith flagsmith-task-processor
   ```
   Open http://localhost:8000 and sign in to the local Flagsmith UI. Keep that tab open.
2. **Keep at least 5 GB free on C:** (the disk filled up once tonight; Docker stops when it does).
3. **Wake and reset the live sandbox** (Render sleeps after 15 idle minutes):
   ```powershell
   Invoke-RestMethod -Method Post -Uri https://parachute-dashboard-ruby.vercel.app/api/parachute/judge/story/reset -ContentType application/json -Body '{}'
   ```
4. **Pre-run the proof** so the result is on screen instantly (it takes about 40 seconds):
   ```powershell
   pnpm prove
   ```
   Expected last line: `ALL PASS (7 checks, ...)`.
5. Browser tabs, in order: landing page, `localhost:3041` (opens during the demo), local Flagsmith, the live dashboard, your Flagsmith Cloud project.

## The script

| Time | Show | Say (short) | Verified result |
|---|---|---|---|
| 0:00 to 0:15 | Landing page, "How the parachute opens": switch **off** for 3 s (users get errors), then **on** (orange canopies) | "Feature flags wait for users to fail. Parachute saves the first one." | Works on https://massvippin01.github.io/NightWatch/ |
| 0:15 to 1:15 | Terminal: `pnpm video-demo` and follow the `>>> PRESENTER` cues | Rehearse (silent shadow, wrong price caught, replay test exported) → you sign a 25% budget with your fingerprint → Jumpmaster raises 5 → 10 → 25% → **asks for 50% and is refused (403 needs_human)** → guests crash → each one gets the old code | Ends with `ZERO-HARM RESULT: 0 users harmed in 600 requests (users saved by the parachute: 3)` |
| 1:15 to 1:30 | When the cue says so: local Flagsmith UI → `pc_checkout_video` (Feature Health unhealthy, guest segment override, identity overrides), then the release page at `localhost:3041` (user river) | "Parachute does its work in Flagsmith: identity overrides quarantine users, a segment override stops guests." | Then press Enter in the terminal to finish |
| 1:30 to 2:00 | Live dashboard → **Live demo** → "Run Jumpmaster yourself": click **Plan a PR**, **Apply shadow** (refused), **Raise to 50%** (refused), **Lower risk** (done) | "Same agent as the CLI and MCP server. It can lower risk on its own. It can never raise it without a human passkey." | Refused rows show "Refused: needs a human passkey" |
| 2:00 to 2:30 | Live dashboard → **Connect**: name a flag → "Create it in Flagsmith" (about 8 s) → switch to Flagsmith Cloud and show `pc_judge_<name>` → back, click **Crash it for guests** → **Open its release room** | "A judge can do this right now on the live site. That flag is real, in Flagsmith Cloud." | Flag appears in Flagsmith Cloud; counts update |
| 2:30 to 2:45 | Terminal: the pre-run `pnpm prove` table | "Seven guarantees, checked live against Flagsmith, every run." | `ALL PASS (7 checks)` |
| 2:45 to 3:00 | Local Flagsmith → Experiments → "Track1 pricing_v2" (experiment 9) | "Track 1: pre-registered test. Checkout +29%, 99.8% chance to win, but the mismatch guardrail failed, so we keep the old pricing." | Results visible in the Flagsmith UI |

## If something goes wrong

- **`localhost:8000` does not load**: Docker stopped. Start Docker Desktop, rerun step 1.
- **The live site shows "Waking up the free server"**: wait about a minute, it recovers on its own.
- **A live button says "Rate limit"**: wait a minute (limits protect the sandbox).
- **Need a clean live state**: rerun step 3 (resets the sandbox and reseeds the sample releases).
- **No time for the full local demo**: the recorded replay at https://massvippin01.github.io/NightWatch/replay/ shows the same story with no backend.

## Extra proof you can point to (no recording needed)

- Agent from a terminal, all verified tonight (state goes to the local file, not the live site):
  `pnpm parachute agent plan --file apps/demo-shop/src/app/api/checkout/route.ts --flag checkout_v2 --json --brief`,
  `agent apply` (refused, G5), `agent request-exposure --pct 50` (refused, needs_human, G7), `agent lower-risk ...` (applied).
- Bot PRs by the agent's own GitHub account in `Massvippin01/Test`: **#97** "chore: clean up shipped flag 'new_checkout'" (stale-flag cleanup, merged) and **#110** (fix PR). That repo is private: make it public, or show the PRs on screen, if you want judges to open them.
- Tests: core 126 passing, Python 9 passing, 6 dashboard browser test files passing.
