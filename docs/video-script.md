# Demo video script: 2:45, three chapters

Target length 2:45 (hard limit for the form). Three chapters: Rehearse, Release, Rescue. Ends on "Zero-harm releases".

How to record: run `pnpm video-demo` in the terminal. It starts a throwaway core and the dashboard, prints presenter cues (lines starting `>>> PRESENTER`), and waits for **your real passkey** (it never uses a virtual authenticator). Fixed seed 42; traffic is simulated by the script through the real SDK and the real Flagsmith. Have three windows ready: terminal, Parachute (`http://localhost:3041`), Flagsmith UI (`http://localhost:8000`). The script's pauses (`[Enter]`) are for you to switch windows; the times below assume you press Enter quickly. Record the screen at 1080p with the narration as a voice-over take.

Before the first take: sign in to the Flagsmith UI once, so its login is not on camera. Rehearse the passkey step: untick both boxes under "Who it covers" in the budget dialog (the script's cue says so) so the budget covers guests.

## Shot list

| Time | On screen | Narration (read as written) |
|---|---|---|
| 0:00 to 0:10 | Landing page (`site/index.html`, served locally or on GitHub Pages), section "How the parachute opens": flip the Parachute switch OFF for 3 seconds (red crashes, "users harmed" climbs), then ON (orange canopies open, harmed stays 0) | "Every feature flag waits for your users to fail, then turns off. Parachute saves the first user, in the same request." |
| 0:10 to 0:20 | Landing page hero: sky, drifting parachutes, "The first user is saved, not the fifth." | "Parachute lets teams, and their AI coding agents, ship risky code without risking users. Three stages." |
| 0:20 to 0:30 | Terminal: `pnpm video-demo` starts; Flagsmith UI tab showing the companion flag `pc_checkout_video` appearing | "One wrapper around the risky function. Parachute creates a companion flag in Flagsmith. Your own flags stay untouched." |
| 0:30 to 0:55 | Terminal: "200 requests ran in shadow. Users who saw a wrong price: 0. Requests where new differs from old: 26". Then Parachute Shadow tab: grouped mismatches, "0 users exposed" | "Chapter one, Rehearse. A new pricing rule runs silently next to the old one on copies of real traffic. It does not crash, it just charges guests ten times the price. A normal rollout would never notice. Zero users saw it." |
| 0:55 to 1:10 | Terminal: "Replay test exported ... 26 real cases"; the test file open; then "Proof gate on the fix: 26/26 real cases pass, 500 synthetic, 0 mismatches" | "The failing cases become a replay test. The fix has to pass them, plus five hundred synthetic inputs, before it can go further." |
| 1:10 to 1:25 | Terminal: "Who-moves at 25%: 121 moving, 354 staying". Parachute budget composer opening | "Chapter two, Release. First, who moves: real recent users, evaluated with Flagsmith's own engine. Nobody is surprised." |
| 1:25 to 1:50 | Parachute dashboard: your passkey prompt (Windows Hello / fingerprint). Budget bar turns "active, max 25%". Terminal: "budget signed by a human passkey: ACTIVE" | "A human signs a budget with a real passkey: how far, for whom, for how long. This is the fingerprint. The agent cannot fake it." |
| 1:50 to 2:05 | Terminal: Jumpmaster 5%, 10%, 25%: `applied_inside_budget`. Then "agent asks for 50%: HTTP 403 needs_human" and the approval link | "Jumpmaster steps up inside that budget, on its own. Ask for more than the human signed, and the answer is four-oh-three. Exposure is the line." |
| 2:05 | Cut to terminal: "3. RESCUE" banner | "Chapter three, Rescue. Now the bug nobody rehearsed: the new checkout crashes for guests." |
| 2:05 to 2:25 | Terminal: "400 requests: 400 answered with a price (HTTP 200), 0 user-visible errors. First guest saved on request #5". Parachute release page: parachute opened, user river | "The first guest hits the crash. The parachute opens, the old code answers the same request, the user gets a two hundred. Not the fifth user. The first." |
| 2:25 to 2:38 | Flagsmith UI: Feature Health shows Unhealthy; segment override for `user_type=guest`; identity overrides for the quarantined users | "In Flagsmith: the failing users are quarantined with identity overrides, guests are contained with a segment override, and Feature Health turns Unhealthy. All through the Flagsmith CLI." |
| 2:38 to 2:45 | Terminal, large: "ZERO-HARM RESULT: 0 users harmed in 600 requests". Then benchmark line: 26 vs 6146 vs 12174 | "Zero users harmed. Over seven bug scenarios in our benchmark, Parachute harmed twenty-six users; a plain rollout, six thousand. Zero-harm releases." |

## Notes for the take

- Opening hook is inside the first 10 seconds (row 1). Do not start with a logo.
- Say "simulated traffic" once, in chapter one or on the end card; do not hide it. Suggested on-screen caption in the corner during all chapters: "Simulated traffic, real SDK, real Flagsmith."
- The 26 users in the benchmark are post-commit failures; if there is room, add: "the twenty-six are payments already taken, which no fallback can safely repeat." If not, it is in the README.
- If the Flagsmith UI is slow to show Feature Health, cut to it after the script prints "health=unhealthy"; do not claim it before it shows.
- Do not mention Track 1 results as a win: the real experiment was not significant (see `docs/track1/experiment.md`).
- Last frame: repo URL and "Rehearse. Release. Rescue."
