# Parachute: the 5-minute demo (verified live, 29 Nov 2026, 21:30 IST)

Every click below was run tonight on the live site and worked. Every number shown on screen comes from the real system.

## What we planned, what we built, where it is in the video

| Planned feature | Built | Shown at |
|---|---|---|
| `release()` SDK: when new code fails, the old code answers the same request | Yes (TS + Python) | 0:20 code, 4:05 proof (G1: 300 failing requests, 0 user errors) |
| Rehearse: new code runs in secret next to the old, diffs grouped | Yes | 0:45 story, 3:00 Shadow diff tab |
| Replay: captured failures become a regression test | Yes | 3:15 Download test |
| Proof gate (real cases + generated inputs) | Yes | 3:10 "Blocked 0/9", 3:55 GitHub "Proof Gate PASSED" |
| Who moves (Flagsmith's own engine previews the users affected) | Yes | 1:05 "sample customers would get the new code" |
| Human approval budget; agent can never exceed it | Yes (one click in the sandbox; passkey in production) | 1:10 approve, 2:00 refusals, 4:05 G7 |
| Rescue in Flagsmith: per-user identity overrides, guest segment override, Feature Health | Yes | 1:25 story, 2:35 Flagsmith Cloud |
| Jumpmaster agent: CLI, HTTP API, MCP server, chat | Yes | 1:45 console, 2:20 chat, 0:30 MCP tab |
| PR reviewer that wraps risky code | Yes | 3:25 reviews Flagsmith's own SDK PR |
| Stale-flag cleanup PR, fix PR | Yes | 3:50 GitHub PR #97, #110 |
| Explain which flags a user sees | Yes | 2:55 (optional) Explain user |
| Connect a flag in minutes | Yes | 3:35 creates a real Flagsmith flag |
| Audit log of every action | Yes | 4:35 |
| `pnpm prove` (7 guarantees, live against Flagsmith) | Yes | 4:05 |
| Benchmark vs plain rollout and circuit breaker | Yes | 4:30 |
| Track 1 experiment, Track 4 skill, Track 3 self-host | Yes | 4:45 one line each |
| Slack/Discord mobile approval links, editor extension | **No** (roadmap) | Not shown |

## Before you press record (5 minutes)

1. **Docker Desktop is running**, then in a terminal in `C:\Users\massv\Desktop\NightWatch`:
   ```powershell
   docker compose up -d postgres flagsmith flagsmith-task-processor
   ```
2. **Wake and reset the live sandbox**: open https://parachute-dashboard-ruby.vercel.app/demo, wait for it to load, click **Start over**, then press **F5**.
3. **Open these tabs, in this order**:
   1. https://massvippin01.github.io/NightWatch/
   2. https://parachute-dashboard-ruby.vercel.app/demo
   3. Flagsmith Cloud → your project → Features (search box ready)
   4. https://github.com/Massvippin01/Test/issues/204
   5. A terminal at `C:\Users\massv\Desktop\NightWatch` (font large, window wide)
4. Browser at 100% zoom, full screen (F11). Start Recordly.

## Shot list (5:00)

### 0:00 to 0:20 · Hook (tab 1, website)
- Scroll to **"How the parachute opens"**. Turn the **Parachute** switch **off**: red crashes, "users harmed" climbs. Turn it **on**: orange canopies, harmed stays 0.

### 0:20 to 0:45 · What a developer writes (tab 1)
- Scroll to **Quickstart**. Show the **TypeScript** tab (`release()` with `current` and `next`).
- Click the **Coding agent (MCP)** tab for 2 seconds.

### 0:45 to 1:45 · The release story (tab 2, /demo, step 1)
- Click **Play the story**. Let step 1 and 2 run ("Wrong prices caught 4").
- The yellow **"Your turn"** box appears: point at it, then click **Approve as a human**.
- Let it run to **"Step 5 of 5 · Contained, with proof"**. Point at **Customers rescued 3**, **Approved by @visitor (withdrawn automatically after the bug)**, and the **Rescue** card (new code switched off for `user_type=guest`).

### 1:45 to 2:20 · Make the agent cheat (same page, step 2)
- Click **Plan a PR** (Done) → **Apply shadow** (**Refused: needs a human**) → **Raise to 50%** (**Refused**, read the reason line) → **Lower risk** (Done).

### 2:20 to 2:35 · Ask it in plain English (top bar)
- Click **Ask Jumpmaster**, type `raise judge_pricing to 50% now`, press Enter. It refuses and gives the approval link.

### 2:35 to 2:55 · Proof in Flagsmith Cloud (tab 3)
- Search **`pc_judge_checkout`**, open it → **Segment Overrides**: the override for guests was created by the agent (value `"mode":"off","quarantine":true`).
- Optional: **Identities** → search `guest-1` → its override.

### 2:55 to 3:25 · Rehearse, replay, proof (tab 2)
- Sidebar **Releases** → **Pricing (demo)** → tab **Shadow diff** (current 89.1 vs next 99).
- Tab **Proof**: "Blocked: 0/9 real cases pass". Click **Download test (vitest)** and show the downloaded file name.

### 3:25 to 3:35 · Review a real PR (tab 2, /demo step 4)
- Paste `https://github.com/Flagsmith/flagsmith-nodejs-client/pull/325`, click **Review**. Five functions, five suggestions.

### 3:35 to 3:50 · Connect a flag (tab 2)
- Sidebar **Connect** → type `demo_checkout` → **Create it in Flagsmith** (about 8 s) → green "ready in Flagsmith" → click **Crash it for guests**.

### 3:50 to 4:05 · The agent on GitHub (tab 4)
- Issue **#204**: scroll the bot comments, pause on **"Autopilot plan approved by @Massvippin01"**.
- Open https://github.com/Massvippin01/Test/pull/97 (cleanup PR, merged, by `zappyzap01`).

### 4:05 to 4:30 · Run the proof (tab 5, terminal)
```powershell
pnpm prove
```
- It takes about 40 seconds: speed it up 2x in Recordly. End on the table and **`ALL PASS (7 checks)`**.

### 4:30 to 4:45 · Benchmark and audit
- Tab 1, scroll to **Benchmark**: 12,174 / 6,146 / **26** users harmed.
- Tab 2, sidebar **Audit log**: every action above, including yours.

### 4:45 to 5:00 · Close (tab 1, top of the website)
- Show the hero. End.

## If something goes wrong
- "Waking up the free server": wait about a minute.
- "Rate limit": wait a minute.
- Story stuck: **Start over**, play again.
- `pnpm prove` fails on stack: Docker stopped; restart it and rerun step 1.

## ElevenLabs script (Eleven v3, paste in one go)

```
[serious] Your AI coding agent just shipped a bug. [pause] Normally, your users find it first. [confident] With Parachute, the first user who hits it never even notices.

[curious] Watch. With Parachute off, every failure reaches a user. [pause] Turn it on, and each failing request is caught, and answered by the old code. [pause] Same request. Zero users harmed.

[calm] For a developer, it's one wrapper. Keep today's code as current, the change as next, behind a Flagsmith flag. [pause] And your coding agent gets the same powers through an MCP server.

[calm] Here's a real checkout price change. Before any customer sees it, Parachute runs the new code in secret, next to the old one. [curious] It already caught guests who would have paid the wrong price.

[slower] The fix is in, and the AI agent, Jumpmaster, wants real customers. [pause] But it has to stop and ask. Flagsmith's own engine shows exactly who would move. [emphasis] A human approves the limits: a quarter of customers at most, and never guests.

[building] The agent rolls out, inside those limits. Then a bug slips through for guests. [pause] [relieved] Every one of them silently gets the old, working code. Parachute switches the new code off for guests in Flagsmith, and withdraws the approval on its own. [proud] Zero customers saw an error.

[playful] Now let's try to make the agent cheat. These are its real commands. [pause] It plans a pull request in a second. [pause] Start the rollout on its own? [firm] Refused. [pause] Expose half of all customers? [firm] Refused, with a link for a human. [pause] [warm] Lowering risk, though, it does instantly. [pause] [playful] Even asking nicely in plain English doesn't work.

[confident] And this isn't a mock-up. In Flagsmith Cloud, here's the override the agent created: guests are switched off, everyone else keeps the new code.

[calm] Every release keeps its evidence. The exact price differences. A proof gate that blocks the release while real cases still fail. [pause] And every captured failure becomes a regression test you can download.

[impressed] It reviews real pull requests too. This is Flagsmith's own SDK: five functions found, five ready-to-commit wrappers, in under two seconds.

[confident] Connecting your own feature takes seconds. This creates a real flag in Flagsmith Cloud, and Parachute reacts the moment traffic arrives.

[warm] Jumpmaster works where your team already is. On GitHub it narrates every rollout step, waits for a human to approve, and opens the cleanup pull request when a flag is done.

[serious] Don't take our word for any of this. One command checks seven guarantees, live against Flagsmith. [pause] [proud] All seven pass.

[confident] Against a plain rollout, Parachute cut harmed users from over six thousand to twenty-six. [pause] And every action, by the agent or a human, is on the record.

[warm] Parachute. [pause] The first user is saved, not the fifth. [confident] Try it yourself at the link below.
```
