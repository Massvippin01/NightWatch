<p align="center">
  <img src="docs/logo.svg" alt="Parachute logo" width="68" />
</p>

<h1 align="center">Parachute</h1>

<p align="center"><strong>Every Flagsmith flag gets a parachute</strong></p>

<p align="center">Wrap risky code once with <code>@parachute-dev/sdk</code>. Parachute protects users in-request on failures, compares refactors in shadow mode, and uses Flagsmith for asymmetric rollout control.</p>

<p align="center">
  <a href="docs/SPEC.md"><strong>Specification (docs/SPEC.md)</strong></a> ·
  <a href="https://massvippin01.github.io/NightWatch/">Live Landing Page</a> ·
  <a href="#quick-start">Quick Start (1 file)</a> ·
  <a href="https://github.com/Massvippin01/NightWatch/releases">Releases (v1.1.0)</a>
</p>

<p align="center">
  <a href="https://github.com/Massvippin01/NightWatch/actions/workflows/ci.yml"><img src="https://github.com/Massvippin01/NightWatch/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/version-1.1.0-emerald.svg" alt="Version 1.1.0" /></a>
</p>

| Onboarding Wizard (`/setup`) | Automatic Stop & Root-Cause Evidence |
|---|---|
| ![Nightwatch Onboarding Wizard](docs/nightwatch-onboarding.gif) | ![Nightwatch Dashboard During Auto-Stop](docs/nightwatch-autokill.gif) |

---

## Judges: 3-Minute Tour

Parachute ("Every Flagsmith flag gets a parachute") turns every Flagsmith feature rollout into an asymmetric guarded state machine and runtime safety harness: it runs `release(flag, { current, next, ... })` in-request, detects statistical regressions via read-only Postgres telemetry, stops broken variants automatically, and explains why deterministically. Coding agents and CI can start rollouts and lower risk (`pause` / `kill` / `shadow`), while only human collaborators raise risk. See [docs/SPEC.md](docs/SPEC.md) for the single-source specification and Guarantees G1–G6.

| Actor | Start / Status | Brake (`pause` / `kill`) | Approve Plan / Step / Ship |
|---|---|---|---|
| **AI agent / `parachute` CLI** | Yes | Yes | **No — rejected (`exit 1`)** |
| **GitHub Action (on PR merge)** | Yes (`nightwatch-start` issue only) | No | **No — never** |
| **Repo collaborator (`admin` / `maintain` / `write`)** | Yes | Yes (`👎` / `/pause` / `/kill`) | **Yes (`👍` on GitHub issue)** |

Run the full E2E suite from a clone in 4 steps:

```bash
cp .env.example .env && docker compose up -d postgres flagsmith flagsmith-task-processor
pnpm install && pnpm build && pnpm run setup && docker compose up -d
pnpm sim -- --users 25 --rate 2 && pnpm parachute init   # sends events, sets up metrics & runs 9-point doctor
pnpm e2e                                                  # runs guarded, autopilot, bug, outage & Python scenarios
# Open http://localhost:3001 (Parachute Dashboard) and http://localhost:8000 (Flagsmith UI)
```

