"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ShieldCheck, ArrowUpRight, AlertTriangle } from "lucide-react";
import { Card, CardContent } from "@/components/ui/primitives";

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

interface PendingConfirmPreview {
  flag: string;
  targetMode: "shadow" | "live" | "released";
  approver: string;
  confirmationToken: string;
  summary: string;
  audienceImpact: string;
}

export function ParachuteApprovePanel() {
  const [releases, setReleases] = useState<ParachuteReleaseView[]>([]);
  const [approver, setApprover] = useState("");
  const [preview, setPreview] = useState<PendingConfirmPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadReleases = async () => {
    try {
      const res = await fetch("/api/parachute/releases", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      setReleases(Array.isArray(data.releases) ? data.releases : []);
    } catch {
      // ignore offline
    }
  };

  useEffect(() => {
    loadReleases();
    const t = setInterval(loadReleases, 3000);
    return () => clearInterval(t);
  }, []);

  const beginApprove = async (flag: string, targetMode: "shadow" | "live" | "released") => {
    setError(null);
    const name = approver.trim();
    if (!name) {
      setError("Enter your approver name before preparing a risk-raising promotion.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/parachute/releases/${encodeURIComponent(flag)}/confirmations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approver: name, action: "promote", targetMode }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Could not prepare approval preview.");
      } else {
        setPreview({
          flag,
          targetMode,
          approver: name,
          confirmationToken: data.confirmationToken,
          summary: data.summary,
          audienceImpact: data.audienceImpact,
        });
      }
    } catch (e: any) {
      setError(e?.message || "Failed contacting Parachute Core");
    } finally {
      setBusy(false);
    }
  };

  const confirmApprove = async () => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/parachute/releases/${encodeURIComponent(preview.flag)}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "promote",
          targetMode: preview.targetMode,
          approver: preview.approver,
          confirmationToken: preview.confirmationToken,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Failed confirming promotion.");
      } else {
        setPreview(null);
        await loadReleases();
      }
    } catch (e: any) {
      setError(e?.message || "Failed confirming promotion");
    } finally {
      setBusy(false);
    }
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
                Parachute Release Protection & Human Approve Flow
              </h2>
              <p className="text-xs text-zinc-600 dark:text-slate-400">
                Raising risk always requires your name, impact review, and a one-time confirmation token.
              </p>
            </div>
          </div>

          <input
            type="text"
            aria-label="Approver name"
            placeholder="Your approver name (e.g. Alice)"
            value={approver}
            onChange={(e) => setApprover(e.target.value)}
            className="px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-zinc-900 dark:text-white"
          />
        </div>

        {error && (
          <div className="rounded-lg border border-red-300 bg-red-50 dark:border-red-500/40 dark:bg-red-500/10 px-4 py-2.5 text-sm text-red-800 dark:text-red-300 flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {error}
          </div>
        )}

        {preview && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 dark:border-amber-500/40 dark:bg-amber-500/10 p-4 space-y-3">
            <div className="text-sm font-semibold text-amber-950 dark:text-amber-200">
              Confirm Promotion (What changes, for whom)
            </div>
            <p className="text-sm text-amber-900 dark:text-amber-300">{preview.summary}</p>
            <div className="flex items-center gap-3">
              <button
                type="button"
                disabled={busy}
                onClick={confirmApprove}
                className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold transition-colors"
              >
                {busy ? "Applying..." : `Confirm & Apply as ${preview.approver}`}
              </button>
              <button
                type="button"
                onClick={() => setPreview(null)}
                className="px-3 py-2 rounded-lg border border-zinc-300 dark:border-slate-700 text-sm text-zinc-700 dark:text-slate-300"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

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
                    disabled={busy}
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
