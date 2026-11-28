import { NextRequest, NextResponse } from "next/server";
import { getFlagsmith } from "@/lib/flagsmith";

export async function POST(req: NextRequest) {
  let payload: Record<string, any> = {};
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const userId = String(payload.userId || "guest");
  const isGuest = userId.startsWith("guest-");
  const userType = String(payload.userType || (isGuest ? "guest" : "logged_in"));
  const platform = String(payload.platform || "web");
  const country = String(payload.country || "US");
  const message = String(payload.message || "ReferenceError: ExpressPayWidget is not defined").slice(0, 240);
  const stack = String(
    payload.stack ||
      "ReferenceError: ExpressPayWidget is not defined\n    at initExpressCheckout (app/components/CheckoutSubmitButton.tsx:31:15)"
  ).slice(0, 600);

  const flagsmith = getFlagsmith();
  await flagsmith.trackEvent("error", {
    identifier: userId,
    traits: {
      cohort: isGuest ? "guest" : "authenticated",
      user_type: userType,
      platform,
      country,
      source: "browser",
    },
    metadata: {
      source: "browser",
      message,
      stack,
      url: String(payload.url || "/checkout").slice(0, 120),
      code: "ERR_BROWSER_RUNTIME",
    },
  });

  // Forward browser telemetry events using the low-trust 'browser' key scope
  const ingestUrl = (process.env.PARACHUTE_INGEST_URL || "").trim();
  const browserKey = (process.env.PARACHUTE_BROWSER_KEY || process.env.PARACHUTE_INGEST_KEY || "").trim();
  if (ingestUrl && browserKey && payload.parachuteEvent) {
    await fetch(ingestUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-parachute-key": browserKey,
      },
      body: JSON.stringify({ events: [payload.parachuteEvent] }),
    }).catch(() => {});
  }

  return NextResponse.json({ recorded: true, source: "browser" });
}
