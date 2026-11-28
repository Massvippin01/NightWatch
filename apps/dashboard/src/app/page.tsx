"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, ExternalLink, ShieldCheck } from "lucide-react";
import { Card, CardContent, StatusPill } from "@/components/ui/primitives";
import { ParachuteApprovePanel } from "@/components/ParachuteApprovePanel";
import { AgentInboxPanel } from "@/components/AgentInboxPanel";
import {
  buildStatusSentence,
  deriveStatusDisplay,
  formatFeatureTitle,
  needsHumanApproval,
  PlainRolloutSummary,
} from "@/lib/plain";

export default function ReleasesPage() {
  const router = useRouter();
  const [rollouts, setRollouts] = useState<PlainRolloutSummary[]>([]);
  const [totalDroppedEvents, setTotalDroppedEvents] = useState(0);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    let active = true;
    fetch("/api/setup/status", { cache: "no-store" })
      .then((r) => r.json())
      .then((s) => {
        if (active && s && s.configured === false) {
          router.replace("/setup");
        }
      })
      .catch(() => { });

    const load = async () => {
      try {
        const res = await fetch("/api/rollouts", { cache: "no-store" });
        const data = await res.json();
        if (!active) return;
        setRollouts(Array.isArray(data.rollouts) ? data.rollouts : []);
        setTotalDroppedEvents(typeof data.totalDroppedEvents === "number" ? data.totalDroppedEvents : 0);
        setOffline(Boolean(data.offline));
      } catch {
        if (active) setOffline(true);
      }
    };
    load();
    const timer = setInterval(load, 2000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [router]);

  const waitingRelease = rollouts.find((r) => needsHumanApproval(r));

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-zinc-950 dark:text-white">
            Releases
          </h1>
          <p className="text-base text-zinc-600 dark:text-slate-400">
            Gradual feature rollouts that stop automatically if users hit errors.
          </p>
        </div>

        {offline && (
          <span className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium bg-amber-50 text-amber-800 border border-amber-200 dark:bg-amber-500/10 dark:text-amber-300 dark:border-amber-500/30">
            Waiting for Parachute service...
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

      {waitingRelease && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50/90 dark:border-amber-500/40 dark:bg-amber-500/10 px-6 py-4 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-0.5">
            <div className="text-sm font-semibold text-amber-950 dark:text-amber-200">
              {formatFeatureTitle(waitingRelease.featureName)} needs your decision
            </div>
            <p className="text-sm text-amber-800 dark:text-amber-300/90">
              {buildStatusSentence(waitingRelease)}
            </p>
          </div>
          <a
            href={waitingRelease.decisionCommentUrl || waitingRelease.issueUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 text-sm font-semibold transition-colors shadow-sm"
          >
            Waiting for your approval → Approve in GitHub
            <ExternalLink className="h-4 w-4" />
          </a>
        </div>
      )}

      <AgentInboxPanel />

      <ParachuteApprovePanel />

      {rollouts.length === 0 ? (
        <Card>
          <CardContent className="py-16 px-6 text-center space-y-5">
            <div className="h-12 w-12 rounded-2xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 flex items-center justify-center mx-auto">
              <ShieldCheck className="h-6 w-6 text-emerald-600 dark:text-emerald-400" />
            </div>
            <div className="space-y-2 max-w-md mx-auto">
              <h2 className="text-xl font-semibold text-zinc-950 dark:text-white">
                No guarded releases yet
              </h2>
              <p className="text-sm sm:text-base text-zinc-600 dark:text-slate-400">
                Start your first guarded release so Parachute can roll changes out safely and stop bugs before users feel them.
              </p>
            </div>
            <div>
              <Link
                href="/setup"
                className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm sm:text-base font-semibold transition-colors shadow-sm"
              >
                Start your first guarded release
                <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {rollouts.map((r) => {
            const badge = deriveStatusDisplay(r);
            const sentence = buildStatusSentence(r);
            const waitingHere = needsHumanApproval(r);
            const isStopped = r.status === "killed" || r.health === "killed";
            const keyNumber = r.usersProtected ?? 0;
            const keyLabel = isStopped ? "users protected" : "users reached";

            return (
              <Card
                key={r.id}
                className="hover:border-zinc-300 dark:hover:border-slate-700 transition-colors"
              >
                <CardContent className="p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-6">
                  <Link
                    href={`/releases/${encodeURIComponent(r.id)}`}
                    className="flex-1 min-w-0 space-y-2 group"
                  >
                    <div className="flex flex-wrap items-center gap-3">
                      <h2 className="text-xl font-semibold text-zinc-950 dark:text-white group-hover:text-emerald-700 dark:group-hover:text-emerald-300 transition-colors">
                        {formatFeatureTitle(r.featureName)}
                      </h2>
                      <StatusPill label={badge.label} tone={badge.tone} />
                    </div>
                    <p className="text-sm sm:text-base text-zinc-600 dark:text-slate-300">
                      {sentence}
                    </p>
                  </Link>

                  <div className="flex items-center justify-between sm:justify-end gap-6 shrink-0">
                    <div className="text-left sm:text-right">
                      <div
                        className={`text-2xl sm:text-3xl font-bold tabular-nums ${
                          (r.usersHarmed ?? 0) > 0
                            ? "text-red-700 dark:text-red-400"
                            : "text-zinc-950 dark:text-white"
                        }`}
                      >
                        {(r.usersHarmed ?? 0).toLocaleString("en-US")}
                      </div>
                      <div className="text-xs sm:text-sm text-zinc-500 dark:text-slate-400">
                        users harmed
                      </div>
                    </div>

                    <div className="text-left sm:text-right">
                      <div className="text-2xl sm:text-3xl font-bold text-zinc-950 dark:text-white tabular-nums">
                        {keyNumber.toLocaleString("en-US")}
                      </div>
                      <div className="text-xs sm:text-sm text-zinc-500 dark:text-slate-400">
                        {keyLabel}
                      </div>
                    </div>

                    {waitingHere ? (
                      <a
                        href={r.decisionCommentUrl || r.issueUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 text-sm font-semibold transition-colors whitespace-nowrap"
                      >
                        Approve in GitHub
                        <ExternalLink className="h-4 w-4" />
                      </a>
                    ) : (
                      <Link
                        href={`/releases/${encodeURIComponent(r.id)}`}
                        aria-label={`Inspect ${formatFeatureTitle(r.featureName)}`}
                        className="inline-flex items-center justify-center h-10 w-10 rounded-xl border border-zinc-200 dark:border-slate-700 text-zinc-600 dark:text-slate-300 hover:bg-zinc-100 dark:hover:bg-slate-800 transition-colors"
                      >
                        <ArrowRight className="h-4 w-4" />
                      </Link>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
