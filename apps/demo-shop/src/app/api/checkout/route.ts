import { NextRequest, NextResponse } from "next/server";
import type { ParachuteMode } from "@parachute-dev/sdk";
import { getFlagsmith } from "@/lib/flagsmith";
import { getDemoParachute, quoteDemoCheckoutPrice } from "@/lib/parachute";

function simpleHash(str: string): number {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h * 31 + str.charCodeAt(i)) >>> 0;
  }
  return h;
}

export async function POST(req: NextRequest) {
  const reqStart = performance.now();
  let userId = "guest";
  let variant = "";
  let platform = req.headers.get("x-nw-platform") || "web";
  let userType = req.headers.get("x-nw-user-type") || "";
  let country = req.headers.get("x-nw-country") || "US";
  let scenario = req.headers.get("x-nw-scenario") || process.env.DEMO_SCENARIO || "";
  let coupon = "";
  let triggerRare = false;
  const parachuteMode = req.headers.get("x-parachute-mode") as ParachuteMode | null;

  try {
    const contentType = req.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      const json = await req.json();
      userId = json.userId || userId;
      variant = json.variant || variant;
      platform = json.platform || platform;
      userType = json.userType || userType;
      country = json.country || country;
      scenario = json.scenario || scenario;
      coupon = json.coupon || coupon;
      triggerRare = Boolean(json.triggerRare);
    } else {
      const formData = await req.formData();
      userId = (formData.get("userId") as string) || userId;
      variant = (formData.get("variant") as string) || variant;
      platform = (formData.get("platform") as string) || platform;
      userType = (formData.get("userType") as string) || userType;
      country = (formData.get("country") as string) || country;
      scenario = (formData.get("scenario") as string) || scenario;
      coupon = (formData.get("coupon") as string) || coupon;
    }
  } catch {
    // default fallbacks
  }

  const flagsmith = getFlagsmith();
  const isSynthetic =
    userId.startsWith("nw-synth-") ||
    req.cookies.get("nw_synthetic")?.value === "true" ||
    req.headers.get("x-nw-synthetic") === "true";
  const resolvedUserType =
    userType ||
    req.cookies.get("nw_user_type")?.value ||
    (userId.startsWith("guest-") ? "guest" : "logged_in");
  const isGuest = resolvedUserType === "guest" || userId.startsWith("guest-");
  const cohort = isGuest ? "guest" : "authenticated";
  const resolvedPlatform = platform || req.cookies.get("nw_platform")?.value || "web";
  const resolvedCountry = country || req.cookies.get("nw_country")?.value || "US";
  const traits: Record<string, string> = {
    cohort,
    user_type: resolvedUserType,
    platform: resolvedPlatform,
    country: resolvedCountry,
    ...(isSynthetic ? { nightwatch_synthetic: "true" } : {}),
  };

  // Optional latency simulation for 'slow' scenario (or SLOW_MODE=true)
  if (variant === "treatment" && (scenario === "slow" || process.env.SLOW_MODE === "true")) {
    const delayMs = 310 + (simpleHash(userId) % 140);
    await new Promise((r) => setTimeout(r, delayMs));
  }

  const emitLatency = async () => {
    const elapsedMs = Math.max(1, Math.round(performance.now() - reqStart));
    await flagsmith.trackEvent("latency_ms", {
      identifier: userId,
      value: elapsedMs,
      traits,
    });
  };

  // 0. Parachute SDK wrapped pricing + commit-point checkout path
  const useFlagsmithConfig = req.headers.get("x-parachute-source") === "flagsmith";
  const parachuteFlag = req.headers.get("x-parachute-flag") || undefined;
  if (parachuteMode || useFlagsmithConfig || scenario === "post-commit" || scenario === "parachute-pricing" || scenario === "both-failed") {
    const modeToUse: ParachuteMode = parachuteMode || "live";
    let quoteRes: Awaited<ReturnType<typeof quoteDemoCheckoutPrice>>;
    try {
      quoteRes = await quoteDemoCheckoutPrice({
        userId,
        isGuest,
        coupon: coupon || (scenario === "wrong-price" ? "LOYALTY10" : ""),
        scenario,
        mode: modeToUse,
        flagName: parachuteFlag,
        useFlagsmithConfig,
      });
    } catch (bothErr: any) {
      const { client } = getDemoParachute();
      await client.drain();
      return NextResponse.json(
        { error: bothErr?.message || "Invalid input", bothFailed: true },
        { status: 500 }
      );
    }
    const { quote, events: quoteEvents } = quoteRes;

    const { client, recentEvents } = getDemoParachute();
    const startIdx = recentEvents.length;
    const charges: string[] = [];
    if (scenario === "post-commit") {
      client.configStore.setStaticConfig("checkout_commit", {
        mode: modeToUse === "shadow" ? "live" : modeToUse,
        timeoutMs: 250,
      });
    }

    try {
      const order = scenario === "post-commit"
        ? await client.release(
            "checkout_commit",
            {
              sideEffects: "yes",
              current: () => {
                charges.push(`current:${userId}`);
                return { orderId: `ORD-CUR-${userId.slice(0, 6)}`, charged: charges.length, source: "current" };
              },
              next: async (ctx) => {
                await ctx.commit(() => {
                  charges.push(`next:${userId}`);
                });
                throw new Error("Receipt webhook crashed after commit");
              },
            },
            { identity: userId, traits }
          )
        : { orderId: `ORD-${userId.slice(0, 6)}`, charged: 1, source: quote.source };
      await client.drain();
      await emitLatency();
      return NextResponse.json({
        success: true,
        orderId: order.orderId,
        quote,
        chargesCount: charges.length,
        parachuteEvents: [...quoteEvents, ...recentEvents.slice(startIdx)],
      });
    } catch (err: any) {
      await client.drain();
      await emitLatency();
      return NextResponse.json(
        {
          error: err?.message || "Post-commit failure",
          postCommitFailure: true,
          chargesCount: charges.length,
          parachuteEvents: [...quoteEvents, ...recentEvents.slice(startIdx)],
        },
        { status: 500 }
      );
    }
  }

  // 1. OUTAGE_MODE Check: simulates a platform-wide payment gateway outage (~35% failures across BOTH variants)
  if (process.env.OUTAGE_MODE === "true") {
    const outageRate = parseFloat(process.env.OUTAGE_ERROR_RATE || "0.35");
    if (Math.random() < outageRate) {
      const outageErr = new Error("Payment Gateway Timeout: 504 Gateway Unavailable");
      await flagsmith.trackEvent("error", {
        identifier: userId,
        traits,
        metadata: {
          message: outageErr.message,
          stack: outageErr.stack?.split("\n").slice(0, 3).join("\n"),
          type: "OUTAGE",
        },
      });
      await emitLatency();
      return NextResponse.json({ error: outageErr.message }, { status: 504 });
    }
  }

  // 2. Scenario bugs on treatment branch
  if (variant === "treatment") {
    // 2a. Rare new error type (novel fingerprint affecting a small subset of treatment users)
    if (scenario === "rare-new-error" && (triggerRare || userId.includes("-rare-"))) {
      const errMsg = "RangeError: Loyalty tax bucket overflow for currency=JPY";
      const stack =
        "RangeError: Loyalty tax bucket overflow for currency=JPY\n    at computeLoyaltyTaxBucket (app/api/checkout/route.ts:68:9)";
      await flagsmith.trackEvent("error", {
        identifier: userId,
        traits,
        metadata: {
          message: errMsg,
          stack,
          cohort,
          code: "ERR_TAX_BUCKET_OVERFLOW",
        },
      });
      await emitLatency();
      return NextResponse.json({ error: errMsg, variant: "treatment", code: "ERR_TAX_BUCKET_OVERFLOW" }, { status: 500 });
    }

    // 2b. iOS-only regression (only mobile_ios treatment users crash)
    if (scenario === "ios-only" && platform === "mobile_ios" && userId.includes("-iosbug-")) {
      const errMsg = "TypeError: Cannot attach ApplePaySession token on iOS WebKit";
      const stack =
        "TypeError: Cannot attach ApplePaySession token on iOS WebKit\n    at attachApplePayToken (app/api/checkout/route.ts:86:11)";
      await flagsmith.trackEvent("error", {
        identifier: userId,
        traits,
        metadata: {
          message: errMsg,
          stack,
          cohort,
          code: "ERR_IOS_APPLEPAY",
        },
      });
      await emitLatency();
      return NextResponse.json({ error: errMsg, variant: "treatment", code: "ERR_IOS_APPLEPAY" }, { status: 500 });
    }

    // 2c. Original planted bug (demo): treatment reads discount.discount_code without null check for guests
    const bugActive = userId.includes("-bug-") || (process.env.PLANTED_BUG === "true" && isGuest);
    const discountConfig: { discount_code: string } | undefined = bugActive
      ? undefined
      : { discount_code: "LOYALTY10" };

    try {
      // PLANTED BUG (demo): missing null check on discountConfig for guest users
      const code = (discountConfig as any).discount_code;
      void code;
    } catch (err: any) {
      await flagsmith.trackEvent("error", {
        identifier: userId,
        traits,
        metadata: {
          message: err.message || "Cannot read properties of undefined (reading 'discount_code')",
          stack: err.stack
            ? err.stack.split("\n").slice(0, 3).join("\n")
            : "TypeError: Cannot read properties of undefined (reading 'discount_code')",
          cohort,
          code: "ERR_DISCOUNT_UNDEFINED",
        },
      });
      await emitLatency();
      return NextResponse.json(
        {
          error: "Checkout Failed: " + (err.message || "Discount calculation failed"),
          variant: "treatment",
          code: "ERR_DISCOUNT_UNDEFINED",
        },
        { status: 500 }
      );
    }
  }

  // 3. Successful conversion: record 'checkout' and 'latency_ms'
  await flagsmith.trackEvent("checkout", {
    identifier: userId,
    value: 129.99,
    traits,
  });
  await emitLatency();

  const orderId = `ORD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

  const accept = req.headers.get("accept") || "";
  if (accept.includes("text/html")) {
    return NextResponse.redirect(new URL(`/order/${orderId}`, req.url), 303);
  }

  return NextResponse.json({ success: true, orderId, variant });
}
