import React from "react";
import "./shop.css";

export const metadata = {
  title: "Parachute Gear — Protected Checkout Store",
  description: "Hardware storefront protected by Parachute & self-hosted Flagsmith.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        <header className="nw-header">
          <div className="nw-header-inner">
            <a href="/" className="nw-brand">
              <svg
                width="24"
                height="24"
                viewBox="0 0 24 24"
                fill="none"
                stroke="#38bdf8"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="3" y="7" width="18" height="13" rx="2" />
                <path d="M8 7V5a4 4 0 0 1 8 0v2" />
              </svg>
              <span>Parachute Gear</span>
              <span
                style={{
                  fontSize: "11px",
                  backgroundColor: "#1e293b",
                  color: "#93c5fd",
                  padding: "3px 8px",
                  borderRadius: "9999px",
                  fontWeight: 600,
                }}
              >
                Protected Target App
              </span>
            </a>

            <nav className="nw-nav">
              <a href="/">Catalog</a>
              <a href="/cart">Cart</a>
              <a href="/checkout" className="nw-nav-cta">
                Checkout
              </a>
            </nav>
          </div>
        </header>

        <main className="nw-main">{children}</main>

        <footer className="nw-footer">
          Target App for Parachute · App Flag:{" "}
          <code style={{ backgroundColor: "#f1f5f9", padding: "2px 6px", borderRadius: "4px" }}>
            new_checkout
          </code>{" "}
          · Companion:{" "}
          <code style={{ backgroundColor: "#f1f5f9", padding: "2px 6px", borderRadius: "4px" }}>
            pc_new_checkout
          </code>
        </footer>
      </body>
    </html>
  );
}
