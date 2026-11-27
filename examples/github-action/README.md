# Nightwatch PR-Merge Auto-Start GitHub Action

Copy [`nightwatch.yml`](./nightwatch.yml) into your application repository at:

```text
.github/workflows/nightwatch.yml
```

No public webhook URL or exposed port is required.

## How it works

1. A developer or coding agent opens a PR that introduces a Flagsmith experiment flag via:
   - Node / TypeScript: `getExperimentFlag("<flag>", userId)`
   - Python: `get_experiment_flag("<flag>", user_id)`
   - Or adds a PR label `nightwatch:<flag>`
2. When the PR is **merged**, GitHub Actions runs `nightwatch.yml`.
3. The workflow opens a GitHub issue labelled `nightwatch-start` containing `<!-- nightwatch-flag:<flag> -->`.
4. Nightwatch Core polls GitHub for open `nightwatch-start` issues on its regular poll interval:
   - If **idle**, it automatically creates/resolves the Flagsmith feature + metrics + experiment at **0% rollout**, posts the **Autopilot Rollout Plan**, and updates the Flagsmith flag description to `🌙 Guarded by Nightwatch · step 0/3 · healthy`.
   - If **another rollout is already active**, it swaps the label to `nightwatch-queued`, comments on the issue explaining what is currently active, and automatically starts it once the active rollout finishes.
5. **Safety boundary:** The GitHub Action has only `issues: write` and **can only START**. It can never approve, advance, or ship. A human collaborator still gives the single `👍` on the autopilot plan before any traffic shifts from `0%`.
