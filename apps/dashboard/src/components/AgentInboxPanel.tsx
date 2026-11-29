"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  MessageSquare,
  Send,
  ShieldAlert,
  Sparkles,
  Terminal,
  ThumbsDown,
  ThumbsUp,
  XCircle,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/primitives";
import { PasskeyStepUpModal, type StepUpRequest } from "@/components/PasskeyStepUpModal";
import { fetchParachuteSession, parachuteFetch, type ParachuteSessionUser } from "@/lib/parachuteAuth";

interface AgentProposalView {
  id: string;
  flag: string;
  kind:
  | "setup_shadow"
  | "mark_noise"
  | "draft_fix"
  | "go_live"
  | "release"
  | "cleanup_pr"
  | "budget_request"
  | "raise_exposure";
  title: string;
  reason: string;
  evidenceSummary: string;
  targetMode?: "off" | "shadow" | "live" | "released";
  noisePath?: string;
  draftPrUrl?: string;
  requiresConfirmationToken: boolean;
  status: "pending" | "approved" | "rejected" | "executed";
  approvalUrl?: string;
  aiSummary?: string;
  aiLabel?: string;
  confidence?: {
    level: "certain" | "statistical" | "abstain";
    basis: string;
    sampleSize: number;
  };
  feedback?: "up" | "down";
  createdAt: string;
  resolvedAt?: string;
  resolvedBy?: string;
}

interface AgentPlanCardView {
  id: string;
  flag: string;
  source: string;
  prNumber?: number;
  title: string;
  proposedMode: string;
  shadowKind: string;
  sideEffects: string;
  reasons: string[];
  codemodFiles?: Array<{ path: string; content: string; summary: string }>;
  functions?: Array<{ functionName: string; filePath: string; sideEffects: string; commitPointHint?: string }>;
  draftPr?: { number?: number; url?: string; branch: string; draft: boolean };
  status: string;
  aiSummary?: string;
  aiLabel?: string;
  confidence?: {
    level: "certain" | "statistical" | "abstain";
    basis: string;
    sampleSize: number;
  };
  feedback?: "up" | "down";
  createdAt: string;
}

interface AgentActivityView {
  id: string;
  timestamp: string;
  flag: string;
  stepType: string;
  what: string;
  why: string;
  evidence?: string;
  flagsmithCliCommand?: string;
  actor: string;
  model?: string;
  cached?: boolean;
  budgetStatus?: "inside_budget" | "needs_human" | "lower_risk";
  feedback?: "up" | "down";
}

interface AgentTimeSavedView {
  agentSteps: number;
  humanClicks: number;
  estimatedHumanMinutesSaved: number;
  humanSecondsSpent: number;
  summaryText: string;
}

interface AgentInboxResponse {
  plans: AgentPlanCardView[];
  proposals: AgentProposalView[];
  activity: AgentActivityView[];
  aiUsageSummary?: { totalCalls: number; totalTokensEstimate: number; estimatedCostUsd: number };
  timeSaved: AgentTimeSavedView;
  lastLlmUsed?: { model: string | null; provider: string | null; cached: boolean; label: string } | null;
}

interface ChatTurn {
  id: string;
  question: string;
  reply: string;
  aiDraft?: string | null;
  aiLabel?: string;
  blockedRaiseRisk?: boolean;
  approvalUrl?: string;
}

