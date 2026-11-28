---
name: parachute-rollout
description: Ship features safely with Parachute ("Every Flagsmith flag gets a parachute") behind self-hosted Flagsmith experiments. Coding agents can create keyed multivariate flags, wire Flagsmith Node SDK tracking, and start/inspect/pause/kill rollouts, while humans with repository write access handle all approvals and shipping via GitHub.
---

# Parachute Guarded Rollout Skill

Ship every new feature behind an experiment so bad releases brake automatically in ~30 seconds while only humans move traffic forward.

## Safety Contract (Non-Negotiable)

| Actor | `init` / `start` / `status` | `pause` / `kill` (Brake) | `approve` / `resume` / `ship` / `abandon` (Accelerator) |
|---|---|---|---|
| Coding agent (`nightwatch` CLI) | Yes | Yes | **NO — Human only** |
| Repo collaborator (`admin` / `maintain` / `write` on GitHub) | Yes | Yes | **Yes (via GitHub issue)** |

- **Never** attempt to run `approve`, `ramp`, `resume`, `ship`, or `abandon` from the CLI or by calling the Flagsmith API directly. Those commands refuse execution (`"Approving and shipping are human-only. Use the GitHub issue."`).
- **Always** route Flagsmith writes through the `flagsmith` CLI and use `nightwatch` CLI for rollout orchestration.

## Step 1 — Pre-Flight Check

Run once in the repository root:

```bash
nightwatch init
```

Verify Flagsmith reachability, Postgres read-only access, GitHub issue config, and copy the printed 3-line SDK snippet.

## Step 2 — Create a Keyed Multivariate Flag (CRITICAL)

Using the `flagsmith` CLI, create your feature flag with `MULTIVARIATE` options that **MUST have `key` set** (`control` / `treatment` or option `key="treatment"`).

> **Important:** In Flagsmith, if a multivariate option omits `key`, the SDK reports `flag.variant = undefined` and records **zero `$flag_exposure` events**, breaking both official results and the Nightwatch brake.

Also ensure `eventProcessorConfig.eventsApiUrl` points to `<FLAGSMITH_API_URL_ROOT>/api` on self-hosted instances so events do not 403 against Flagsmith Cloud.

## Step 3 — Wire Exposure and Outcome Events in Your App

1. **Evaluate the flag ONLY where the change is visible** (for example, server-side inside `/checkout` — never in shared layouts, otherwise unvisited users dilute experiment results):
   ```ts
   const flag = await flagsmith.getExperimentFlag("my_feature", userId);
   const isTreatment = flag.variant === "treatment";
   ```
2. **Track baseline exposure denominator** on checkout/page entry:
   ```ts
   await flagsmith.trackEvent("checkout_view", { identifier: userId });
   ```
3. **Track business outcomes** (`checkout` on success, `error` on exception with trimmed metadata):
   ```ts
   await flagsmith.trackEvent("checkout", { identifier: userId, value: total });
   // On catch(err):
   await flagsmith.trackEvent("error", {
     identifier: userId,
     metadata: { message: err.message, stack: err.stack?.split("\n").slice(0, 3).join("\n") },
   });
   ```

## Step 4 — Start the Guarded Rollout and Hand Off to Humans

Start the rollout in waiting state (`0%` enrolled) and report the opened GitHub issue link to the user:

```bash
nightwatch start my_feature --hypothesis "New checkout increases conversion without raising errors"
```

Then report to the user:
- Link them to the **GitHub issue URL** printed by `nightwatch start` so a human collaborator with `write`/`maintain`/`admin` access can approve Step 1 with `👍` or `/approve`.
- Inspect progress anytime with:
  ```bash
  nightwatch status --json
  ```
- Pull the emergency brake anytime if the user asks or error metrics spike:
  ```bash
  nightwatch kill my_feature
  ```
