# Parachute — Master Plan Gap Analysis (against `docs/MASTER.md` v3, Sections 3–12)

Generated during **Phase W0** by inspecting the actual codebase. Every status reflects verified behavior and file paths as of this commit.

Legend: **DONE** = implemented & tested · **PARTIAL** = core mechanism exists, missing v3 scope · **MISSING** = not yet built

---

## Section 3: The Three Stages

### REHEARSE — *"Is the new code right before anyone sees it?"*
| Item | Status | Implementing Files & Notes |
|---|---|---|
| **Shadow execution** (`sideEffects: "none"`, noise-cancelled diffs, refactor vs behaviour-change) | **DONE** | `packages/sdk/src/release.ts`, `packages/sdk/src/compare.ts`, `packages/sdk/src/config.ts`, `sdk-python/parachute_sdk/release.py`, `sdk-python/parachute_sdk/compare.py`, `apps/nightwatch-core/src/parachute/brain.ts`, `apps/dashboard/src/components/release-room/ReleaseShadowFailuresUsersTabs.tsx` |
| **Replay** (opt-in allowlisted/redacted/encrypted failure & mismatch capture with TTL → regression tests) | **DONE** | `packages/sdk/src/release.ts`, `sdk-python/parachute_sdk/release.py`, `apps/nightwatch-core/src/parachute/case_store.ts`, `replay.ts`, `export_tests.ts`, `apps/nightwatch-core/src/parachute/proof.test.ts` |
| **Synthesize** (deterministic input synthesis from types/learned schema + optional AI edge cases) | **DONE** | `apps/nightwatch-core/src/parachute/synth.ts`, `apps/nightwatch-core/src/parachute/function_map.ts`, `apps/nightwatch-core/src/parachute/proof.test.ts` |
| **Proof gate** (free GitHub Action running replay + synthesize on PRs) | **DONE** | `.github/actions/parachute-proof/action.yml`, `.github/workflows/parachute-proof-gate.yml`, `apps/nightwatch-core/src/parachute/brain.ts`, `apps/dashboard/src/components/PasskeyStepUpModal.tsx` |
| **PR review by Jumpmaster** (walkthrough table, GitHub suggestion blocks wrapping risky functions, repo learnings) | **PARTIAL** | Diff analyzer and `release()` wrapper generator exist (`apps/nightwatch-core/src/parachute/agent/intake.ts`, `apps/nightwatch-core/src/parachute/agent/core.ts`), but GitHub PR inline suggestions/walkthrough table and dismissal learnings are missing. |

### RELEASE — *"Who gets it, and who allowed it?"*
| Item | Status | Implementing Files & Notes |
|---|---|---|
| **Who moves** (evaluate real recent identities via Flagsmith engine before & verify after every change) | **DONE** | `apps/nightwatch-core/src/parachute/who_moves.ts` (`@flagsmith/nodejs` `getEvaluationResult`, `computeWhoMovesPreview`, `verifyExposureConvergence`), `apps/dashboard/src/components/BudgetComposer.tsx` |
| **Signed autonomy budget** (default passkey-signed `{flag, max exposure %, segments, duration, proof, auto-stop}` + strict passkey-per-step fallback) | **DONE** | `apps/nightwatch-core/src/parachute/budget.ts`, `webauthn.ts`, `routes.ts`, `apps/dashboard/src/components/BudgetComposer.tsx`, `apps/nightwatch-core/src/parachute/w2_budget.test.ts` |
| **Exposure is the line** (agents never raise exposure beyond human-signed passkey authority) | **DONE** | `apps/nightwatch-core/src/parachute/budget.ts` (`requestExposure` + `withFlagExposureLock`), `auth.ts`, `routes.ts`, `agent/core.ts`, `agent/mcp.ts`, `cli.ts` |

