"use client";

import React, { useEffect, useState } from "react";
import { ParachuteApprovePanel } from "@/components/ParachuteApprovePanel";
import { AgentInboxPanel } from "@/components/AgentInboxPanel";
import { ParachuteOverviewSection } from "@/components/ParachuteOverviewSection";

export default function ReleasesPage() {
  const [totalDroppedEvents, setTotalDroppedEvents] = useState(0);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    let active = true;

    const load = async () => {
      try {
        const res = await fetch("/api/parachute/releases", { cache: "no-store" });
        if (!res.ok) {
          if (active) setOffline(true);
          return;
        }
        const data = await res.json();
        if (!active) return;
        setTotalDroppedEvents(
          typeof data.totalDroppedEvents === "number" ? data.totalDroppedEvents : 0
        );
        setOffline(false);
      } catch {
        if (active) setOffline(true);
      }
    };
    load();
    const timer = setInterval(load, 2500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-zinc-950 dark:text-white">
            Releases
          </h1>
          <p className="text-base text-zinc-600 dark:text-slate-400">
            Rehearse. Release. Rescue. Every Flagsmith flag gets a parachute on companion flag{" "}
            <code className="font-mono text-xs px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-slate-800">
              pc_&lt;flag&gt;
            </code>
            .
          </p>
        </div>

        {offline && (
          <span className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium bg-amber-50 text-amber-800 border border-amber-200 dark:bg-amber-500/10 dark:text-amber-300 dark:border-amber-500/30">
            Waiting for Parachute Core...
          </span>
        )}
      </div>

      {totalDroppedEvents > 0 && (
        <div
          role="alert"
          className="rounded-2xl border border-amber-300 bg-amber-50/90 dark:border-amber-500/40 dark:bg-amber-500/10 px-6 py-4 flex items-center justify-between gap-4"
        >
          <div className="space-y-0.5">
            <div className="text-sm font-semibold text-amber-950 dark:text-amber-200">
              SDK telemetry queue overflow ({totalDroppedEvents} event{totalDroppedEvents === 1 ? "" : "s"} dropped)
            </div>
            <p className="text-sm text-amber-800 dark:text-amber-300/90">
              Parachute queues overflowed when sending telemetry; &ldquo;users saved&rdquo; counts may be underestimated until queue capacity or flush rate is increased.
            </p>
          </div>
        </div>
      )}

      <ParachuteOverviewSection />

      <AgentInboxPanel />

      <ParachuteApprovePanel />
    </div>
  );
}
