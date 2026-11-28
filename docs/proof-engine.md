# Parachute Proof Engine (Phase W1 — Rehearse)

The **Proof Engine** captures anonymized real-world failure and shadow-mismatch inputs, stores them encrypted at rest, replays them inside isolated subprocesses, synthesizes hundreds of deterministic edge-case inputs from learned shapes + AST types (`fast-check` / `hypothesis`) + optional AI hints, exports standalone Vitest / pytest regression suites, and enforces a passkey-gated CI & Core **Proof Gate** before exposure can be raised.

---

## Architecture & Key Modules

| Component | Implementation | Guarantee / Details |
|---|---|---|
| **SDK Input Capture (TS + Python)** | [packages/sdk/src/release.ts](file:///C:/Users/massv/Desktop/NightWatch/packages/sdk/src/release.ts), [packages/sdk/src/redact.ts](file:///C:/Users/massv/Desktop/NightWatch/packages/sdk/src/redact.ts), [sdk-python/parachute_sdk/release.py](file:///C:/Users/massv/Desktop/NightWatch/sdk-python/parachute_sdk/release.py) | `release(flag, { input?, current, next, ... })` is backward-compatible. `capture.enabled` defaults to `false`; captures strictly on failures/mismatches; obeys `fieldAllowlist` (`"all-with-redaction"` or JSON paths), `8192` byte `maxBytes` cap, PII/secret redaction, and refuses `sideEffects !== "none"` unless `allowWithSideEffects: true`. |
| **Encrypted Case Store & Proof Store** | [apps/nightwatch-core/src/parachute/case_store.ts](file:///C:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/case_store.ts), [store.ts](file:///C:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/store.ts) | AES-256-GCM at rest (`PARACHUTE_CASE_ENCRYPTION_KEY`), deduplicated by `fingerprint + inputHash`, capped at `500` cases per flag, `7 day` (`604800s`) TTL expiry with purge API (`POST /api/parachute/releases/:flag/cases/purge`), backed by Postgres-ready `CaseStorageDriver`. |
| **Function Map (`parachute.functions.json`)** | [apps/nightwatch-core/src/parachute/function_map.ts](file:///C:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/function_map.ts), [agent/core.ts](file:///C:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/agent/core.ts), [doctor.ts](file:///C:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/doctor.ts) | Maps each flag to `{ module, current, next, language, sideEffects?, typesFile? }`; populated by Jumpmaster on setup approval and validated by `parachute doctor`. |
| **Isolated Replay Runner** | [apps/nightwatch-core/src/parachute/replay.ts](file:///C:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/replay.ts), [cli.ts](file:///C:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/cli.ts) | `parachute replay <flag> [--ref <git ref>] [--mock <module>]`. Runs `current(input)` and `next(input)` inside isolated Node (`--max-old-space-size`) / Python (`tracemalloc`) child subprocesses with auto-respawn on crash/`process.exit`/timeout; refuses `sideEffects="yes"` without `--mock`. |
| **Seeded Input Synthesizer** | [apps/nightwatch-core/src/parachute/synth.ts](file:///C:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/synth.ts) | `parachute synth <flag> [--n 500] [--seed <num>]`. Combines (a) learned-shape boundary mutations, (b) TS `ts-morph` → `fast-check` & Python `hypothesis` type-driven sampling, and (c) schema-validated optional `@parachute-dev/ai` edge cases. |
| **Standalone Test Exporter** | [apps/nightwatch-core/src/parachute/export_tests.ts](file:///C:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/export_tests.ts) | `parachute replay export <flag> --format vitest\|pytest` emits runnable regression tests + fixtures JSON. |
| **CI Action & Core Proof Gate** | [.github/actions/parachute-proof/action.yml](file:///C:/Users/massv/Desktop/NightWatch/.github/actions/parachute-proof/action.yml), [.github/workflows/parachute-proof-gate.yml](file:///C:/Users/massv/Desktop/NightWatch/.github/workflows/parachute-proof-gate.yml), [brain.ts](file:///C:/Users/massv/Desktop/NightWatch/apps/nightwatch-core/src/parachute/brain.ts), [PasskeyStepUpModal.tsx](file:///C:/Users/massv/Desktop/NightWatch/apps/dashboard/src/components/PasskeyStepUpModal.tsx) | Blocks exposure-raising approvals (`403`) whenever `latestProof.passed === false` unless an authenticated `owner` records a written `overrideReason` + fresh bound passkey assertion (`proof_gate_override` audited). |

---

## Measured Live Docker Compose Demo & Verification

Executed end-to-end against running `postgres`, `flagsmith`, `demo-shop` (`localhost:3000`), `nightwatch-core` (`localhost:4000`), and `dashboard` (`localhost:3001`) containers:

1. **Wrong-Price Bug Captured in Shadow Mode (`checkout_proof`)**:
   - Sent live HTTP `POST http://localhost:3000/api/checkout` requests (`scenario: "wrong-price"`, `coupon: "LOYALTY10"`), triggering the guest + coupon discrepancy (`current: 116.99` vs `next: 999.99`).
   - Verified `GET /api/parachute/releases/checkout_proof/cases` stored **2** redacted, AES-256-GCM encrypted cases.
2. **Replay & Exported Regression Failure → Fix → Proof Pass**:
   - **Buggy `next`**: `parachute replay checkout_proof` reported **`1/2` pass** (`164 ms`); `parachute replay export checkout_proof --format vitest` generated a standalone Vitest file that **exited `1` (FAILED)**.
   - **Fixed `next`**: exported Vitest **exited `0` (PASSED)**; `parachute replay checkout_proof` reported **`2/2` pass** (`135 ms`); `parachute synth checkout_proof --n 500 --seed 42 --no-ai` ran **500 synthetic inputs in `465 ms` with `0` mismatches** (`Proof: 2/2 real cases · 500 synthetic · 0 mismatches`, combined duration `600 ms`).
3. **Zero-Traffic Bug Catch (`fresh_zero_traffic`)**:
   - Ran `parachute synth fresh_zero_traffic --n 500 --seed 42 --no-ai` on a newly mapped flag with **0 captured real cases** (`Proof: 0/0 real cases · 500 synthetic · 168 mismatches`, **`491 ms`**), immediately surfacing the negative-subtotal / guest-coupon defect (`{ subtotal: -1, tier: "guest", coupon: null }`).
4. **Live GitHub PR Proof Comment & Dashboard Release Room**:
   - Posted live sticky PR comment to `Massvippin01/Test#110`: [`https://github.com/Massvippin01/Test/pull/110#issuecomment-7244419250`](https://github.com/Massvippin01/Test/pull/110#issuecomment-7244419250).

![Parachute Proof Gate PR Comment](pr-proof-comment.png)

![Parachute Dashboard Release Room Proof & Encrypted Case Store](proof-dashboard.png)

**PHASE W1 PROOF: PASSED**
