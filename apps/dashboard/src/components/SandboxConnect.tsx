"use client";

import React, { useState } from "react";
import Link from "next/link";
import { ArrowRight, CheckCircle2, Plug, XCircle } from "lucide-react";
import { Card, CardContent } from "@/components/ui/primitives";
import { parachuteFetch } from "@/lib/parachuteAuth";
import { SandboxTraffic } from "@/components/SandboxTraffic";

interface ConnectResult {
  flag: string;
  companionFlag: string;
  created: boolean;
  mode: string;
  flagsmith: { ok: boolean; featureId?: number; error?: string };
}

const snippet = (flag: string) => `import { ParachuteClient } from "@parachute-dev/sdk";

const parachute = new ParachuteClient({
  ingestUrl: process.env.PARACHUTE_INGEST_URL,
  apiKey: process.env.PARACHUTE_INGEST_KEY,
  flagsmith, // @flagsmith/nodejs with local evaluation (reads pc_${flag})
});

export async function priceCart(user, cart) {
  return parachute.release("${flag}", {
    sideEffects: "none",
    current: () => legacyPrice(cart), // what users get today
    next: () => newPrice(cart),       // the risky change
  }, { identity: user.id, traits: { user_type: user.plan } });
}`;

const PHASES = [
  "Creating the companion flag in Flagsmith...",
  "Adding the parachute and mismatch metrics...",
  "Linking a Flagsmith experiment...",
  "Almost there: checking the flag is live...",
];

/** Hosted Connect: create a sandbox flag in the real Flagsmith project, get the code, then simulate the app. */
export function SandboxConnect() {
  const [name, setName] = useState("new_checkout");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ConnectResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState(0);
  React.useEffect(() => {
    if (!busy) return;
    setPhase(0);
    const t = setInterval(() => setPhase((p) => Math.min(p + 1, PHASES.length - 1)), 2200);
    return () => clearInterval(t);
  }, [busy]);

  const connect = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await parachuteFetch("/api/parachute/judge/connect", { method: "POST", body: JSON.stringify({ name }) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
      setResult(json as ConnectResult);
    } catch (err: any) {
      setError(err?.message || "Could not connect the flag.");
    } finally {
      setBusy(false);
    }
  };

  const step = (n: number, title: string, done: boolean, children: React.ReactNode) => (
    <Card>
      <CardContent className="space-y-3 p-5">
        <div className="flex items-center gap-2.5">
          <span className={`grid h-7 w-7 place-items-center rounded-full text-xs font-bold ${done ? "bg-emerald-600 text-white" : "bg-sky-100 text-sky-700"}`}>
            {done ? "✓" : n}
          </span>
          <h2 className="text-base font-semibold text-zinc-950">{title}</h2>
        </div>
        {children}
      </CardContent>
    </Card>
  );

  return (
    <div className="mx-auto max-w-3xl space-y-5 py-2" data-testid="sandbox-connect">
      <header className="space-y-1">
        <div className="inline-flex items-center gap-2 text-xs font-medium text-sky-700">
          <Plug className="h-3.5 w-3.5" aria-hidden="true" /> Connect, on the live sandbox
        </div>
        <h1 className="sky-title text-[28px] text-zinc-950 sm:text-[34px]">Connect a flag in 3 steps</h1>
        <p className="text-sm text-zinc-600">
          This creates a real flag in this deployment&apos;s Flagsmith project, gives you the code to wrap, and lets you simulate your app&apos;s
          traffic through the real Parachute engine. Sandbox flags reset every hour.
        </p>
      </header>

      {step(1, "Name the flag", Boolean(result), (
        <form onSubmit={connect} className="flex flex-wrap items-end gap-2">
          <label className="min-w-[14rem] flex-1 space-y-1">
            <span className="block text-xs font-semibold text-zinc-700">Feature flag name</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              data-testid="sandbox-flag-name"
              className="w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 font-mono text-sm"
              maxLength={30}
            />
          </label>
          <button
            type="submit"
            disabled={busy || !name.trim()}
            data-testid="sandbox-connect-btn"
            className="sky-press rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-60"
          >
            {busy ? "Creating in Flagsmith..." : "Create it in Flagsmith"}
          </button>
          {busy ? (
            <p className="flex w-full items-center gap-2 text-sm text-sky-800" role="status" data-testid="sandbox-connect-progress">
              <span className="h-3 w-3 animate-spin rounded-full border-2 border-sky-600 border-t-transparent" aria-hidden="true" />
              {PHASES[phase]} <span className="text-xs text-zinc-500">(real Flagsmith API calls, about 8 seconds)</span>
            </p>
          ) : null}
          {error ? <p role="alert" className="w-full text-sm text-red-700">{error}</p> : null}
          {result ? (
            <p className="flex w-full items-center gap-2 text-sm" data-testid="sandbox-connect-result">
              {result.flagsmith.ok ? (
                <>
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />
                  <span>
                    <code className="font-mono">{result.companionFlag}</code> is ready in Flagsmith
                    {result.flagsmith.featureId ? ` (feature #${result.flagsmith.featureId})` : ""}, in <b>{result.mode}</b> mode.
                  </span>
                </>
              ) : (
                <>
                  <XCircle className="h-4 w-4 text-red-600" aria-hidden="true" />
                  <span>The release exists, but Flagsmith refused: {result.flagsmith.error}</span>
                </>
              )}
            </p>
          ) : null}
        </form>
      ))}

      {result
        ? step(2, "Wrap the risky function", true, (
            <pre className="overflow-x-auto rounded-xl bg-[#0B1533] p-4 text-xs leading-relaxed text-sky-50">
              <code>{snippet(result.flag)}</code>
            </pre>
          ))
        : null}

      {result
        ? step(3, "Simulate your app and watch Parachute react", false, (
            <>
              <p className="text-sm text-zinc-600">
                Each button sends simulated requests through the same engine your app would use. Start with healthy traffic, then break it.
              </p>
              <SandboxTraffic flag={result.flag} />
              <div className="flex flex-wrap gap-2 pt-1">
                <Link
                  href={`/releases/${result.flag}`}
                  data-testid="sandbox-open-release"
                  className="sky-press inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700"
                >
                  Open its release room <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
                <Link href="/demo" className="rounded-xl border border-zinc-300 px-4 py-2 text-sm font-semibold text-zinc-800 hover:bg-zinc-50">
                  See the full story (passkey budget, rescue)
                </Link>
              </div>
              <p className="text-xs text-zinc-500">
                Going live needs a human: open the release room, sign a budget with a passkey (a one-click demo account works), and only then can
                exposure rise. That is the rule Jumpmaster can never break.
              </p>
            </>
          ))
        : null}
    </div>
  );
}
