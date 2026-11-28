import { describe, expect, it } from "vitest";
import { ParachuteClient } from "./index.js";
import type { ParachuteEvent } from "./types.js";

describe("Phase W1 SDK Input Capture & Redaction Policy", () => {
  it("captures ONLY on failures and shadow mismatches (never on passing executions), default disabled", async () => {
    const eventsOff: ParachuteEvent[] = [];
    const clientDefault = new ParachuteClient({ onEvent: (e) => eventsOff.push(e) });
    clientDefault.configStore.setStaticConfig("cap_default", { mode: "live" });

    await clientDefault.release(
      "cap_default",
      {
        input: { subtotal: 100, secretToken: "sk-live-secret-1234" },
        sideEffects: "none",
        current: (inp) => ({ total: inp.subtotal }),
        next: () => {
          throw new Error("boom");
        },
      },
      { identity: "u1" }
    );
    expect(eventsOff.find((e) => e.kind === "regression_recovered")?.capturedCase).toBeUndefined();

    const eventsOn: ParachuteEvent[] = [];
    const clientEnabled = new ParachuteClient({ onEvent: (e) => eventsOn.push(e) });
    clientEnabled.configStore.setStaticConfig("cap_enabled", {
      mode: "live",
      capture: { enabled: true },
    });

    // Passing run -> must NOT attach capturedCase
    const passRes = await clientEnabled.release(
      "cap_enabled",
      {
        input: { subtotal: 50, email: "alice@example.com" },
        sideEffects: "none",
        current: (inp) => ({ total: inp.subtotal }),
        next: (inp) => ({ total: inp.subtotal * 2 }),
      },
      { identity: "u-pass" }
    );
    expect(passRes).toEqual({ total: 100 });
    const execEvent = eventsOn.find((e) => e.kind === "execution");
    expect(execEvent?.capturedCase).toBeUndefined();

    // Failing run -> MUST attach redacted capturedCase
    const failRes = await clientEnabled.release(
      "cap_enabled",
      {
        input: {
          subtotal: 80,
          email: "secret.user@company.com",
          password: "my-super-password",
          coupon: "SAVE20",
        },
        sideEffects: "none",
        current: (inp) => ({ total: inp.subtotal }),
        next: () => {
          throw new Error("discount NPE");
        },
      },
      { identity: "u-fail" }
    );
    expect(failRes).toEqual({ total: 80 });
    const failEvent = eventsOn.find((e) => e.kind === "regression_recovered");
    expect(failEvent?.capturedCase).toBeDefined();
    expect(JSON.stringify(failEvent?.capturedCase)).not.toContain("secret.user@company.com");
    expect(JSON.stringify(failEvent?.capturedCase)).not.toContain("my-super-password");
    expect((failEvent?.capturedCase?.input as any).subtotal).toBe(80);
    expect((failEvent?.capturedCase?.input as any).coupon).toBe("SAVE20");
  });

  it("enforces fieldAllowlist, 8KB maxBytes cap, and refuses sideEffects != 'none' unless allowWithSideEffects=true", async () => {
    const events: ParachuteEvent[] = [];
    const client = new ParachuteClient({ onEvent: (e) => events.push(e) });
    client.configStore.setStaticConfig("cap_policy", {
      mode: "shadow",
      shadowSample: 1.0,
      shadowKind: "refactor",
      capture: {
        enabled: true,
        fieldAllowlist: ["cart.subtotal", "coupon"],
        maxBytes: 1024,
      },
    });

    await client.release(
      "cap_policy",
      {
        input: {
          cart: { subtotal: 200, secretNote: "private" },
          coupon: "BOGO",
          extraBlob: "X".repeat(3000),
        },
        sideEffects: "none",
        current: (inp) => ({ total: inp.cart.subtotal }),
        next: (inp) => ({ total: inp.cart.subtotal - 50 }),
      },
      { identity: "u-shadow" }
    );
    await new Promise((r) => setTimeout(r, 25));

    const mismatch = events.find((e) => e.kind === "shadow_mismatch");
    expect(mismatch?.capturedCase).toBeDefined();
    expect(mismatch?.capturedCase?.input).toEqual({
      cart: { subtotal: 200 },
      coupon: "BOGO",
    });

    // Never captures when sideEffects === "yes" unless explicitly allowed
    const eventsSe: ParachuteEvent[] = [];
    const clientSe = new ParachuteClient({ onEvent: (e) => eventsSe.push(e) });
    clientSe.configStore.setStaticConfig("cap_se", {
      mode: "live",
      capture: { enabled: true },
    });

    await clientSe.release(
      "cap_se",
      {
        input: { orderId: "o-1", amount: 99 },
        sideEffects: "yes",
        current: () => "cur",
        next: () => {
          throw new Error("boom");
        },
      },
      { identity: "u-se" }
    );
    expect(eventsSe.find((e) => e.kind === "regression_recovered")?.capturedCase).toBeUndefined();

    // Explicitly allowed side-effect capture succeeds with maxBytes truncation
    clientSe.configStore.setStaticConfig("cap_se_allow", {
      mode: "live",
      capture: { enabled: true, allowWithSideEffects: true, maxBytes: 512 },
    });
    await clientSe.release(
      "cap_se_allow",
      {
        input: { orderId: "o-2", payload: "A".repeat(2000) },
        sideEffects: "yes",
        current: () => "cur",
        next: () => {
          throw new Error("boom2");
        },
      },
      { identity: "u-se2" }
    );
    const seCap = eventsSe.find((e) => e.flag === "cap_se_allow" && e.kind === "regression_recovered");
    expect(seCap?.capturedCase).toBeDefined();
    expect(Buffer.byteLength(JSON.stringify(seCap?.capturedCase), "utf8")).toBeLessThanOrEqual(512);
  });
});
