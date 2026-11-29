"use client";

import React, { useEffect, useState } from "react";
import { AlertTriangle, ArrowDownRight, ArrowUpRight, Radio, ShieldAlert } from "lucide-react";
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
      {/* 4 Live Counters */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4" data-testid="live-four-counters">
        <Card>
          <CardContent className="p-5">
            <div className="text-xs font-medium text-zinc-600 dark:text-slate-400">Users saved</div>
            <div className="mt-1 text-3xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
              <AnimatedNumber value={metrics.usersSaved} />
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <div className="text-xs font-medium text-zinc-600 dark:text-slate-400">Users harmed</div>
            <div
              className={`mt-1 text-3xl font-bold tabular-nums ${metrics.usersHarmed > 0 ? "text-red-700 dark:text-red-400" : "text-zinc-950 dark:text-white"
                }`}
            >
              <AnimatedNumber value={metrics.usersHarmed} />
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <div className="text-xs font-medium text-zinc-600 dark:text-slate-400">Quarantined</div>
            <div className="mt-1 text-3xl font-bold tabular-nums text-zinc-950 dark:text-white">
              <AnimatedNumber value={metrics.quarantined} />
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <div className="text-xs font-medium text-zinc-600 dark:text-slate-400">New-code runs</div>
            <div className="mt-1 text-3xl font-bold tabular-nums text-zinc-950 dark:text-white">
              <AnimatedNumber value={metrics.nextExecutions} />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Mode Switcher */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3 w-full">
            <div>
              <CardTitle>Change how it runs</CardTitle>
              <p className="text-xs text-zinc-600 dark:text-slate-400 mt-0.5">
                Lowering risk takes one click. Raising it needs an approver (
                {sessionUser ? `@${sessionUser.username} · ${sessionUser.role}` : "not signed in"}
                ) and a fresh passkey.
              </p>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5" role="group" aria-label="Mode switcher">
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
                  className={`px-3.5 py-2.5 rounded-xl border text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${isCurrent
                      ? "bg-sky-700 text-white border-sky-600 dark:bg-sky-400 dark:text-slate-950 dark:border-sky-400"
                      : isLower
                        ? "border-emerald-300 dark:border-emerald-500/40 bg-emerald-50/50 dark:bg-emerald-500/10 hover:bg-emerald-100/70 dark:hover:bg-emerald-500/20 text-emerald-950 dark:text-emerald-200"
                        : "border-zinc-200 dark:border-slate-700 hover:bg-zinc-50 dark:hover:bg-slate-800 text-zinc-800 dark:text-slate-200"
                    }`}
                >
                  <div className="flex items-center justify-between text-xs font-bold">
                    <span>{MODE_LABEL[m]}</span>
                    {isLower && <ArrowDownRight className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />}
                    {isRaise && <ArrowUpRight className="h-3.5 w-3.5 text-amber-500" />}
                  </div>
                  <div className="text-[11px] opacity-80 mt-0.5">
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
              className="rounded-xl border border-red-300 bg-red-50 dark:border-red-500/40 dark:bg-red-500/10 px-4 py-2.5 text-xs text-red-900 dark:text-red-200 flex items-center gap-2"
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
            <CardTitle>Live SSE Request Stream</CardTitle>
            <span
              data-testid="sse-status-pill"
              className="inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-0.5 rounded-full bg-zinc-100 dark:bg-slate-800 text-zinc-700 dark:text-slate-300"
            >
              <Radio
                className={`h-3 w-3 ${sseConnected ? "text-emerald-500 animate-pulse" : "text-amber-500"
                  }`}
              />
              {sseConnected ? "SSE Connected" : "Connecting SSE..."}
            </span>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {events.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <p className="text-sm font-medium text-zinc-900 dark:text-white">
                Waiting for live SDK traffic on <code className="font-mono">{flag}</code>
              </p>
              <p className="text-xs text-zinc-600 dark:text-slate-400">
                Execute a request wrapped in <code className="font-mono">release(&quot;{flag}&quot;, ...)</code> to watch executions, shadow comparisons, and Parachute openings arrive in real time.
              </p>
            </div>
          ) : (
            <div data-testid="live-sse-stream-list" className="divide-y divide-zinc-100 dark:divide-slate-800/80 max-h-80 overflow-y-auto">
              {events.map((ev) => (
                <div
                  key={ev.id}
                  className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {ev.parachuteOpened ? (
                      <ShieldAlert className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    ) : (
                      <span className="h-2 w-2 rounded-full bg-zinc-400 shrink-0" />
                    )}
                    <span className="font-mono font-semibold text-zinc-900 dark:text-white">
                      {ev.kind}
                    </span>
                    {ev.identity && (
                      <span className="px-2 py-0.5 rounded bg-zinc-100 dark:bg-slate-800 font-mono text-zinc-700 dark:text-slate-300">
                        {ev.identity}
                      </span>
                    )}
                    <span className="text-zinc-600 dark:text-slate-400">mode={ev.mode}</span>
                    {ev.reason && (
                      <span className="text-zinc-700 dark:text-slate-300 truncate max-w-md">
                        — {ev.reason}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-zinc-600 dark:text-slate-400 tabular-nums">
                    {ev.latencyMs ? `${ev.latencyMs}ms · ` : ""}
                    {new Date(ev.timestamp).toLocaleTimeString()}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
