"use client";

import React from "react";
import { motion } from "framer-motion";
import { ShieldCheck, Sparkles } from "lucide-react";

export function ParachuteOpenStage({
  activeCatch,
  catchCount,
}: {
  activeCatch: { identity?: string; reason?: string; timestamp: string } | null;
  catchCount: number;
}) {
  const isOpen = Boolean(activeCatch);

  return (
    <div
      data-testid="parachute-animation-stage"
      className={`flex flex-col items-center gap-5 rounded-2xl border p-5 transition-colors duration-300 sm:flex-row sm:p-6 ${
        isOpen ? "border-orange-200 bg-orange-50/70 shadow-card" : "sky-surface"
      }`}
    >
      <div
        className={`relative flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-2xl border ${
          isOpen ? "border-orange-100 bg-gradient-to-b from-sky-50 to-white" : "border-[var(--sky-border)] bg-gradient-to-b from-sky-50 to-white"
        }`}
      >
        {/* a couple of soft clouds for the sky */}
        <span aria-hidden="true" className="absolute left-2 top-4 h-2 w-6 rounded-full bg-white shadow-[0_0_0_1px_rgba(124,196,255,0.25)]" />
        <span aria-hidden="true" className="absolute bottom-5 right-2 h-2 w-8 rounded-full bg-white shadow-[0_0_0_1px_rgba(124,196,255,0.25)]" />
        {/* drift wrapper (CSS glide) around the spring-opened canopy */}
        <div className={isOpen ? "animate-parachute-glide" : "animate-parachute-glide opacity-70"}>
          <motion.svg
            key={activeCatch ? activeCatch.timestamp : "idle"}
            viewBox="0 0 80 80"
            className="h-16 w-16"
            aria-hidden="true"
            initial={isOpen ? { scale: 0.35, y: -12, rotate: -8, opacity: 0.4 } : false}
            animate={{ scale: 1, y: 0, rotate: 0, opacity: 1 }}
            transition={{ type: "spring", stiffness: 320, damping: 16, mass: 0.7 }}
          >
            {/* Canopy */}
            <path
              d="M12 34 C14 14, 66 14, 68 34 Q54 28, 40 34 Q26 28, 12 34 Z"
              fill={isOpen ? "var(--sky-canopy)" : "#98A3BE"}
              fillOpacity={isOpen ? "1" : "0.55"}
            />
            {/* Canopy ribs */}
            <path
              d="M40 16 C36 22, 34 28, 34 32 M40 16 C44 22, 46 28, 46 32"
              stroke={isOpen ? "#C2410C" : "#66728F"}
              strokeOpacity="0.55"
              strokeWidth="1.5"
              fill="none"
            />
            {/* Suspension cords */}
            <line x1="14" y1="34" x2="40" y2="54" stroke="#98A3BE" strokeWidth="1.25" />
            <line x1="34" y1="32" x2="40" y2="54" stroke="#98A3BE" strokeWidth="1.25" />
            <line x1="46" y1="32" x2="40" y2="54" stroke="#98A3BE" strokeWidth="1.25" />
            <line x1="66" y1="34" x2="40" y2="54" stroke="#98A3BE" strokeWidth="1.25" />
            {/* Request capsule safely landing */}
            <rect x="33" y="54" width="14" height="12" rx="4" fill={isOpen ? "#0B1533" : "#66728F"} />
            <circle cx="40" cy="60" r="2.2" fill="#ffffff" />
          </motion.svg>
        </div>
      </div>

      <div className="space-y-1 text-center sm:text-left">
        <div className="flex items-center justify-center gap-2 sm:justify-start">
          {isOpen ? (
            <ShieldCheck className="h-4 w-4 text-orange-700" />
          ) : (
            <Sparkles className="h-4 w-4 text-sky-600" />
          )}
          <span className="text-sm font-semibold text-zinc-950">
            {activeCatch
              ? `Parachute opened cleanly — fell back to current()`
              : "Parachute armed & listening on SSE stream"}
          </span>
        </div>
        <p className="text-xs leading-relaxed text-zinc-700">
          {activeCatch
            ? `Identity "${activeCatch.identity || "user"}" recovered (${activeCatch.reason || "exception in next()"}) · 0 users harmed · ${catchCount} total catch${catchCount === 1 ? "" : "es"}.`
            : "Incoming executions stream live below. Any crash, timeout, or contract failure triggers automatic canopy deployment."}
        </p>
      </div>
    </div>
  );
}
