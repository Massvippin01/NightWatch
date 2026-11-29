<p align="center">
  <img src="docs/logo.svg" alt="Parachute logo" width="68" />
</p>

<h1 align="center">Parachute</h1>

<p align="center"><strong>Every Flagsmith flag gets a parachute</strong></p>

<p align="center">Wrap risky code once with <code>@parachute-dev/sdk</code> (or Python <code>parachute-sdk</code>). <strong>Jumpmaster</strong> rehearses every change on real traffic and real failures, releases only within human passkey-signed authority, and rescues the very first failing request in-flight.</p>

<p align="center">
  <a href="docs/MASTER.md"><strong>Master Plan (docs/MASTER.md)</strong></a> ·
  <a href="docs/SPEC.md"><strong>Specification (docs/SPEC.md)</strong></a> ·
  <a href="https://massvippin01.github.io/NightWatch/">Landing Page</a> ·
  <a href="#quick-start">Quick Start</a>
</p>

<p align="center">
  <a href="https://github.com/Massvippin01/NightWatch/actions/workflows/ci.yml"><img src="https://github.com/Massvippin01/NightWatch/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/version-1.1.0-emerald.svg" alt="Version 1.1.0" /></a>
</p>

| In-Request Parachute Opening | Passkey-Signed Exposure Step-Up |
|---|---|
| ![Parachute Opening Animation](docs/parachute-opening.gif) | ![WebAuthn Passkey Approval Flow](docs/passkey-approve.gif) |

| Shadow Noise-Cancelled Diffs | Live Flagsmith Config Sync & Undo |
|---|---|
| ![Shadow Mode Diffs](docs/shadow-diff.gif) | ![Settings Push Live in Flagsmith](docs/settings-live.gif) |

---

## Rehearse. Release. Rescue.

Parachute protects teams — and their AI coding agents — when shipping risky changes behind Flagsmith companion flags (`pc_<flag>`, without ever repurposing existing app flags):

1. **Rehearse (Shadow & Verification):** Run `next` silently alongside `current` on sampled traffic (only when `sideEffects: "none"`), auto-cancel naturally noisy fields, learn response contracts, and catch logic regressions before users are exposed.
2. **Release (Human Passkey-Signed Control, G5 & G7):** Lowering risk (`live -> shadow -> off`, identity quarantine, segment containment) is automatic; raising risk requires an authenticated `owner` or `approver` verified with a single-use WebAuthn passkey assertion bound to the exact diff (`HttpOnly; SameSite=Strict` + CSRF). API keys (`admin`, `agent`, `ingest`, `browser`), localhost origin, and `viewer` accounts cannot raise exposure.
3. **Rescue (In-Request Differential Recovery):** On throw, async rejection, `AbortSignal` timeout, invalid output, or contract violation in `next`, `current` answers the same request inside the timeout budget (zero harm on first failure; `both failed` is never miscounted, G6). Side-effecting writes run once inside `ctx.commit()`.

> **Agent:** **Jumpmaster** reads PRs/diffs, proposes `release()` wrappers, explains shadow mismatches and failures (deterministic math first + optional budgeted free-tier AI labeled `"AI draft, may be wrong"`), opens check-verified draft fix PRs and stale-flag cleanup PRs, and exposes an MCP server (`plan_release`, `apply_shadow`, `release_status`, `explain`, `lower_risk`, `raise_risk`) where exposure-raising tools always return a Dashboard approval link.

See [docs/SPEC.md](docs/SPEC.md) for Guarantees **G1–G7**, [docs/MASTER.md](docs/MASTER.md) for the single-source roadmap, and [docs/GAP.md](docs/GAP.md) for current implementation status.

---

## Quick Start

### Docker Compose (Self-Hosted Flagsmith + Core + Dashboard + Demo Shop)

```bash
cp .env.example .env
docker compose up -d postgres flagsmith flagsmith-task-processor
pnpm install && pnpm build && pnpm run setup
docker compose up -d
# Dashboard: http://localhost:3001 · Flagsmith: http://localhost:8000 · Demo Shop: http://localhost:3000
```

### Wrap Risky Code Once

**Node / TypeScript (`@parachute-dev/sdk`)**

```ts
import { ParachuteClient } from "@parachute-dev/sdk";

const parachute = new ParachuteClient({
  ingestUrl: process.env.PARACHUTE_INGEST_URL,
  apiKey: process.env.PARACHUTE_INGEST_KEY,
  flagsmith, // @flagsmith/nodejs with enableLocalEvaluation: true (reads pc_checkout_v2)
});

export async function priceCart(user: { id: string; plan: string }, cart: Cart) {
  return parachute.release(
    "checkout_v2",
    {
      sideEffects: "none",
      current: () => legacyPrice(cart),
      next: () => newPrice(cart),
    },
    { identity: user.id, traits: { user_type: user.plan } }
  );
}
```

**Python (`sdk-python/`)**

```python
from parachute_sdk import ParachuteClient

parachute = ParachuteClient(
    ingest_url=os.environ["PARACHUTE_INGEST_URL"],
    api_key=os.environ["PARACHUTE_INGEST_KEY"],
    flagsmith=flagsmith_client, # reads companion flag pc_checkout_v2
)

quote = parachute.release(
    "checkout_v2",
    current=lambda: legacy_price(cart),
    next=lambda ctx: new_price(cart),
    side_effects="none",
    identity=user["id"],
    traits={"user_type": user["plan"]},
)
```

---

## Security & Role Model

| Actor | Read / Status | Lower Risk (`shadow`/`off`, quarantine, stop segment) | Raise Risk / Promote |
|---|---|---|---|
| **Jumpmaster (MCP / CLI / Chat)** | Yes | Yes (logged with CLI trace) | **Blocked — returns Dashboard passkey approval link** |
| **API Keys (`admin`, `agent`, `ingest`, `browser`)** | Scoped | `agent`/`admin` only (`browser` quarantines single UI identity only) | **Blocked (`403 Forbidden`)** |
| **Dashboard `viewer` (even with passkey)** | Yes | No | **Blocked (`403 Forbidden`)** |
| **Dashboard `owner` / `approver` + Passkey Step-Up** | Yes | Yes (1 click) | **Yes (single-use WebAuthn UV assertion bound to diff)** |

---

## Verification

```bash
pnpm build
pnpm test                                        # Vitest across SDK, Stats, AI & Core (incl. P-256 WebAuthn tests)
python -m pytest sdk-python apps/dashboard/e2e/test_dashboard_ui.py -v
pnpm nightwatch verify-safety --json
```

For the legacy percentage-ramp + GitHub-👍 rollout mode, see [docs/legacy.md](docs/legacy.md).

## License

[MIT](LICENSE)

## Proof

- `pnpm prove` checks guarantees G1 to G7 live and prints a PASS/FAIL table: [docs/prove.md](docs/prove.md).
- `pnpm benchmark:parachute` compares a plain percentage rollout, a 5-in-a-row breaker and Parachute: [docs/benchmark-parachute.md](docs/benchmark-parachute.md).
