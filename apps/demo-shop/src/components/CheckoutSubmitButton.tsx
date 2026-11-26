"use client";

import React, { useState } from "react";

export function CheckoutSubmitButton({ isTreatment }: { isTreatment: boolean }) {
  const [submitting, setSubmitting] = useState(false);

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
