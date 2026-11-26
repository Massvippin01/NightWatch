import React from "react";

export default function OrderConfirmationPage({
  params,
}: {
  params: { id: string };
}) {
  return (
    <div className="nw-card" style={{ padding: "44px 32px", textAlign: "center", maxWidth: "620px", margin: "0 auto" }}>
      <div
        className="nw-pop"
        style={{
          width: "56px",
          height: "56px",
          borderRadius: "9999px",
          backgroundColor: "#ecfdf5",
          border: "1px solid #a7f3d0",
          color: "#047857",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: "24px",
          fontWeight: 700,
          marginBottom: "18px",
        }}
      >
        ✓
      </div>
      <h1 style={{ fontSize: "26px", margin: "0 0 8px 0" }}>Order Confirmed</h1>
      <p style={{ color: "#475569", margin: "0 0 24px 0", fontSize: "15px" }}>
        Thank you for shopping with Nightwatch Gear. Your checkout event was safely recorded.
      </p>

      <div
        style={{
          display: "inline-block",
          backgroundColor: "#f8fafc",
          padding: "12px 24px",
          borderRadius: "10px",
          border: "1px solid #e2e8f0",
          marginBottom: "28px",
          fontSize: "14px",
        }}
      >
        Order Reference: <strong style={{ fontFamily: "monospace" }}>{params.id}</strong>
      </div>

      <div>
        <a href="/" className="nw-btn nw-btn-primary">
          Return to Catalog
        </a>
      </div>
    </div>
  );
}
