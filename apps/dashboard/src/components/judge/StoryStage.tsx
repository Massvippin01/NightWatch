import React from "react";
import { CheckCircle2, Fingerprint, Lock, ShieldAlert, ShieldCheck, Sparkles } from "lucide-react";

/**
 * Presentational stage for the Judge Mode story. It takes a snapshot of the core's /judge/state response
 * and renders it; no fetching. The live /judge page and the static recorded replay both render this component.
 */
export interface StoryStep {
  key: string;
  stage: string;
  title: string;
  caption: string;
}

export interface StoryViewSnapshot {
  steps: readonly StoryStep[];
  story: { id: string; step: number; log: Array<{ at: string; step: number; note: string }> } | null;
  resetsAt?: string;
  release: any | null;
  budgetSpec?: any | null;
  whoMoves?: any | null;
}

const STAGES = ["Rehearse", "Release", "Rescue"] as const;
const STAGE_LABEL: Record<(typeof STAGES)[number], string> = { Rehearse: "1. Tested in secret", Release: "2. Human approves", Rescue: "3. Rescued" };

function Stat({ label, value, tone }: { label: string; value: React.ReactNode; tone?: "good" | "bad" | "warn" }) {
  const color =
    tone === "good" ? "text-emerald-700" : tone === "bad" ? "text-red-700" : tone === "warn" ? "text-amber-700" : "text-[var(--sky-ink)]";
  return (
    <div className="bg-[var(--sky-surface)] p-4 sm:p-5">
      <div className="text-xs font-medium text-[var(--sky-muted)]">{label}</div>
      <div className={`sky-title mt-1 text-3xl tabular-nums ${color}`}>{value}</div>
    </div>
  );
}

export function StoryStage({ view, awaitingSignature }: { view: StoryViewSnapshot; awaitingSignature?: boolean }) {
  const step = view.story?.step ?? -1;
  const current = step >= 0 ? view.steps[step] : null;
  const rel = view.release;
  const sa = rel?.shadowAnalytics;
  const budget = rel?.activeBudget;
  const stops: any[] = (rel?.segmentStops ?? []).filter((s: any) => s.active !== false);
  const activeStage = current?.stage === "Done" ? "Rescue" : current?.stage;

  return (
    <section aria-label="Story stage" data-testid="story-stage" className="space-y-4">
      <ol className="flex flex-wrap gap-2" aria-label="Stages">
        {STAGES.map((s) => {
          const idx = STAGES.indexOf(s);
          const activeIdx = activeStage ? STAGES.indexOf(activeStage as (typeof STAGES)[number]) : -1;
          const done = activeIdx > idx || current?.key === "done";
          const on = activeIdx === idx;
          return (
            <li
              key={s}
              aria-current={on ? "step" : undefined}
              className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-medium ${
                on
                  ? "sky-attention border-sky-300 bg-sky-100 text-sky-800"
                  : done
                    ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                    : "border-[var(--sky-border)] bg-white text-[var(--sky-muted)]"
              }`}
            >
              {done ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> : null}
              {STAGE_LABEL[s]}
            </li>
          );
        })}
      </ol>

      <div className="sky-surface rounded-2xl p-5" aria-live="polite" data-testid="story-caption">
        {current ? (
          <>
            <div className="text-xs font-semibold text-sky-700">
              Step {step + 1} of {view.steps.length} · {current.stage}
            </div>
            <h2 className="sky-title mt-1 text-xl">{current.title}</h2>
            <p className="mt-1 text-sm text-[var(--sky-muted)]">{current.caption}</p>
          </>
        ) : (
          <p className="text-sm text-[var(--sky-muted)]">
            Press <strong>Play the story</strong>. A checkout price change is tested in secret, approved by a human, rolled out, and rescued when it breaks.
          </p>
        )}
      </div>

      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-[var(--sky-border)] bg-[var(--sky-border)] shadow-card md:grid-cols-4">
        <Stat label="Prices matched (secret test)" value={sa?.matches ?? 0} tone={sa?.matches ? "good" : undefined} />
        <Stat label="Wrong prices caught" value={sa?.mismatches ?? 0} tone={sa?.mismatches ? "bad" : undefined} />
        <Stat label="Customers on the new code" value={`${rel?.exposurePct ?? 0}%`} tone={rel?.exposurePct ? "warn" : undefined} />
        <Stat label="Customers rescued" value={rel?.metrics?.usersSaved ?? 0} tone={rel?.metrics?.usersSaved ? "good" : undefined} />
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div className="sky-surface rounded-2xl p-5" data-testid="story-budget">
          <div className="flex items-center gap-2 text-sm font-semibold">
            {budget ? <ShieldCheck className="h-4 w-4 text-emerald-600" aria-hidden="true" /> : <Lock className="h-4 w-4 text-[var(--sky-muted)]" aria-hidden="true" />}
            Human approval
          </div>
          {budget ? (
            <p className="mt-2 text-sm text-[var(--sky-muted)]">
              Up to {budget.spec.maxExposurePct}% of customers, never guests. Approved by @{budget.signedBy} ({budget.status === "revoked" ? "withdrawn automatically after the bug" : budget.status}).
              <span className="mt-1 block font-mono text-xs">{String(budget.budgetHash).slice(0, 16)}</span>
            </p>
          ) : awaitingSignature || view.budgetSpec ? (
            <p className="mt-2 flex items-start gap-2 text-sm text-amber-800">
              <Fingerprint className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              Waiting for a human to approve. The AI agent cannot roll out without it.
              {view.whoMoves ? ` ${view.whoMoves.movingToNextCount} sample customers would get the new code, ${view.whoMoves.stayingCount} would not.` : null}
            </p>
          ) : (
            <p className="mt-2 text-sm text-[var(--sky-muted)]">Nothing to approve yet.</p>
          )}
        </div>
        <div
          className={`rounded-2xl border p-5 shadow-card transition-colors duration-300 ${stops.length ? "border-orange-200 bg-orange-50/70" : "border-[var(--sky-border)] bg-[var(--sky-surface)]"}`}
          data-testid="story-rescue"
        >
          <div className="flex items-center gap-2 text-sm font-semibold">
            <ShieldAlert className="h-4 w-4 text-[var(--sky-canopy)]" aria-hidden="true" />
            Rescue
          </div>
          {stops.length ? (
            <p className="mt-2 text-sm text-[var(--sky-muted)]">
              New code switched off for: {stops.map((s: any) => `${s.trait}=${s.value}`).join(", ")}. Every affected customer got the old, working code.
            </p>
          ) : (
            <p className="mt-2 text-sm text-[var(--sky-muted)]">Nothing to rescue yet.</p>
          )}
          {rel?.latestProof ? (
            <p className="mt-2 flex items-center gap-1.5 text-xs text-[var(--sky-muted)]">
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" /> Proof: {rel.latestProof.summaryText}
            </p>
          ) : null}
        </div>
      </div>

      {view.story?.log?.length ? (
        <ul className="space-y-1 text-xs text-[var(--sky-muted)]" aria-label="What just happened">
          {view.story.log.map((l, i) => (
            <li key={i} className="font-mono">
              {new Date(l.at).toLocaleTimeString()} · {l.note}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
