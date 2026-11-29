"use client";

import React, { useEffect, useMemo, useRef } from "react";

export interface VizEvent {
  id: string;
  timestamp: string;
  kind: string;
  parachuteOpened?: boolean;
  traits?: Record<string, string | number | boolean>;
}

const isRescue = (e: VizEvent) => Boolean(e.parachuteOpened) || e.kind === "regression_recovered";

/* ───────────────────────── User river (canvas) ───────────────────────── */

interface Particle {
  id: string;
  x: number; // 0..1
  lane: number; // 0..1
  speed: number;
  rescue: boolean;
}

function cssVar(name: string, fallback: string) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

/**
 * Users flow left to right. A user whose request failed on the new code shows as a red dot; at the
 * parachute point a canopy opens (orange) and the user lands green. Throttled to ~30 fps, paused while
 * the tab is hidden, and drawn as a static frame under prefers-reduced-motion.
 */
export function UserRiver({ events, height = 150 }: { events: VizEvent[]; height?: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const particles = useRef<Map<string, Particle>>(new Map());
  const redrawStatic = useRef<(() => void) | null>(null);
  const eventsRef = useRef(events);
  eventsRef.current = events;

  const summary = useMemo(() => {
    const rescued = events.filter(isRescue).length;
    return `${events.length} recent users flowed through; ${rescued} had a failure caught by the parachute and landed safely on the current version.`;
  }, [events]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let last = 0;
    let frame = 0;
    let colors = { accent: "#0284c7", canopy: "#f97316", ok: "#10b981", harm: "#ef4444", muted: "#94a3b8" };
    const readColors = () => {
      colors = {
        accent: cssVar("--sky-accent", colors.accent),
        canopy: cssVar("--sky-canopy", colors.canopy),
        ok: cssVar("--sky-healthy", colors.ok),
        harm: cssVar("--sky-harm", colors.harm),
        muted: cssVar("--sky-muted", colors.muted),
      };
    };

    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth;
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const sync = () => {
      const map = particles.current;
      const list = eventsRef.current.slice(0, 40);
      const seen = new Set<string>();
      list.forEach((e, i) => {
        seen.add(e.id);
        if (!map.has(e.id)) {
          const isNew = map.size > 0;
          let h = 0;
          for (const c of e.id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
          map.set(e.id, {
            id: e.id,
            x: isNew ? 0 : Math.min(0.95, (i + 1) / (list.length + 1)),
            lane: ((h % 100) / 100) * 0.7 + 0.15,
            speed: 0.07 + ((h >> 3) % 50) / 1000,
            rescue: isRescue(e),
          });
        }
      });
      for (const id of Array.from(map.keys())) if (!seen.has(id)) map.delete(id);
    };

    const draw = (dt: number) => {
      const w = canvas.clientWidth;
      ctx.clearRect(0, 0, w, height);
      // river banks
      ctx.strokeStyle = colors.muted;
      ctx.globalAlpha = 0.25;
      ctx.beginPath();
      ctx.moveTo(0, 14);
      ctx.lineTo(w, 14);
      ctx.moveTo(0, height - 14);
      ctx.lineTo(w, height - 14);
      ctx.stroke();
      ctx.globalAlpha = 1;
      // parachute gate
      const gateX = w * 0.45;
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = colors.canopy;
      ctx.globalAlpha = 0.5;
      ctx.beginPath();
      ctx.moveTo(gateX, 14);
      ctx.lineTo(gateX, height - 14);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      ctx.fillStyle = colors.muted;
      ctx.font = "11px Inter, system-ui, sans-serif";
      ctx.fillText("new code", 8, 11);
      ctx.fillText("parachute point", gateX + 6, 11);
      ctx.fillText("safe", w - 30, 11);

      particles.current.forEach((p) => {
        if (!reduce) p.x = Math.min(1.02, p.x + p.speed * dt);
        const px = p.x * w;
        let py = 14 + p.lane * (height - 28);
        if (p.rescue) {
          if (px < gateX) {
            ctx.fillStyle = colors.harm;
            ctx.beginPath();
            ctx.arc(px, py, 4, 0, Math.PI * 2);
            ctx.fill();
          } else {
            const t = Math.min(1, (px - gateX) / (w * 0.12));
            py = py + (height * 0.5 - py) * t; // glide toward the safe lane
            ctx.fillStyle = colors.canopy;
            ctx.beginPath();
            ctx.arc(px, py - 9, 8 * Math.min(1, t * 2 + 0.2), Math.PI, 0);
            ctx.fill();
            ctx.strokeStyle = colors.canopy;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(px - 6, py - 9);
            ctx.lineTo(px, py);
            ctx.moveTo(px + 6, py - 9);
            ctx.lineTo(px, py);
            ctx.stroke();
            ctx.fillStyle = t >= 1 ? colors.ok : colors.harm;
            ctx.beginPath();
            ctx.arc(px, py, 4, 0, Math.PI * 2);
            ctx.fill();
          }
        } else {
          ctx.fillStyle = colors.ok;
          ctx.globalAlpha = 0.85;
          ctx.beginPath();
          ctx.arc(px, py, 3.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;
        }
      });
    };

    readColors();
    resize();
    sync();
    const ro = new ResizeObserver(() => {
      resize();
      if (reduce) redrawStatic.current?.();
      else draw(0);
    });
    ro.observe(canvas);

    if (reduce) {
      // static frame: rescued users after the gate, healthy ones spread out before it
      redrawStatic.current = () => {
        sync();
        let i = 0;
        particles.current.forEach((p) => {
          p.x = p.rescue ? 0.6 + ((i++ % 10) / 10) * 0.35 : Math.min(0.95, 0.05 + ((i++ % 20) / 20) * 0.4);
        });
        draw(0);
      };
      redrawStatic.current();
    }

    const loop = (ts: number) => {
      raf = requestAnimationFrame(loop);
      if (document.hidden) return;
      if (ts - last < 33) return; // ~30 fps cap
      const dt = last ? Math.min(0.1, (ts - last) / 1000) : 0;
      last = ts;
      if (frame++ % 60 === 0) readColors();
      sync();
      // loop finished particles back to start so the river keeps showing recent history
      particles.current.forEach((p) => {
        if (p.x >= 1.02) p.x = 0;
      });
      draw(dt);
    };
    if (!reduce) raf = requestAnimationFrame(loop);

    const onTheme = new MutationObserver(() => {
      readColors();
      redrawStatic.current?.();
    });
    onTheme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      onTheme.disconnect();
    };
  }, [height]);

  useEffect(() => {
    redrawStatic.current?.();
  }, [events]);

  return (
    <div>
      <canvas
        ref={canvasRef}
        data-testid="user-river"
        role="img"
        aria-label={summary}
        className="w-full rounded-xl border border-[var(--sky-border)] bg-[var(--sky-surface-muted)]"
        style={{ height }}
      />
      <p className="sr-only">{summary}</p>
    </div>
  );
}

/* ───────────────────────── Health line ───────────────────────── */

export function HealthLine({
  events,
  exposureSteps,
}: {
  events: VizEvent[];
  exposureSteps: Array<{ t: number; pct: number }>;
}) {
  const W = 640;
  const H = 170;
  const pad = { l: 36, r: 36, t: 14, b: 24 };
  const times = events.map((e) => new Date(e.timestamp).getTime()).filter((n) => Number.isFinite(n));
  const allT = [...times, ...exposureSteps.map((s) => s.t)];
  if (times.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-[var(--sky-border)] p-6 text-center text-xs text-[var(--sky-muted)]" data-testid="health-line-empty">
        No traffic yet. The health line draws itself as soon as the first wrapped request arrives.
      </div>
    );
  }
  const t0 = Math.min(...allT);
  const t1 = Math.max(Math.max(...allT), t0 + 60_000);
  const x = (t: number) => pad.l + ((t - t0) / (t1 - t0)) * (W - pad.l - pad.r);
  const y = (frac: number) => pad.t + (1 - frac) * (H - pad.t - pad.b);

  const BUCKETS = 10;
  const bucketMs = (t1 - t0) / BUCKETS;
  const buckets = Array.from({ length: BUCKETS }, () => ({ total: 0, bad: 0 }));
  events.forEach((e) => {
    const t = new Date(e.timestamp).getTime();
    if (!Number.isFinite(t)) return;
    const b = buckets[Math.min(BUCKETS - 1, Math.floor((t - t0) / bucketMs))];
    b.total += 1;
    if (isRescue(e)) b.bad += 1;
  });
  const pts = buckets
    .map((b, i) => (b.total ? { px: x(t0 + (i + 0.5) * bucketMs), py: y(1 - b.bad / b.total) } : null))
    .filter(Boolean) as Array<{ px: number; py: number }>;
  const line = pts.map((p, i) => `${i ? "L" : "M"}${p.px.toFixed(1)},${p.py.toFixed(1)}`).join(" ");

  const steps = exposureSteps.slice().sort((a, b) => a.t - b.t);
  let stepPath = "";
  steps.forEach((s, i) => {
    const px = x(s.t);
    const py = y(Math.min(100, s.pct) / 100);
    stepPath += i === 0 ? `M${px.toFixed(1)},${py.toFixed(1)}` : `L${px.toFixed(1)},${(y(Math.min(100, steps[i - 1].pct) / 100)).toFixed(1)} L${px.toFixed(1)},${py.toFixed(1)}`;
  });
  if (steps.length) stepPath += `L${x(t1).toFixed(1)},${y(Math.min(100, steps[steps.length - 1].pct) / 100).toFixed(1)}`;
  const rescues = events.filter(isRescue);

  return (
    <figure data-testid="health-line">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Health over time with exposure steps and rescue markers">
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={pad.l} x2={W - pad.r} y1={y(f)} y2={y(f)} stroke="var(--sky-border)" />
            <text x={pad.l - 6} y={y(f) + 3} textAnchor="end" fontSize="10" fill="var(--sky-muted)">
              {Math.round(f * 100)}%
            </text>
          </g>
        ))}
        {stepPath && <path d={stepPath} fill="none" stroke="var(--sky-accent)" strokeWidth="1.5" strokeDasharray="5 3" />}
        {line && <path d={line} fill="none" stroke="var(--sky-healthy)" strokeWidth="2.5" strokeLinejoin="round" />}
        {pts.map((p, i) => (
          <circle key={i} cx={p.px} cy={p.py} r="3" fill="var(--sky-healthy)" />
        ))}
        {rescues.slice(0, 30).map((e) => {
          const px = x(new Date(e.timestamp).getTime());
          return (
            <g key={e.id}>
              <title>Parachute opened: a user was rescued</title>
              <path d={`M${px - 5},${H - pad.b} L${px + 5},${H - pad.b} L${px},${H - pad.b - 9} Z`} fill="var(--sky-canopy)" />
            </g>
          );
        })}
        <text x={W - pad.r} y={pad.t - 3} textAnchor="end" fontSize="10" fill="var(--sky-accent)">
          exposure
        </text>
      </svg>
      <figcaption className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-[var(--sky-muted)]">
        <span><span className="mr-1 inline-block h-0.5 w-4 bg-emerald-500 align-middle" />Users served OK on the new code</span>
        <span><span className="mr-1 inline-block h-0.5 w-4 border-t border-dashed border-sky-500 align-middle" />Signed exposure steps</span>
        <span><span className="mr-1 inline-block h-2 w-2 bg-orange-500 align-middle" style={{ clipPath: "polygon(50% 0,0 100%,100% 100%)" }} />Rescue</span>
      </figcaption>
    </figure>
  );
}

