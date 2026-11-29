"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Fingerprint, GitPullRequest, Pause, Play, RotateCcw, Search } from "lucide-react";
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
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
    if (!view?.budgetSpec) return;
    setBusy(true);
    setError(null);
    try {
      let s = await fetchParachuteSession();
      if (!s.authenticated) {
        setNote("Creating a sandbox account (limited to this sandbox)...");
        const r = await parachuteFetch("/api/parachute/judge/sandbox/signup", { method: "POST", body: "{}" });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || "Could not create a sandbox account.");
        notifySessionChanged();
        s = await fetchParachuteSession();
      }
      if (!s.user || s.user.passkeys.length === 0) {
        setNote("Register a sandbox passkey (it only works on this sandbox)...");
        const o = await parachuteFetch("/api/parachute/auth/passkey/register/options", { method: "POST", body: "{}" });
        const oj = await o.json();
        if (!o.ok) throw new Error(oj.error || "Could not start passkey registration.");
        const reg = await startRegistration({ optionsJSON: oj.options });
        const v = await parachuteFetch("/api/parachute/auth/passkey/register/verify", {
          method: "POST",
          body: JSON.stringify({ challengeId: oj.challengeId, response: reg, name: "Judge sandbox passkey" }),
        });
        const vj = await v.json();
        if (!v.ok) throw new Error(vj.error || "Passkey registration failed.");
      }
      setNote("Confirm with your passkey to sign the budget...");
      const budgetSpec = view.budgetSpec;
      const opt = await parachuteFetch("/api/parachute/auth/passkey/step-up/options", {
        method: "POST",
        body: JSON.stringify({ flag: FLAG, action: "sign_budget", budgetSpec }),
      });
      const oj = await opt.json();
      if (!opt.ok) throw new Error(oj.error || "Could not create the signing challenge.");
      const assertion = await startAuthentication({ optionsJSON: oj.options });
      const sign = await parachuteFetch(`/api/parachute/releases/${FLAG}/budget/sign`, {
        method: "POST",
        body: JSON.stringify({ budgetSpec, passkeyAssertion: { challengeId: oj.challengeId, response: assertion } }),
      });
      const sj = await sign.json();
      if (!sign.ok) throw new Error(sj.error || "Signing was refused.");
      notifySessionChanged();
      setNote("Budget signed. Jumpmaster may now move inside it.");
      await load();
    } catch (e: any) {
      setError(e?.message || "Signing cancelled or failed.");
    } finally {
      setBusy(false);
    }
  };

  const reviewPr = async (e: React.FormEvent) => {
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

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 md:p-6" data-testid="demo-page">
      <header className="space-y-2">
        <h1 className="sky-title text-[28px] sm:text-[34px] text-zinc-950">Live demo</h1>
        <p className="text-sm text-[var(--sky-muted)]">
          A shared sandbox on the real Parachute stack. Traffic is scripted; the verdicts, the passkey-signed budget and the rescues are the real code. It resets every hour
          {view?.resetsAt ? ` (next reset ${new Date(view.resetsAt).toLocaleTimeString()})` : ""}.
        </p>
      </header>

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
          <RotateCcw className="mr-1.5 h-4 w-4" aria-hidden="true" /> Reset
        </SkyButton>
        <Link href={`/releases/${FLAG}`} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium text-sky-700 hover:underline" data-testid="inspect-release">
          <Search className="h-4 w-4" aria-hidden="true" /> Inspect the real release page
        </Link>
      </div>

      {awaitingSignature ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[var(--sky-needs-you)]/40 bg-[var(--sky-needs-you)]/10 p-4" data-testid="sign-panel">
          <Fingerprint className="h-5 w-5 text-[var(--sky-needs-you)]" aria-hidden="true" />
          <p className="min-w-[14rem] flex-1 text-sm">The story is paused. A person has to sign the budget with a passkey before Jumpmaster can move.</p>
          <SkyButton onClick={signBudget} disabled={busy} data-testid="sign-budget">
            Sign with a sandbox passkey
          </SkyButton>
        </div>
      ) : null}

      {note ? (
        <p className="text-sm text-[var(--sky-muted)]" role="status">
          {note}
        </p>
      ) : null}
      {error ? (
        <p className="text-sm text-red-700" role="alert" data-testid="demo-error">
          {error}
        </p>
      ) : null}

      {view ? <StoryStage view={view} awaitingSignature={awaitingSignature} /> : <p className="text-sm text-[var(--sky-muted)]">Loading the sandbox...</p>}

      <AgentConsole />

      <section className="space-y-3 rounded-xl border border-[var(--sky-border)] bg-[var(--sky-surface)] p-4" aria-label="Try it yourself">
        <div>
          <h2 className="text-lg font-semibold">Try it yourself</h2>
          <p className="text-sm text-[var(--sky-muted)]">
            Send your own traffic to this release at any point in the story. In shadow mode nobody sees the new code; once it is live, users
            who hit a bug get the old code in the same request. Every request goes through the real Parachute engine.
          </p>
        </div>
        <SandboxTraffic flag={FLAG} onDone={() => void load()} />
        <div className="flex flex-wrap gap-2 text-sm">
          <Link href="/releases" className="font-semibold text-sky-700 hover:underline">More sandbox releases</Link>
          <span aria-hidden="true">·</span>
          <Link href="/setup" className="font-semibold text-sky-700 hover:underline">Connect your own flag</Link>
          <span aria-hidden="true">·</span>
          <Link href="/audit" className="font-semibold text-sky-700 hover:underline">See the audit trail</Link>
        </div>
      </section>

      <section className="space-y-3 rounded-xl border border-[var(--sky-border)] bg-[var(--sky-surface)] p-4" aria-label="Review any public pull request">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <GitPullRequest className="h-5 w-5" aria-hidden="true" /> Paste any public GitHub PR
        </h2>
        <p className="text-sm text-[var(--sky-muted)]">Jumpmaster reads the diff (read only, nothing is posted) and says which functions need a parachute.</p>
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
            Review
          </SkyButton>
        </form>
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
