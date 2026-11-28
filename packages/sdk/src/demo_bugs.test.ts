import React from "react";
import { describe, expect, it } from "vitest";
import { ParachuteClient, type ParachuteEvent } from "./index.js";
import { ReleaseErrorBoundary } from "./react.js";

/**
 * Mirrors all 5 planted bug wrappers configured in apps/demo-shop:
 * 1. guest-only crash -> fallback to current in same request
 * 2. wrong-price (coupon + guest) -> detected in shadow with 0 live exposure
 * 3. slow path -> AbortSignal timeout fallback to current
 * 4. post-commit failure -> no double charge, rethrows, records post_commit_failure
 * 5. React UI render crash -> ErrorBoundary renders current component
 */
describe("Demo Shop 5 Planted Bugs Protected by @parachute-dev/sdk", () => {
  it("1. guest-only crash falls back to current() seamlessly", async () => {
    const events: ParachuteEvent[] = [];
    const client = new ParachuteClient({ onEvent: (e) => events.push(e) });
    client.configStore.setStaticConfig("pricing_v2", { mode: "live" });

    const quote = await client.release(
      "pricing_v2",
      {
        sideEffects: "none",
        current: () => ({ total: 116.99, coupon: "LOYALTY10", source: "current" }),
        next: () => {
          const discountCfg: any = undefined;
          return { total: 116.99, coupon: discountCfg.discount_code, source: "next" };
        },
      },
      { identity: "guest-101", traits: { user_type: "guest" } }
    );

    expect(quote).toEqual({ total: 116.99, coupon: "LOYALTY10", source: "current" });
    expect(events.at(-1)?.kind).toBe("regression_recovered");
  });

  it("2. wrong-price (coupon + guest) caught in shadow with 0 user impact", async () => {
    const events: ParachuteEvent[] = [];
    const client = new ParachuteClient({ onEvent: (e) => events.push(e) });
    client.configStore.setStaticConfig("pricing_v2", {
      mode: "shadow",
      shadowSample: 1,
      calibrationSample: 0,
      shadowKind: "refactor",
    });

    const quote = await client.release(
      "pricing_v2",
      {
        sideEffects: "none",
        current: () => ({ total: 116.99, discount: 13.0, couponCode: "LOYALTY10" }),
        next: () => ({ total: 999.99, discount: 0, couponCode: "LOYALTY10" }),
      },
      { identity: "guest-coupon-1", traits: { user_type: "guest" } }
    );
    await client.drain();

    expect(quote.total).toBe(116.99);
    const mismatch = events.find((e) => e.kind === "shadow_mismatch");
    expect(mismatch?.diffs?.some((d) => d.path === "total" && d.current === 116.99 && d.next === 999.99)).toBe(true);
  });

  it("3. slow path triggers AbortSignal timeout and falls back to fast current()", async () => {
    const events: ParachuteEvent[] = [];
    const client = new ParachuteClient({ onEvent: (e) => events.push(e) });
    client.configStore.setStaticConfig("pricing_v2", { mode: "live", timeoutMs: 25 });

    const quote = await client.release(
      "pricing_v2",
      {
        sideEffects: "none",
        current: () => ({ total: 129.99, source: "current" }),
        next: async (ctx) => {
          await new Promise<void>((resolve, reject) => {
            const t = setTimeout(resolve, 200);
            ctx.signal.addEventListener("abort", () => {
              clearTimeout(t);
              reject(new Error("aborted"));
            });
          });
          return { total: 116.99, source: "next" };
        },
      },
      { identity: "slow-u1" }
    );

    expect(quote).toEqual({ total: 129.99, source: "current" });
    expect(events.at(-1)?.kind).toBe("regression_recovered");
  });

  it("4. post-commit failure executes charge once (no double charge) and rethrows", async () => {
    const charges: string[] = [];
    const events: ParachuteEvent[] = [];
    const client = new ParachuteClient({ onEvent: (e) => events.push(e) });
    client.configStore.setStaticConfig("checkout_commit", { mode: "live" });

    await expect(
      client.release(
        "checkout_commit",
        {
          sideEffects: "yes",
          current: () => {
            charges.push("double_charge");
            return "old";
          },
          next: async (ctx) => {
            await ctx.commit(() => charges.push("single_charge"));
            throw new Error("Receipt webhook crashed after commit");
          },
        },
        { identity: "commit-u1" }
      )
    ).rejects.toThrow("Receipt webhook crashed after commit");

    expect(charges).toEqual(["single_charge"]);
    expect(events.at(-1)?.kind).toBe("post_commit_failure");
  });

  it("5. React UI crash falls back to OldExpressBanner cleanly", () => {
    const events: ParachuteEvent[] = [];
    const oldEl = React.createElement("div", null, "Standard Loyalty Offer");
    const newEl = React.createElement("div", null, "Broken Express Banner");
    const boundary = new ReleaseErrorBoundary({
      flag: "checkout_ui_banner",
      mode: "live",
      identity: "ui-u1",
      current: oldEl,
      next: newEl,
      onEvent: (e) => events.push(e),
    });

    boundary.state = ReleaseErrorBoundary.getDerivedStateFromError();
    boundary.componentDidCatch(new Error("NewExpressBanner crashed"));
    expect(boundary.render()).toBe(oldEl);
    expect(events.at(-1)?.kind).toBe("ui_crash_recovered");
  });
});
