"use client";

import React, { useEffect, useState } from "react";

export interface CheckoutClientProps {
  isTreatment: boolean;
  userId?: string;
  platform?: string;
  userType?: string;
  country?: string;
  browserCrash?: boolean;
}

export function CheckoutSubmitButton({
  isTreatment,
  userId = "guest",
  platform = "web",
  userType = "logged_in",
  country = "US",
  browserCrash = false,
}: CheckoutClientProps) {
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const reportClientError = (message: string, stack?: string) => {
      fetch("/api/client-error", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId,
          platform,
          userType,
          country,
          message,
          stack,
          url: typeof window !== "undefined" ? window.location.pathname : "/checkout",
        }),
      }).catch(() => {});
    };

    const onError = (ev: ErrorEvent) => {
      reportClientError(ev.message || "Unhandled browser error", ev.error?.stack);
    };
    const onRejection = (ev: PromiseRejectionEvent) => {
      const reason = ev.reason;
      reportClientError(
        reason?.message || String(reason || "Unhandled promise rejection"),
        reason?.stack
      );
    };

    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);

    let crashTimer: ReturnType<typeof setTimeout> | undefined;
    if (browserCrash && isTreatment) {
      crashTimer = setTimeout(() => {
        // Intentional client-side regression for browser-crash scenario
        (window as any).__nwExpressPayWidget.mount("#express-checkout");
      }, 40);
    }

    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
      if (crashTimer) clearTimeout(crashTimer);
    };
  }, [browserCrash, isTreatment, userId, platform, userType, country]);

  return (
    <button
      type="submit"
      onClick={() => setSubmitting(true)}
      className={`nw-btn ${isTreatment ? "nw-btn-primary" : "nw-btn-dark"}`}
      style={{ width: "100%", padding: "13px 24px", fontSize: "15px" }}
    >
      {submitting && <span className="nw-spinner" aria-hidden="true" />}
      {submitting
        ? "Processing Order..."
        : isTreatment
        ? "Complete 1-Click Order ($116.99)"
        : "Place Order ($129.99)"}
    </button>
  );
}