export function AgentInboxPanel({ flag }: { flag?: string }) {
  const [data, setData] = useState<AgentInboxResponse | null>(null);
  const [sessionUser, setSessionUser] = useState<ParachuteSessionUser | null>(null);
  const [stepUpState, setStepUpState] = useState<{
    proposal: AgentProposalView;
    request: StepUpRequest;
  } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chatInput, setChatInput] = useState("");
  const [chatBusy, setChatBusy] = useState(false);
  const [chatHistory, setChatHistory] = useState<ChatTurn[]>([]);

  const load = useCallback(async () => {
    try {
      const endpoint = flag
        ? `/api/parachute/agent/releases/${encodeURIComponent(flag)}`
        : "/api/parachute/agent/inbox";
      const [res, sess] = await Promise.all([
        fetch(endpoint, { cache: "no-store" }),
        fetchParachuteSession(),
      ]);
      setSessionUser(sess.user);
      if (!res.ok) return;
      const json = await res.json();
      setData({
        plans: Array.isArray(json.plans) ? json.plans : [],
        proposals: Array.isArray(json.proposals) ? json.proposals : [],
        activity: Array.isArray(json.activity) ? json.activity : [],
        timeSaved: json.timeSaved || {
          agentSteps: 0,
          humanClicks: 0,
          estimatedHumanMinutesSaved: 0,
          humanSecondsSpent: 0,
          summaryText: "Agent did 0 steps · you did 0 clicks (~0 s)",
        },
        lastLlmUsed: json.lastLlmUsed ?? null,
      });
    } catch {
      // ignore offline
    }
  }, [flag]);

  useEffect(() => {
    load();
    const onSess = () => load();
    window.addEventListener("parachute-session-changed", onSess);
    const timer = setInterval(load, 2000);
    return () => {
      window.removeEventListener("parachute-session-changed", onSess);
      clearInterval(timer);
    };
  }, [load]);

  const handleWatchNow = async () => {
    if (!flag) return;
    setBusyId("watch-now");
    setError(null);
    try {
      const res = await parachuteFetch(`/api/parachute/agent/releases/${encodeURIComponent(flag)}/watch`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || "Failed running Agent Watch.");
      } else {
        await load();
      }
    } catch (e: any) {
      setError(e?.message || "Watch failed");
    } finally {
      setBusyId(null);
    }
  };

  const handleApproveClick = async (prop: AgentProposalView) => {
    setError(null);
    if (prop.requiresConfirmationToken) {
      const targetMode = (prop.targetMode || (prop.kind === "setup_shadow" ? "shadow" : prop.kind === "go_live" ? "live" : "released")) as "off" | "shadow" | "live" | "released";
      const req: StepUpRequest =
        prop.kind === "setup_shadow"
          ? {
            flag: prop.flag,
            action: "setup_shadow",
            targetMode: "shadow",
            title: `Approve Setup Shadow · ${prop.flag}`,
            previewSummary: prop.evidenceSummary || prop.reason,
          }
          : {
            flag: prop.flag,
            action: "settings_patch",
            targetMode,
            settings: { mode: targetMode },
            title: `Passkey Approve · ${prop.title}`,
            previewSummary: prop.evidenceSummary || prop.reason,
          };
      setStepUpState({ proposal: prop, request: req });
      return;
    }

    setBusyId(prop.id);
    try {
      const res = await parachuteFetch(
        `/api/parachute/agent/releases/${encodeURIComponent(prop.flag)}/proposals/${encodeURIComponent(prop.id)}/approve`,
        {
          method: "POST",
          body: JSON.stringify({}),
        }
      );
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || "Could not approve proposal.");
      } else {
        await load();
      }
    } catch (e: any) {
      setError(e?.message || "Failed approving proposal");
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (prop: AgentProposalView) => {
    setBusyId(prop.id);
    setError(null);
    try {
      const res = await parachuteFetch(
        `/api/parachute/agent/releases/${encodeURIComponent(prop.flag)}/proposals/${encodeURIComponent(prop.id)}/reject`,
        {
          method: "POST",
          body: JSON.stringify({}),
        }
      );
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || "Failed rejecting proposal.");
      } else {
        await load();
      }
    } catch (e: any) {
      setError(e?.message || "Reject failed");
    } finally {
      setBusyId(null);
    }
  };

  const handleChatSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const message = chatInput.trim();
    if (!message || chatBusy) return;
    setChatBusy(true);
    setError(null);
    try {
      const res = await parachuteFetch("/api/parachute/agent/chat", {
        method: "POST",
        body: JSON.stringify({ message, ...(flag ? { flag } : {}) }),
      });
      const json = await res.json();
      setChatHistory((prev) => [
        {
          id: `${Date.now()}`,
          question: message,
          reply: json.reply || json.message || json.error || "No response",
          aiDraft: json.aiDraft,
          aiLabel: json.aiLabel,
          blockedRaiseRisk: Boolean(json.blockedRaiseRisk),
          approvalUrl: json.approvalUrl,
        },
        ...prev,
      ]);
      setChatInput("");
      await load();
    } catch (err: any) {
      setError(err?.message || "Agent chat failed");
    } finally {
      setChatBusy(false);
    }
  };

  const handleFeedback = async (targetId: string, itemFlag: string, rating: "up" | "down", note?: string) => {
    setError(null);
    try {
      const res = await parachuteFetch("/api/parachute/agent/feedback", {
        method: "POST",
        body: JSON.stringify({ targetId, flag: itemFlag, rating, ...(note ? { note } : {}) }),
      });
      if (res.ok) await load();
    } catch {
      // ignore transient feedback errors cleanly
    }
  };

  const pendingProposals = (data?.proposals ?? []).filter((p) => p.status === "pending");
  const resolvedProposals = (data?.proposals ?? []).filter((p) => p.status !== "pending").slice(0, 5);
  const plans = data?.plans ?? [];
  const activity = data?.activity ?? [];
  const timeSaved = data?.timeSaved;

  return (
    <Card className="border-indigo-200/80 dark:border-indigo-500/30">
      <CardHeader className="border-b border-zinc-100 dark:border-slate-800">
        <div className="flex flex-wrap items-center justify-between gap-4 w-full">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-xl bg-indigo-50 dark:bg-indigo-500/15 border border-indigo-200 dark:border-indigo-500/30 flex items-center justify-center">
              <Bot className="h-5 w-5 text-indigo-600 dark:text-indigo-400" />
            </div>
            <div>
              <CardTitle>{flag ? `Jumpmaster · ${flag}` : "Jumpmaster Inbox"}</CardTitle>
              <p className="text-xs text-zinc-500 dark:text-slate-400">
                Workflow agent backed by Flagsmith CLI — plans, explains, proposes; human passkey approves exposure increases.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {timeSaved && (
              <span
                data-testid="agent-time-saved-banner"
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-500/30"
              >
                <Clock className="h-3.5 w-3.5" />
                {timeSaved.summaryText}
              </span>
            )}
            {data?.lastLlmUsed && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium bg-zinc-100 text-zinc-700 dark:bg-slate-800 dark:text-slate-300">
                <Sparkles className="h-3 w-3" />
                {data.lastLlmUsed.model || data.lastLlmUsed.provider || data.lastLlmUsed.label}
              </span>
            )}
            {data?.aiUsageSummary && (
              <span
                data-testid="agent-ai-usage-badge"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-mono bg-zinc-100 text-zinc-700 dark:bg-slate-800 dark:text-slate-300"
              >
                {data.aiUsageSummary.totalCalls} AI calls · {data.aiUsageSummary.totalTokensEstimate} tok · $0.00
              </span>
            )}
            {flag && (
              <button
                type="button"
                disabled={busyId === "watch-now"}
                onClick={handleWatchNow}
                className="px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-slate-700 text-xs font-semibold text-zinc-800 dark:text-slate-200 hover:bg-zinc-50 dark:hover:bg-slate-800"
              >
                {busyId === "watch-now" ? "Analyzing..." : "Watch & Explain"}
              </button>
            )}
          </div>
        </div>
      </CardHeader>

      <CardContent className="p-6 space-y-6">
        {error && (
          <div className="rounded-lg border border-red-300 bg-red-50 dark:border-red-500/40 dark:bg-red-500/10 px-4 py-2.5 text-sm text-red-800 dark:text-red-300 flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {error}
          </div>
        )}

        <PasskeyStepUpModal
          request={stepUpState?.request ?? null}
          user={sessionUser}
          onClose={() => setStepUpState(null)}
          onVerified={async ({ challengeId, response, overrideReason }) => {
            if (!stepUpState) return;
            const res = await parachuteFetch(
              `/api/parachute/agent/releases/${encodeURIComponent(stepUpState.proposal.flag)}/proposals/${encodeURIComponent(stepUpState.proposal.id)}/approve`,
              {
                method: "POST",
                body: JSON.stringify({
                  passkeyAssertion: { challengeId, response },
                  ...(overrideReason ? { overrideReason } : {}),
                }),
              }
            );
            const json = await res.json();
            if (!res.ok) throw new Error(json.error || "Could not execute approved proposal.");
            await load();
          }}
        />

        {/* Pending Proposals & Plan Cards */}
        {(pendingProposals.length > 0 || plans.length > 0) && (
          <div className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-slate-400">
              Pending Proposals &amp; Release Plans ({pendingProposals.length})
            </h3>
            <div className="space-y-3">
              {pendingProposals.map((prop) => (
                <div
                  key={prop.id}
                  data-testid={`agent-proposal-${prop.kind}`}
                  className="rounded-xl border border-zinc-200 dark:border-slate-800 bg-zinc-50/70 dark:bg-slate-900/60 p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4"
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/releases/${encodeURIComponent(prop.flag)}`}
                        className="font-mono text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                      >
                        {prop.flag}
                      </Link>
                      <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 dark:bg-indigo-500/20 dark:text-indigo-300">
                        {prop.kind}
                      </span>
                      {prop.requiresConfirmationToken && (
                        <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                          Human token required
                        </span>
                      )}
                      {prop.confidence && (
                        <span
                          data-testid={`proposal-confidence-${prop.confidence.level}`}
                          title={prop.confidence.basis}
                          className={`text-[10px] font-mono font-semibold px-2 py-0.5 rounded-full ${
                            prop.confidence.level === "certain"
                              ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300"
                              : prop.confidence.level === "statistical"
                                ? "bg-sky-100 text-sky-800 dark:bg-sky-500/20 dark:text-sky-300"
                                : "bg-zinc-200 text-zinc-800 dark:bg-slate-800 dark:text-slate-300"
                          }`}
                        >
                          {prop.confidence.level} (n={prop.confidence.sampleSize})
                        </span>
                      )}
                    </div>
                    <div className="text-sm font-semibold text-zinc-900 dark:text-white">
                      {prop.title}
                    </div>
                    <p className="text-xs text-zinc-700 dark:text-slate-300">{prop.reason}</p>
                    <p className="text-xs text-zinc-500 dark:text-slate-400 font-mono break-all">
                      Evidence: {prop.evidenceSummary}
                    </p>
                    {prop.draftPrUrl && (
                      <div className="text-xs text-indigo-600 dark:text-indigo-400">
                        Draft PR (never auto-merged):{" "}
                        <a href={prop.draftPrUrl} target="_blank" rel="noreferrer" className="underline">
                          {prop.draftPrUrl}
                        </a>
                      </div>
                    )}
                    {prop.aiSummary && (
                      <div className="mt-1.5 rounded-lg border border-zinc-200 dark:border-slate-700 bg-white dark:bg-slate-950/70 p-2.5 text-xs text-zinc-700 dark:text-slate-300">
                        <span className="font-semibold text-amber-700 dark:text-amber-400 mr-1.5">
                          [{prop.aiLabel || "AI draft, may be wrong"}]
                        </span>
                        {prop.aiSummary}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {prop.kind === "budget_request" ? (
                      <Link
                        href={`/releases/${encodeURIComponent(prop.flag)}?approve_budget=1`}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold transition-colors"
                      >
                        <ShieldAlert className="h-3.5 w-3.5" />
                        Review &amp; Sign Budget
                      </Link>
                    ) : (
                      <button
                        type="button"
                        disabled={busyId === prop.id}
                        onClick={() => handleApproveClick(prop)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Approve
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busyId === prop.id}
                      onClick={() => handleReject(prop)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-slate-700 hover:bg-zinc-100 dark:hover:bg-slate-800 text-zinc-700 dark:text-slate-300 text-xs font-semibold transition-colors"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      Reject
                    </button>
                  </div>
                </div>
              ))}

              {plans.slice(0, 3).map((plan) => (
                <div
                  key={plan.id}
                  className="rounded-xl border border-zinc-200/80 dark:border-slate-800 p-3.5 text-xs space-y-1 bg-white dark:bg-slate-950/40"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-zinc-900 dark:text-white">
                      Plan Card: <span className="font-mono">{plan.flag}</span> ({plan.source}
                      {plan.prNumber ? ` #${plan.prNumber}` : ""})
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-zinc-100 dark:bg-slate-800 text-zinc-700 dark:text-slate-300 font-medium">
                      sideEffects={plan.sideEffects} · shadowKind={plan.shadowKind} · {plan.status}
                    </span>
                  </div>
                  <div className="text-zinc-600 dark:text-slate-400">
                    {plan.reasons.join(" · ")}
                  </div>
                  {plan.draftPr && (
                    <div className="text-indigo-600 dark:text-indigo-400">
                      Wrapper Draft PR #{plan.draftPr.number}: {plan.draftPr.url}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {resolvedProposals.length > 0 && pendingProposals.length === 0 && (
          <div className="text-xs text-zinc-500 dark:text-slate-400">
            Latest proposal decision: <span className="font-semibold">{resolvedProposals[0].title}</span> —{" "}
            {resolvedProposals[0].status} by {resolvedProposals[0].resolvedBy || "human"}
          </div>
        )}

        {/* Interactive Agent Chat Box */}
        <div className="space-y-2.5 pt-2 border-t border-zinc-100 dark:border-slate-800">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-slate-400">
            <MessageSquare className="h-3.5 w-3.5" />
            Ask Jumpmaster (grounded in deterministic brain &amp; CLI log)
          </div>
          <form onSubmit={handleChatSubmit} className="flex gap-2">
            <input
              type="text"
              aria-label="Ask Jumpmaster"
              placeholder='e.g. "why did you stop pricing_v2?"'
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              className="flex-1 px-3.5 py-2 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-zinc-900 dark:text-white"
            />
            <button
              type="submit"
              disabled={chatBusy || !chatInput.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold transition-colors"
            >
              <Send className="h-3.5 w-3.5" />
              {chatBusy ? "Asking..." : "Ask"}
            </button>
          </form>

          {chatHistory.length > 0 && (
            <div data-testid="agent-chat-history" className="space-y-2 pt-1">
              {chatHistory.slice(0, 4).map((turn) => (
                <div
                  key={turn.id}
                  className={`rounded-xl border p-3 text-xs space-y-1 ${turn.blockedRaiseRisk
                    ? "border-amber-300 bg-amber-50/70 dark:border-amber-500/40 dark:bg-amber-500/10"
                    : "border-zinc-200 dark:border-slate-800 bg-zinc-50/70 dark:bg-slate-900/50"
                    }`}
                >
                  <div className="font-semibold text-zinc-900 dark:text-white">
                    You: {turn.question}
                  </div>
                  <div className="text-zinc-700 dark:text-slate-300 flex items-start gap-1.5">
                    {turn.blockedRaiseRisk && (
                      <ShieldAlert className="h-3.5 w-3.5 text-amber-600 shrink-0 mt-0.5" />
                    )}
                    <span>{turn.reply}</span>
                  </div>
                  {turn.aiDraft && (
                    <div className="text-zinc-600 dark:text-slate-400">
                      <span className="font-semibold text-amber-700 dark:text-amber-400 mr-1">
                        [{turn.aiLabel || "AI draft, may be wrong"}]
                      </span>
                      {turn.aiDraft}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Agent Activity Feed (what, why, evidence, exact Flagsmith CLI command) */}
        <div className="space-y-2.5 pt-2 border-t border-zinc-100 dark:border-slate-800">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-slate-400">
            Activity Feed ({activity.length})
          </h3>
          {activity.length === 0 ? (
            <p className="text-xs text-zinc-500 dark:text-slate-400">
              No agent activity recorded yet. Run <code className="font-mono">parachute agent plan</code> or trigger{" "}
              <code className="font-mono">POST /api/parachute/agent/plan</code> to inspect a PR or diff.
            </p>
          ) : (
            <div data-testid="agent-activity-feed" className="space-y-2 max-h-96 overflow-y-auto pr-1">
              {activity.slice(0, 20).map((entry) => (
                <div
                  key={entry.id}
                  className="rounded-xl border border-zinc-200/80 dark:border-slate-800 bg-white dark:bg-slate-950/60 p-3.5 text-xs space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-slate-800 font-semibold text-zinc-800 dark:text-slate-200 uppercase text-[10px]">
                        {entry.stepType}
                      </span>
                      <Link
                        href={`/releases/${encodeURIComponent(entry.flag)}`}
                        className="font-mono font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                      >
                        {entry.flag}
                      </Link>
                      <span className="text-zinc-500 dark:text-slate-400">by {entry.actor}</span>
                      {entry.model && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-100 text-purple-800 dark:bg-purple-500/20 dark:text-purple-300">
                          {entry.model}{entry.cached ? " (cached)" : ""}
                        </span>
                      )}
                      {entry.budgetStatus === "inside_budget" && (
                        <span
                          data-testid="badge-inside-budget"
                          className="text-[10px] px-2 py-0.5 rounded-full font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300"
                        >
                          inside budget (did it alone)
                        </span>
                      )}
                      {entry.budgetStatus === "needs_human" && (
                        <span
                          data-testid="badge-needs-human"
                          className="text-[10px] px-2 py-0.5 rounded-full font-semibold bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300"
                        >
                          needs you 🔐
                        </span>
                      )}
                      {entry.budgetStatus === "lower_risk" && (
                        <span
                          data-testid="badge-lower-risk"
                          className="text-[10px] px-2 py-0.5 rounded-full font-semibold bg-sky-100 text-sky-800 dark:bg-sky-500/20 dark:text-sky-300"
                        >
                          lowered risk
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] text-zinc-400 tabular-nums flex items-center gap-1.5">
                      <button
                        type="button"
                        aria-label="Helpful"
                        onClick={() => handleFeedback(entry.id, entry.flag, "up", entry.what)}
                        className={`p-1 rounded hover:bg-zinc-100 dark:hover:bg-slate-800 ${
                          entry.feedback === "up" ? "text-emerald-600" : ""
                        }`}
                      >
                        <ThumbsUp className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        aria-label="Not helpful"
                        onClick={() => handleFeedback(entry.id, entry.flag, "down", entry.what)}
                        className={`p-1 rounded hover:bg-zinc-100 dark:hover:bg-slate-800 ${
                          entry.feedback === "down" ? "text-red-600" : ""
                        }`}
                      >
                        <ThumbsDown className="h-3 w-3" />
                      </button>
                      {new Date(entry.timestamp).toLocaleTimeString()}
                    </span>
                  </div>

                  <div className="font-medium text-zinc-900 dark:text-white">{entry.what}</div>
                  <div className="text-zinc-600 dark:text-slate-400">
                    <span className="font-semibold">Why:</span> {entry.why}
                  </div>
                  {entry.evidence && (
                    <div className="text-zinc-600 dark:text-slate-400 break-words">
                      <span className="font-semibold">Evidence:</span> {entry.evidence}
                    </div>
                  )}
                  {entry.flagsmithCliCommand && (
                    <div className="flex items-center gap-1.5 rounded-lg bg-zinc-900 text-zinc-100 dark:bg-black px-2.5 py-1.5 font-mono text-[11px] overflow-x-auto">
                      <Terminal className="h-3 w-3 text-emerald-400 shrink-0" />
                      <span>{entry.flagsmithCliCommand}</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
