"use client";

import React, { useEffect, useState } from "react";
import { AlertTriangle, ArrowDownRight, ArrowUpRight, Radio, ShieldAlert } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/primitives";
import { AnimatedNumber } from "@/components/AnimatedNumber";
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

const MODE_ORDER: Array<"off" | "shadow" | "live" | "released"> = [
  "off",
  "shadow",
  "live",
  "released",
];

interface RaiseConfirmState {
  targetMode: "off" | "shadow" | "live" | "released";
  confirmationToken: string;
  approver: string;
  summary: string;
  audienceImpact: string;
}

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
  const [sessionMember, setSessionMember] = useState<{
    id: string;
    name: string;
    role: "owner" | "approver" | "viewer";
  }>({ id: "member-alice", name: "Alice", role: "approver" });
  const [confirmState, setConfirmState] = useState<RaiseConfirmState | null>(null);
  const [busyMode, setBusyMode] = useState(false);
  const [modeError, setModeError] = useState<string | null>(null);

  const loadSession = async () => {
    try {
      const res = await fetch("/api/parachute/project-settings", { cache: "no-store" });
      if (!res.ok) return;
      const json = await res.json();
      const ps = json.projectSettings;
      if (ps && Array.isArray(ps.team)) {
        const m = ps.team.find((t: any) => t.id === ps.activeMemberId) || ps.team[0];
        if (m) setSessionMember({ id: m.id, name: m.name, role: m.role });
      }
    } catch {}
  };

  useEffect(() => {
    loadSession();
    const handler = () => loadSession();
    window.addEventListener("parachute-session-changed", handler);
    return () => window.removeEventListener("parachute-session-changed", handler);
  }, []);

  useEffect(() => {
    let closed = false;
    const es = new EventSource(`/api/parachute/releases/${encodeURIComponent(flag)}/stream`);
    es.onopen = () => {
      if (!closed) setSseConnected(true);
    };
    es.addEventListener("snapshot", (ev: MessageEvent) => {
      try {
        const payload = JSON.parse(ev.data);
        if (!closed && Array.isArray(payload.events)) {
          setEvents(payload.events.slice().reverse());
          setSseConnected(true);
        }
      } catch {}
    });
    es.addEventListener("parachute", (ev: MessageEvent) => {
      try {
        const item = JSON.parse(ev.data) as StreamEventItem;
        if (!closed) {
          setEvents((prev) => [item, ...prev].slice(0, 60));
          onReload();
        }
      } catch {}
    });
    es.onerror = () => {
      if (!closed) setSseConnected(false);
    };
    return () => {
      closed = true;
      es.close();
    };
  }, [flag, onReload]);

  const currentIdx = MODE_ORDER.indexOf(currentMode);

  const handleModeClick = async (target: "off" | "shadow" | "live" | "released") => {
    if (target === currentMode || busyMode) return;
    setModeError(null);
    const targetIdx = MODE_ORDER.indexOf(target);

    if (targetIdx < currentIdx) {
      // Lowering risk = 1 click!
      setBusyMode(true);
      try {
        const res = await fetch(`/api/parachute/releases/${encodeURIComponent(flag)}/actions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "lower_mode",
            targetMode: target,
            approver: sessionMember.name,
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

    // Raising risk requires logged-in approver/owner + confirmation summary
    if (sessionMember.role === "viewer") {
      setModeError(
        `Blocked: logged-in user '${sessionMember.name}' has role 'viewer'. Switch to an approver or owner in the top bar to raise risk.`
      );
      return;
    }
    setBusyMode(true);
    try {
      const res = await fetch(`/api/parachute/releases/${encodeURIComponent(flag)}/confirmations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          approver: sessionMember.name,
          action: "promote",
          targetMode: target,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setModeError(json.error || "Could not prepare risk-raising confirmation");
      } else {
        setConfirmState({
          targetMode: target,
          confirmationToken: json.confirmationToken,
          approver: json.approver || sessionMember.name,
          summary: json.summary,
          audienceImpact: json.audienceImpact,
        });
      }
    } finally {
      setBusyMode(false);
    }
  };

  const confirmPromote = async () => {
    if (!confirmState) return;
    setBusyMode(true);
    setModeError(null);
    try {
      const res = await fetch(`/api/parachute/releases/${encodeURIComponent(flag)}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "promote",
          targetMode: confirmState.targetMode,
          approver: confirmState.approver,
          confirmationToken: confirmState.confirmationToken,
        }),
      });
      const json = await res.json();
      if (!res.ok) setModeError(json.error || "Failed confirming promotion");
      else {
        setConfirmState(null);
        await onReload();
      }
    } finally {
      setBusyMode(false);
    }
  };

  const latestCatch = events.find((e) => e.parachuteOpened) || null;
  const catchCount = events.filter((e) => e.parachuteOpened).length;

  return (
    <div className="space-y-6">
      {/* 4 Live Counters */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4" data-testid="live-four-counters">
        <Card>
          <CardContent className="p-5">
            <div className="text-xs font-medium text-zinc-600 dark:text-slate-400">Users Saved</div>
            <div className="mt-1 text-3xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
              <AnimatedNumber value={metrics.usersSaved} />
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-5">
            <div className="text-xs font-medium text-zinc-600 dark:text-slate-400">Users Harmed</div>
            <div
              className={`mt-1 text-3xl font-bold tabular-nums ${
                metrics.usersHarmed > 0 ? "text-red-700 dark:text-red-400" : "text-zinc-950 dark:text-white"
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
            <div className="text-xs font-medium text-zinc-600 dark:text-slate-400">Next Executions</div>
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
              <CardTitle>Mode Switcher (Asymmetric Control)</CardTitle>
              <p className="text-xs text-zinc-600 dark:text-slate-400 mt-0.5">
                Lowering risk applies in 1 click. Raising risk requires a logged-in approver ({sessionMember.name} ·{" "}
                <span className="font-mono">{sessionMember.role}</span>) and confirmation summary.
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
                  className={`px-3.5 py-2.5 rounded-xl border text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                    isCurrent
                      ? "bg-zinc-900 text-white border-zinc-900 dark:bg-white dark:text-zinc-900"
                      : isLower
                      ? "border-emerald-300 dark:border-emerald-500/40 bg-emerald-50/50 dark:bg-emerald-500/10 hover:bg-emerald-100/70 dark:hover:bg-emerald-500/20 text-emerald-950 dark:text-emerald-200"
                      : "border-zinc-200 dark:border-slate-700 hover:bg-zinc-50 dark:hover:bg-slate-800 text-zinc-800 dark:text-slate-200"
                  }`}
                >
                  <div className="flex items-center justify-between font-mono text-xs font-bold uppercase">
                    <span>{m}</span>
                    {isLower && <ArrowDownRight className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />}
                    {isRaise && <ArrowUpRight className="h-3.5 w-3.5 text-amber-500" />}
                  </div>
                  <div className="text-[11px] opacity-80 mt-0.5">
                    {isCurrent
                      ? "Current active"
                      : isLower
                      ? "1-click lower risk"
                      : sessionMember.role === "viewer"
                      ? "Requires approver"
                      : "Needs confirmation"}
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

          {confirmState && (
            <div
              data-testid="live-mode-confirmation"
              className="rounded-xl border border-amber-300 bg-amber-50 dark:border-amber-500/40 dark:bg-amber-500/10 p-4 space-y-3"
            >
              <div className="text-sm font-semibold text-amber-950 dark:text-amber-200">
                Confirm Promotion ({currentMode} → {confirmState.targetMode}) — What changes, for whom
              </div>
              <p className="text-xs text-amber-900 dark:text-amber-300">{confirmState.summary}</p>
              <p className="text-xs text-amber-800 dark:text-amber-400">
                Audience: {confirmState.audienceImpact} · Logged-in approver: {confirmState.approver}
              </p>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  disabled={busyMode}
                  onClick={confirmPromote}
                  className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                >
                  Confirm &amp; Push to Flagsmith
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmState(null)}
                  className="px-3 py-2 rounded-lg border border-zinc-300 dark:border-slate-700 text-xs text-zinc-700 dark:text-slate-300"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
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
                className={`h-3 w-3 ${
                  sseConnected ? "text-emerald-500 animate-pulse" : "text-amber-500"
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
                    <span className="text-zinc-500 dark:text-slate-400">mode={ev.mode}</span>
                    {ev.reason && (
                      <span className="text-zinc-700 dark:text-slate-300 truncate max-w-md">
                        — {ev.reason}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-zinc-500 dark:text-slate-400 tabular-nums">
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
