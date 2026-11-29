"use client";

import React, { useState } from "react";
import { Bug, CircleDollarSign, Users } from "lucide-react";
import { parachuteFetch } from "@/lib/parachuteAuth";

type Scenario = "healthy" | "wrong_price" | "crash_for_guests";

interface TrafficResult {
  scenario: Scenario;
  mode: string;
  sent: number;
  metrics: { usersSaved: number; usersHarmed: number; shadowMatches: number; shadowMismatches: number; shadowErrors: number; totalExecutions: number };
  quarantines: number;
  segmentStops: number;
}

const SCENARIOS: Array<{ id: Scenario; label: string; hint: string; icon: typeof Users; tone: string }> = [
  { id: "healthy", label: "Send healthy traffic", hint: "40 users, new code behaves", icon: Users, tone: "border-emerald-200 bg-emerald-50 text-emerald-900 hover:bg-emerald-100" },
  { id: "wrong_price", label: "Ship a wrong price", hint: "Guests with a coupon get a different total", icon: CircleDollarSign, tone: "border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100" },
  { id: "crash_for_guests", label: "Crash it for guests", hint: "The new code throws for 4 guest users", icon: Bug, tone: "border-orange-200 bg-orange-50 text-orange-900 hover:bg-orange-100" },
];

/** Buttons that push simulated requests for a sandbox release through the real Parachute brain. */
export function SandboxTraffic({ flag, onDone }: { flag: string; onDone?: () => void }) {
  const [busy, setBusy] = useState<Scenario | null>(null);
  const [last, setLast] = useState<TrafficResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const send = async (scenario: Scenario) => {
    setBusy(scenario);
    setError(null);
    try {
      const res = await parachuteFetch("/api/parachute/judge/traffic", { method: "POST", body: JSON.stringify({ flag, scenario }) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
      setLast(json as TrafficResult);
      onDone?.();
    } catch (e: any) {
      setError(e?.message || "Could not send traffic.");
    } finally {
      setBusy(null);
    }
  };

  const m = last?.metrics;
  return (
    <div className="space-y-3" data-testid="sandbox-traffic">
      <div className="grid gap-2 sm:grid-cols-3">
        {SCENARIOS.map(({ id, label, hint, icon: Icon, tone }) => (
          <button
            key={id}
            type="button"
            onClick={() => void send(id)}
            disabled={busy !== null}
            data-testid={`traffic-${id}`}
            className={`sky-press flex items-start gap-2.5 rounded-xl border p-3 text-left transition-colors disabled:opacity-60 ${tone}`}
          >
            <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              <span className="block text-sm font-semibold">{busy === id ? "Sending..." : label}</span>
              <span className="block text-xs opacity-80">{hint}</span>
            </span>
          </button>
        ))}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-red-700">{error}</p>
      ) : null}
      {last && m ? (
        <div className="rounded-xl border border-[var(--sky-border)] bg-[var(--sky-surface)] p-3 text-sm" role="status" data-testid="traffic-result">
          <p className="font-medium">
            Sent {last.sent} requests in <b>{last.mode}</b> mode.{" "}
            {last.mode === "shadow"
              ? "Users only got the old code; the new code ran silently next to it."
              : "Live users who hit the bug were answered by the old code in the same request."}
          </p>
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-[var(--sky-muted)]">
            <span>Matching answers <b className="text-[var(--sky-ink)]">{m.shadowMatches}</b></span>
            <span>Different answers <b className="text-amber-700">{m.shadowMismatches}</b></span>
            <span>New-code errors caught <b className="text-orange-700">{m.shadowErrors}</b></span>
            <span>Users saved <b className="text-emerald-700">{m.usersSaved}</b></span>
            <span>Users harmed <b className="text-[var(--sky-ink)]">{m.usersHarmed}</b></span>
            <span>Quarantined <b className="text-[var(--sky-ink)]">{last.quarantines}</b></span>
            <span>Segments stopped <b className="text-[var(--sky-ink)]">{last.segmentStops}</b></span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
