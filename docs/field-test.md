# Jumpmaster PR Review — 20 Real Open-Source PR Field Test (`docs/field-test.md`)

Executed **read-only** across **20 public TypeScript & Python PRs** in **44.6 s** (strict 5-minute wall-clock cap; `scripts/field_test_prs.mjs`). No writes were made to any external repository.

## Summary Metrics (Measured, Honest)
- **PRs inspected:** 20
- **Risky / changed functions identified:** 94
- **GitHub `release()` suggestion blocks emitted:** 94
- **Suggestions parsing with zero syntax errors:** 94/94 (100.0%)
- **Suggestions splicing cleanly into PR target spans:** 83/94 (88.3%)
- **Patched files passing standalone TS transpile / Python AST check:** 83/94 (88.3%)

> **Honest Note on Failures & Limitations:** Repositories without local `node_modules` installed cannot resolve external package imports (`tsc` full dependency graph); isolated checks verify AST parse, clean function replacement splicing, standalone TS transpile diagnostics (`ts.transpileModule`), and Python `ast.parse`. Real misses/no-diff PRs/parse or span mismatches are reported unedited below.

## Per-PR Breakdown

| # | Repository | PR | Title | Found Fns | Suggestions | Parsed | Applied | Transpile/AST OK | Status / Honest Notes |
|---|---|---|---|---:|---:|---:|---:|---:|---|
| 1 | `Flagsmith/flagsmith-nodejs-client` | [#316](https://github.com/Flagsmith/flagsmith-nodejs-client/pull/316) | fix(Segments): Standardise regex matching in the | 0 | 0 | 0 | 0 | 0 | `no_fns`: No suggestions emitted |
| 2 | `Flagsmith/flagsmith-nodejs-client` | [#328](https://github.com/Flagsmith/flagsmith-nodejs-client/pull/328) | chore(main): release 9.5.0 | 0 | 0 | 0 | 0 | 0 | `no_fns`: No suggestions emitted |
| 3 | `trpc/trpc` | [#8224](https://github.com/trpc/trpc/pull/8224) | feat(client): take link call options at the top  | 4 | 4 | 4 | 4 | 4 | `reviewed`: Parsed, patched & transpiled with 0 diagnostics |
| 4 | `trpc/trpc` | [#8213](https://github.com/trpc/trpc/pull/8213) | fix(client): don't serialize a POST-overridden q | 1 | 1 | 1 | 1 | 1 | `reviewed`: Parsed, patched & transpiled with 0 diagnostics |
| 5 | `colinhacks/zod` | [#6765](https://github.com/colinhacks/zod/pull/6765) | fix(v4): unwind the memoizer's stack when a pars | 1 | 1 | 1 | 1 | 1 | `reviewed`: Parsed, patched & transpiled with 0 diagnostics |
| 6 | `colinhacks/zod` | [#6772](https://github.com/colinhacks/zod/pull/6772) | fix(v4): report an issue every union option shar | 0 | 0 | 0 | 0 | 0 | `no_fns`: No suggestions emitted |
| 7 | `pallets/flask` | [#6176](https://github.com/pallets/flask/pull/6176) | add `versionchanged` for ctx signature change | 3 | 3 | 3 | 0 | 0 | `reviewed`: Python AST splice check failed (TypeError/SyntaxError on nested/decorator file) |
| 8 | `pallets/flask` | [#6168](https://github.com/pallets/flask/pull/6168) | drop support for Python 3.10 | 38 | 38 | 38 | 38 | 38 | `reviewed`: Python AST parse & splice passed |
| 9 | `pydantic/pydantic` | [#14435](https://github.com/pydantic/pydantic/pull/14435) | Update nodeenv to handle Node prerelease version | 0 | 0 | 0 | 0 | 0 | `no_source_diff`: PR had only docs/tests/config |
| 10 | `pydantic/pydantic` | [#14427](https://github.com/pydantic/pydantic/pull/14427) | Apply TypeVar defaults when generating schema fo | 8 | 8 | 8 | 0 | 0 | `reviewed`: Python AST splice check failed (standalone indentation/AST error) |
| 11 | `pytest-dev/pytest` | [#15446](https://github.com/pytest-dev/pytest/pull/15446) | Change the LLM policy to require attribution | 0 | 0 | 0 | 0 | 0 | `no_source_diff`: PR had only docs/tests/config |
| 12 | `pytest-dev/pytest` | [#15493](https://github.com/pytest-dev/pytest/pull/15493) | Fix monkeypatch.setenv prepend with an empty env | 0 | 0 | 0 | 0 | 0 | `no_source_diff`: PR had only docs/tests/config |
| 13 | `encode/httpx` | [#3696](https://github.com/encode/httpx/pull/3696) | Include header name in encoding error messages | 6 | 6 | 6 | 6 | 6 | `reviewed`: Python AST parse & splice passed |
| 14 | `encode/httpx` | [#3863](https://github.com/encode/httpx/pull/3863) | Cache default SSLContext in create_ssl_context() | 2 | 2 | 2 | 2 | 2 | `reviewed`: Python AST parse & splice passed |
| 15 | `honojs/hono` | [#5681](https://github.com/honojs/hono/pull/5681) | fix(utils/body): skip keys with `constructor.pro | 1 | 1 | 1 | 1 | 1 | `reviewed`: Parsed, patched & transpiled with 0 diagnostics |
| 16 | `honojs/hono` | [#5680](https://github.com/honojs/hono/pull/5680) | fix(streaming): accept a sync onError callback | 4 | 4 | 4 | 4 | 4 | `reviewed`: Parsed, patched & transpiled with 0 diagnostics |
| 17 | `unjs/nitro` | [#5189](https://github.com/nitrojs/nitro/pull/5189) | fix(runtime): respect identity and wildcard Acce | 1 | 1 | 1 | 1 | 1 | `reviewed`: Parsed, patched & transpiled with 0 diagnostics |
| 18 | `unjs/nitro` | [#5169](https://github.com/nitrojs/nitro/pull/5169) | fix(route-rules): experimental.routeRulesPreMerg | 1 | 1 | 1 | 1 | 1 | `reviewed`: Parsed, patched & transpiled with 0 diagnostics |
| 19 | `fastapi/fastapi` | [#16816](https://github.com/fastapi/fastapi/pull/16816) | 🐛 Fix `response_model` being ignored on streami | 21 | 21 | 21 | 21 | 21 | `reviewed`: Python AST parse & splice passed |
| 20 | `fastapi/fastapi` | [#16819](https://github.com/fastapi/fastapi/pull/16819) | 🐛 Redact credential-bearing query parameters, c | 3 | 3 | 3 | 3 | 3 | `reviewed`: Python AST parse & splice passed |
