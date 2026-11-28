import * as http from "node:http";
import React from "react";
import { describe, expect, it } from "vitest";
import {
  NoiseCalibrator,
  ParachuteClient,
  ParachuteConfigError,
  SchemaContractLearner,
  diffValues,
  redactValue,
  validateReleaseConfig,
} from "./index.js";
import { Release, ReleaseErrorBoundary } from "./react.js";
import type { ParachuteEvent } from "./types.js";

function createDeterministicRng(seed = 1234567): () => number {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

describe("docs/SPEC.md Section 1: Honest Bug Table (All 12 Rows)", () => {
  it("Row 1: Crash (next throws synchronously) -> falls back to current() in same request", async () => {
    const events: ParachuteEvent[] = [];
    const client = new ParachuteClient({ onEvent: (e) => events.push(e) });
    client.configStore.setStaticConfig("checkout", { mode: "live" });

    const out = await client.release(
      "checkout",
      {
        current: () => ({ discountCode: "LEGACY", total: 100 }),
        next: () => {
          const discountConfig: any = undefined;
          return { discountCode: discountConfig.discount_code, total: 90 };
        },
        sideEffects: "none",
      },
      { identity: "guest-1", traits: { user_type: "guest" } }
    );

    expect(out).toEqual({ discountCode: "LEGACY", total: 100 });
    expect(events.at(-1)?.kind).toBe("regression_recovered");
  });

  it("Row 2: Async error inside call (rejected promise) -> falls back to current()", async () => {
    const events: ParachuteEvent[] = [];
    const client = new ParachuteClient({ onEvent: (e) => events.push(e) });
    client.configStore.setStaticConfig("async_fn", { mode: "live" });

    const out = await client.release(
      "async_fn",
      {
        current: async () => "ok-current",
        next: async () => Promise.reject(new Error("async upstream rejected")),
        sideEffects: "none",
      },
      { identity: "u-2" }
    );

    expect(out).toBe("ok-current");
    expect(events.at(-1)?.kind).toBe("regression_recovered");
  });

  it("Row 3: Too slow -> AbortSignal timeout fires and falls back to current() for async work", async () => {
    const events: ParachuteEvent[] = [];
    const client = new ParachuteClient({ onEvent: (e) => events.push(e) });
    client.configStore.setStaticConfig("slow_checkout", { mode: "live", timeoutMs: 25 });

    let abortedSeen = false;
    const out = await client.release(
      "slow_checkout",
      {
        current: async () => ({ path: "fast_current" }),
        next: async (ctx) => {
          ctx.signal.addEventListener("abort", () => {
            abortedSeen = true;
          });
          await new Promise((r) => setTimeout(r, 120));
          return { path: "slow_next" };
        },
        sideEffects: "none",
      },
      { identity: "u-3" }
    );

    expect(out).toEqual({ path: "fast_current" });
    expect(abortedSeen).toBe(true);
    expect(events.at(-1)?.kind).toBe("regression_recovered");
  });

  it("Row 4: Invalid result -> validate() / declarative validators / learned contract trigger current() fallback", async () => {
    const events: ParachuteEvent[] = [];
    const client = new ParachuteClient({ onEvent: (e) => events.push(e) });

    // Learn contract from 1,000 healthy shadow responses (SPEC >=200 type / >=1000 null-rate thresholds)
    client.configStore.setStaticConfig("pricing", { mode: "shadow", shadowSample: 0, calibrationSample: 0 });
    for (let i = 0; i < 1000; i++) {
      await client.release(
        "pricing",
        { current: () => ({ total: 100, currency: "INR" }), next: () => ({ total: 100, currency: "INR" }), sideEffects: "none" },
        { identity: `seed-${i}` }
      );
    }

    // In live: validator or learned contract failure recovers to current
    client.configStore.setStaticConfig("pricing", {
      mode: "live",
      validators: { nonNegativeFields: ["total"] },
    });

    const negOut = await client.release(
      "pricing",
      {
        current: () => ({ total: 99, currency: "INR" }),
        next: () => ({ total: -5, currency: "INR" }),
        validate: (r) => r.total > 0,
        sideEffects: "none",
      },
      { identity: "u-4a" }
    );
    expect(negOut).toEqual({ total: 99, currency: "INR" });
    expect(events.at(-1)?.kind).toBe("regression_recovered");

    const contractBreakOut = await client.release(
      "pricing",
      {
        current: () => ({ total: 99, currency: "INR" }),
        next: () => ({ total: 99 } as any), // missing currency learned as non-null
        sideEffects: "none",
      },
      { identity: "u-4b" }
    );
    expect(contractBreakOut).toEqual({ total: 99, currency: "INR" });
    expect(events.at(-1)?.kind).toBe("regression_recovered");
  });

  it("Row 5: Wrong result in a refactor -> caught in shadow mode before live exposure", async () => {
    const events: ParachuteEvent[] = [];
    const client = new ParachuteClient({ onEvent: (e) => events.push(e) });
    client.configStore.setStaticConfig("refactor_price", {
      mode: "shadow",
      shadowSample: 1.0,
      shadowKind: "refactor",
    });

    const returned = await client.release(
      "refactor_price",
      {
        current: () => ({ total: 99, currency: "INR" }),
        next: () => ({ total: 999, currency: "INR" }),
        sideEffects: "none",
      },
      { identity: "u-5" }
    );
    await client.drain();

    expect(returned).toEqual({ total: 99, currency: "INR" });
    const mismatch = events.find((e) => e.kind === "shadow_mismatch");
    expect(mismatch).toBeDefined();
    expect(mismatch?.diffs?.[0]).toMatchObject({ path: "total", current: 99, next: 999 });
  });

  it("Row 6: UI crash (React) -> Error boundary catches crash and renders current component", () => {
    const events: ParachuteEvent[] = [];
    const oldComp = React.createElement("div", null, "Old Checkout UI");
    const newComp = React.createElement("div", null, "Broken New UI");

    const boundary = new ReleaseErrorBoundary({
      flag: "checkout_ui",
      mode: "live",
      identity: "u-6",
      current: oldComp,
      next: newComp,
      onEvent: (ev) => events.push(ev),
    });

    // Normal live render yields next
    expect(boundary.render()).toBe(newComp);

    // Simulated React render throw -> getDerivedStateFromError + componentDidCatch
    const errState = ReleaseErrorBoundary.getDerivedStateFromError();
    boundary.state = errState;
    boundary.componentDidCatch(new Error("Cannot read properties of undefined (reading 'cta')"));

    expect(boundary.render()).toBe(oldComp);
    expect(events.at(-1)?.kind).toBe("ui_crash_recovered");

    // Helper functional wrapper renders cleanly
    const el = Release({ flag: "checkout_ui", mode: "off", current: oldComp, next: newComp });
    expect(el.props.mode).toBe("off");
  });

  it("Row 7: Error after call returns -> attributed via AsyncLocalStorage and reported", async () => {
    const events: ParachuteEvent[] = [];
    const client = new ParachuteClient({ onEvent: (e) => events.push(e) });
    client.configStore.setStaticConfig("bg_job", { mode: "live" });

    let bgDone!: Promise<void>;
    const res = await client.release(
      "bg_job",
      {
        current: () => "old",
        next: () => {
          // Detached background job failing 10ms AFTER release() returns
          bgDone = new Promise<void>((resolve) => {
            setTimeout(() => {
              client.captureAsyncError(new Error("Webhook worker failed asynchronously"));
              resolve();
            }, 15);
          });
          return "accepted";
        },
        sideEffects: "none",
      },
      { identity: "u-7", traits: { plan: "pro" } }
    );

    expect(res).toBe("accepted"); // request already returned
    await bgDone;
    const asyncEv = events.find((e) => e.kind === "async_post_return_error");
    expect(asyncEv).toMatchObject({
      flag: "bg_job",
      identity: "u-7",
      errorMessage: "Webhook worker failed asynchronously",
    });
  });

  it("Row 8: Gradual problems -> execution telemetry captured for statistical detectors", async () => {
    const events: ParachuteEvent[] = [];
    const client = new ParachuteClient({ onEvent: (e) => events.push(e) });
    client.configStore.setStaticConfig("gradual_flag", { mode: "live" });

    const out = await client.release(
      "gradual_flag",
      { current: () => "old", next: () => "new_hidden_cta", sideEffects: "none" },
      { identity: "u-8" }
    );
    expect(out).toBe("new_hidden_cta");
    expect(events.at(-1)?.kind).toBe("execution");
  });

  it("Row 9: Plausible wrong result in a NEW feature -> caught only if invariant/validate is defined", async () => {
    const events: ParachuteEvent[] = [];
    const client = new ParachuteClient({ onEvent: (e) => events.push(e) });
    client.configStore.setStaticConfig("new_rule", {
      mode: "shadow",
      shadowSample: 1.0,
      shadowKind: "behaviour_change",
    });

    // Without invariant in behaviour_change mode, plausible new value passes shadow
    await client.release(
      "new_rule",
      { current: () => ({ sumItems: 100, total: 100 }), next: () => ({ sumItems: 100, total: 120 }), sideEffects: "none" },
      { identity: "u-9a" }
    );
    await client.drain();
    expect(events.at(-1)?.kind).toBe("shadow_match");

    // With invariant total <= sumItems -> caught!
    await client.release(
      "new_rule",
      {
        current: () => ({ sumItems: 100, total: 100 }),
        next: () => ({ sumItems: 100, total: 120 }),
        validate: (v) => v.total <= v.sumItems,
        sideEffects: "none",
      },
      { identity: "u-9b" }
    );
    await client.drain();
    expect(events.at(-1)?.kind).toBe("shadow_error");
  });

  it("Row 10: Data already written wrongly (post-commit) -> never undone/re-run; rethrows & records post_commit_failure", async () => {
    const ledger: string[] = [];
    const events: ParachuteEvent[] = [];
    const client = new ParachuteClient({ onEvent: (e) => events.push(e) });
    client.configStore.setStaticConfig("charge_flag", { mode: "live" });

    await expect(
      client.release(
        "charge_flag",
        {
          current: () => {
            ledger.push("old_charge");
            return "old";
          },
          next: async (ctx) => {
            await ctx.commit(() => ledger.push("new_bad_row"));
            throw new Error("downstream receipt failure");
          },
          sideEffects: "yes",
        },
        { identity: "u-10" }
      )
    ).rejects.toThrow("downstream receipt failure");

    expect(ledger).toEqual(["new_bad_row"]);
    expect(events.at(-1)?.kind).toBe("post_commit_failure");
  });

  it("Row 11: Sync freeze / unknown stall risk acknowledged -> unknown defaults cleanly to current()", async () => {
    const client = new ParachuteClient();
    const out = await client.release(
      "unconfigured_flag",
      { current: () => "safe_sync", next: () => "unused", sideEffects: "none" },
      { identity: "u-11" }
    );
    expect(out).toBe("safe_sync");
  });

  it("Row 12: Code not wrapped in release() -> emits zero Parachute events (invisible)", () => {
    const events: ParachuteEvent[] = [];
    const client = new ParachuteClient({ onEvent: (e) => events.push(e) });
    const unwrappedFn = () => 42;
    expect(unwrappedFn()).toBe(42);
    expect(events).toHaveLength(0);
    void client;
  });
});

describe("docs/SPEC.md Section 3: Guarantees G1-G6 & Core Mechanisms", () => {
  it("G1: User is never shown an error caused by next() when current() works (unless post-commit)", async () => {
    const client = new ParachuteClient();
    client.configStore.setStaticConfig("g1", { mode: "released", timeoutMs: 20 });

    const r1 = await client.release(
      "g1",
      {
        current: () => "safe",
        next: () => {
          throw new Error("sync boom");
        },
        sideEffects: "none",
      },
      { identity: "g1-u1" }
    );
    expect(r1).toBe("safe");
  });

  it("G2: release() never throws its own errors (bad config, bad redaction, callback crash) and shadow never alters return value", async () => {
    // Throw in onEvent callback & bad flagsmith client must never leak SDK error
    const client = new ParachuteClient({
      onEvent: () => {
        throw new Error("user callback exploded");
      },
      flagsmith: {
        getEnvironmentFlags: async () => ({
          getFeatureValue: () => "{not valid json",
        }),
      },
    });
    expect(
      await client.release(
        "g2",
        { current: () => ({ value: 77 }), next: () => ({ value: 999 }), sideEffects: "none" },
        { identity: "g2-u1" }
      )
    ).toEqual({ value: 77 });

    // Refuses shadow at config-validation time cleanly
    expect(() => validateReleaseConfig("pay", { sideEffects: "yes" }, { mode: "shadow" })).toThrow(
      ParachuteConfigError
    );

    // Runtime shadow with sideEffects="yes" refuses shadow safely & returns current() without throwing
    const events: ParachuteEvent[] = [];
    const shClient = new ParachuteClient({ onEvent: (e) => events.push(e) });
    shClient.configStore.setStaticConfig("pay", { mode: "shadow", shadowSample: 1 });
    let nextCalled = false;
    const val = await shClient.release(
      "pay",
      {
        current: () => ({ paid: false }),
        next: () => {
          nextCalled = true;
          return { paid: true };
        },
        sideEffects: "yes",
      },
      { identity: "g2-u2" }
    );
    expect(val).toEqual({ paid: false });
    expect(nextCalled).toBe(false);
    expect(events.at(-1)?.kind).toBe("config_refused");
  });

  it("G3: Code marked with side effects never runs twice", async () => {
    const client = new ParachuteClient();
    client.configStore.setStaticConfig("g3", { mode: "live" });
    let sideEffectRuns = 0;

    // 1. Failure BEFORE commit -> fallback runs cleanly once
    await client.release(
      "g3",
      {
        current: () => {
          sideEffectRuns++;
          return "charged-old";
        },
        next: async () => {
          throw new Error("failed validation before charge");
        },
        sideEffects: "yes",
      },
      { identity: "g3-u1" }
    );
    expect(sideEffectRuns).toBe(1);

    // 2. Attempting double ctx.commit() in same request throws and prevents second side effect
    let commitExecutions = 0;
    await expect(
      client.release(
        "g3",
        {
          current: () => {
            commitExecutions += 100;
            return "never";
          },
          next: async (ctx) => {
            await ctx.commit(() => {
              commitExecutions += 1;
            });
            await ctx.commit(() => {
              commitExecutions += 1;
            });
            return "ok";
          },
          sideEffects: "yes",
        },
        { identity: "g3-u2" }
      )
    ).rejects.toThrow("commit() cannot execute more than once");
    expect(commitExecutions).toBe(1);
  });

  it("G4: Unknown or unreachable Flagsmith uses last-known config or defaults cleanly to current()", async () => {
    let flagsmithUp = true;
    let modeVal = JSON.stringify({ mode: "live" });
    const client = new ParachuteClient({
      cacheTtlMs: 0,
      flagsmith: {
        getEnvironmentFlags: async () => {
          if (!flagsmithUp) throw new Error("Flagsmith unreachable");
          return { getFeatureValue: () => modeVal };
        },
      },
    });

    // Warm cache while Flagsmith is up
    expect(
      await client.release("f1", { current: () => "cur", next: () => "nxt", sideEffects: "none" }, { identity: "u1" })
    ).toBe("nxt");

    // Flagsmith goes down: warm flag uses cached config ('live'); cold unknown flag returns 'cur'
    flagsmithUp = false;
    expect(
      await client.release("f1", { current: () => "cur", next: () => "nxt", sideEffects: "none" }, { identity: "u1" })
    ).toBe("nxt");
    expect(
      await client.release(
        "never_seen",
        { current: () => "cur", next: () => "nxt", sideEffects: "none" },
        { identity: "u1" }
      )
    ).toBe("cur");
  });

  it("G5 / Mechanism 7: Client SDK has zero privilege/method to raise risk in Flagsmith remote config", () => {
    const client = new ParachuteClient();
    const protoMethods = Object.getOwnPropertyNames(ParachuteClient.prototype);
    expect(protoMethods).not.toContain("raiseRisk");
    expect(protoMethods).not.toContain("ship");
    expect(protoMethods).not.toContain("promote");
    expect(client.configStore).toBeDefined();
  });

  it("G6: Differential failure counts nothing when current() also fails ('both_failed')", async () => {
    const events: ParachuteEvent[] = [];
    const tracked: string[] = [];
    const client = new ParachuteClient({
      onEvent: (e) => events.push(e),
      flagsmith: {
        trackEvent: (name) => {
          tracked.push(name);
        },
      },
    });
    client.configStore.setStaticConfig("g6", { mode: "live" });

    await expect(
      client.release(
        "g6",
        {
          current: () => {
            throw new Error("invalid user cart input");
          },
          next: () => {
            throw new Error("next crashed");
          },
          sideEffects: "none",
        },
        { identity: "u-bad" }
      )
    ).rejects.toThrow("invalid user cart input");

    expect(events.at(-1)?.kind).toBe("both_failed");
    expect(tracked).toEqual([]); // 'parachute' regression event NOT sent to Flagsmith
  });

  it("Noise-cancelled shadow calibration + ignorePaths + numericTolerance + unorderedArrays + PII redaction", async () => {
    const events: ParachuteEvent[] = [];
    const client = new ParachuteClient({ onEvent: (e) => events.push(e), rng: () => 0 });
    client.configStore.setStaticConfig("calc", {
      mode: "shadow",
      shadowSample: 1,
      calibrationSample: 1,
      shadowKind: "refactor",
      compare: {
        ignorePaths: ["meta.traceId"],
        numericTolerance: 0.02,
        unorderedArrays: ["items"],
      },
    });

    let counter = 0;
    const out = await client.release(
      "calc",
      {
        current: () => {
          counter++;
          return {
            timestamp: Date.now() + counter * 10, // naturally noisy -> discovered via calibration!
            total: 100.0,
            items: ["b", "a"],
            meta: { traceId: `cur-${counter}` },
            email: "alice@example.com",
          };
        },
        next: () => ({
          timestamp: Date.now() + 9999,
          total: 100.01,
          items: ["a", "b"],
          meta: { traceId: "next-xyz" },
          email: "alice@example.com",
        }),
        sideEffects: "none",
      },
      { identity: "u-noise", traits: { email: "bob@example.com", apiKey: "secret-123" } }
    );
    await client.drain();

    expect(out.items).toEqual(["b", "a"]);
    expect(events.at(-1)?.kind).toBe("shadow_match");
    expect(events.at(-1)?.traits.email).toBe("[REDACTED]");
    expect(events.at(-1)?.traits.apiKey).toBe("[REDACTED]");

    // Direct helper verification
    expect(diffValues({ a: 1, b: [2, 1] }, { a: 1.005, b: [1, 2] }, { numericTolerance: 0.01, unorderedArrays: true })).toEqual([]);
    const red = redactValue({ text: "Bearer abcdefgh12345 user@test.org", password: "pw" }) as any;
    expect(red.password).toBe("[REDACTED]");
    expect(red.text).not.toContain("abcdefgh12345");
    expect(red.text).not.toContain("user@test.org");
    void NoiseCalibrator;
    void SchemaContractLearner;
  });
});

describe("Property & Chaos Tests", () => {
  it("Property test (120 randomized executions): output ALWAYS matches current() or next(), shadow NEVER alters current(), sideEffects NEVER double-executes", async () => {
    const rng = createDeterministicRng(2026);
    const client = new ParachuteClient({ rng });

    for (let i = 0; i < 120; i++) {
      const modePick = (["off", "shadow", "live", "released"] as const)[i % 4];
      const hasSideEffects = modePick !== "shadow" && i % 5 === 0 ? "yes" : "none";
      const nextThrows = rng() < 0.35;
      const nextSlow = rng() < 0.2;
      const bothFail = rng() < 0.1;

      client.configStore.setStaticConfig("prop_flag", {
        mode: modePick,
        timeoutMs: 15,
        shadowSample: 1,
        calibrationSample: 0.5,
      });

      const expectedCur = `CUR_${i}`;
      const expectedNext = `NEXT_${i}`;
      let commitRuns = 0;
      let curRuns = 0;

      const call = () =>
        client.release(
          "prop_flag",
          {
            current: () => {
              curRuns++;
              if (bothFail) throw new Error(`CUR_FAIL_${i}`);
              return expectedCur;
            },
            next: async (ctx) => {
              if (hasSideEffects === "yes" && rng() < 0.5) {
                await ctx.commit(() => {
                  commitRuns++;
                });
              }
              if (nextSlow) await new Promise((r) => setTimeout(r, 40));
              if (nextThrows || bothFail) throw new Error(`NEXT_FAIL_${i}`);
              return expectedNext;
            },
            sideEffects: hasSideEffects,
          },
          { identity: `prop-u-${i}` }
        );

      try {
        const result = await call();
        expect([expectedCur, expectedNext]).toContain(result);
        if (modePick === "shadow" || modePick === "off") {
          expect(result).toBe(expectedCur);
        }
        expect(commitRuns).toBeLessThanOrEqual(1);
      } catch (err: any) {
        // Rethrow ONLY allowed on 'both_failed', 'post_commit_failure', or 'off'/'shadow' when current() failed
        const allowed =
          bothFail ||
          commitRuns === 1 ||
          ((modePick === "off" || modePick === "shadow") && String(err?.message).includes("CUR_FAIL"));
        expect(allowed).toBe(true);
        expect(commitRuns).toBeLessThanOrEqual(1);
      }
      void curRuns;
    }
    await client.drain();
  });

  it("Chaos tests: ingest server 500/down/timeout, Flagsmith down, slow network > timeout -> zero SDK throws, users protected", async () => {
    // Spin up a failing ingest server (returns 500 immediately then slow/closed)
    const badServer = http.createServer((_req, res) => {
      res.writeHead(500);
      res.end("ingest down");
    });
    await new Promise<void>((resolve) => badServer.listen(0, "127.0.0.1", resolve));
    const port = (badServer.address() as any).port;

    const internalErrors: unknown[] = [];
    const client = new ParachuteClient({
      ingestUrl: `http://127.0.0.1:${port}/api/v1/ingest`,
      requestTimeoutMs: 50,
      flushIntervalMs: 0,
      onInternalError: (e) => internalErrors.push(e),
      flagsmith: {
        getEnvironmentFlags: async () => {
          throw new Error("ECONNREFUSED flagsmith");
        },
        trackEvent: () => Promise.reject(new Error("trackEvent down")),
      },
    });

    // 1. Flagsmith down on cold cache -> falls back cleanly to current()
    const coldOut = await client.release(
      "chaos_cold",
      { current: () => "safe_cold", next: () => "risky", sideEffects: "none" },
      { identity: "c1" }
    );
    expect(coldOut).toBe("safe_cold");

    // 2. Slow network / live failure with broken ingest 500 -> returns current() and never crashes
    client.configStore.setStaticConfig("chaos_live", { mode: "live", timeoutMs: 20 });
    const liveOut = await client.release(
      "chaos_live",
      {
        current: () => "safe_live",
        next: async () => {
          await new Promise((r) => setTimeout(r, 80));
          return "too_late";
        },
        sideEffects: "none",
      },
      { identity: "c2" }
    );
    expect(liveOut).toBe("safe_live");
    await client.close();
    await new Promise<void>((resolve) => badServer.close(() => resolve()));

    // 3. Completely unreachable ingest port -> flush swallows connection refused cleanly
    const deadClient = new ParachuteClient({
      ingestUrl: "http://127.0.0.1:19997/ingest",
      flushIntervalMs: 0,
      onInternalError: (e) => internalErrors.push(e),
    });
    deadClient.configStore.setStaticConfig("chaos_dead", { mode: "live" });
    expect(
      await deadClient.release(
        "chaos_dead",
        {
          current: () => "ok",
          next: () => {
            throw new Error("fail");
          },
          sideEffects: "none",
        },
        { identity: "c3" }
      )
    ).toBe("ok");
    await deadClient.close();

    expect(internalErrors.length).toBeGreaterThanOrEqual(2);
  });
});
