import React from "react";
import { CartInteractive } from "@/components/CartInteractive";

export default function CartPage() {
  return (
    <div>
      <div className="nw-steps">
        <a href="/" style={{ color: "#64748b", textDecoration: "none" }}>
          Catalog
        </a>
        <span>/</span>
        <strong>Shopping Cart</strong>
        <span>/</span>
        <span>Checkout</span>
      </div>

      <CartInteractive />
    </div>
  );
}
