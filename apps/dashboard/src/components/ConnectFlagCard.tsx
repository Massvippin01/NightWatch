"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, Copy, Loader2, Play, Radio, ShieldCheck } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/primitives";
import { parachuteFetch } from "@/lib/parachuteAuth";

export function ConnectFlagCard() {
  const [flag, setFlag] = useState("checkout_v2");
  const [lang, setLang] = useState<"ts" | "react" | "python">("ts");
  const [copied, setCopied] = useState(false);
  const [firstEventSeen, setFirstEventSeen] = useState<{ count: number; mode: string; time?: string } | null>(null);
  const [probing, setProbing] = useState(false);
  const [step, setStep] = useState<1 | 2 | 3>(1);

  useEffect(() => {
    let active = true;
    const check = async () => {
      const f = flag.trim();
      if (!f) return;
      try {
        const res = await fetch("/api/parachute/releases", { cache: "no-store" });
        if (!res.ok) {
          if (active) setFirstEventSeen(null);
          return;
        }
        const json = await res.json();
        const rel = (json.releases ?? []).find((r: { flag: string }) => r.flag === f);
        if (active && rel) {
          const total =
            (rel.metrics?.usersSaved || 0) +
            (rel.metrics?.nextExecutions || 0) +
            (rel.shadowAnalytics?.totalShadowSamples || 0) +
            (rel.recentStreamEvents?.length || 0);
          if (total > 0 || rel.flagsmithSyncStatus?.sdkPickedUpAt) {
            setFirstEventSeen({
              count: Math.max(1, total),
              mode: rel.settings?.mode || "off",
              time: rel.flagsmithSyncStatus?.sdkPickedUpAt || rel.updatedAt,
            });
          } else {
            setFirstEventSeen(null);
          }
        }
      } catch {
        // ignore offline
      }
    };
    check();
    const timer = setInterval(check, 2000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [flag]);

  const cleanFlag = flag.trim() || "checkout_v2";
  const snippets: Record<"ts" | "react" | "python", string> = {
    ts: `import { ParachuteClient } from "@parachute-dev/sdk";

export const parachute = new ParachuteClient({
  ingestUrl: process.env.PARACHUTE_INGEST_URL!,
  apiKey: process.env.PARACHUTE_INGEST_KEY!,
  flagsmith, // Flagsmith Node SDK with localEvaluation: true
});

export async function runFeature(user: { id: string; plan: string }, input: unknown) {
  return parachute.release("${cleanFlag}", {
    sideEffects: "none",
    current: () => legacyImpl(input),
    next: () => newImpl(input),
  }, { identity: user.id, traits: { user_type: user.plan } });
}`,
    react: `import { Release } from "@parachute-dev/sdk/react";

export function FeatureSlot({ user }: { user: { id: string; plan: string } }) {
  return (
    <Release
      flag="${cleanFlag}"
      identity={user.id}
      traits={{ user_type: user.plan }}
      current={<LegacyBanner />}
      next={<NewBanner />}
    />
  );
}`,
    python: `from parachute_sdk import ParachuteClient

parachute = ParachuteClient(ingest_url=os.environ["PARACHUTE_INGEST_URL"], api_key=os.environ["PARACHUTE_INGEST_KEY"])

result = parachute.release(
    "${cleanFlag}",
    current=lambda: legacy_impl(payload),
    next=lambda ctx: new_impl(payload),
    side_effects="none",
    identity=user["id"],
    traits={"user_type": user["plan"]},
)`,
  };

  const copySnippet = async () => {
    try {
      await navigator.clipboard.writeText(snippets[lang]);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch { }
  };

  const sendProbe = async () => {
    setProbing(true);
    try {
      await parachuteFetch("/api/parachute/connect/test-event", {
        method: "POST",
        body: JSON.stringify({
          flag: cleanFlag,
          kind: "regression_recovered",
          identity: `connect-user-${Math.floor(Math.random() * 900 + 100)}`,
        }),
      });
    } finally {
      setProbing(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3 w-full">
          <div>
            <CardTitle>2-Minute Flag Connect &amp; Snippet Generator</CardTitle>
            <p className="text-xs text-zinc-600 dark:text-slate-400 mt-0.5">
              Three steps: name the flag, wrap your code, and watch the first live event arrive.
            </p>
          </div>
          {firstEventSeen ? (
            <span
              data-testid="connect-first-event-ok"
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/35"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              First event received ✓ ({firstEventSeen.count} event{firstEventSeen.count === 1 ? "" : "s"})
            </span>
          ) : (
            <span
              data-testid="connect-listening"
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium bg-zinc-100 text-zinc-700 dark:bg-slate-800 dark:text-slate-300"
            >
              <Radio className="h-3.5 w-3.5 animate-pulse text-amber-500" />
              Listening for first event on {cleanFlag}...
            </span>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        <ol className="flex items-center gap-2 text-xs font-semibold" aria-label="Connect steps" data-testid="connect-steps">
          {["Name the flag", "Wrap your code", "See the first event"].map((label, i) => (
            <li
              key={label}
              aria-current={step === i + 1 ? "step" : undefined}
              className={`flex flex-1 items-center gap-2 rounded-lg border px-2.5 py-1.5 ${
                step === i + 1
                  ? "border-sky-500/50 bg-sky-500/10 text-sky-900 dark:text-sky-200"
                  : step > i + 1
                    ? "border-emerald-500/30 text-emerald-800 dark:text-emerald-300"
                    : "border-[var(--sky-border)] text-[var(--sky-muted)]"
              }`}
            >
              <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-current/15 text-[11px]">{step > i + 1 ? "✓" : i + 1}</span>
              <span className="hidden sm:inline">{label}</span>
            </li>
          ))}
        </ol>

        {step === 1 && (
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1 flex-1 min-w-[200px]">
            <label htmlFor="connect-flag-input" className="block text-xs font-semibold text-zinc-700 dark:text-slate-300">
              Flagsmith feature flag name
            </label>
            <input
              id="connect-flag-input"
              type="text"
              value={flag}
              onChange={(e) => setFlag(e.target.value)}
              placeholder="e.g. pricing_v2"
              className="w-full px-3 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-sm text-zinc-900 dark:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
            />
          </div>

          <div className="flex items-center gap-1.5" role="tablist" aria-label="SDK language">
            {(
              [
                { id: "ts", label: "Node / TypeScript" },
                { id: "react", label: "React <Release>" },
                { id: "python", label: "Python SDK" },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={lang === t.id}
                onClick={() => setLang(t.id)}
                className={`px-3 py-2 rounded-xl text-xs font-semibold border transition-colors ${lang === t.id
                    ? "bg-sky-700 text-white border-sky-600 dark:bg-sky-400 dark:text-slate-950 dark:border-sky-400"
                    : "border-zinc-200 dark:border-slate-700 text-zinc-700 dark:text-slate-300 hover:bg-zinc-50 dark:hover:bg-slate-800"
                  }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        )}

        {step === 2 && (
        <div className="relative">
          <pre
            data-testid="connect-snippet-code"
            className="rounded-xl bg-zinc-950 text-zinc-100 p-4 text-xs overflow-x-auto border border-zinc-800 leading-relaxed"
          >
            {snippets[lang]}
          </pre>
          <button
            type="button"
            onClick={copySnippet}
            className="absolute top-3 right-3 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-xs font-medium"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
        )}

        {step === 3 && (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <button
            type="button"
            disabled={probing}
            onClick={sendProbe}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-sky-700 hover:bg-sky-800 text-white text-xs sm:text-sm font-semibold transition-colors"
          >
            {probing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
            {probing ? "Sending live event..." : "Send Live First-Event Check"}
          </button>

          {firstEventSeen && (
            <Link
              href={`/releases/${encodeURIComponent(cleanFlag)}`}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 hover:bg-zinc-50 dark:hover:bg-slate-800 text-xs sm:text-sm font-semibold text-zinc-900 dark:text-white"
            >
              Open {cleanFlag} Release Room
              <ArrowRight className="h-4 w-4" />
            </Link>
          )}
        </div>
        )}

        <div className="flex items-center justify-between border-t border-[var(--sky-border)] pt-3">
          <button
            type="button"
            disabled={step === 1}
            onClick={() => setStep((s) => (s - 1) as 1 | 2 | 3)}
            className="rounded-xl px-3 py-1.5 text-xs font-semibold text-[var(--sky-muted)] hover:bg-[var(--sky-surface-muted)] disabled:opacity-40"
          >
            Back
          </button>
          {step < 3 && (
            <button
              type="button"
              data-testid="connect-next"
              disabled={!flag.trim()}
              onClick={() => setStep((s) => (s + 1) as 1 | 2 | 3)}
              className="rounded-xl bg-sky-700 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-800 disabled:opacity-50"
            >
              Next
            </button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