> **3-minute demo video:** [Watch the 3-minute walkthrough (video link placeholder)](#judges-3-minute-tour)

---

## Why

- **Unit tests pass; real traffic still breaks.** Edge-case nulls (like missing guest discount codes) often show up only when live requests hit production cohorts.
- **AI coding tools ship faster than humans can watch dashboards.** When an agent opens a PR that introduces a feature flag, nobody wants to babysit telemetry charts for an hour per merge.
- **Flagsmith keeps live-rollout mutations structured and away from agents.** Every rollout write goes through the official `flagsmith` CLI (`start/`, `rollout/`, `pause/`, `complete/`), while Nightwatch enforces human-only approval on GitHub before any traffic shifts off `0%`.
- **No AI in failure explanations.** When Nightwatch stops a rollout, it explains failures with zero LLM calls — strictly from Flagsmith's experiment data, Postgres event traits/stack traces, and deterministic Bayesian statistics.

---

## The Flow

1. **PR merged** → GitHub Action detects Flagsmith/Parachute flags (`getExperimentFlag` / `release`) and opens a `nightwatch-start` issue (no public webhook URL needed).
2. **Issue picked up** → Parachute Core resolves or creates the Flagsmith flag, sets `🪂 Protected by Parachute · step 0/3 · healthy`, and posts the Autopilot plan.
3. **One `👍` from a human collaborator** → Rollout begins on autopilot (`5% → 25% → 50%` seeing the new version; `10% → 50% → 100%` rollout).
4. **Fast brake vs careful accelerator** → By default every `30s`, Parachute checks raw Flagsmith Postgres events for regressions or platform outages; every `5m` (configurable hold & accelerator interval), Flagsmith official results gate forward promotion.
5. **Auto-stop or ship** → If errors in the new version breach 5 safety checks on 2 consecutive runs, Parachute stops the new version back to `0%` (`18.2s–18.5s` detect and `0.85s–1.71s` live user cutoff verified at `15s` brake interval / `0.5m` hold time), probes `/checkout` every `100ms`, and posts a deterministic **`🔎 Evidence`** card. Otherwise it ships cleanly to `100%` of users.
6. **Release report closes the issue** → Parachute posts the closing report on GitHub, archives `reports/<flag>-<YYYY-MM-DD-HHMM>-issue<N>.md`, restores the original Flagsmith flag description, and closes the issue.

---

## Quick Start

Install Parachute in an empty folder with **one file** (`docker-compose.quickstart.yml`) — zero repo clone and zero `.env` editing:

```bash
mkdir nightwatch && cd nightwatch
curl -fsSL https://raw.githubusercontent.com/Massvippin01/NightWatch/main/docker-compose.quickstart.yml -o docker-compose.quickstart.yml
docker compose -f docker-compose.quickstart.yml up -d
```

Then read the one-time setup code (`NW-XXXX-XXXX`) printed by `nightwatch-core` and open the setup wizard at **`http://localhost:3001`**:

```bash
docker compose -f docker-compose.quickstart.yml logs nightwatch-core
```

<details>
<summary>Running from a local clone with Demo Shop & full E2E scenarios</summary>

```bash
cp .env.example .env
docker compose up -d postgres flagsmith flagsmith-task-processor
pnpm install && pnpm build && pnpm run setup
docker compose up -d
pnpm sim -- --users 25 --rate 2 && pnpm nightwatch doctor
pnpm demo
```

</details>

---

## Use It in Your App

### 1. Optional `nightwatch.yml` (repo root or `NIGHTWATCH_CONFIG`)

Defaults work with zero config file (`new_checkout`, steps `10,50,100`, `error` guardrail, `checkout` / `checkout_view`). Override any field per repo or via CLI flags:

```yaml
flag: checkout_v2
steps: [10, 50, 100]      # enrolled % -> 5%, 25%, 50% treatment traffic
hold_minutes: 3
mode: autopilot           # guarded | autopilot
ship: ask                 # ask | auto
guardrail_events: [error] # lower is better
success_event: checkout   # higher is better
view_event: checkout_view
```

### 2. Node.js (`@flagsmith/nodejs`)

```ts
const flag = await flagsmith.getExperimentFlag("checkout_v2", userId);
await flagsmith.trackEvent("checkout_view", { identifier: userId });
await flagsmith.trackEvent("checkout", { identifier: userId, value: 129.99 });
await flagsmith.trackEvent("error", { identifier: userId, traits: { cohort: "guest" }, metadata: { message: err.message, stack } });
```

### 3. Python (`flagsmith`)

See [examples/python-app/app.py](examples/python-app/app.py) for the complete runnable microservice:

```python
variant = fs.get_experiment_flag("checkout_v2", uid).value or "control"
fs.track_event("checkout_view", identifier=uid)
fs.track_event("checkout", identifier=uid, value=99.0)
fs.track_event("error", identifier=uid, traits={"cohort": cohort}, metadata={"message": str(e), "stack": traceback.format_exc()})
```

### 4. PR-Merge GitHub Action

Copy [examples/github-action/nightwatch.yml](examples/github-action/nightwatch.yml) to `.github/workflows/nightwatch.yml` in your repo (see [examples/github-action/README.md](examples/github-action/README.md)). When a merged PR adds `getExperimentFlag(...)` / `get_experiment_flag(...)` or carries label `nightwatch:<flag>`, GitHub opens a `nightwatch-start` issue that Nightwatch Core picks up automatically (and queues with `nightwatch-queued` if another rollout is already running).

---

## Guarded vs Autopilot

| Behavior | `mode: guarded` (default) | `mode: autopilot` |
|---|---|---|
| **Human approvals required** | `👍` / `/approve` at every step (`1 → 2 → 3 → ship`) | **One `👍` / `/approve-plan`** at Step 0 |
| **Step advancement (`5% → 25% → 50%`)** | Proposes when hold time & safety checks pass; waits for human | Auto-advances when hold time & safety checks pass |
| **5 safety checks breached (`2/2` runs)** | Proposes stop (`👎` or `/kill` stops, `/pause` pauses) | **Stops automatically to `0%`** and posts `🔎 Evidence` |
| **Platform outage / SRM / checkout drop** | Pauses new version & alerts humans | Pauses new version & stops auto-advancing until `/resume` |
| **Final 100% ship** | Waits for human `👍` / `/ship` | Configurable (`ship: ask` or `ship: auto`) |

---

## Who Can Do What

| Action | Bot CLI / Agent | GitHub Action | Non-collaborator / Bot User | Collaborator (`write` / `maintain` / `admin`) | Nightwatch Core (`nightwatch-core`) |
|---|---|---|---|---|---|
| Create `nightwatch-start` / `nightwatch` issue | Yes | **Yes (start-only)** | No | Yes | Yes |
| Poll DB & compute Bayesian stats / `🔎 Evidence` | Read-only | No | No | Read-only UI | Yes (zero LLM calls) |
| Pull emergency brake (`pause` / `kill`) | Yes | No | Refused | Yes (`👎` / `/pause` / `/kill`) | Yes (auto-kill in autopilot / `AUTO_KILL=true`) |
| Approve plan / approve step / `/resume` / `/ship` | **Refused (`exit 1`)** | **Never** | **Refused (replied on issue)** | **Yes (`👍` / `/approve` / `/ship`)** | Refused (only advances *after* human `👍` plan approval) |
| Write to Core HTTP API (`:4000`) | **405 Method Not Allowed** | — | **405** | **405** | Strictly `GET`/`HEAD` read-only |

---

## Measured Results

Measured live against self-hosted Flagsmith Docker containers (from [PLAN.md](PLAN.md), verified across `pnpm e2e`, `python-app`, and live PR auto-start runs):

| Scenario | Brake Interval | Hold Time | Time to Detect | Time to Kill | Cutoff Latency (`/checkout` `0/20`) | Users Protected | Issue |
|---|---|---|---|---|---|---|---|
| `autopilot-bug` (Round 1) | `15s` | `0.5m` | `18.5s` | `0.0s` (auto-kill) | `1.71s` | `1,314` (`93.9%`, `~611` err prevented) | [#29](https://github.com/Massvippin01/Test/issues/29) |
| `autopilot-bug` (Round 2) | `15s` | `0.5m` | `18.2s` | `0.0s` (auto-kill) | `0.85s` | `1,235` (`94.4%`, `~524` err prevented) | [#30](https://github.com/Massvippin01/Test/issues/30) |
| `guarded-bug` (Round 1) | `15s` | `0.5m` | `17.5s` | `17.5s` (human `👎`) | `0.89s` | `127` (`48.8%`, `~53` err prevented) | [#25](https://github.com/Massvippin01/Test/issues/25) |
| `python-app` (Flask/HTTP bug) | `15s` | `0.5m` | `18.9s` | `0.0s` (auto-kill) | `0.24s` | `1,414` (`89.2%`, `guest` `app.py:30`) | [#45](https://github.com/Massvippin01/Test/issues/45) |
| `outage` (Not-Your-Fault Shield) | `15s` | `0.5m` | Detected in `15s` poll | **Paused (no false kill)** | — | `195` | [#32](https://github.com/Massvippin01/Test/issues/32) |
| `PR Auto-Start` (`checkout_v2`) | `15s` | `0.5m` | Clean (`0` err) | Shipped `100%` | — | `674` exposed (`114` vs `150` chk) | [#47](https://github.com/Massvippin01/Test/issues/47) |

---

## Screenshots

### Flagsmith UI — Live Guarded Flag Description
![Flagsmith Flag Guarded by Nightwatch](docs/flagsmith-guarded.png)

### Onboarding Wizard (`/setup` — Zero-Terminal Setup GIF)
![Nightwatch Onboarding Wizard](docs/nightwatch-onboarding.gif)

### Releases Overview (`/` — Light & Dark Mode)
![Nightwatch Releases Overview](docs/releases-list.png)

### Release Detail — Stopped Automatically (`/releases/[id]`)
![Nightwatch Stopped Release Story Timeline](docs/release-stopped.png)

### Release Detail — Shipped Cleanly (`/releases/[id]`)
![Nightwatch Shipped Release Story Timeline](docs/release-shipped.png)

### Dashboard — Auto-Stop & Telemetry
![Nightwatch Dashboard During Stop](docs/dashboard-kill.png)

### Deterministic `🔎 Evidence` Card (Zero AI)
![Nightwatch Deterministic Evidence Card](docs/evidence-card.png)

### Release Report
![Nightwatch Release Report Card](docs/release-report.png)

### GitHub Issue Control Plane
![Nightwatch GitHub Rollout Issue](docs/github-issue.png)

---

## Architecture

![Nightwatch Architecture Diagram](docs/architecture.png)

---

## Honest Limits

- **Requires a separate GitHub bot account / token:** Because Parachute ignores `GITHUB_TOKEN`'s own login to prevent self-approval, the repository collaborator pressing `👍` / `/approve` must use a different GitHub user than `GITHUB_TOKEN`.
- **Requires sufficient statistical sample size:** The 5-gate brake intentionally waits for `>= 50` exposed identities per variant and `>= 5` treatment errors across 2 consecutive checks to avoid false kills on tiny samples.
- **One active rollout at a time:** Parachute manages one active experiment per runner (`state.json`); additional `nightwatch-start` issues queue automatically under `nightwatch-queued` and begin as soon as the active rollout ends.
- **Honest bug boundaries:** See [docs/SPEC.md](docs/SPEC.md#1-what-parachute-catches-honest-bug-table) for exact fault boundaries (including what requires `validate()`, side-effect commit points, or cannot be caught without invariants).

---

## Roadmap

- **GitHub App authentication:** Replace the separate bot PAT requirement with a first-class GitHub App (`nightwatch[bot]`) so any repo maintainer can install Nightwatch in one click.
- **Additional guardrail adapters:** Latency percentiles (`p95`/`p99`), Prometheus/Datadog query drivers, and revenue/cart-abandonment metric templates.
- **Concurrent rollout workers:** Partition per-flag state locks to guard multiple experiments concurrently across teams.

---

## Built On / Credits

- **[Flagsmith](https://www.flagsmith.com/):** Self-hosted Docker Compose stack, official `flagsmith` CLI (`flagsmith api`), `@flagsmith/nodejs` & Python SDKs, and the Bayesian statistical engine ported from Flagsmith's `api/experimentation/stats.py`.
- Inspired by progressive delivery systems **Flagger**, **Argo Rollouts**, and **Kayenta** (credits for canary control loop concepts; all Nightwatch code is original).

---

## License

[MIT](LICENSE)
