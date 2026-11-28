import { describe, expect, it } from "vitest";
import { ParachuteClient } from "./index.js";
import type { ParachuteEvent } from "./types.js";

describe("Phase P1.1 SDK Hardening: 6 Critical Hole Fixes", () => {
  it("Hole 1: Commit after timeout must be refused ('late_commit_refused'), charge=0, current=1", async () => {
    const events: ParachuteEvent[] = [];
    const client = new ParachuteClient({ onEvent: (e) => events.push(e) });
    client.configStore.setStaticConfig("hole1", { mode: "live", timeoutMs: 20 });

    let chargeCount = 0;
    let currentCount = 0;
    let commitErr: unknown = null;

    const out = await client.release(
      "hole1",
      {
        sideEffects: "yes",
        current: () => {
          currentCount++;
          return "fallback-ok";
        },
        next: async (ctx) => {
          await new Promise((r) => setTimeout(r, 60));
          try {
            await ctx.commit(() => {
              chargeCount++;
            });
          } catch (e) {
            commitErr = e;
          }
          return "late-next";
        },
      },
      { identity: "h1-u1" }
    );

    await new Promise((r) => setTimeout(r, 75));

    expect(out).toBe("fallback-ok");
    expect(currentCount).toBe(1);
    expect(chargeCount).toBe(0);
    expect(String((commitErr as any)?.message || commitErr)).toContain("commit refused: fallback already chosen");
    expect(events.some((e) => e.kind === "late_commit_refused")).toBe(true);
  });

  it("Hole 2: Late rejection after timeout never triggers process unhandledRejection and logs 'late_failure_after_timeout'", async () => {
    const events: ParachuteEvent[] = [];
    const client = new ParachuteClient({ onEvent: (e) => events.push(e) });
    client.configStore.setStaticConfig("hole2", { mode: "live", timeoutMs: 15 });

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    try {
      const out = await client.release(
        "hole2",
        {
          sideEffects: "none",
          current: () => "cur-safe",
          next: async () => {
            await new Promise((r) => setTimeout(r, 65));
            throw new Error("late async failure 50ms after timeout");
          },
        },
        { identity: "h2-u1" }
      );
      expect(out).toBe("cur-safe");

      await new Promise((r) => setTimeout(r, 90));
      expect(unhandled).toHaveLength(0);
      expect(events.some((e) => e.kind === "late_failure_after_timeout")).toBe(true);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("Hole 3: Unsafe sideEffects default — shadow refuses missing, undefined, 'yes', or typo; runs ONLY on strict 'none'", async () => {
    const events: ParachuteEvent[] = [];
    const client = new ParachuteClient({ onEvent: (e) => events.push(e), rng: () => 0 });
    client.configStore.setStaticConfig("hole3", { mode: "shadow", shadowSample: 1, calibrationSample: 0 });

    let nextRuns = 0;
    for (const badSideEffects of [undefined, "yes", "typo_mode", ""] as any[]) {
      const spec: any = {
        current: () => "cur-safe",
        next: () => {
          nextRuns++;
          return "next-bad";
        },
        ...(badSideEffects !== undefined ? { sideEffects: badSideEffects } : {}),
      };
      const res = await client.release("hole3", spec, { identity: "h3-u1" });
      await client.drain();
      expect(res).toBe("cur-safe");
    }

    expect(nextRuns).toBe(0);
    expect(events.filter((e) => e.kind === "config_refused")).toHaveLength(4);
  });

  it("Hole 4: Slow Flagsmith call hanging 5s never blocks release(); returns current() within timeout + 50ms", async () => {
    const client = new ParachuteClient({
      configTimeoutMs: 50,
      flagsmith: {
        getEnvironmentFlags: async () => {
          await new Promise((r) => setTimeout(r, 5000));
          return { getFeatureValue: () => JSON.stringify({ mode: "live" }) };
        },
      },
    } as any);

    const t0 = Date.now();
    const out = await client.release(
      "hole4",
      {
        sideEffects: "none",
        current: () => "fast-current",
        next: () => "blocked-next",
      },
      { identity: "h4-u1" }
    );
    const elapsed = Date.now() - t0;

    expect(out).toBe("fast-current");
    expect(elapsed).toBeLessThan(180);
  });

  it("Hole 5: Learned contract requires >=200 samples, ignores optional fields & <1000 null-rate, and is off in behaviour_change", async () => {
    const events: ParachuteEvent[] = [];
    const client = new ParachuteClient({ onEvent: (e) => events.push(e), rng: () => 0 });

    // 1. Only 1 shadow sample learned -> NO enforcement in live
    client.configStore.setStaticConfig("hole5_one", { mode: "shadow", shadowSample: 0, calibrationSample: 0 });
    await client.release(
      "hole5_one",
      { current: () => ({ a: 1, b: "x" }), next: () => ({ a: 1, b: "x" }), sideEffects: "none" },
      { identity: "s1" }
    );
    client.configStore.setStaticConfig("hole5_one", { mode: "live" });
    const out1 = await client.release(
      "hole5_one",
      { current: () => ({ a: 1, b: "x" }), next: () => ({ a: 2 }) as any, sideEffects: "none" },
      { identity: "s1-live" }
    );
    expect(out1).toEqual({ a: 2 });

    // 2. Optional field (seen null once among 250 samples) -> NEVER required even with 250+ samples
    client.configStore.setStaticConfig("hole5_opt", { mode: "shadow", shadowSample: 0, calibrationSample: 0 });
    for (let i = 0; i < 250; i++) {
      await client.release(
        "hole5_opt",
        {
          current: () => (i === 0 ? { total: 10, note: null } : { total: 10, note: "ok" }),
          next: () => ({ total: 10, note: "ok" }),
          sideEffects: "none",
        },
        { identity: `opt-${i}` }
      );
    }
    client.configStore.setStaticConfig("hole5_opt", { mode: "live" });
    const outOpt = await client.release(
      "hole5_opt",
      { current: () => ({ total: 99, note: "fallback" }), next: () => ({ total: 10 } as any), sideEffects: "none" },
      { identity: "opt-live" }
    );
    expect(outOpt).toEqual({ total: 10 });

    // 3. Even 300 samples with missing field (< 1000 null-rate threshold) does NOT trigger null-rate rejection
    client.configStore.setStaticConfig("hole5_300", { mode: "shadow", shadowSample: 0, calibrationSample: 0 });
    for (let i = 0; i < 300; i++) {
      await client.release(
        "hole5_300",
        { current: () => ({ total: 10, currency: "USD" }), next: () => ({ total: 10, currency: "USD" }), sideEffects: "none" },
        { identity: `c300-${i}` }
      );
    }
    client.configStore.setStaticConfig("hole5_300", { mode: "live" });
    const out300 = await client.release(
      "hole5_300",
      { current: () => ({ total: 99, currency: "USD" }), next: () => ({ total: 50 } as any), sideEffects: "none" },
      { identity: "c300-live" }
    );
    expect(out300).toEqual({ total: 50 });

    // 4. Off by default for shadowKind === "behaviour_change" even at 1200 samples
    client.configStore.setStaticConfig("hole5_bc", {
      mode: "shadow",
      shadowSample: 0,
      calibrationSample: 0,
      shadowKind: "behaviour_change",
    });
    for (let i = 0; i < 1050; i++) {
      await client.release(
        "hole5_bc",
        { current: () => ({ total: 10 }), next: () => ({ total: 10 }), sideEffects: "none" },
        { identity: `bc-${i}` }
      );
    }
    client.configStore.setStaticConfig("hole5_bc", { mode: "live", shadowKind: "behaviour_change" });
    const outBc = await client.release(
      "hole5_bc",
      { current: () => ({ total: 99 }), next: () => ({ total: "different_shape" } as any), sideEffects: "none" },
      { identity: "bc-live" }
    );
    expect(outBc).toEqual({ total: "different_shape" });
  });

  it("Hole 6: Internal error in validator falls back to current() with 'parachute_internal_error' and NO regression event", async () => {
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
    client.configStore.setStaticConfig("hole6", { mode: "live" });

    const out = await client.release(
      "hole6",
      {
        sideEffects: "none",
        current: () => ({ ok: true, from: "current" }),
        next: () => ({ ok: true, from: "next" }),
        validate: () => {
          throw new Error("validator bug exploded");
        },
      },
      { identity: "h6-u1" }
    );

    expect(out).toEqual({ ok: true, from: "current" });
    expect(events.some((e) => e.kind === "parachute_internal_error")).toBe(true);
    expect(events.some((e) => e.kind === "regression_recovered")).toBe(false);
    expect(tracked).toEqual([]);

    // Also in shadow mode: internal comparer crash emits 'parachute_internal_error'
    client.configStore.setStaticConfig("hole6_shadow", { mode: "shadow", shadowSample: 1, calibrationSample: 0 });
    const shOut = await client.release(
      "hole6_shadow",
      {
        sideEffects: "none",
        current: () => ({ ok: true }),
        next: () => ({ ok: true }),
        compare: () => {
          throw new Error("comparer exploded");
        },
      },
      { identity: "h6-sh" }
    );
    await client.drain();
    expect(shOut).toEqual({ ok: true });
    expect(events.some((e) => e.flag === "hole6_shadow" && e.kind === "parachute_internal_error")).toBe(true);
  });

  it("Hole 4b: warm release() success-path overhead benchmark (p50/p99)", async () => {
    const client = new ParachuteClient({
      flagsmith: {
        getEnvironmentFlags: async () => ({
          getFeatureValue: () => JSON.stringify({ mode: "live", timeoutMs: 200 }),
          isFeatureEnabled: () => true,
        }),
      },
      refreshIntervalMs: 60_000,
    });
    // Warm the local-eval cache
    await client.release(
      "perf_flag",
      { sideEffects: "none", current: () => 42, next: () => 42 },
      { identity: "warm-0" }
    );

    const N = 2000;
    const baseSamples: number[] = [];
    const sdkSamples: number[] = [];
    const directFn = () => 42;

    for (let i = 0; i < N; i++) {
      const t0 = performance.now();
      await Promise.resolve(directFn());
      baseSamples.push(performance.now() - t0);
    }

    for (let i = 0; i < N; i++) {
      const t0 = performance.now();
      const v = await client.release(
        "perf_flag",
        { sideEffects: "none", current: directFn, next: directFn },
        { identity: `u-${i}` }
      );
      sdkSamples.push(performance.now() - t0);
      if (v !== 42) throw new Error("unexpected result");
    }

    const pct = (arr: number[], q: number) => {
      const s = [...arr].sort((a, b) => a - b);
      return s[Math.min(s.length - 1, Math.floor(s.length * q))];
    };
    const p50OverheadMs = Math.max(0, pct(sdkSamples, 0.5) - pct(baseSamples, 0.5));
    const p99OverheadMs = Math.max(0, pct(sdkSamples, 0.99) - pct(baseSamples, 0.99));
    // eslint-disable-next-line no-console
    console.log(
      `WARM_OVERHEAD N=${N} p50=${(p50OverheadMs * 1000).toFixed(1)}us (${p50OverheadMs.toFixed(4)}ms) p99=${(p99OverheadMs * 1000).toFixed(1)}us (${p99OverheadMs.toFixed(4)}ms)`
    );
    expect(p99OverheadMs).toBeLessThan(5);
  });
});
