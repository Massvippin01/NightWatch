import { ParachuteClient, type ParachuteEvent, type ParachuteMode } from "@parachute-dev/sdk";
import { getFlagsmith } from "./flagsmith";

const globalForParachute = globalThis as unknown as {
  __parachuteClient?: ParachuteClient;
  __parachuteEvents?: ParachuteEvent[];
};

export function getDemoParachute(): { client: ParachuteClient; recentEvents: ParachuteEvent[] } {
  if (!globalForParachute.__parachuteEvents) {
    globalForParachute.__parachuteEvents = [];
  }
  if (!globalForParachute.__parachuteClient) {
    const eventsBuf = globalForParachute.__parachuteEvents;
    const fs = getFlagsmith();
    globalForParachute.__parachuteClient = new ParachuteClient({
      ingestUrl: process.env.PARACHUTE_INGEST_URL || undefined,
      apiKey: process.env.PARACHUTE_INGEST_KEY || undefined,
      localEvaluation: true,
      flagsmith: {
        enableLocalEvaluation: true,
        getEnvironmentFlags: () => fs.getEnvironmentFlags(),
        getIdentityFlags: (id, traits) => fs.getIdentityFlags(id, traits as any),
        trackEvent: (eventName, opts) => fs.trackEvent(eventName, opts as any),
      },
      onEvent: (ev) => {
        eventsBuf.push(ev);
        if (eventsBuf.length > 100) eventsBuf.shift();
      },
    });
  }
  return {
    client: globalForParachute.__parachuteClient,
    recentEvents: globalForParachute.__parachuteEvents,
  };
}

export interface PricingQuote {
  total: number;
  discount: number;
  couponCode: string | null;
  source: "current" | "next";
}

/**
 * Parachute-protected pricing calculation with planted demo bugs:
 * - guest-crash: undefined discount_code dereference for guests
 * - wrong-price: coupon + guest applies $999.99 instead of $116.99
 * - slow: exceeds timeoutMs, triggering AbortSignal fallback to current()
 */
export async function quoteDemoCheckoutPrice(params: {
  userId: string;
  isGuest: boolean;
  coupon?: string;
  scenario: string;
  mode: ParachuteMode;
  timeoutMs?: number;
  flagName?: string;
  useFlagsmithConfig?: boolean;
}): Promise<{ quote: PricingQuote; events: ParachuteEvent[] }> {
  const { client, recentEvents } = getDemoParachute();
  const captured: ParachuteEvent[] = [];
  const startLen = recentEvents.length;
  const flag = params.flagName || process.env.FLAG_NAME || "new_checkout";

  if (!params.useFlagsmithConfig) {
    client.configStore.setStaticConfig(flag, {
      mode: params.mode,
      shadowSample: 1.0,
      calibrationSample: 0,
      shadowKind: "refactor",
      timeoutMs: params.timeoutMs ?? 250,
      validators: { requiredFields: ["total"], nonNegativeFields: ["total"] },
      capture: {
        enabled: true,
        fieldAllowlist: ["isGuest", "coupon", "subtotal", "scenario"],
        maxBytes: 8192,
      },
    });
  } else {
    // Ensure no lingering static override blocks live Flagsmith local-eval overrides
    delete (client.configStore as any).staticConfigs?.[flag];
  }

  const basePrice = 129.99;
  const hasCoupon = params.coupon === "LOYALTY10";
  const isBothFailed = params.scenario === "both-failed";
  const quote = await client.release<PricingQuote, {
    userId: string;
    isGuest: boolean;
    coupon: string | null;
    subtotal: number;
    scenario: string;
  }>(
    flag,
    {
      input: {
        userId: params.userId,
        isGuest: params.isGuest,
        coupon: params.coupon || null,
        subtotal: basePrice,
        scenario: params.scenario,
      },
      sideEffects: "none",
      current: (inp) => {
        const couponApplied = inp.coupon === "LOYALTY10";
        if (isBothFailed) {
          throw new Error("Invalid cart payload (both_failed)");
        }
        return {
          total: couponApplied ? 116.99 : inp.subtotal,
          discount: couponApplied ? 13.0 : 0,
          couponCode: couponApplied ? "LOYALTY10" : null,
          source: "current",
        };
      },
      next: async (inp, ctx) => {
        const couponApplied = inp.coupon === "LOYALTY10";
        if (isBothFailed) {
          throw new Error("Invalid cart payload in next (both_failed)");
        }
        // Planted bug 1: Guest-only crash
        if ((params.scenario === "guest-crash" || process.env.PLANTED_BUG === "true") && inp.isGuest) {
          const discountCfg: any = undefined;
          return {
            total: 116.99,
            discount: 13,
            couponCode: discountCfg.discount_code,
            source: "next",
          };
        }

        // Planted bug 3: Slow path hitting AbortSignal timeout
        if (params.scenario === "slow" || process.env.SLOW_MODE === "true") {
          await new Promise<void>((resolve, reject) => {
            const t = setTimeout(resolve, (params.timeoutMs ?? 250) + 400);
            ctx.signal.addEventListener("abort", () => {
              clearTimeout(t);
              reject(new Error("Pricing aborted by Parachute timeout"));
            });
          });
        }

        // Planted bug 2: Wrong-price logic bug on coupon + guest
        if (
          (params.scenario === "wrong-price" || process.env.WRONG_PRICE_MODE === "true") &&
          inp.isGuest &&
          couponApplied
        ) {
          return {
            total: 999.99,
            discount: 0,
            couponCode: "LOYALTY10",
            source: "next",
          };
        }

        return {
          total: couponApplied ? 116.99 : inp.subtotal,
          discount: couponApplied ? 13.0 : 0,
          couponCode: couponApplied ? "LOYALTY10" : null,
          source: "next",
        };
      },
    },
    {
      identity: params.userId,
      traits: { user_type: params.isGuest ? "guest" : "logged_in" },
    }
  );

  await client.drain();
  for (let i = startLen; i < recentEvents.length; i++) {
    captured.push(recentEvents[i]);
  }
  return { quote, events: captured };
}
