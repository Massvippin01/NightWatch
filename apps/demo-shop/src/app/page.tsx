import React from "react";

export default function HomePage() {
  return (
    <div>
      <section className="nw-hero">
        <div style={{ maxWidth: "560px" }}>
          <div style={{ fontSize: "12px", fontWeight: 600, color: "#93c5fd", marginBottom: "8px" }}>
            Precision Engineering Hardware
          </div>
          <h1 style={{ fontSize: "32px", lineHeight: 1.15, margin: "0 0 10px 0", fontWeight: 800 }}>
            Tools built for zero-downtime builders
          </h1>
          <p style={{ color: "#cbd5e1", margin: 0, fontSize: "15px", lineHeight: 1.55 }}>
            Add an item to your cart and step into Checkout to see live Flagsmith Control vs Treatment rendering protected by Parachute.
          </p>
        </div>

        <a
          href="/checkout"
          className="nw-btn"
          style={{ backgroundColor: "#38bdf8", color: "#0f172a" }}
        >
          Inspect Live Checkout
        </a>
      </section>

      <div className="nw-grid">
        <article className="nw-card nw-product-card">
          <div
            className="nw-product-art"
            style={{
              height: "130px",
              borderRadius: "10px",
              background: "linear-gradient(135deg, #eef2ff 0%, #f8fafc 100%)",
              border: "1px solid #e2e8f0",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              marginBottom: "18px",
            }}
          >
            <svg width="88" height="48" viewBox="0 0 88 48" fill="none" aria-hidden="true">
              <rect x="4" y="6" width="80" height="36" rx="6" fill="#0f172a" />
              <rect x="10" y="12" width="10" height="6" rx="1.5" fill="#38bdf8" />
              <rect x="23" y="12" width="10" height="6" rx="1.5" fill="#334155" />
              <rect x="36" y="12" width="10" height="6" rx="1.5" fill="#334155" />
              <rect x="49" y="12" width="10" height="6" rx="1.5" fill="#334155" />
              <rect x="62" y="12" width="16" height="6" rx="1.5" fill="#4f46e5" />
              <rect x="10" y="22" width="14" height="6" rx="1.5" fill="#334155" />
              <rect x="27" y="22" width="34" height="6" rx="1.5" fill="#475569" />
              <rect x="64" y="22" width="14" height="6" rx="1.5" fill="#334155" />
              <rect x="22" y="32" width="44" height="5" rx="1.5" fill="#64748b" />
            </svg>
          </div>
          <span
            style={{
              fontSize: "11px",
              fontWeight: 600,
              color: "#1d4ed8",
              backgroundColor: "#eff6ff",
              padding: "3px 8px",
              borderRadius: "9999px",
            }}
          >
            Best Seller
          </span>
          <h2 style={{ fontSize: "19px", marginTop: "12px", marginBottom: "6px" }}>
            Mechanical Keyboard
          </h2>
          <p style={{ color: "#475569", fontSize: "14px", lineHeight: 1.5, margin: 0 }}>
            Custom hot-swappable tactile switches with anodized CNC aluminum frame.
          </p>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginTop: "22px",
              paddingTop: "16px",
              borderTop: "1px solid #f1f5f9",
            }}
          >
            <span style={{ fontSize: "20px", fontWeight: 700 }}>$129.99</span>
            <a href="/cart" className="nw-btn nw-btn-primary">
              Add to Cart
            </a>
          </div>
        </article>

        <article className="nw-card nw-product-card">
          <div
            className="nw-product-art"
            style={{
              height: "130px",
              borderRadius: "10px",
              background: "linear-gradient(135deg, #ecfeff 0%, #f8fafc 100%)",
              border: "1px solid #e2e8f0",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              marginBottom: "18px",
            }}
          >
            <svg width="54" height="64" viewBox="0 0 54 64" fill="none" aria-hidden="true">
              <rect x="10" y="6" width="34" height="52" rx="17" fill="#0f172a" />
              <line x1="27" y1="6" x2="27" y2="28" stroke="#334155" strokeWidth="2" />
              <rect x="24" y="13" width="6" height="10" rx="3" fill="#38bdf8" />
            </svg>
          </div>
          <span
            style={{
              fontSize: "11px",
              fontWeight: 600,
              color: "#047857",
              backgroundColor: "#ecfdf5",
              padding: "3px 8px",
              borderRadius: "9999px",
            }}
          >
            In Stock
          </span>
          <h2 style={{ fontSize: "19px", marginTop: "12px", marginBottom: "6px" }}>
            Wireless Mouse
          </h2>
          <p style={{ color: "#475569", fontSize: "14px", lineHeight: 1.5, margin: 0 }}>
            Ultra-lightweight 58g 26K optical sensor with 80-hour USB-C battery life.
          </p>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginTop: "22px",
              paddingTop: "16px",
              borderTop: "1px solid #f1f5f9",
            }}
          >
            <span style={{ fontSize: "20px", fontWeight: 700 }}>$69.99</span>
            <a href="/cart" className="nw-btn nw-btn-primary">
              Add to Cart
            </a>
          </div>
        </article>
      </div>
    </div>
  );
}
