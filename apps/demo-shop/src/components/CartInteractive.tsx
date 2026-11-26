"use client";

import React, { useState } from "react";

export function CartInteractive() {
  const [qty, setQty] = useState(1);
  const unitPrice = 129.99;
  const subtotal = (unitPrice * qty).toFixed(2);

  return (
    <div className="nw-card">
      <h1 style={{ fontSize: "24px", marginTop: 0, marginBottom: "20px" }}>Shopping Cart</h1>

      <div
        style={{
          borderBottom: "1px solid #e2e8f0",
          paddingBottom: "18px",
          marginBottom: "18px",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "16px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
          <div
            style={{
              width: "60px",
              height: "48px",
              borderRadius: "8px",
              backgroundColor: "#0f172a",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#38bdf8",
              fontSize: "11px",
              fontWeight: 700,
            }}
          >
            KEY-01
          </div>
          <div>
            <div style={{ fontWeight: 600, fontSize: "15px" }}>Mechanical Keyboard</div>
            <div style={{ color: "#64748b", fontSize: "13px", marginTop: "2px" }}>
              Anodized Slate · $129.99 each
            </div>
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "20px" }}>
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              border: "1px solid #cbd5e1",
              borderRadius: "8px",
              overflow: "hidden",
            }}
          >
            <button
              type="button"
              aria-label="Decrease quantity"
              onClick={() => setQty((q) => Math.max(1, q - 1))}
              className="nw-qty-btn"
            >
              −
            </button>
            <span
              style={{
                minWidth: "34px",
                textAlign: "center",
                fontWeight: 700,
                fontSize: "14px",
                fontVariantNumeric: "tabular-nums",
              }}
            >
              {qty}
            </span>
            <button
              type="button"
              aria-label="Increase quantity"
              onClick={() => setQty((q) => Math.min(9, q + 1))}
              className="nw-qty-btn"
            >
              +
            </button>
          </div>

          <div style={{ fontWeight: 700, fontSize: "16px", minWidth: "74px", textAlign: "right" }}>
            ${subtotal}
          </div>
        </div>
      </div>

      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "16px",
        }}
      >
        <div>
          <div style={{ fontSize: "13px", color: "#64748b" }}>
            Estimated Subtotal ·{" "}
            <span style={{ color: "#047857", fontWeight: 600 }}>Free Standard Shipping</span>
          </div>
          <div style={{ fontSize: "24px", fontWeight: 800, fontVariantNumeric: "tabular-nums" }}>
            ${subtotal}
          </div>
        </div>

        <a
          href="/checkout"
          className="nw-btn"
          style={{ backgroundColor: "#047857", color: "#ffffff", padding: "12px 26px" }}
        >
          Proceed to Checkout
        </a>
      </div>
    </div>
  );
}
