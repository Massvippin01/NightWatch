import { NextRequest, NextResponse } from "next/server";
import { getFlagsmith } from "@/lib/flagsmith";

export async function POST(req: NextRequest) {
  let userId = "guest";
  let variant = "";

  try {
    const contentType = req.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      const json = await req.json();
      userId = json.userId || userId;
      variant = json.variant || variant;
    } else {
      const formData = await req.formData();
      userId = (formData.get("userId") as string) || userId;
      variant = (formData.get("variant") as string) || variant;
    }
  } catch {
    // default fallbacks
  }

  const flagsmith = getFlagsmith();

  const isGuest = userId.startsWith("guest-");
  const cohort = isGuest ? "guest" : "authenticated";

  // 1. OUTAGE_MODE Check: simulates a platform-wide payment gateway outage (~35% failures across BOTH variants)
  if (process.env.OUTAGE_MODE === "true") {
    const outageRate = parseFloat(process.env.OUTAGE_ERROR_RATE || "0.35");
    if (Math.random() < outageRate) {
      const outageErr = new Error("Payment Gateway Timeout: 504 Gateway Unavailable");
      await flagsmith.trackEvent("error", {
        identifier: userId,
        traits: { cohort, user_type: cohort },
        metadata: {
          message: outageErr.message,
          stack: outageErr.stack?.split("\n").slice(0, 3).join("\n"),
          type: "OUTAGE",
        },
      });
      return NextResponse.json({ error: outageErr.message }, { status: 504 });
    }
  }

  // 2. PLANTED BUG (demo): treatment reads discount.discount_code without a null check;
  // discount is undefined for guest users, crashing checkout on the treatment branch.
  if (variant === "treatment") {
    const bugActive = userId.includes("-bug-") || (process.env.PLANTED_BUG === "true" && isGuest);
    const discountConfig: { discount_code: string } | undefined = bugActive
      ? undefined
      : { discount_code: "LOYALTY10" };

    try {
      // // PLANTED BUG (demo): missing null check on discountConfig for guest users
      const code = (discountConfig as any).discount_code;
      void code;
    } catch (err: any) {
      await flagsmith.trackEvent("error", {
        identifier: userId,
        traits: { cohort, user_type: cohort },
        metadata: {
          message: err.message || "Cannot read properties of undefined (reading 'discount_code')",
          stack: err.stack
            ? err.stack.split("\n").slice(0, 3).join("\n")
            : "TypeError: Cannot read properties of undefined (reading 'discount_code')",
          cohort,
          code: "ERR_DISCOUNT_UNDEFINED",
        },
      });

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

  // 3. Successful conversion: record 'checkout' event
  await flagsmith.trackEvent("checkout", {
    identifier: userId,
    value: 129.99,
  });

  const orderId = `ORD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

  const accept = req.headers.get("accept") || "";
  if (accept.includes("text/html")) {
    return NextResponse.redirect(new URL(`/order/${orderId}`, req.url), 303);
  }

  return NextResponse.json({ success: true, orderId, variant });
}