### RESCUE — *"What if it still breaks?"*
| Item | Status | Implementing Files & Notes |
|---|---|---|
| **Parachute SDK** (`release()`, differential failure G1/G6, commit points G3, React boundary, Python parity) | **DONE** | `packages/sdk/src/release.ts`, `packages/sdk/src/react.tsx`, `sdk-python/parachute_sdk/release.py` (optional top-level `input?` arg for replay capture to be added in Replay phase). |
| **Quarantine & containment** (Flagsmith identity overrides via local eval, segment overrides, Feature Health unhealthy) | **DONE** | `apps/nightwatch-core/src/parachute/flagsmith_sync.ts`, `apps/nightwatch-core/src/parachute/brain.ts`, `packages/sdk/src/config.ts`, `apps/nightwatch-core/src/health.ts` |
| **Cause card & fix PR** (investigation board w/ ruled-in/out hypotheses, confidence, fix PR linked to replay test) | **PARTIAL** | Deterministic fingerprints/segment attribution and check-verified draft fix PRs exist (`apps/nightwatch-core/src/parachute/brain.ts`, `apps/nightwatch-core/src/parachute/agent/core.ts`, `apps/nightwatch-core/src/detectors.ts`, `apps/nightwatch-core/src/evidence.ts`). Interactive investigation board, confidence score, and replay-test linking are missing. |

---

## Section 4: Jumpmaster (Agent Design)
| Item | Status | Implementing Files & Notes |
|---|---|---|
| **Workflow-first deterministic core + optional AI** (`"AI writes · math decides · humans approve"`) | **DONE** | `apps/nightwatch-core/src/parachute/agent/core.ts`, `packages/ai/src/index.ts` |
| **Plan shown before acting & verified result after every action** | **PARTIAL** | Plans previewed (`agent/intake.ts`, `AgentInboxPanel.tsx`); CLI execution recorded; post-change who-moves engine verification missing. |
| **Recorded step-through runs, confidence per proposal, per-run AI cost/tokens, 👍/👎 repo learnings** | **PARTIAL** | Activity log, model, and `tokensEstimate` stored (`apps/nightwatch-core/src/parachute/agent/types.ts`, `core.ts`, `apps/dashboard/src/components/AgentInboxPanel.tsx`). Dedicated step-through run UI, proposal confidence, and 👍/👎 feedback persistence missing. |
| **Interfaces: Dashboard, CLI, MCP, GitHub Action, Slack/Discord mobile passkey links** | **PARTIAL** | Dashboard Inbox/chat (`AgentInboxPanel.tsx`), CLI (`apps/nightwatch-core/src/cli.ts`), MCP 6 tools (`apps/nightwatch-core/src/parachute/agent/mcp.ts`), Slack/GitHub notifications config (`apps/nightwatch-core/src/parachute/store.ts`) DONE. Dedicated `Jumpmaster runs` nav view, Discord webhook, mobile passkey approval links, and PR proof/review Action missing. |
| **All 5 Track 2 capabilities** (wrapper PRs, PR → flagged rollout, human-approved rollout, cleanup PRs, `explain-user`) | **PARTIAL** | Wrapper codemod (`intake.ts`), shadow/live rollout (`agent/core.ts`), and stale-flag cleanup PR (`cleanup.ts`, `agent/core.ts`) DONE. `explain-user` command/page is MISSING. |

---

## Section 5: Guarantees & Honest Limits
| Item | Status | Implementing Files & Notes |
|---|---|---|
| **G1–G6 tested** | **DONE** | `docs/correctness.md`, `packages/sdk/src/correctness.test.ts`, `packages/sdk/src/hardening.test.ts`, `packages/sdk/src/scale.test.ts`, `sdk-python/tests/test_parachute.py`, `apps/nightwatch-core/src/parachute/brain.test.ts`, `apps/nightwatch-core/src/parachute/agent/agent.test.ts`, `apps/dashboard/e2e/test_dashboard_ui.py` |
| **G7** (agent increases exposure only within passkey-signed budget; regression revokes budget) | **DONE** | `apps/nightwatch-core/src/parachute/budget.ts`, `w2_budget.test.ts`, `apps/dashboard/e2e/test_w2_release_budget.py`, `docs/release-budget.md` |
| **`pnpm prove`** (single live G1–G7 PASS/FAIL suite) | **MISSING** | Currently verified across Vitest + pytest + `verify-safety`; unified live `pnpm prove` runner missing. |
| **Honest limits documentation** | **DONE** | `docs/SPEC.md` (Section 1 honest bug table) |

