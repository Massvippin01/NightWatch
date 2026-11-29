"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import { ArrowRight, Plug, Play, Sparkles } from "lucide-react";
import { AnimatedNumber } from "@/components/AnimatedNumber";
import { SKY_EASE, SkyButton, SkyCard, SkyCodeBlock, SkySkeleton, UnifiedStatusPill } from "@/components/ui/sky";
import type { UnifiedTone } from "@/lib/statusModel";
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

const EXPOSURE_FILL: Record<UnifiedTone, string> = {
  green: "bg-emerald-500",
  sky: "bg-sky-500",
  amber: "bg-amber-400",
  orange: "bg-orange-500",
  red: "bg-red-500",
  neutral: "bg-slate-400",
};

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
      <div className="space-y-2.5" aria-busy="true" aria-label="Loading releases">
        {[0, 1, 2].map((i) => (
          <div key={i} className="sky-surface flex items-center gap-6 rounded-xl px-5 py-5">
            <div className="flex-1 space-y-2">
              <SkySkeleton className="h-4 w-48" />
              <SkySkeleton className="h-3 w-72 max-w-full" />
            </div>
            <SkySkeleton className="hidden h-2 w-40 md:block" />
            <SkySkeleton className="h-8 w-20 rounded-lg" />
          </div>
        ))}
      </div>
    );
  }
  if (releases.length === 0) {
    return (
      <SkyCard className="space-y-4 p-6 sm:p-8" data-testid="releases-empty">
        <div className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/25 bg-sky-500/10 px-2.5 py-0.5 text-xs font-medium text-sky-800">
          <Sparkles className="h-3.5 w-3.5" /> Ready in 2 minutes
        </div>
        <h2 className="sky-title text-2xl">Wrap your first risky function</h2>
        <p className="max-w-xl text-sm text-[var(--sky-muted)]">
          Keep your old code as <code>current</code> and your change as <code>next</code>. If <code>next</code> fails, times out or breaks your contract, the same request is answered by <code>current</code> and the user never notices.
        </p>
        <SkyCodeBlock label="typescript" code={SNIPPET} />
        <div className="flex flex-wrap gap-2.5">
          <Link
            href="/setup"
            className="sky-press inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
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
    <motion.ul
      className="space-y-2.5"
      data-testid="parachute-releases-list"
      initial="hidden"
      animate="show"
      variants={{ show: { transition: { staggerChildren: 0.035 } } }}
    >
      {rows.map((rel) => {
        const st = statusFromRelease(rel, pendingFlags.has(rel.flag));
        const exposure = Math.max(0, Math.min(100, rel.exposurePct ?? 0));
        const cap = rel.activeBudget?.spec.maxExposurePct;
        const needsYou = st.status === "Needs you";
        const href = `/releases/${encodeURIComponent(rel.flag)}`;
        return (
          <motion.li
            key={rel.flag}
            variants={{
              hidden: { opacity: 0, y: 6 },
              show: { opacity: 1, y: 0, transition: { duration: 0.24, ease: SKY_EASE } },
            }}
          >
            <div className="sky-surface sky-hover-lift group rounded-xl px-4 py-4 sm:px-5">
              <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_170px_auto_auto] md:items-center md:gap-6">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <Link
                      href={href}
                      className="rounded text-[15px] font-semibold tracking-tight text-[var(--sky-ink)] focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 group-hover:underline group-hover:decoration-[var(--sky-border-strong)] group-hover:underline-offset-4"
                    >
                      {formatFeatureTitle(rel.flag)}
                    </Link>
                    <UnifiedStatusPill presentation={st} />
                  </div>
                  <p className="text-[13px] leading-relaxed text-[var(--sky-muted)]">{rel.healthReason || st.headline}</p>
                  <details className="text-[11px] text-[var(--sky-muted)]">
                    <summary className="w-fit cursor-pointer select-none rounded hover:text-[var(--sky-ink)] focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500">Details</summary>
                    <span className="font-mono">
                      {rel.flag} · mode: {rel.settings.mode} · mismatch {(rel.metrics.mismatchRate * 100).toFixed(1)}% · {rel.metrics.quarantined} quarantined
                    </span>
                  </details>
                </div>

                {/* Exposure: current % against the signed budget */}
                <div className="space-y-1.5">
                  <div className="flex items-baseline justify-between gap-2 text-[11px]">
                    <span className="text-[var(--sky-muted)]">Exposure</span>
                    {cap != null ? (
                      <span data-testid={`overview-budget-${rel.flag}`} className="tabular-nums text-[var(--sky-muted)]">
                        <span className="font-semibold text-[var(--sky-ink)]">{rel.exposurePct ?? 0}%</span> of {cap}% budget
                      </span>
                    ) : (
                      <span className="tabular-nums text-[var(--sky-muted)]">
                        <span className="font-semibold text-[var(--sky-ink)]">{exposure}%</span> · no budget
                      </span>
                    )}
                  </div>
                  <div
                    className="relative h-1.5 overflow-hidden rounded-full bg-[var(--sky-surface-muted)]"
                    role="img"
                    aria-label={`Exposure ${exposure}%${cap != null ? ` of a ${cap}% signed budget` : ""}`}
                  >
                    {cap != null && (
                      <div className="absolute inset-y-0 left-0 rounded-full bg-sky-500/20" style={{ width: `${Math.min(100, cap)}%` }} />
                    )}
                    <motion.div
                      className={`absolute inset-y-0 left-0 rounded-full ${EXPOSURE_FILL[st.tone]}`}
                      initial={{ width: 0 }}
                      animate={{ width: `${exposure}%` }}
                      transition={{ duration: 0.5, ease: SKY_EASE }}
                    />
                  </div>
                </div>

                <dl className="flex items-center gap-5">
                  <div className="md:text-right">
                    <dt className="text-[11px] text-[var(--sky-muted)]">Users saved</dt>
                    <dd className={`sky-title text-xl tabular-nums ${rel.metrics.usersSaved > 0 ? "text-emerald-700" : "text-[var(--sky-ink)]"}`}>
                      <AnimatedNumber value={rel.metrics.usersSaved} />
                    </dd>
                  </div>
                  <div className="md:text-right">
                    <dt className="text-[11px] text-[var(--sky-muted)]">Harmed</dt>
                    <dd className={`sky-title text-xl tabular-nums ${rel.metrics.usersHarmed > 0 ? "text-red-700" : "text-[var(--sky-ink)]"}`}>
                      <AnimatedNumber value={rel.metrics.usersHarmed} />
                    </dd>
                  </div>
                </dl>

                <Link
                  href={href}
                  className={`sky-press inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                    needsYou
                      ? "bg-amber-400 text-amber-950 hover:bg-amber-300"
                      : "border border-[var(--sky-border)] bg-[var(--sky-surface)] text-[var(--sky-ink)] shadow-[0_1px_2px_rgba(16,24,64,0.05)] hover:border-[var(--sky-border-strong)] hover:bg-[var(--sky-surface-muted)]"
                  }`}
                >
                  {needsYou ? "Review" : "Open"} <span className="sr-only">{rel.flag}</span>
                  <ArrowRight className="h-3.5 w-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
                </Link>
              </div>
            </div>
          </motion.li>
        );
      })}
    </motion.ul>
  );
}
