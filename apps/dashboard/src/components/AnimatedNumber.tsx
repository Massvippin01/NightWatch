"use client";

import React, { useEffect, useRef, useState } from "react";

/**
 * Smoothly interpolates numeric telemetry counters on live 2s polling ticks.
 * Snaps immediately from an initial zero load so fleet summaries never pause at 0.
 */
export function AnimatedNumber({
  value,
  decimals = 0,
  prefix = "",
  suffix = "",
}: {
  value: number;
  decimals?: number;
  prefix?: string;
  suffix?: string;
}) {
  const [display, setDisplay] = useState(value);
  const currentRef = useRef(value);
  const initializedRef = useRef(value > 0);

  useEffect(() => {
    const startVal = currentRef.current;
    const targetVal = value;
    if (startVal === targetVal) return;

    // Snap immediately on first non-zero hydration or reduced motion
    if (
      (!initializedRef.current && startVal === 0) ||
      (typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches)
    ) {
      initializedRef.current = true;
      currentRef.current = targetVal;
      setDisplay(targetVal);
      return;
    }

    initializedRef.current = true;
    const durationMs = 420;
    const startTime = performance.now();
    let raf = 0;

    const tick = (now: number) => {
      const elapsed = Math.min(1, (now - startTime) / durationMs);
      const eased = 1 - Math.pow(1 - elapsed, 3);
      const next = startVal + (targetVal - startVal) * eased;
      currentRef.current = next;
      setDisplay(next);
      if (elapsed < 1) {
        raf = requestAnimationFrame(tick);
      } else {
        currentRef.current = targetVal;
        setDisplay(targetVal);
      }
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);

  const formatted =
    decimals > 0
      ? display.toFixed(decimals)
      : Math.round(display).toLocaleString("en-US");

  return (
    <span className="tabular-nums">
      {prefix}
      {formatted}
      {suffix}
    </span>
  );
}
