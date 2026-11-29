"use client";

import React from "react";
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
      className={`rounded-2xl border p-5 transition-colors flex flex-col sm:flex-row items-center gap-5 ${
        isOpen
          ? "border-emerald-300 bg-emerald-50/70 dark:border-emerald-500/40 dark:bg-emerald-500/10"
          : "border-zinc-200 dark:border-slate-800 bg-zinc-50/70 dark:bg-slate-900/50"
      }`}
    >
      <div className="relative h-24 w-24 shrink-0 flex items-center justify-center rounded-2xl bg-white dark:bg-[#0b111e] border border-zinc-200 dark:border-slate-800 overflow-hidden">
        <svg
          key={activeCatch ? activeCatch.timestamp : "idle"}
          viewBox="0 0 80 80"
          className={`h-16 w-16 ${isOpen ? "animate-parachute-open" : "animate-parachute-glide opacity-75"}`}
          aria-hidden="true"
        >
          {/* Canopy */}
          <path
            d="M12 34 C14 14, 66 14, 68 34 Q54 28, 40 34 Q26 28, 12 34 Z"
            fill={isOpen ? "#10b981" : "#64748b"}
            fillOpacity={isOpen ? "0.9" : "0.45"}
          />
          {/* Canopy ribs */}
          <path
            d="M40 16 C36 22, 34 28, 34 32 M40 16 C44 22, 46 28, 46 32"
            stroke={isOpen ? "#065f46" : "#475569"}
            strokeWidth="1.5"
            fill="none"
          />
          {/* Suspension cords */}
          <line x1="14" y1="34" x2="40" y2="54" stroke="#94a3b8" strokeWidth="1.5" />
          <line x1="34" y1="32" x2="40" y2="54" stroke="#94a3b8" strokeWidth="1.5" />
          <line x1="46" y1="32" x2="40" y2="54" stroke="#94a3b8" strokeWidth="1.5" />
          <line x1="66" y1="34" x2="40" y2="54" stroke="#94a3b8" strokeWidth="1.5" />
          {/* Request capsule safely landing */}
          <rect
            x="33"
            y="54"
            width="14"
            height="12"
            rx="4"
            fill={isOpen ? "#059669" : "#475569"}
          />
          <circle cx="40" cy="60" r="2.2" fill="#ffffff" />
        </svg>
      </div>

      <div className="space-y-1 text-center sm:text-left">
        <div className="flex items-center justify-center sm:justify-start gap-2">
          {isOpen ? (
            <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          ) : (
            <Sparkles className="h-4 w-4 text-zinc-600 dark:text-slate-400" />
          )}
          <span className="text-sm font-semibold text-zinc-950 dark:text-white">
            {activeCatch
              ? `Parachute opened cleanly — fell back to current()`
              : "Parachute armed & listening on SSE stream"}
          </span>
        </div>
        <p className="text-xs text-zinc-700 dark:text-slate-300">
          {activeCatch
            ? `Identity "${activeCatch.identity || "user"}" recovered (${activeCatch.reason || "exception in next()"}) · 0 users harmed · ${catchCount} total catch${catchCount === 1 ? "" : "es"}.`
            : "Incoming executions stream live below. Any crash, timeout, or contract failure triggers automatic canopy deployment."}
        </p>
      </div>
    </div>
  );
}
