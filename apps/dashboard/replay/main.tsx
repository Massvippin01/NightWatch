import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Pause, Play, SkipBack, SkipForward } from "lucide-react";
import { StoryStage, type StoryViewSnapshot } from "../src/components/judge/StoryStage";

// Static replay: the SAME StoryStage the live Judge Mode page renders, fed by frames recorded from a real run.
interface Frame {
  atMs: number;
  label: string;
  view: StoryViewSnapshot;
}
interface Recording {
  recordedAt: string;
  note: string;
  frames: Frame[];
  streamEvents: Array<{ atMs: number; kind: string; identity?: string }>;
}

function Replay({ rec }: { rec: Recording }) {
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(false);
  const last = rec.frames.length - 1;

  useEffect(() => {
    if (!playing) return;
    if (i >= last) {
      setPlaying(false);
      return;
    }
    const gap = Math.min(5000, Math.max(1500, rec.frames[i + 1].atMs - rec.frames[i].atMs));
    const t = setTimeout(() => setI((n) => Math.min(last, n + 1)), gap);
    return () => clearTimeout(t);
  }, [playing, i, last, rec]);

  const f = rec.frames[i];
  const btn = "inline-flex items-center gap-1.5 rounded-lg border border-[var(--sky-border)] bg-[var(--sky-surface)] px-3 py-2 text-sm font-medium hover:bg-[var(--sky-surface-muted)] disabled:opacity-50";
  return (
    <div className="mx-auto max-w-5xl space-y-5 p-4 md:p-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight">Parachute: recorded Judge Mode run</h1>
        <p className="text-sm text-[var(--sky-muted)]">
          {rec.note} Recorded {new Date(rec.recordedAt).toUTCString()}. This page has no backend; it replays the real run frame by frame.
        </p>
      </header>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Replay controls">
        <button className={btn} onClick={() => setI((n) => Math.max(0, n - 1))} disabled={i === 0} aria-label="Previous frame">
          <SkipBack className="h-4 w-4" aria-hidden="true" /> Back
        </button>
        <button className={btn} onClick={() => (i >= last ? (setI(0), setPlaying(true)) : setPlaying((p) => !p))} data-testid="replay-play">
          {playing ? <Pause className="h-4 w-4" aria-hidden="true" /> : <Play className="h-4 w-4" aria-hidden="true" />}
          {playing ? "Pause" : i >= last ? "Replay" : "Play"}
        </button>
        <button className={btn} onClick={() => setI((n) => Math.min(last, n + 1))} disabled={i >= last} aria-label="Next frame">
          Next <SkipForward className="h-4 w-4" aria-hidden="true" />
        </button>
        <span className="text-sm text-[var(--sky-muted)]" data-testid="replay-pos">
          Frame {i + 1} of {rec.frames.length}: {f.label}
        </span>
      </div>
      <StoryStage view={f.view} awaitingSignature={f.view.story?.step === 2 && !f.view.release?.activeBudget} />
    </div>
  );
}

fetch("./replay.json")
  .then((r) => r.json())
  .then((rec: Recording) => createRoot(document.getElementById("root")!).render(<Replay rec={rec} />))
  .catch((e) => {
    document.getElementById("root")!.textContent = "Could not load replay.json: " + e;
  });
