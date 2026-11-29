"use client";

import React from "react";
import Link from "next/link";
import { ArrowRight, ShieldCheck } from "lucide-react";
import { AgentInboxPanel } from "@/components/AgentInboxPanel";
import { ReleasesList, useReleases, type ReleaseRow } from "@/components/ReleasesList";
import { AnimatedNumber } from "@/components/AnimatedNumber";
import { PageHeader, SkyCard, SkyStat } from "@/components/ui/sky";

/** A release "reached target" when it shipped to everyone or filled its signed budget. */
function reachedTarget(r: ReleaseRow): boolean {
  if (r.settings.mode === "released") return true;
  const cap = r.activeBudget?.spec.maxExposurePct;
  return r.settings.mode === "live" && cap != null && (r.exposurePct ?? 0) >= cap;
}

export default function InboxPage() {
  const { releases, pendingFlags, dropped, reload } = useReleases();
  const list = releases ?? [];
  const arrived = list.filter(reachedTarget);
  const zeroHarm = arrived.filter((r) => r.metrics.usersHarmed === 0).length;
  const saved = list.reduce((s, r) => s + r.metrics.usersSaved, 0);
  const harmed = list.reduce((s, r) => s + r.metrics.usersHarmed, 0);
  const quarantined = list.reduce((s, r) => s + r.metrics.quarantined, 0);

  return (
    <div className="space-y-8">
      <PageHeader title="Inbox" description="What needs you, and how your releases are doing." />

      {dropped > 0 && (
        <div role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 px-5 py-3 text-sm text-amber-950">
          <strong className="font-semibold">Some telemetry was dropped ({dropped}).</strong> Users saved may be undercounted until the SDK queue is larger or flushes faster.
        </div>
      )}

      <SkyCard className="overflow-hidden" data-testid="zero-harm-hero">
        <div className="grid lg:grid-cols-[minmax(0,1fr)_420px]">
          <div className="relative space-y-3 p-6 sm:p-8">
            <div className="inline-flex items-center gap-1.5 rounded-full border border-sky-200 bg-sky-50 px-2.5 py-0.5 text-xs font-medium text-sky-800">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" /> North-star
            </div>
            <div className="sky-title text-[30px] text-zinc-950 sm:text-[40px]" data-testid="zero-harm-count">
              Zero-harm releases: {zeroHarm} of {arrived.length}
            </div>
            <p className="max-w-lg text-sm leading-relaxed text-[var(--sky-muted)]">
              Releases that reached their target exposure without harming a single user.
              {arrived.length === 0 && " None has reached its target yet, so this starts counting with your first finished release."}
            </p>
            <Link
              href="/releases"
              className="group inline-flex items-center gap-1 rounded text-sm font-semibold text-sky-700 hover:text-sky-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
            >
              See every release <ArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-0.5" aria-hidden="true" />
            </Link>
          </div>
          <div className="grid grid-cols-3 gap-px border-t border-[var(--sky-border)] bg-[var(--sky-border)] lg:border-l lg:border-t-0">
            {[
              { label: "Users saved", value: <AnimatedNumber value={saved} />, tone: "green" as const },
              { label: "Harmed", value: <AnimatedNumber value={harmed} />, tone: harmed > 0 ? ("red" as const) : ("default" as const) },
              { label: "Quarantined", value: <AnimatedNumber value={quarantined} />, tone: "default" as const },
            ].map((it) => (
              <div key={it.label} className="flex items-center bg-[linear-gradient(180deg,#FBFCFF,#F5F8FF)]">
                <SkyStat {...it} />
              </div>
            ))}
          </div>
        </div>
      </SkyCard>

      <AgentInboxPanel mode="decisions" />

      <section className="space-y-3" aria-labelledby="releases-heading">
        <div className="flex items-center justify-between">
          <h2 id="releases-heading" className="text-base font-semibold tracking-tight">
            Your releases
          </h2>
          <Link href="/releases" className="text-sm font-semibold text-sky-700 hover:underline">
            See all
          </Link>
        </div>
        <ReleasesList releases={releases} pendingFlags={pendingFlags} reload={reload} limit={4} />
      </section>

      <AgentInboxPanel mode="activity" />
    </div>
  );
}
