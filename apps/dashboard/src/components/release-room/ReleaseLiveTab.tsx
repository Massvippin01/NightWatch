"use client";

import React, { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, ArrowDownRight, ArrowUpRight, Radio } from "lucide-react";
import { SKY_EASE, SKY_SPRING, SkyLiveDot, SkyStatGroup } from "@/components/ui/sky";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/primitives";
import { AnimatedNumber } from "@/components/AnimatedNumber";
import { PasskeyStepUpModal, type StepUpRequest } from "@/components/PasskeyStepUpModal";
import { fetchParachuteSession, parachuteFetch, type ParachuteSessionUser } from "@/lib/parachuteAuth";
import { ParachuteOpenStage } from "./ParachuteAnimation";

export interface StreamEventItem {
  id: string;
  timestamp: string;
  flag: string;
  kind: string;
  mode: string;
  identity?: string;
  reason?: string;
  latencyMs?: number;
  parachuteOpened?: boolean;
  traits?: Record<string, string | number | boolean>;
}

const MODE_LABEL = { off: "Off", shadow: "Shadow testing", live: "Protecting", released: "Released" } as const;

const MODE_ORDER: Array<"off" | "shadow" | "live" | "released"> = [
  "off",
  "shadow",
  "live",
  "released",
];

export function ReleaseLiveTab({
  flag,
  currentMode,
  metrics,
  onReload,
}: {
  flag: string;
  currentMode: "off" | "shadow" | "live" | "released";
  metrics: {
    usersSaved: number;
    usersHarmed: number;
    quarantined: number;
    nextExecutions: number;
  };
  onReload: () => Promise<void> | void;
}) {
  const [events, setEvents] = useState<StreamEventItem[]>([]);
  // ids that arrived live (not in the initial snapshot): only these get the rescue flash
  const liveIds = useRef(new Set<string>());
  const [sseConnected, setSseConnected] = useState(false);
  const [sessionUser, setSessionUser] = useState<ParachuteSessionUser | null>(null);
  const [stepUpRequest, setStepUpRequest] = useState<StepUpRequest | null>(null);
  const [busyMode, setBusyMode] = useState(false);
  const [modeError, setModeError] = useState<string | null>(null);

  const loadSession = async () => {
    try {
      const s = await fetchParachuteSession();
      setSessionUser(s.user);
    } catch { }
  };

  useEffect(() => {
    loadSession();
    const handler = () => loadSession();
    window.addEventListener("parachute-session-changed", handler);
    return () => window.removeEventListener("parachute-session-changed", handler);
  }, []);

  useEffect(() => {
    let closed = false;
    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let retryMs = 1000;

    const connectStream = async () => {
      try {
        const tokRes = await parachuteFetch("/api/parachute/stream-token", {
          method: "POST",
          body: JSON.stringify({ flag }),
        });
        if (!tokRes.ok || closed) {
          throw new Error("stream-token unavailable");
        }
        const tokJson = await tokRes.json();
        const url = `${tokJson.streamUrl}?token=${encodeURIComponent(tokJson.token)}`;
        if (closed) return;

        es = new EventSource(url, { withCredentials: false });
        es.onopen = () => {
          if (!closed) {
            retryMs = 1000;
            setSseConnected(true);
          }
        };
        es.addEventListener("snapshot", (ev: MessageEvent) => {
          try {
            const payload = JSON.parse(ev.data);
            if (!closed && Array.isArray(payload.events)) {
              retryMs = 1000;
              setEvents(payload.events.slice().reverse());
              setSseConnected(true);
            }
          } catch { }
        });
        es.addEventListener("parachute", (ev: MessageEvent) => {
          try {
            const item = JSON.parse(ev.data) as StreamEventItem;
            if (!closed) {
              liveIds.current.add(item.id);
              setEvents((prev) => [item, ...prev].slice(0, 60));
              onReload();
            }
          } catch { }
        });
        es.onerror = () => {
          if (closed) return;
          setSseConnected(false);
          es?.close();
          es = null;
          reconnectTimer = setTimeout(() => {
            retryMs = Math.min(10_000, retryMs * 2);
            void connectStream();
          }, retryMs);
        };
      } catch {
        if (!closed) {
          setSseConnected(false);
          reconnectTimer = setTimeout(() => {
            retryMs = Math.min(10_000, retryMs * 2);
            void connectStream();
          }, retryMs);
        }
      }
    };

    void connectStream();

    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      es?.close();
    };
  }, [flag, onReload]);

  const currentIdx = MODE_ORDER.indexOf(currentMode);

  const handleModeClick = async (target: "off" | "shadow" | "live" | "released") => {
    if (target === currentMode || busyMode) return;
    setModeError(null);
    const targetIdx = MODE_ORDER.indexOf(target);

    if (targetIdx < currentIdx) {
      // Lowering risk = 1 click for logged-in owner/approver!
      setBusyMode(true);
      try {
        const res = await parachuteFetch(`/api/parachute/releases/${encodeURIComponent(flag)}/actions`, {
          method: "POST",
          body: JSON.stringify({
            action: "lower_mode",
            targetMode: target,
            reason: `Lowered risk ${currentMode} -> ${target} from Live tab`,
          }),
        });
        const json = await res.json();
        if (!res.ok) setModeError(json.error || "Failed lowering mode");
        else await onReload();
      } finally {
        setBusyMode(false);
      }
      return;
    }

    // Raising risk requires logged-in approver/owner + fresh WebAuthn passkey step-up
    if (!sessionUser) {
      setModeError("Blocked: Sign in at /login with an owner or approver account to raise risk.");
      return;
    }
    if (sessionUser.role === "viewer") {
      setModeError(
        `Blocked: logged-in user '@${sessionUser.username}' has role 'viewer' and cannot raise risk.`
      );
      return;
    }
    setStepUpRequest({
      flag,
      action: "promote",
      targetMode: target,
      title: `Confirm Promotion (${currentMode} → ${target})`,
      previewSummary: `Promote '${flag}' from ${currentMode.toUpperCase()} to ${target.toUpperCase()}`,
    });
  };

  const latestCatch = events.find((e) => e.parachuteOpened) || null;
  const catchCount = events.filter((e) => e.parachuteOpened).length;

  return (
    <div className="space-y-6">
      {/* Live counters: one panel, split by hairlines */}
      <SkyStatGroup
        data-testid="live-four-counters"
        items={[
          { label: "Users saved", value: <AnimatedNumber value={metrics.usersSaved} />, tone: "green" },
          { label: "Users harmed", value: <AnimatedNumber value={metrics.usersHarmed} />, tone: metrics.usersHarmed > 0 ? "red" : "default" },
          { label: "Quarantined", value: <AnimatedNumber value={metrics.quarantined} /> },
          { label: "New-code runs", value: <AnimatedNumber value={metrics.nextExecutions} /> },
        ]}
      />

      {/* Mode Switcher */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3 w-full">
            <div>
              <CardTitle>Change how it runs</CardTitle>
              <p className="text-xs text-zinc-600 mt-0.5">
                Lowering risk takes one click. Raising it needs an approver (
                {sessionUser ? `@${sessionUser.username} · ${sessionUser.role}` : "not signed in"}
                ) and a fresh passkey.
              </p>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-[var(--sky-surface-muted)] p-1.5 sm:grid-cols-4" role="group" aria-label="Mode switcher">
            {MODE_ORDER.map((m, idx) => {
              const isCurrent = m === currentMode;
              const isRaise = idx > currentIdx;
              const isLower = idx < currentIdx;
              return (
                <button
                  key={m}
                  type="button"
                  disabled={isCurrent || busyMode}
                  onClick={() => handleModeClick(m)}
                  data-testid={`mode-switch-${m}`}
                  className={`sky-press relative rounded-lg px-3.5 py-2.5 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                    isCurrent ? "text-white" : "text-zinc-800 hover:bg-white hover:shadow-card"
                  }`}
                >
                  {isCurrent && (
                    <motion.span
                      layoutId={`mode-current-${flag}`}
                      aria-hidden="true"
                      transition={SKY_SPRING}
                      className="absolute inset-0 rounded-lg bg-sky-600 shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_6px_16px_-6px_rgba(59,108,246,0.55)]"
                    />
                  )}
                  <div className="relative flex items-center justify-between text-xs font-semibold">
                    <span>{MODE_LABEL[m]}</span>
                    {isLower && <ArrowDownRight className="h-3.5 w-3.5 text-emerald-600" />}
                    {isRaise && <ArrowUpRight className="h-3.5 w-3.5 text-amber-600" />}
                  </div>
                  <div className={`relative mt-0.5 text-[11px] ${isCurrent ? "text-white/90" : "text-zinc-600"}`}>
                    {isCurrent
                      ? "Current active"
                      : isLower
                        ? "1-click lower risk"
                        : sessionUser?.role === "viewer"
                          ? "Requires approver"
                          : "Passkey required"}
                  </div>
                </button>
              );
            })}
          </div>

          {modeError && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-900 flex items-center gap-2"
            >
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {modeError}
            </div>
          )}

          <PasskeyStepUpModal
            request={stepUpRequest}
            user={sessionUser}
            onClose={() => setStepUpRequest(null)}
            onVerified={async ({ challengeId, response, overrideReason }) => {
              if (!stepUpRequest) return;
              const res = await parachuteFetch(`/api/parachute/releases/${encodeURIComponent(flag)}/actions`, {
                method: "POST",
                body: JSON.stringify({
                  action: "promote",
                  targetMode: stepUpRequest.targetMode,
                  passkeyAssertion: { challengeId, response },
                  ...(overrideReason ? { overrideReason } : {}),
                }),
              });
              const json = await res.json();
              if (!res.ok) throw new Error(json.error || "Failed confirming promotion");
              await onReload();
            }}
          />
        </CardContent>
      </Card>

      {/* Parachute Opening Animation + SSE Stream */}
      <ParachuteOpenStage activeCatch={latestCatch} catchCount={catchCount} />

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between w-full">
            <CardTitle>Live requests</CardTitle>
            <span
              data-testid="sse-status-pill"
              className={`inline-flex items-center gap-2 rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                sseConnected ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-amber-200 bg-amber-50 text-amber-900"
              }`}
            >
              <SkyLiveDot className={sseConnected ? "bg-emerald-500 text-emerald-500" : "bg-amber-500 text-amber-500"} />
              {sseConnected ? "SSE Connected" : "Connecting SSE..."}
            </span>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {events.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <Radio className="mx-auto h-5 w-5 text-sky-600" aria-hidden="true" />
              <p className="text-sm font-medium text-zinc-900">
                Waiting for live SDK traffic on <code className="font-mono">{flag}</code>
              </p>
              <p className="mx-auto max-w-lg text-xs text-zinc-600">
                Execute a request wrapped in <code className="font-mono">release(&quot;{flag}&quot;, ...)</code> to watch executions, shadow comparisons, and Parachute openings arrive in real time.
              </p>
            </div>
          ) : (
            <div data-testid="live-sse-stream-list" className="sky-scroll max-h-80 overflow-y-auto">
              <AnimatePresence initial={false}>
                {events.map((ev) => {
                  const fresh = liveIds.current.has(ev.id);
                  const rescue = ev.kind === "regression_recovered" || ev.parachuteOpened;
                  return (
                    <motion.div
                      key={ev.id}
                      layout="position"
                      initial={{ opacity: 0, y: -10 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.22, ease: SKY_EASE }}
                      className={`flex flex-wrap items-center justify-between gap-3 border-b border-[var(--sky-border)] px-5 py-3 text-xs last:border-b-0 ${
                        fresh && rescue ? "sky-canopy-flash" : ""
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        {rescue ? (
                          <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full bg-orange-50 text-orange-600 ${fresh ? "animate-parachute-open" : ""}`}>
                            <CanopyIcon className="h-4 w-4" />
                          </span>
                        ) : (
                          <span className="grid h-6 w-6 shrink-0 place-items-center">
                            <span className="h-1.5 w-1.5 rounded-full bg-zinc-400" />
                          </span>
                        )}
                        <span className="font-mono font-semibold text-zinc-900">{ev.kind}</span>
                        {ev.identity && (
                          <span className="rounded-md bg-zinc-100 px-2 py-0.5 font-mono text-zinc-700">{ev.identity}</span>
                        )}
                        <span className="text-zinc-600">mode={ev.mode}</span>
                        {ev.reason && <span className="max-w-md truncate text-zinc-700">— {ev.reason}</span>}
                      </div>
                      <div className="text-[11px] tabular-nums text-zinc-600">
                        {ev.latencyMs ? `${ev.latencyMs}ms · ` : ""}
                        {new Date(ev.timestamp).toLocaleTimeString()}
                      </div>
                    </motion.div>
                  );
                })}
              </AnimatePresence>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/* Tiny canopy glyph for rescue rows (orange is reserved for rescues) */
function CanopyIcon({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path d="M3 11 C4 5, 20 5, 21 11 Q16.5 9, 12 11 Q7.5 9, 3 11 Z" fill="currentColor" />
      <path d="M4 11 L12 19 M9 10.2 L12 19 M15 10.2 L12 19 M20 11 L12 19" stroke="currentColor" strokeWidth="1.2" fill="none" />
      <rect x="10" y="18" width="4" height="3.5" rx="1" fill="currentColor" />
    </svg>
  );
}
