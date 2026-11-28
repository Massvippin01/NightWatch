"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ShieldCheck, ArrowUpRight, AlertTriangle } from "lucide-react";
import { Card, CardContent } from "@/components/ui/primitives";
import { PasskeyStepUpModal, type StepUpRequest } from "@/components/PasskeyStepUpModal";
import { fetchParachuteSession, parachuteFetch, type ParachuteSessionUser } from "@/lib/parachuteAuth";

interface ParachuteReleaseView {
  flag: string;
  healthStatus: "healthy" | "unhealthy";
  healthReason?: string;
  settings: { mode: "off" | "shadow" | "live" | "released"; version: number };
  metrics: {
    usersSaved: number;
    usersHarmed: number;
    quarantined: number;
    mismatchRate: number;
    droppedEvents: number;
  };
}

export function ParachuteApprovePanel() {
  const [releases, setReleases] = useState<ParachuteReleaseView[]>([]);
  const [sessionUser, setSessionUser] = useState<ParachuteSessionUser | null>(null);
  const [stepUpRequest, setStepUpRequest] = useState<StepUpRequest | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadReleases = async () => {
    try {
      const [relRes, sess] = await Promise.all([
        fetch("/api/parachute/releases", { cache: "no-store" }),
        fetchParachuteSession(),
      ]);
      setSessionUser(sess.user);
      if (!relRes.ok) return;
      const data = await relRes.json();
      setReleases(Array.isArray(data.releases) ? data.releases : []);
    } catch {
      // ignore offline
    }
  };

  useEffect(() => {
    loadReleases();
    const handler = () => loadReleases();
    window.addEventListener("parachute-session-changed", handler);
    const t = setInterval(loadReleases, 3000);
    return () => {
      window.removeEventListener("parachute-session-changed", handler);
      clearInterval(t);
    };
  }, []);

  const beginApprove = (flag: string, targetMode: "shadow" | "live" | "released") => {
    setError(null);
    setStepUpRequest({
      flag,
      action: "promote",
      targetMode,
      title: `Confirm Promotion to ${targetMode.toUpperCase()}`,
      previewSummary: `Promote '${flag}' to ${targetMode.toUpperCase()} mode`,
    });
  };

  if (releases.length === 0) return null;

  return (
    <Card>
      <CardContent className="p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
            <div>
              <h2 className="text-base font-semibold text-zinc-950 dark:text-white">
                Parachute Release Protection &amp; Passkey Approve Flow
              </h2>
              <p className="text-xs text-zinc-600 dark:text-slate-400">
                Raising risk requires a signed-in owner/approver session, impact review, and a WebAuthn passkey step-up assertion.
              </p>
            </div>
          </div>

          <span className="text-xs font-mono px-2.5 py-1 rounded-lg bg-zinc-100 dark:bg-slate-800 text-zinc-700 dark:text-slate-300">
            {sessionUser ? `@${sessionUser.username} (${sessionUser.role})` : "Not signed in"}
          </span>
        </div>

        {error && (
          <div className="rounded-lg border border-red-300 bg-red-50 dark:border-red-500/40 dark:bg-red-500/10 px-4 py-2.5 text-sm text-red-800 dark:text-red-300 flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {error}
          </div>
        )}

        <PasskeyStepUpModal
          request={stepUpRequest}
          user={sessionUser}
          onClose={() => setStepUpRequest(null)}
          onVerified={async ({ challengeId, response, overrideReason }) => {
            if (!stepUpRequest) return;
            const res = await parachuteFetch(
              `/api/parachute/releases/${encodeURIComponent(stepUpRequest.flag)}/actions`,
              {
                method: "POST",
                body: JSON.stringify({
                  action: "promote",
                  targetMode: stepUpRequest.targetMode,
                  passkeyAssertion: { challengeId, response },
                  ...(overrideReason ? { overrideReason } : {}),
                }),
              }
            );
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || "Failed confirming promotion.");
            await loadReleases();
          }}
        />

        <div className="divide-y divide-zinc-200 dark:divide-slate-800">
          {releases.map((rel) => {
            const nextTarget: "shadow" | "live" | "released" | null =
              rel.settings.mode === "off"
                ? "shadow"
                : rel.settings.mode === "shadow"
                  ? "live"
                  : rel.settings.mode === "live"
                    ? "released"
                    : null;
            return (
              <div key={rel.flag} className="py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <Link
                      href={`/releases/${encodeURIComponent(rel.flag)}`}
                      className="font-mono text-sm font-semibold text-zinc-900 dark:text-white hover:text-indigo-600 dark:hover:text-indigo-400 hover:underline"
                    >
                      {rel.flag}
                    </Link>
                    <span className="text-xs px-2 py-0.5 rounded-full bg-zinc-100 dark:bg-slate-800 text-zinc-700 dark:text-slate-300 font-medium">
                      mode: {rel.settings.mode} (v{rel.settings.version})
                    </span>
                  </div>
                  <div className="text-xs text-zinc-600 dark:text-slate-400">
                    Saved: {rel.metrics.usersSaved} · Harmed: {rel.metrics.usersHarmed} · Quarantined:{" "}
                    {rel.metrics.quarantined} · Health: {rel.healthStatus}
                  </div>
                </div>

                {nextTarget && (
                  <button
                    type="button"
                    onClick={() => beginApprove(rel.flag, nextTarget)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-200 text-white dark:text-zinc-900 text-xs font-semibold transition-colors"
                  >
                    Approve → {nextTarget}
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
