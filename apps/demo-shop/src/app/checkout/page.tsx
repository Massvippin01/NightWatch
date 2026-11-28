import React from "react";
import { headers, cookies } from "next/headers";
import { getFlagsmith } from "@/lib/flagsmith";
import { getOrCreateUserId } from "@/lib/identity";
import { CheckoutSubmitButton } from "@/components/CheckoutSubmitButton";
import { ExpressBanner } from "@/components/ExpressBanner";

export const dynamic = "force-dynamic";

export default async function CheckoutPage() {
  const userId = getOrCreateUserId();
  const hdrs = headers();
  const cookieStore = cookies();
  const isSynthetic =
    userId.startsWith("nw-synth-") ||
    cookieStore.get("nw_synthetic")?.value === "true" ||
    hdrs.get("x-nw-synthetic") === "true";
  const rawUserType =
    hdrs.get("x-nw-user-type") ||
    cookieStore.get("nw_user_type")?.value;
  const isGuest = rawUserType ? rawUserType === "guest" : userId.startsWith("guest-");

  const platform = hdrs.get("x-nw-platform") || cookieStore.get("nw_platform")?.value || "web";
  const userType = rawUserType || (isGuest ? "guest" : "logged_in");
  const country = hdrs.get("x-nw-country") || cookieStore.get("nw_country")?.value || "US";
  const scenario =
    hdrs.get("x-nw-scenario") ||
    cookieStore.get("nw_scenario")?.value ||
    process.env.DEMO_SCENARIO ||
    "";

  const isInternal = hdrs.get("x-nw-internal");
  const tier = hdrs.get("x-nw-tier");
  const plan = hdrs.get("x-nw-plan");

  const traits: Record<string, string | boolean> = {
    user_type: userType,
    platform,
    country,
    cohort: isGuest ? "guest" : "authenticated",
    ...(isSynthetic ? { nightwatch_synthetic: "true" } : {}),
  };
  if (isInternal === "true" || isInternal === "false") {
    traits.is_internal = isInternal;
  }
  if (tier) {
    traits.tier = tier;
  }
  if (plan) {
    traits.plan = plan;
  }

  // Evaluate feature flag ONLY on checkout server side (passing traits for segment scan)
  const flagsmith = getFlagsmith();
  const flagName = process.env.FLAG_NAME || "new_checkout";
  const flag = await flagsmith.getExperimentFlag(flagName, userId, traits);
  const variant = "variant" in flag ? (flag.variant as string | undefined) : undefined;

  // Record checkout_view event with traits
  await flagsmith.trackEvent("checkout_view", { identifier: userId, traits });

  const isTreatment = variant === "treatment";
  const wrongPrice = isTreatment && (scenario === "wrong-price" || process.env.WRONG_PRICE_MODE === "true");
  const browserCrash = isTreatment && (scenario === "browser-crash" || process.env.BROWSER_CRASH_MODE === "true");
  const reactCrash =
    isTreatment &&
    (scenario === "react-crash" ||
      process.env.REACT_CRASH_MODE === "true" ||
      hdrs.get("x-parachute-react-crash") === "true");

  return (
    <div>
      <div className="nw-steps">
        <a href="/" style={{ color: "#64748b", textDecoration: "none" }}>
          Catalog
        </a>
        <span>/</span>
        <a href="/cart" style={{ color: "#64748b", textDecoration: "none" }}>
          Cart
        </a>
        <span>/</span>
        <strong>Checkout</strong>
      </div>

      {/* Live Experiment Variant Ribbon (markers preserved for simulator & live cutoff probe) */}
      <div
        className="nw-card"
        style={{
          marginBottom: "24px",
          padding: "16px 22px",
          backgroundColor: isTreatment ? "#eff6ff" : "#ffffff",
          borderColor: isTreatment ? "#93c5fd" : "#e2e8f0",
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          alignItems: "center",
          gap: "12px",
        }}
      >
        <div>
          <span
            style={{
              fontSize: "12px",
              padding: "4px 10px",
              borderRadius: "9999px",
              backgroundColor: isTreatment ? "#1d4ed8" : "#0f172a",
              color: "#ffffff",
              fontWeight: 600,
              display: "inline-block",
              marginRight: "10px",
            }}
          >
            {isTreatment ? "Treatment: New Checkout Flow" : "Control: Standard Checkout Flow"}
          </span>
          <span style={{ fontSize: "13px", color: "#334155" }}>
            {isTreatment
              ? "1-Click Express Checkout with Free Express Shipping & 10% Loyalty discount."
              : "Classic verified checkout flow with standard shipping."}
          </span>
        </div>

        <div style={{ fontSize: "12px", color: "#475569", fontFamily: "monospace" }}>
          id: <strong>{userId}</strong> · variant: <strong>{variant || "control"}</strong>
        </div>
      </div>

      <ExpressBanner
        mode={isTreatment || reactCrash ? "live" : "off"}
        identity={userId}
        reactCrash={reactCrash}
      />

      <div className="nw-checkout-grid">
        <div className="nw-card">
          <h1 style={{ fontSize: "22px", marginTop: 0, marginBottom: "20px" }}>
            {isTreatment ? "1-Click Express Checkout" : "Checkout Experience"}
          </h1>

          <form action="/api/checkout" method="POST">
            <input type="hidden" name="userId" value={userId} />
            <input type="hidden" name="variant" value={variant || ""} />

            <div style={{ marginBottom: "16px" }}>
              <label
                htmlFor="shipping-address"
                style={{ display: "block", fontSize: "13px", fontWeight: 600, marginBottom: "6px" }}
              >
                Shipping Address
              </label>
              <input
                id="shipping-address"
                type="text"
                name="address"
                defaultValue="123 Innovation Way, Tech City"
                className="nw-input"
              />
            </div>

            <div style={{ marginBottom: "22px" }}>
              <label
                htmlFor="payment-method"
                style={{ display: "block", fontSize: "13px", fontWeight: 600, marginBottom: "6px" }}
              >
                Payment Method
              </label>
              <input
                id="payment-method"
                type="text"
                name="payment"
                defaultValue="Credit Card (Ending in 4242)"
                className="nw-input"
              />
            </div>

            <CheckoutSubmitButton
              isTreatment={isTreatment}
              userId={userId}
              platform={platform}
              userType={userType}
              country={country}
              browserCrash={browserCrash}
            />
          </form>
        </div>

        <aside className="nw-card">
          <h2 style={{ fontSize: "16px", marginTop: 0, marginBottom: "16px" }}>Order Summary</h2>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: "14px", marginBottom: "10px" }}>
            <span style={{ color: "#475569" }}>Mechanical Keyboard × 1</span>
            <strong>{wrongPrice ? "$999.99" : "$129.99"}</strong>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: "14px", marginBottom: "10px" }}>
            <span style={{ color: "#475569" }}>Shipping</span>
            <span>{isTreatment ? "Free Express" : "Standard ($0.00)"}</span>
          </div>
          {isTreatment && !wrongPrice && (
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                fontSize: "14px",
                color: "#047857",
                marginBottom: "10px",
              }}
            >
              <span>Loyalty Discount (LOYALTY10)</span>
              <strong>-$13.00</strong>
            </div>
          )}
          <div
            style={{
              borderTop: "1px solid #e2e8f0",
              marginTop: "14px",
              paddingTop: "14px",
              display: "flex",
              justifyContent: "space-between",
              fontSize: "17px",
              fontWeight: 800,
            }}
          >
            <span>Total</span>
            <span style={{ color: wrongPrice ? "#dc2626" : isTreatment ? "#1d4ed8" : "#0f172a" }}>
              {wrongPrice ? "$999.99" : isTreatment ? "$116.99" : "$129.99"}
            </span>
          </div>
        </aside>
      </div>
    </div>
  );
}