---

## Section 6: Flagsmith Usage
| Item | Status | Implementing Files & Notes |
|---|---|---|
| **Companion flags `pc_<flag>`** (never repurpose app flags) | **DONE** | `packages/sdk/src/config.ts` (`toCompanionFlagName`), `sdk-python/parachute_sdk/release.py` (`to_companion_flag_name`), `apps/nightwatch-core/src/parachute/flagsmith_sync.ts`, `apps/demo-shop/src/lib/parachute.ts` |
| **Identity overrides + `use_identity_overrides_in_local_eval` + segment overrides** | **DONE** | `apps/nightwatch-core/src/parachute/flagsmith_sync.ts`, `apps/nightwatch-core/src/flagsmith.ts`, `apps/nightwatch-core/src/doctor.ts` |
| **Feature Health webhook provider + Experimentation metrics (`parachute`, `mismatch`, `checkout`)** | **DONE** | `apps/nightwatch-core/src/health.ts`, `apps/nightwatch-core/src/parachute/flagsmith_sync.ts`, `apps/nightwatch-core/src/setup.ts` |
| **Node + Python SDKs + Flagsmith CLI for every write** | **DONE** | `packages/sdk/`, `sdk-python/`, `apps/nightwatch-core/src/flagsmith.ts`, `apps/nightwatch-core/src/flagsmith.test.ts` |
| **Code References** (Flagsmith OSS availability check) | **PARTIAL** | Confirmed supported in Flagsmith OSS container (`POST /api/v1/projects/<id>/code-references/`); wired via `pushFlagsmithCodeReferences` in `apps/nightwatch-core/src/flagsmith.ts` & `flagsmith_sync.ts` (live round-trip verification after project setup pending). |
| **Flagsmith evaluation engine for who-moves** | **DONE** | `apps/nightwatch-core/src/parachute/who_moves.ts` (`@flagsmith/nodejs` `getEvaluationResult`), `apps/dashboard/src/components/BudgetComposer.tsx` |

---

## Section 7: Experience
| Item | Status | Implementing Files & Notes |
|---|---|---|
| **Theme "Sky" & Release Stage Bar / Budget Bar / User River** | **PARTIAL** | Polished light/dark UI, Tailwind design system, SSE stream + SVG Parachute animation, WCAG focus rings, and 0-error mobile responsiveness (`apps/dashboard/`) exist. `"Sky"` palette refresh, left nav (`Inbox · Releases · Jumpmaster runs · Explain user · Settings`), `⌘K` palette, `⌘J` chat, stage/budget bars, and user river remain to be built. |

---

## Section 8: Credibility Pack
| Item | Status | Implementing Files & Notes |
|---|---|---|
| **`pnpm prove` (G1–G7 live PASS/FAIL)** | **MISSING** | Not yet built. |
| **Correctness matrix** | **DONE** | `docs/correctness.md` |
| **Always-valid statistics for rate signals** | **PARTIAL** | Bayesian/binomial and SRM stats exist (`packages/stats/src/index.ts`, `apps/nightwatch-core/src/rules.ts`); always-valid sequential / e-value tests for continuous rate monitoring missing. |
| **3-way benchmark** (plain % rollout vs 5-strike breaker vs Parachute) | **PARTIAL** | 70-trial benchmark harness exists (`scripts/benchmark.ts`, `docs/benchmark.md`); updating to compare all 3 modes including time-to-tested-fix needed. |
| **Field test of Jumpmaster PR review (~20 real OSS PRs)** | **PARTIAL** | 5 local demo PR runs documented (`docs/agent-eval.md`); 20-PR public OSS field test missing. |

---

## Section 9: Adoption Pack
| Item | Status | Implementing Files & Notes |
|---|---|---|
| **Zero migration (companion flags) & 2-min Connect + live first-event check** | **DONE** | `packages/sdk/src/config.ts`, `apps/dashboard/src/components/ConnectFlagCard.tsx`, `apps/dashboard/src/app/setup/page.tsx` |
| **One wrapper by Jumpmaster PR suggestion** | **PARTIAL** | Draft wrapper generated locally (`apps/nightwatch-core/src/parachute/agent/intake.ts`); GitHub PR suggestion blocks missing. |
| **Node & Python SDKs + Self-hosted Docker Compose** | **DONE** | `packages/sdk/`, `sdk-python/`, `docker-compose.yml`, `docker-compose.quickstart.yml` |
| **GitHub Codespaces button & One-click free deploy** (Vercel + Render + Neon) | **MISSING** | Missing `.devcontainer/devcontainer.json` and cloud deployment manifests/env templates. |

