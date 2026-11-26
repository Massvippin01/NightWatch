# End-to-End Verification Runbook

> **Rule:** Always start traffic **after** the experiment is started and approved to Step 1+, because Flagsmith filters warehouse event queries by `timestamp >= experiment.started_at`.

## Clean Stack Startup
```bash
docker compose down -v
docker compose up -d
pnpm run setup
node apps/nightwatch-core/dist/cli.js init
```

## Scenario 1 — Normal (Approve 5% → 25% → 50% → Ship)
1. Start rollout and watch loop:
   ```bash
   node apps/nightwatch-core/dist/cli.js start new_checkout
   node apps/nightwatch-core/dist/cli.js watch
   ```
2. In the opened GitHub issue, react `👍` on the Step 1 decision comment.
3. Drive healthy traffic (`Step 1` → `👍` → `Step 2` → `👍` → `Step 3`):
   ```bash
   pnpm sim -- --users 150 --rate 25 --scenario normal --seed 42
   ```
4. Once Step 3 holds cleanly, react `👍` or reply `/ship` on the final decision comment to complete the experiment on `variant`.

## Scenario 2 — Bug (Kill Proposal at 50% → `👎` → Treatment Stops)
1. Approve up to Step 3 (`100%` enrolled / `50%` treatment).
2. Run bug traffic (guest users hit missing `discount` null check):
   ```bash
   pnpm sim -- --users 150 --rate 25 --scenario bug --guest-share 0.4 --seed 42
   ```
3. Within ~40s of passing 50 identities/variant, Nightwatch posts `### 🛑 Kill proposed`.
4. React `👎` (or reply `/kill`); Flagsmith CLI patches treatment allocation to `0%`.

## Scenario 3 — Outage ("Not Your Fault" Pause, No Kill)
1. Set `OUTAGE_MODE=true` in `.env` and restart `demo-shop` (`docker compose up -d demo-shop`).
2. Drive outage traffic:
   ```bash
   pnpm sim -- --users 100 --rate 20 --scenario outage --seed 42
   ```
3. Because Control errors spike `>= 3x` baseline in the latest two 30s windows, Nightwatch calls `pause/` (`errors rose in BOTH versions, looks like a platform problem`) instead of killing the feature.
4. Revert `OUTAGE_MODE=false` when done.
