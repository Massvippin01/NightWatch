"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Plug, Play, Sparkles } from "lucide-react";
import { SkyButton, SkyCard, SkyCodeBlock, SkySkeleton, UnifiedStatusPill } from "@/components/ui/sky";
import { parachuteFetch } from "@/lib/parachuteAuth";
import { formatFeatureTitle } from "@/lib/plain";
import { statusFromRelease } from "@/lib/statusModel";

export interface ReleaseRow {
  flag: string;
  healthStatus: "healthy" | "unhealthy";
  healthReason?: string;
  settings: { mode: string };
  segmentStops?: Array<{ active: boolean }>;
  metrics: { usersSaved: number; usersHarmed: number; quarantined: number; mismatchRate: number };
  exposurePct?: number;
  activeBudget?: { status: string; spec: { maxExposurePct: number } } | null;
}

const SNIPPET = `const result = await parachute.release("checkout_v2", {
  sideEffects: "yes",
  current: () => legacyCheckout(cart),
  next: async (ctx) => {
    const quote = await newCheckout(cart);
    await ctx.commit(() => chargeCard(quote));
    return quote;
  },
}, { identity: user.id, traits: { user_type: user.plan } });`;

export function useReleases() {
  const [releases, setReleases] = useState<ReleaseRow[] | null>(null);
  const [pendingFlags, setPendingFlags] = useState<Set<string>>(new Set());
  const [dropped, setDropped] = useState(0);
  const load = async () => {
    try {
      const [r, i] = await Promise.all([
        fetch("/api/parachute/releases", { cache: "no-store" }),
        fetch("/api/parachute/agent/inbox", { cache: "no-store" }).catch(() => null),
      ]);
      if (r.ok) {
        const j = await r.json();
        setReleases(j.releases ?? []);
        setDropped(typeof j.totalDroppedEvents === "number" ? j.totalDroppedEvents : 0);
      } else setReleases((p) => p ?? []);
      if (i && i.ok) {
        const j = await i.json();
        setPendingFlags(new Set((j.proposals ?? []).filter((p: any) => p.status === "pending").map((p: any) => p.flag)));
      }
    } catch {
      setReleases((p) => p ?? []);
    }
  };
  useEffect(() => {
    load();
    const t = setInterval(load, 2500);
    return () => clearInterval(t);
  }, []);
  return { releases, pendingFlags, dropped, reload: load };
}

export function ReleasesList({
  releases,
  pendingFlags,
  reload,
  limit,
}: {
  releases: ReleaseRow[] | null;
  pendingFlags: Set<string>;
  reload: () => void;
  limit?: number;
}) {
  const [seeding, setSeeding] = useState(false);
  if (releases === null) {
    return (
      <div className="space-y-3" aria-busy="true">
        <SkySkeleton className="h-20 w-full" />
        <SkySkeleton className="h-20 w-full" />
      </div>
    );
  }
  if (releases.length === 0) {
    return (
      <SkyCard className="space-y-4 p-6 sm:p-8" data-testid="releases-empty">
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-sky-700 dark:text-sky-300">
          <Sparkles className="h-3.5 w-3.5" /> Ready in 2 minutes
        </div>
        <h2 className="text-xl font-semibold">Wrap your first risky function</h2>
        <p className="max-w-xl text-sm text-[var(--sky-muted)]">
          Keep your old code as <code>current</code> and your change as <code>next</code>. If <code>next</code> fails, times out or breaks your contract, the same request is answered by <code>current</code> and the user never notices.
        </p>
        <SkyCodeBlock label="typescript" code={SNIPPET} />
        <div className="flex flex-wrap gap-2.5">
          <Link
            href="/setup"
            className="inline-flex items-center gap-1.5 rounded-xl bg-sky-700 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 dark:bg-sky-500 dark:text-slate-950"
          >
            <Plug className="h-4 w-4" /> Open connect wizard <ArrowRight className="h-4 w-4" />
          </Link>
          <SkyButton
            disabled={seeding}
            onClick={async () => {
              setSeeding(true);
              try {
                await parachuteFetch("/api/parachute/connect/test-event", {
                  method: "POST",
                  body: JSON.stringify({ flag: "checkout_v2", kind: "regression_recovered" }),
                });
                reload();
              } finally {
                setSeeding(false);
              }
            }}
          >
            <Play className="h-3.5 w-3.5" />
            {seeding ? "Sending…" : "Send a sample rescue"}
          </SkyButton>
        </div>
      </SkyCard>
    );
  }

  const rows = limit ? releases.slice(0, limit) : releases;
  return (
    <ul className="space-y-3" data-testid="parachute-releases-list">
      {rows.map((rel) => {
        const st = statusFromRelease(rel, pendingFlags.has(rel.flag));
        return (
          <li key={rel.flag}>
            <SkyCard className="p-4 transition-colors duration-150 hover:border-sky-500/50 sm:p-5">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <Link
                      href={`/releases/${encodeURIComponent(rel.flag)}`}
                      className="text-base font-semibold hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
                    >
                      {formatFeatureTitle(rel.flag)}
                    </Link>
                    <UnifiedStatusPill presentation={st} />
                    {rel.activeBudget && (
                      <span data-testid={`overview-budget-${rel.flag}`} className="text-xs tabular-nums text-[var(--sky-muted)]">
                        {rel.exposurePct ?? 0}% of {rel.activeBudget.spec.maxExposurePct}% budget
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[var(--sky-muted)]">{rel.healthReason || st.headline}</p>
                  <details className="text-[11px] text-[var(--sky-muted)]">
                    <summary className="cursor-pointer select-none">Details</summary>
                    <span className="font-mono">
                      {rel.flag} · mode: {rel.settings.mode} · mismatch {(rel.metrics.mismatchRate * 100).toFixed(1)}% · {rel.metrics.quarantined} quarantined
                    </span>
                  </details>
                </div>
                <div className="flex shrink-0 items-center gap-5">
                  <div className="text-right">
                    <div className="text-lg font-bold tabular-nums text-emerald-700 dark:text-emerald-400">{rel.metrics.usersSaved}</div>
                    <div className="text-[11px] text-[var(--sky-muted)]">users saved</div>
                  </div>
                  <div className="text-right">
                    <div className={`text-lg font-bold tabular-nums ${rel.metrics.usersHarmed > 0 ? "text-red-700 dark:text-red-400" : ""}`}>{rel.metrics.usersHarmed}</div>
                    <div className="text-[11px] text-[var(--sky-muted)]">harmed</div>
                  </div>
                  <Link
                    href={`/releases/${encodeURIComponent(rel.flag)}`}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--sky-ink)] px-3.5 py-2 text-xs font-semibold text-[var(--sky-bg)] focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
                  >
                    Open <span className="sr-only">{rel.flag}</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </div>
            </SkyCard>
          </li>
        );
      })}
    </ul>
  );
}
