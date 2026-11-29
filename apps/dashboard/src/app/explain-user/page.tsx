"use client";

import React, { useState } from "react";
import Link from "next/link";
import { CheckCircle2, Search, ShieldAlert, UserCheck, Users } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/primitives";

interface ExplainFlagItem {
  flag: string;
  companionFlag: string;
  mode: string;
  healthStatus: "healthy" | "unhealthy";
  variantReceived: "next" | "current" | "shadow_current";
  why: string;
  quarantine: { reason: string; expiresAt: string; source?: string } | null;
  segmentStop: { trait: string; value: string; reason: string } | null;
  budgetBucket: {
    bucketPct: number;
    exposurePct: number;
    activeBudgetMaxPct: number | null;
    budgetExpiresAt: string | null;
    budgetStatus: string | null;
    inBucket: boolean;
  };
  events: Array<{
    id: string;
    timestamp: string;
    kind: string;
    mode: string;
    reason?: string;
    errorMessage?: string;
    latencyMs?: number;
  }>;
}

interface ExplainUserResponse {
  identity: string;
  traits: Record<string, string | number | boolean>;
  generatedAt: string;
  flags: ExplainFlagItem[];
  totalEventsForIdentity: number;
}

export default function ExplainUserPage() {
  const [identity, setIdentity] = useState("member-1");
  const formRef = React.useRef<HTMLFormElement>(null);
  const [traitsInput, setTraitsInput] = useState('{"user_type":"logged_in"}');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<ExplainUserResponse | null>(null);

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    const id = identity.trim();
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ identity: id });
      if (traitsInput.trim()) qs.set("traits", traitsInput.trim());
      const res = await fetch(`/api/parachute/explain-user?${qs.toString()}`, {
        cache: "no-store",
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || "Failed explaining identity");
      } else {
        setReport(json);
      }
    } catch (err: any) {
      setError(err?.message || "Explain user request failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <h1 className="sky-title text-[28px] sm:text-[34px] text-zinc-950">
          Explain user
        </h1>
        <p className="text-sm text-zinc-600">
          Inspect every <code className="font-mono">pc_</code> companion flag, active quarantine, segment rule, budget bucket, and Parachute event for any identity.
        </p>
      </div>

      <Card>
        <CardContent className="p-5">
          <form ref={formRef} onSubmit={handleLookup} className="grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
            <div className="md:col-span-2 space-y-1">
              <label htmlFor="explain-identity" className="block text-xs font-semibold text-zinc-700">
                User identity
              </label>
              <input
                id="explain-identity"
                data-testid="explain-user-identity-input"
                type="text"
                value={identity}
                onChange={(e) => setIdentity(e.target.value)}
                placeholder="e.g. guest-1 or user_42"
                className="w-full px-3 py-2 rounded-xl border border-zinc-300 bg-white font-mono text-xs text-zinc-950"
              />
            </div>
            <div className="md:col-span-2 space-y-1">
              <label htmlFor="explain-traits" className="block text-xs font-semibold text-zinc-700">
                Traits as JSON (optional)
              </label>
              <input
                id="explain-traits"
                type="text"
                value={traitsInput}
                onChange={(e) => setTraitsInput(e.target.value)}
                placeholder='{"user_type":"guest"}'
                className="w-full px-3 py-2 rounded-xl border border-zinc-300 bg-white font-mono text-xs text-zinc-950"
              />
            </div>
            <button
              type="submit"
              data-testid="explain-user-submit-btn"
              disabled={loading || !identity.trim()}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 disabled:bg-slate-200 disabled:text-slate-800 text-white text-xs font-semibold"
            >
              <Search className="h-3.5 w-3.5" />
              {loading ? "Inspecting..." : "Explain this user"}
            </button>
            <div className="md:col-span-5 flex flex-wrap items-center gap-2 text-xs text-zinc-600">
              <span>Try a sample user:</span>
              {[
                ["guest-1", '{"user_type":"guest","coupon":"LOYALTY10"}'],
                ["member-3", '{"user_type":"logged_in","plan":"pro"}'],
                ["ios-user-1", '{"user_type":"logged_in","platform":"ios"}'],
              ].map(([id, traits]) => (
                <button
                  key={id}
                  type="button"
                  data-testid={`explain-sample-${id}`}
                  onClick={() => {
                    setIdentity(id);
                    setTraitsInput(traits);
                    setTimeout(() => formRef.current?.requestSubmit(), 0);
                  }}
                  className="rounded-full border border-zinc-300 bg-white px-2.5 py-1 font-mono hover:border-sky-400 hover:text-sky-700"
                >
                  {id}
                </button>
              ))}
            </div>
          </form>
        </CardContent>
      </Card>

      {error && (
        <div className="rounded-xl border border-red-300 bg-red-50 p-4 text-xs text-red-800">
          {error}
        </div>
      )}

      {report && (
        <div data-testid="explain-user-report" className="space-y-4">
          <div className="text-xs text-zinc-600">
            Identity <span className="font-mono font-bold text-zinc-950">{report.identity}</span> ·{" "}
            {report.flags.length} flag(s) checked · {report.totalEventsForIdentity} Parachute event(s) recorded
          </div>

          {report.flags.length === 0 ? (
            <Card>
              <CardContent className="p-8 text-center text-xs text-zinc-600">
                No releases tracked yet in Core.
              </CardContent>
            </Card>
          ) : (
            report.flags.map((item) => (
              <Card key={item.flag}>
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2 w-full">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <Link
                        href={`/releases/${encodeURIComponent(item.flag)}`}
                        className="font-mono text-sm font-bold text-sky-700 hover:underline"
                      >
                        {item.companionFlag}
                      </Link>
                      <span className="text-xs px-2 py-0.5 rounded-full bg-zinc-100 font-semibold">
                        mode: {item.mode}
                      </span>
                      <span
                        className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full ${
                          item.variantReceived === "next"
                            ? "bg-emerald-100 text-emerald-800 "
                            : "bg-amber-100 text-amber-800 "
                        }`}
                      >
                        {item.variantReceived === "next" ? "Receives Next" : "Receives Current"}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] text-zinc-600">
                      bucket={item.budgetBucket.bucketPct}% · exposure={item.budgetBucket.exposurePct}%
                      {item.budgetBucket.activeBudgetMaxPct !== null
                        ? ` (budget cap ${item.budgetBucket.activeBudgetMaxPct}%)`
                        : ""}
                    </span>
                  </div>
                </CardHeader>
                <CardContent className="p-5 space-y-3 text-xs">
                  <div className="flex items-start gap-2 text-zinc-800">
                    {item.quarantine || item.segmentStop ? (
                      <ShieldAlert className="h-4 w-4 text-red-500 shrink-0 mt-0.5" />
                    ) : (
                      <UserCheck className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
                    )}
                    <div>
                      <span className="font-semibold">Why: </span>
                      {item.why}
                    </div>
                  </div>

                  {item.quarantine && (
                    <div className="rounded-lg border border-red-200 bg-red-50/70 p-2.5 font-mono text-[11px]">
                      Quarantined ({item.quarantine.source || "server"}): {item.quarantine.reason} · expires{" "}
                      {new Date(item.quarantine.expiresAt).toLocaleString()}
                    </div>
                  )}

                  {item.events.length > 0 && (
                    <div className="space-y-1">
                      <div className="font-semibold text-zinc-600">
                        Parachute Events ({item.events.length})
                      </div>
                      <div className="space-y-1 max-h-40 overflow-y-auto">
                        {item.events.map((ev) => (
                          <div
                            key={ev.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-zinc-50 px-2.5 py-1.5 font-mono text-[11px]"
                          >
                            <span>
                              <CheckCircle2 className="inline h-3 w-3 mr-1 text-sky-500" />
                              {ev.kind} (mode={ev.mode}){ev.errorMessage ? ` — ${ev.errorMessage}` : ""}
                            </span>
                            <span className="text-zinc-600">{new Date(ev.timestamp).toLocaleTimeString()}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            ))
          )}
        </div>
      )}
    </div>
  );
}