---

## Section 10: Free Deployment ($0)
| Item | Status | Implementing Files & Notes |
|---|---|---|
| **GitHub Pages landing page + recorded Judge Mode replay** | **PARTIAL** | `site/index.html` and `.github/workflows/pages.yml` deployed; recorded Judge Mode interactive replay missing. |
| **Vercel Hobby same-origin proxy + `PARACHUTE_PUBLIC_URL` WebAuthn binding** | **DONE** | `apps/dashboard/src/app/api/parachute/[...path]/route.ts`, `apps/nightwatch-core/src/parachute/webauthn.ts` (`resolveRpContext` derived strictly from `PARACHUTE_PUBLIC_URL`), `w2_budget.test.ts` |
| **Direct SSE with signed short-lived stream token (CORS)** | **DONE** | `POST /api/parachute/stream-token` + `/stream` HMAC verification & Dashboard-origin CORS (`apps/nightwatch-core/src/parachute/routes.ts`, `api.ts`, `apps/dashboard/src/components/release-room/ReleaseLiveTab.tsx`) |
| **Render free Docker + Neon free Postgres state store** | **MISSING** | Core persistence (`apps/nightwatch-core/src/parachute/store.ts`) currently writes local JSON (`parachute-db.json`); Postgres schema/adapter + waking-up UI + keep-warm GitHub Action missing. |
| **Flagsmith Plan A vs Plan B spike & Cloud quota in `doctor`** | **MISSING** | Self-hosted Flagsmith tested (`docs/spike/`); Flagsmith Cloud free tier refresh/quota spike and `doctor` check missing. |
| **Free AI chain + per-PR cache + per-visitor limits** | **PARTIAL** | Provider chain + daily quota + disk cache DONE (`packages/ai/src/index.ts`); per-visitor Judge Mode rate limiting missing. |

---

## Section 11: Judge Experience
| Item | Status | Implementing Files & Notes |
|---|---|---|
| **Live Demo Judge Mode** (`▶ Play the story`, `Paste any public GitHub PR`, sandbox passkey budget, recorded Pages backup) | **PARTIAL** | `DEMO_MODE=true` banner + live Chromium WebAuthn passkey registration/step-up (`apps/dashboard/src/components/AppHeader.tsx`, `apps/dashboard/src/app/login/page.tsx`) DONE; guided story player, public PR reviewer, sandbox budget, and Pages replay backup missing. |

---

## Section 12: Hackathon Tracks
| Item | Status | Implementing Files & Notes |
|---|---|---|
| **Track 2 (Main): Jumpmaster (CLI + API + MCP, time saved, signed budget + passkey)** | **PARTIAL** | CLI, HTTP API, MCP server, time-saved banner, and strict passkey step-up DONE (`agent/`). Signed budgets and Jumpmaster UX polish remain. |
| **Track 3: Self-hosted Flagsmith + Dashboard + Agent + Compose/Images/Codespaces** | **PARTIAL** | `docker-compose.yml`, `.github/workflows/docker-publish.yml`, Flagsmith CLI integration, and Dashboard DONE; Codespaces missing. |
| **Track 1: Flagsmith Experimentation** (50/50 experiment, `checkout` primary + `parachute`/`mismatch` guardrails) | **PARTIAL** | `apps/nightwatch-core/src/parachute/flagsmith_sync.ts` creates `parachute` & `mismatch` occurrence metrics on `pc_<flag>`; adding primary `checkout` metric and clean 50/50 hypothesis wiring remaining. |
| **Track 4: Agent Skill via CLIs + safety + token count** | **PARTIAL** | Skill exists in repo for legacy flow; Jumpmaster skill update and measured token count benchmark remaining. |
