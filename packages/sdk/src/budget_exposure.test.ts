import { describe, expect, it } from "vitest";
import { ParachuteClient } from "./release.js";
import type { ParachuteEvent } from "./types.js";

describe("Parachute TS SDK exposurePct & segment boundaries (W2)", () => {
  it("enforces excludedSegments, allowedSegments, and deterministic exposurePct buckets in live mode", async () => {
    const events: ParachuteEvent[] = [];
    const client = new ParachuteClient({ onEvent: (e) => events.push(e) });
    client.configStore.setStaticConfig("checkout_v2", {
      mode: "live",
      exposurePct: 25,
      allowedSegments: [{ trait: "user_type", value: "logged_in" }],
      excludedSegments: [{ trait: "user_type", value: "guest" }],
    });

    // Guests are excluded even if their bucket hash < 25%
    for (let i = 0; i < 40; i++) {
      const res = await client.release(
        "checkout_v2",
        {
          sideEffects: "none",
          current: () => "current_checkout",
          next: () => "next_checkout",
        },
        { identity: `guest-${i}`, traits: { user_type: "guest" } }
      );
      expect(res).toBe("current_checkout");
    }

    // Unknown/anonymous segment (not in allowedSegments) stays on current
    const anonRes = await client.release(
      "checkout_v2",
      {
        sideEffects: "none",
        current: () => "current_checkout",
        next: () => "next_checkout",
      },
      { identity: "anon-0", traits: { user_type: "trial" } }
    );
    expect(anonRes).toBe("current_checkout");

    // Logged-in users get ~25% exposure and deterministic per-identity routing
    let movedCount = 0;
    const sampleSize = 400;
    for (let i = 0; i < sampleSize; i++) {
      const id = `member-${i}`;
      const traits = { user_type: "logged_in" };
      const first = await client.release(
        "checkout_v2",
        { sideEffects: "none", current: () => "current_checkout", next: () => "next_checkout" },
        { identity: id, traits }
      );
      const second = await client.release(
        "checkout_v2",
        { sideEffects: "none", current: () => "current_checkout", next: () => "next_checkout" },
        { identity: id, traits }
      );
      expect(second).toBe(first);
      if (first === "next_checkout") movedCount++;
    }

    expect(movedCount).toBeGreaterThan(60);
    expect(movedCount).toBeLessThan(140);
  });
});
