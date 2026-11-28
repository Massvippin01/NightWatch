# Nightwatch AI Strong-Tier Bake-Off (`docs/ai-eval.md`)

Evaluated **5 planted TypeScript checkout/billing regressions** against live Gemini AI Studio models (gemini-3.8-flash vs gemini-4-hydrogen), enforcing strict TypeScript typecheck + runtime regression tests.

## Summary Scoreboard
| Model | Bugs Fixed (Typecheck + Behavior) | Strict Typecheck Pass | Avg Latency | Daily Quota Used |
|---|---|---|---|---|
| `gemini-3.8-flash` | 3/5 | 3/5 | 52921 ms | 6/20 |
| `gemini-4-hydrogen` | 4/5 | 5/5 | 10129 ms | 5/20 |

**Winner (`AI_MODEL_STRONG` set in `.env`):** `gemini-4-hydrogen` (fallback order: `gemini-3.8-flash,gemini-3.6-flash,gemini-3-flash-preview,gemini-2.5-flash`).

## Per-Bug Breakdown
| Bug | Model | Typecheck | Fix Verified | Latency | Notes |
|---|---|---|---|---|---|
| `guest-null-discount` | `gemini-3.8-flash` | ✅ | ✅ | 2 ms | Passed strict typecheck and behavioral bug check |
| `rare-tax-bucket-overflow` | `gemini-3.8-flash` | ❌ | ❌ | 1582 ms | All candidate models failed or exhausted (gemini-3.8-flash: HTTP 503 high demand) |
| `ios-applepay-missing-card` | `gemini-3.8-flash` | ✅ | ✅ | 72068 ms | Passed strict typecheck and behavioral bug check |
| `negative-price-underflow` | `gemini-3.8-flash` | ✅ | ✅ | 70933 ms | Passed strict typecheck and behavioral bug check |
| `latency-retry-cap` | `gemini-3.8-flash` | ❌ | ❌ | 120022 ms | All candidate models failed or exhausted (gemini-3.8-flash: The operation was aborted due to timeout) |
| `guest-null-discount` | `gemini-4-hydrogen` | ✅ | ✅ | 4603 ms | Passed strict typecheck and behavioral bug check |
| `rare-tax-bucket-overflow` | `gemini-4-hydrogen` | ✅ | ✅ | 20736 ms | Passed strict typecheck and behavioral bug check |
| `ios-applepay-missing-card` | `gemini-4-hydrogen` | ✅ | ✅ | 4610 ms | Passed strict typecheck and behavioral bug check |
| `negative-price-underflow` | `gemini-4-hydrogen` | ✅ | ✅ | 6423 ms | Passed strict typecheck and behavioral bug check |
| `latency-retry-cap` | `gemini-4-hydrogen` | ✅ | ❌ | 14271 ms | Runtime fix check failed: Expected capped server retry delay <= 5000ms, got {"shouldRetry":true,"delayMs":10000} |

## Tier Configuration & Limits Policy
- **Strong tier (`AI_MODEL_STRONG` + `AI_MODEL_STRONG_FALLBACKS`)**: fix patches & flow drafting (`5 req/min`, `20 req/day` per model).
- **Fast tier (`AI_MODEL_FAST` + `AI_MODEL_FAST_FALLBACKS`)**: risk hints & release summaries (`15 req/min`, `500 req/day` per model).
- All responses cached by SHA-256 input hash under `.nightwatch-data/ai-cache/`; benchmarks run with `AI_ENABLED=false` or `AI_CACHE_ONLY=true`.
