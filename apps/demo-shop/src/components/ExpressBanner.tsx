"use client";

import React, { useEffect, useState } from "react";
import { Release } from "@parachute-dev/sdk/react";
import type { ParachuteMode } from "@parachute-dev/sdk";

function OldExpressBanner() {
  return (
    <div
      data-testid="parachute-banner-current"
      style={{
        fontSize: "13px",
        color: "#0f172a",
        backgroundColor: "#f8fafc",
        border: "1px solid #cbd5e1",
        borderRadius: "10px",
        padding: "10px 14px",
        marginBottom: "16px",
      }}
    >
      Standard Loyalty Offer: Verified checkout flow (fallback safe component)
    </div>
  );
}

function NewExpressBanner({ shouldCrash }: { shouldCrash: boolean }) {
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    setHydrated(true);
  }, []);
  if (shouldCrash && hydrated) {
    // Planted React client-render crash bug (caught by Parachute <Release> ErrorBoundary)
    throw new Error("React UI crash: NewExpressBanner failed on missing promo props");
  }
  if (shouldCrash) {
    return <OldExpressBanner />;
  }
  return (
    <div
      data-testid="parachute-banner-next"
      style={{
        fontSize: "13px",
        color: "#1e3a8a",
        backgroundColor: "#eff6ff",
        border: "1px solid #93c5fd",
        borderRadius: "10px",
        padding: "10px 14px",
        marginBottom: "16px",
      }}
    >
      Express Loyalty Offer: Priority fulfillment active
    </div>
  );
}

export function ExpressBanner({
  mode,
  identity,
  reactCrash,
}: {
  mode: ParachuteMode;
  identity: string;
  reactCrash: boolean;
}) {
  return (
    <Release
      flag="checkout_ui_banner"
      mode={mode}
      identity={identity}
      current={<OldExpressBanner />}
      next={<NewExpressBanner shouldCrash={reactCrash} />}
      onEvent={(ev) => {
        if (typeof window !== "undefined") {
          void fetch("/api/client-error", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ userId: ev.identity, parachuteEvent: ev }),
          }).catch(() => {});
        }
      }}
    />
  );
}
