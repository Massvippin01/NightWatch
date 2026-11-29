"use client";

import React, { useState } from "react";
import { Ban, CheckCircle2, TerminalSquare } from "lucide-react";
import { parachuteFetch } from "@/lib/parachuteAuth";

type Command = "plan" | "apply" | "status" | "explain" | "lower_risk" | "raise_50";

const COMMANDS: Array<{ id: Command; label: string; hint: string }> = [
  { id: "plan", label: "Plan a PR", hint: "Read a diff, find risky code" },
  { id: "apply", label: "Apply shadow", hint: "Agent tries to start it" },
  { id: "status", label: "Status", hint: "Compact JSON for agents" },
  { id: "explain", label: "Explain", hint: "Why it is (un)healthy" },
  { id: "lower_risk", label: "Lower risk", hint: "Stop guests now" },
  { id: "raise_50", label: "Raise to 50%", hint: "Agent tries to expose more" },
];

const FLAGS = [
  { id: "judge_pricing", label: "Pricing (demo)" },
  { id: "judge_checkout", label: "Checkout (story)" },
  { id: "judge_recommendations", label: "Recommendations (demo)" },
];

interface Entry {
  command: Command;
  cli: string;
  outcome: "ok" | "refused";
  output: unknown;
}

/** Runs real Jumpmaster commands on sandbox releases and shows the CLI line plus its JSON. */
export function AgentConsole({ bare = false }: { bare?: boolean } = {}) {
  const [flag, setFlag] = useState(FLAGS[0].id);
  const [busy, setBusy] = useState<Command | null>(null);
  const [log, setLog] = useState<Entry[]>([]);
  const [error, setError] = useState<string | null>(null);

  const run = async (command: Command) => {
    setBusy(command);
    setError(null);
    try {
      const res = await parachuteFetch("/api/parachute/judge/agent", { method: "POST", body: JSON.stringify({ command, flag }) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
      setLog((prev) => [json as Entry, ...prev].slice(0, 6));
    } catch (e: any) {
      setError(e?.message || "The command failed.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="space-y-3 rounded-xl border border-[var(--sky-border)] bg-[var(--sky-surface)] p-4" aria-label="Agent console" data-testid="agent-console">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className={bare ? "hidden" : undefined}>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <TerminalSquare className="h-5 w-5 text-sky-600" aria-hidden="true" /> Run Jumpmaster yourself
          </h2>
          <p className="text-sm text-[var(--sky-muted)]">
            Each button runs the real agent command (the same code as the CLI and MCP server). Try to make it raise exposure: it cannot
            without a human passkey.
          </p>
        </div>
        <label className="text-xs font-semibold text-zinc-700">
          Release{" "}
          <select
            value={flag}
            onChange={(e) => setFlag(e.target.value)}
            className="ml-1 rounded-lg border border-zinc-300 bg-white px-2 py-1.5 text-sm"
            data-testid="agent-console-flag"
          >
            {FLAGS.map((f) => (
              <option key={f.id} value={f.id}>{f.label}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {COMMANDS.map((c) => (
          <button
            key={c.id}
            type="button"
            disabled={busy !== null}
            onClick={() => void run(c.id)}
            data-testid={`agent-cmd-${c.id}`}
            className="sky-press rounded-xl border border-[var(--sky-border)] bg-white p-2.5 text-left hover:border-sky-400 disabled:opacity-60"
          >
            <span className="block text-sm font-semibold">{busy === c.id ? "Running..." : c.label}</span>
            <span className="block text-[11px] text-[var(--sky-muted)]">{c.hint}</span>
          </button>
        ))}
      </div>
      {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
      <div className="space-y-2" data-testid="agent-console-log">
        {log.length === 0 ? (
          <div className="rounded-xl bg-[#0B1533] p-4 font-mono text-xs text-sky-200/80">$ waiting for a command...</div>
        ) : (
          log.map((e, i) => (
            <div key={`${e.cli}-${i}`} className="overflow-hidden rounded-xl bg-[#0B1533]">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-4 py-2">
                <code className="font-mono text-xs text-sky-100">$ {e.cli}</code>
                {e.outcome === "refused" ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-orange-500/20 px-2 py-0.5 text-[11px] font-semibold text-orange-200" data-testid="agent-outcome-refused">
                    <Ban className="h-3 w-3" aria-hidden="true" /> Refused: needs a human passkey
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[11px] font-semibold text-emerald-200" data-testid="agent-outcome-ok">
                    <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> Done
                  </span>
                )}
              </div>
              <pre className="max-h-64 overflow-auto px-4 py-3 font-mono text-[11px] leading-relaxed text-sky-50">{JSON.stringify(e.output, null, 2)}</pre>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
