"use client";

import React from "react";
import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import { AgentInboxPanel } from "@/components/AgentInboxPanel";
import { ReleasesList, useReleases, type ReleaseRow } from "@/components/ReleasesList";
import { SkyCard, SkyStat } from "@/components/ui/sky";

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
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Inbox</h1>
        <p className="text-sm text-[var(--sky-muted)]">What needs you, and how your releases are doing.</p>
      </div>

      {dropped > 0 && (
        <div role="alert" className="rounded-2xl border border-amber-400/50 bg-amber-500/10 px-5 py-3 text-sm text-amber-950 dark:text-amber-200">
          <strong className="font-semibold">Some telemetry was dropped ({dropped}).</strong> Users saved may be undercounted until the SDK queue is larger or flushes faster.
        </div>
      )}

      <SkyCard className="p-6 sm:p-8" data-testid="zero-harm-hero">
        <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
              <ShieldCheck className="h-4 w-4" /> North-star
            </div>
            <div className="text-3xl font-bold tracking-tight sm:text-4xl" data-testid="zero-harm-count">
              Zero-harm releases: {zeroHarm} of {arrived.length}
            </div>
            <p className="max-w-lg text-sm text-[var(--sky-muted)]">
              Releases that reached their target exposure without harming a single user.
              {arrived.length === 0 && " None has reached its target yet, so this starts counting with your first finished release."}
            </p>
          </div>
          <div className="grid grid-cols-3 gap-3 sm:w-80">
            <SkyStat label="Users saved" value={saved} tone="green" />
            <SkyStat label="Harmed" value={harmed} tone={harmed > 0 ? "red" : "default"} />
            <SkyStat label="Quarantined" value={quarantined} />
          </div>
        </div>
      </SkyCard>

      <AgentInboxPanel mode="decisions" />

      <section className="space-y-3" aria-labelledby="releases-heading">
        <div className="flex items-center justify-between">
          <h2 id="releases-heading" className="text-lg font-semibold tracking-tight">
            Your releases
          </h2>
          <Link href="/releases" className="text-sm font-semibold text-sky-700 hover:underline dark:text-sky-300">
            See all
          </Link>
        </div>
        <ReleasesList releases={releases} pendingFlags={pendingFlags} reload={reload} limit={4} />
      </section>

      <AgentInboxPanel mode="activity" />
    </div>
  );
}
