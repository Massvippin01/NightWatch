import { describe, expect, it } from "vitest";
import { ParachuteClient, toCompanionFlagName } from "./index.js";

describe("Parachute Scale & Local-Evaluation Guarantees", () => {
  it("resolves 100,000 distinct identities with local evaluation without unbounded memory growth or per-identity network fetches", async () => {
    const quarantined = new Set<string>(["u-42"]);
    let envNetworkCalls = 0;
    let localIdentityEvals = 0;

    const client = new ParachuteClient({
      localEvaluation: true,
      flagsmith: {
        enableLocalEvaluation: true,
        // Simulate in-memory Flagsmith local evaluation (no HTTP per identity)
        getIdentityFlags: async (identifier, traits) => {
          localIdentityEvals++;
          if (quarantined.has(identifier)) {
            return {
              getFeatureValue: () => JSON.stringify({ mode: "off", quarantine: true }),
              isFeatureEnabled: () => true,
            };
          }
          if (traits?.user_type === "stopped_seg") {
            return {
              getFeatureValue: () => JSON.stringify({ mode: "off", quarantine: true }),
              isFeatureEnabled: () => true,
            };
          }
          return {
            getFeatureValue: () => JSON.stringify({ mode: "live", timeoutMs: 200 }),
            isFeatureEnabled: () => true,
          };
        },
        getEnvironmentFlags: async () => {
          envNetworkCalls++;
          return {
            getFeatureValue: () => JSON.stringify({ mode: "live", timeoutMs: 200 }),
          };
        },
      },
    });

    const heapBefore = process.memoryUsage().heapUsed;
    let currentHits = 0;
    let nextHits = 0;

    for (let i = 0; i < 100_000; i++) {
      const out = await client.release(
        "scale_flag",
        {
          sideEffects: "none",
          current: () => {
            currentHits++;
            return "cur";
          },
          next: () => {
            nextHits++;
            return "nxt";
          },
        },
        { identity: `u-${i}`, traits: i === 999 ? { user_type: "stopped_seg" } : { user_type: "normal" } }
      );
      if (i === 42 || i === 999) {
        expect(out).toBe("cur");
      }
    }

    const heapDeltaMb = (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);

    expect(localIdentityEvals).toBe(100_000);
    expect(envNetworkCalls).toBe(0);
    expect(currentHits).toBe(2);
    expect(nextHits).toBe(99_998);
    // Config cache stays O(number of flags), NOT O(number of identities)
    expect(client.configStore.getCacheSize()).toBeLessThanOrEqual(1);
    expect(heapDeltaMb).toBeLessThan(64);
  });

  it("propagates identity quarantine override via refreshed local-eval environment doc on next request", async () => {
    const docOverrides = new Map<string, string>();
    const client = new ParachuteClient({
      localEvaluation: true,
      flagsmith: {
        enableLocalEvaluation: true,
        getIdentityFlags: async (identifier) => {
          const ov = docOverrides.get(identifier);
          return {
            getFeatureValue: () =>
              ov ?? JSON.stringify({ mode: "live", timeoutMs: 200 }),
          };
        },
      },
    });

    // Request 1 succeeds in live
    const r1 = await client.release(
      "q_flag",
      { sideEffects: "none", current: () => "cur", next: () => "nxt" },
      { identity: "victim-1" }
    );
    expect(r1).toBe("nxt");

    // Simulate Flagsmith environment document refresh adding identity quarantine override
    docOverrides.set("victim-1", JSON.stringify({ mode: "off", quarantine: true, reason: "crash" }));

    // Next request for victim-1 sees quarantine locally and runs current() directly
    let ranNextForQuarantined = false;
    const r2 = await client.release(
      "q_flag",
      {
        sideEffects: "none",
        current: () => "cur-safe",
        next: () => {
          ranNextForQuarantined = true;
          return "nxt";
        },
      },
      { identity: "victim-1" }
    );
    expect(r2).toBe("cur-safe");
    expect(ranNextForQuarantined).toBe(false);

    // Other users still execute next()
    const rOther = await client.release(
      "q_flag",
      { sideEffects: "none", current: () => "cur", next: () => "nxt-other" },
      { identity: "healthy-2" }
    );
    expect(rOther).toBe("nxt-other");
  });

  it("never calls per-identity getIdentityFlags when localEvaluation is disabled", async () => {
    let remoteIdCalls = 0;
    const client = new ParachuteClient({
      flagsmith: {
        enableLocalEvaluation: false,
        getEnvironmentFlags: async () => ({
          getFeatureValue: () => JSON.stringify({ mode: "live" }),
        }),
        getIdentityFlags: async () => {
          remoteIdCalls++;
          return { getFeatureValue: () => JSON.stringify({ mode: "live" }) };
        },
      },
    });

    for (let i = 0; i < 10; i++) {
      const out = await client.release(
        "remote_safe",
        { sideEffects: "none", current: () => "cur", next: () => "nxt" },
        { identity: `remote-user-${i}` }
      );
      expect(out).toBe("nxt");
    }
    expect(remoteIdCalls).toBe(0);
  });

  it("counts dropped events when queue overflows and reports delta once to ingest", async () => {
    const receivedBatches: Array<{ events: number; droppedCount?: number }> = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: any, init: any) => {
      const parsed = JSON.parse(String(init?.body || "{}"));
      receivedBatches.push({
        events: Array.isArray(parsed.events) ? parsed.events.length : 0,
        droppedCount: parsed.droppedCount,
      });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    try {
      const client = new ParachuteClient({
        ingestUrl: "http://127.0.0.1:4999/api/parachute/ingest",
        maxQueueSize: 5,
        maxBatchSize: 50,
        flushIntervalMs: 0,
      });
      client.configStore.setStaticConfig("drop_test", { mode: "live" });

      for (let i = 0; i < 12; i++) {
        await client.release(
          "drop_test",
          {
            sideEffects: "none",
            current: () => "cur",
            next: () => {
              throw new Error(`boom-${i}`);
            },
          },
          { identity: `u-${i}` }
        );
      }

      expect(client.getDroppedCount()).toBe(7);
      expect(client.eventQueue.getQueuedCount()).toBe(5);

      await client.drain();
      expect(receivedBatches).toEqual([{ events: 5, droppedCount: 7 }]);

      // Another event afterwards does not double-report previous 7 drops
      await client.release(
        "drop_test",
        { sideEffects: "none", current: () => "cur", next: () => { throw new Error("boom-12"); } },
        { identity: "u-12" }
      );
      await client.drain();
      expect(receivedBatches[1]).toEqual({ events: 1 });
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("reads companion flag pc_<flag> exclusively and never repurposes existing app flags", async () => {
    expect(toCompanionFlagName("new_checkout")).toBe("pc_new_checkout");
    expect(toCompanionFlagName("pc_already_prefixed")).toBe("pc_already_prefixed");

    const queriedFlags: string[] = [];
    const client = new ParachuteClient({
      localEvaluation: true,
      flagsmith: {
        enableLocalEvaluation: true,
        getIdentityFlags: async () => ({
          getFeatureValue: (flagName: string) => {
            queriedFlags.push(flagName);
            // Simulate app's own feature flag having JSON payload that should NEVER activate Parachute
            if (flagName === "new_checkout") {
              return JSON.stringify({ mode: "live", appVariant: "treatment" });
            }
            if (flagName === "pc_new_checkout") {
              return JSON.stringify({ mode: "shadow", shadowSample: 1.0, shadowKind: "refactor" });
            }
            return null;
          },
        }),
      },
    });

    const out = await client.release(
      "new_checkout",
      {
        sideEffects: "none",
        current: () => "app-current",
        next: () => "app-next",
      },
      { identity: "companion-user-1" }
    );
    expect(out).toBe("app-current");
    expect(queriedFlags).toEqual(["pc_new_checkout"]);
    expect(queriedFlags).not.toContain("new_checkout");
  });
});
