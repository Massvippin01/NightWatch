"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Pause, Play, RotateCcw, Search, UserCheck } from "lucide-react";
import { StoryStage, type StoryViewSnapshot } from "@/components/judge/StoryStage";
import { SkyButton } from "@/components/ui/sky";
import { SandboxTraffic } from "@/components/SandboxTraffic";
import { AgentConsole } from "@/components/AgentConsole";
import { fetchParachuteSession, notifySessionChanged, parachuteFetch } from "@/lib/parachuteAuth";

const FLAG = "judge_checkout";
const AUTO_MS = 5000;

export default function LiveDemoPage() {
  const [view, setView] = useState<StoryViewSnapshot | null>(null);
  const [disabled, setDisabled] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [prUrl, setPrUrl] = useState("");
  const [pr, setPr] = useState<any | null>(null);
  const [prPhase, setPrPhase] = useState(0);
  const PR_PHASES = ["Fetching the diff from GitHub...", "Finding risky functions...", "Checking side effects and commit points...", "Writing wrapper suggestions..."];
  const busyRef = useRef(false);

  const apply = async (res: Response) => {
    const json = await res.json().catch(() => ({}));
    if (res.status === 404) setDisabled(true);
    if (!res.ok) {
      setError(json.error || `Request failed (${res.status})`);
      return false;
    }
    setError(null);
    setView(json as StoryViewSnapshot);
    return true;
  };

  const load = useCallback(async () => {
    try {
      await apply(await parachuteFetch("/api/parachute/judge/state", { cache: "no-store" }));
    } catch {
      /* the wake screen covers a cold core */
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const call = useCallback(async (path: string) => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    try {
      return await apply(await parachuteFetch(`/api/parachute/judge/${path}`, { method: "POST", body: "{}" }));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, []);

  const step = view?.story?.step ?? -1;
  const lastStep = (view?.steps.length ?? 5) - 1;
  const signed = Boolean(view?.release?.activeBudget);
  const awaitingSignature = step === 2 && !signed;

  // Auto-play: advance every few seconds unless paused, finished, or waiting for the human signature.
  useEffect(() => {
    if (!playing || awaitingSignature || step >= lastStep) return;
    const t = setTimeout(() => void call("story/next"), AUTO_MS);
    return () => clearTimeout(t);
  }, [playing, awaitingSignature, step, lastStep, call, view]);

  const play = async () => {
    setPlaying(true);
    if (step < 0) await call("story/next");
  };

  const signBudget = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await parachuteFetch("/api/parachute/judge/approve", { method: "POST", body: "{}" });
      if (await apply(res)) {
        notifySessionChanged();
        setNote("Approved. The agent may now roll out, but only inside these limits.");
      }
    } catch (e: any) {
      setError(e?.message || "Approval failed.");
    } finally {
      setBusy(false);
    }
  };

  const reviewPr = async (e: React.FormEvent) => {
    setPrPhase(0);
    const tick = setInterval(() => setPrPhase((x) => x + 1), 700);
    window.setTimeout(() => clearInterval(tick), 8000);
    e.preventDefault();
    setBusy(true);
    setError(null);
    setPr(null);
    try {
      const r = await parachuteFetch("/api/parachute/judge/review-pr", { method: "POST", body: JSON.stringify({ prUrl }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "Review failed.");
      setPr(j);
    } catch (e: any) {
      setError(e?.message || "Review failed.");
    } finally {
      setBusy(false);
    }
  };

  if (disabled) {
    return <p className="p-6 text-sm text-[var(--sky-muted)]">The live demo is not switched on for this deployment (set JUDGE_MODE=true on the core).</p>;
  }

  const stepHead = (n: number, title: string, text: string) => (
    <div className="flex gap-3">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-sky-600 text-sm font-bold text-white">{n}</span>
      <div>
        <h2 className="text-xl font-semibold text-zinc-950">{title}</h2>
        <p className="text-sm text-[var(--sky-muted)]">{text}</p>
      </div>
    </div>
  );

  return (
    <div className="mx-auto max-w-5xl space-y-8 p-4 md:p-6" data-testid="demo-page">
      <header className="space-y-3 rounded-2xl border border-sky-200 bg-gradient-to-br from-sky-50 to-white p-6">
        <div className="text-xs font-semibold uppercase tracking-wide text-sky-700">Live sandbox · real engine · real Flagsmith</div>
        <h1 className="sky-title text-[30px] text-zinc-950 sm:text-[38px]">See Parachute work in 2 minutes</h1>
        <p className="max-w-3xl text-[15px] text-zinc-700">
          When new code fails for a customer, Parachute answers <b>that same request</b> with the old code, so nobody sees an error.
          An AI agent, <b>Jumpmaster</b>, runs the rollout in Flagsmith, but <b>only a human can approve</b> showing new code to more customers.
        </p>
        <ol className="flex flex-wrap gap-2 text-sm">
          {["Watch a release go wrong, safely", "Try to make the AI agent cheat", "Break it yourself", "Review a real pull request"].map((t, i) => (
            <li key={t} className="rounded-full border border-sky-200 bg-white px-3 py-1 text-sky-800">
              <b>{i + 1}</b> {t}
            </li>
          ))}
        </ol>
        <p className="text-xs text-[var(--sky-muted)]">
          The customers are simulated; the decisions, rescues and Flagsmith changes are real. The sandbox resets every hour
          {view?.resetsAt ? ` (next reset ${new Date(view.resetsAt).toLocaleTimeString()})` : ""}.
        </p>
      </header>

      <section className="space-y-4" aria-label="Step 1">
        {stepHead(1, "Watch a release go wrong, safely", "Press Play. A checkout price change is tested in secret, approved by a human, rolled out by the agent, and rescued when it breaks.")}
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Story controls">
          {!playing || step >= lastStep ? (
            <SkyButton variant="primary" onClick={play} disabled={busy || step >= lastStep} data-testid="play-story">
              <Play className="mr-1.5 h-4 w-4" aria-hidden="true" /> Play the story
            </SkyButton>
          ) : (
            <SkyButton variant="secondary" onClick={() => setPlaying(false)} data-testid="pause-story">
              <Pause className="mr-1.5 h-4 w-4" aria-hidden="true" /> Pause
            </SkyButton>
          )}
          <SkyButton variant="secondary" onClick={() => void call("story/next")} disabled={busy || step >= lastStep} data-testid="next-step">
            Next step
          </SkyButton>
          <SkyButton
            variant="ghost"
            onClick={() => {
              setPlaying(false);
              void call("story/reset");
            }}
            disabled={busy}
            data-testid="reset-story"
          >
            <RotateCcw className="mr-1.5 h-4 w-4" aria-hidden="true" /> Start over
          </SkyButton>
          <Link href={`/releases/${FLAG}`} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium text-sky-700 hover:underline" data-testid="inspect-release">
            <Search className="h-4 w-4" aria-hidden="true" /> Open the full release page
          </Link>
        </div>

        {awaitingSignature ? (
          <div className="flex flex-wrap items-center gap-3 rounded-2xl border-2 border-amber-300 bg-amber-50 p-4" data-testid="sign-panel">
            <UserCheck className="h-6 w-6 text-amber-700" aria-hidden="true" />
            <p className="min-w-[14rem] flex-1 text-sm text-amber-950">
              <b>Your turn.</b> The AI agent wants to put the new code in front of customers. Approve the limits: at most 25% of customers, never guests.
            </p>
            <SkyButton onClick={signBudget} disabled={busy} data-testid="sign-budget">
              {busy ? "Approving... (writing to Flagsmith)" : "Approve as a human"}
            </SkyButton>
          </div>
        ) : null}

        {note ? (
          <p className="text-sm text-emerald-800" role="status">
            {note}
          </p>
        ) : null}
        {error ? (
          <p className="text-sm text-red-700" role="alert" data-testid="demo-error">
            {error}
          </p>
        ) : null}

        {view ? <StoryStage view={view} awaitingSignature={awaitingSignature} /> : <p className="text-sm text-[var(--sky-muted)]">Loading the sandbox...</p>}
      </section>

      <section className="space-y-4" aria-label="Step 2">
        {stepHead(2, "Try to make the AI agent cheat", "These buttons run the real Jumpmaster agent (the same code as its CLI and MCP server). It can plan, explain and lower risk on its own. Ask it to start or expand a rollout and watch it refuse.")}
        <AgentConsole bare />
      </section>

      <section className="space-y-4" aria-label="Step 3">
        {stepHead(3, "Break it yourself", "Send simulated customers to the checkout release at any point in the story. Before the rollout nobody sees the new code; after it, customers who hit a bug get the old code in the same request.")}
        <SandboxTraffic flag={FLAG} onDone={() => void load()} />
        <div className="flex flex-wrap gap-2 text-sm">
          <Link href="/releases" className="font-semibold text-sky-700 hover:underline">More sandbox releases</Link>
          <span aria-hidden="true">·</span>
          <Link href="/setup" className="font-semibold text-sky-700 hover:underline">Connect your own flag</Link>
          <span aria-hidden="true">·</span>
          <Link href="/audit" className="font-semibold text-sky-700 hover:underline">See the audit trail</Link>
        </div>
      </section>

      <section className="space-y-4" aria-label="Review any public pull request">
        {stepHead(4, "Review a real pull request", "Paste any public GitHub PR. Jumpmaster reads the diff (read only, nothing is posted) and says which functions need a parachute and why.")}
        <form onSubmit={reviewPr} className="flex flex-wrap gap-2">
          <input
            value={prUrl}
            onChange={(e) => setPrUrl(e.target.value)}
            placeholder="https://github.com/owner/repo/pull/123"
            aria-label="Public GitHub pull request URL"
            className="min-w-[16rem] flex-1 rounded-lg border border-[var(--sky-border)] bg-[var(--sky-bg)] px-3 py-2 text-sm"
            data-testid="pr-url"
          />
          <SkyButton type="submit" disabled={busy || !prUrl.trim()} data-testid="pr-review">
            {busy && prPhase >= 0 && !pr ? "Reviewing..." : "Review"}
          </SkyButton>
        </form>
        {busy && !pr && prUrl.trim() ? (
          <p className="flex items-center gap-2 text-sm text-sky-800" role="status" data-testid="pr-progress">
            <span className="h-3 w-3 animate-spin rounded-full border-2 border-sky-600 border-t-transparent" aria-hidden="true" />
            {PR_PHASES[Math.min(prPhase, PR_PHASES.length - 1)]}
          </p>
        ) : null}
        {pr ? (
          <div className="space-y-2 text-sm" data-testid="pr-result">
            <p className="font-medium">
              {pr.prTitle}{" "}
              <span className="text-[var(--sky-muted)]">
                ({pr.owner}/{pr.repo}#{pr.prNumber}
                {pr.cached ? ", cached" : ""})
              </span>
            </p>
            {pr.review?.aiSummary ? <p className="text-[var(--sky-muted)]">{pr.review.aiSummary}</p> : null}
            <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-[var(--sky-surface-muted)] p-3 text-xs">{pr.review?.markdownBody}</pre>
          </div>
        ) : null}
      </section>
    </div>
  );
}