/* ───────────────────────── Segment heat map ───────────────────────── */

export function SegmentHeat({
  events,
  stops,
}: {
  events: VizEvent[];
  stops: Array<{ trait: string; value: string; active: boolean }>;
}) {
  const segs = new Map<string, { trait: string; value: string; total: number; rescued: number }>();
  events.forEach((e) => {
    Object.entries(e.traits ?? {}).forEach(([trait, v]) => {
      if (typeof v === "boolean" || trait === "id") return;
      const key = `${trait}=${v}`;
      const s = segs.get(key) ?? { trait, value: String(v), total: 0, rescued: 0 };
      s.total += 1;
      if (isRescue(e)) s.rescued += 1;
      segs.set(key, s);
    });
  });
  const rows = Array.from(segs.entries()).sort((a, b) => b[1].rescued - a[1].rescued || b[1].total - a[1].total).slice(0, 12);
  if (rows.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-[var(--sky-border)] p-6 text-center text-xs text-[var(--sky-muted)]" data-testid="segment-heat-empty">
        Segments appear here once requests carry traits such as user type or platform.
      </div>
    );
  }
  return (
    <ul data-testid="segment-heat" className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
      {rows.map(([key, s]) => {
        const rate = s.total ? s.rescued / s.total : 0;
        const contained = stops.some((st) => st.active && st.trait === s.trait && st.value === s.value);
        return (
          <li
            key={key}
            className="rounded-xl border border-[var(--sky-border)] p-3 text-xs"
            style={{
              background:
                rate === 0
                  ? "color-mix(in srgb, var(--sky-healthy) 10%, var(--sky-surface))"
                  : `color-mix(in srgb, var(--sky-canopy) ${Math.round(12 + rate * 55)}%, var(--sky-surface))`,
            }}
          >
            <div className="truncate font-semibold">{s.value}</div>
            <div className="truncate text-[var(--sky-ink)]">{s.trait.replace(/_/g, " ")}</div>
            <div className="mt-1.5 tabular-nums">
              {s.total} user{s.total === 1 ? "" : "s"} · {s.rescued} rescued
            </div>
            {contained && <div className="mt-1 font-bold text-[var(--sky-ink)]">Contained</div>}
          </li>
        );
      })}
    </ul>
  );
}
