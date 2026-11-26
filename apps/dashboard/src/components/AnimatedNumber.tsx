"use client";

import React, { useEffect, useRef, useState } from "react";

/**
 * Smoothly interpolates numeric telemetry counters on live 2s polling ticks.
 * Falls back immediately when prefers-reduced-motion is enabled.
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

  useEffect(() => {
    const startVal = currentRef.current;
    const targetVal = value;
    if (startVal === targetVal) return;

    if (
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      currentRef.current = targetVal;
      setDisplay(targetVal);
      return;
    }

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
