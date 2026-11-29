"use client";

import React, { useState } from "react";
import { Send } from "lucide-react";
import { SkyButton, SkyDrawer } from "@/components/ui/sky";
import { parachuteFetch } from "@/lib/parachuteAuth";

interface Turn {
  id: string;
  question: string;
  reply: string;
  aiLabel?: string;
  blocked?: boolean;
  approvalUrl?: string;
}

const SUGGESTIONS = ["What needs my approval?", "How many users did Parachute save?", "Raise exposure to 50%"];

export function JumpmasterDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);

  const ask = async (message: string) => {
    const m = message.trim();
    if (!m || busy) return;
    setBusy(true);
    try {
      const res = await parachuteFetch("/api/parachute/agent/chat", {
        method: "POST",
        body: JSON.stringify({ message: m }),
      });
      const j = await res.json().catch(() => ({}));
      setTurns((t) => [
        ...t,
        {
          id: `${Date.now()}`,
          question: m,
          reply:
            j.reply ||
            j.message ||
            (res.status === 401 ? "Sign in to chat with Jumpmaster." : j.error) ||
            "No response.",
          aiLabel: j.aiLabel,
          blocked: Boolean(j.blockedRaiseRisk),
          approvalUrl: j.approvalUrl,
        },
      ]);
      setInput("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <SkyDrawer open={open} title="Jumpmaster chat" onClose={onClose}>
      <div className="flex h-full flex-col gap-4">
        <p className="text-xs text-[var(--sky-muted)]">
          AI writes · math decides · humans approve. Jumpmaster can explain and propose; raising exposure always needs your passkey.
        </p>
        <div className="flex-1 space-y-3" aria-live="polite" data-testid="jumpmaster-chat-log">
          {turns.length === 0 && (
            <div className="flex flex-wrap gap-2">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => ask(s)}
                  className="sky-press rounded-full border border-[var(--sky-border)] px-3 py-1.5 text-xs hover:border-[var(--sky-border-strong)] hover:bg-[var(--sky-surface-muted)] focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
                >
                  {s}
                </button>
              ))}
            </div>
          )}
          {turns.map((t) => (
            <div key={t.id} className="space-y-1.5 text-xs">
              <div className="ml-auto w-fit max-w-[90%] rounded-2xl rounded-br-md bg-sky-600 px-3 py-2 text-white">
                {t.question}
              </div>
              <div className="max-w-[95%] rounded-2xl rounded-bl-md border border-[var(--sky-border)] bg-[var(--sky-surface-muted)] px-3 py-2">
                {t.blocked && <div className="mb-1 font-semibold text-amber-700">Needs your passkey</div>}
                <div className="whitespace-pre-wrap">{t.reply}</div>
                {t.aiLabel && <div className="mt-1 text-[11px] text-[var(--sky-muted)]">{t.aiLabel}</div>}
                {t.approvalUrl && (
                  <a className="mt-1 inline-block font-semibold text-sky-700 underline" href={t.approvalUrl}>
                    Open approval
                  </a>
                )}
              </div>
            </div>
          ))}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void ask(input);
          }}
          className="flex gap-2"
        >
          <input
            aria-label="Message Jumpmaster"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about a release…"
            className="min-w-0 flex-1 rounded-lg border border-[var(--sky-border)] bg-[var(--sky-surface)] px-3 py-2 text-sm outline-none transition-colors focus:border-sky-500/60 focus-visible:ring-2 focus-visible:ring-sky-500/40"
          />
          <SkyButton type="submit" variant="primary" disabled={busy || !input.trim()} aria-label="Send message">
            <Send className="h-4 w-4" />
          </SkyButton>
        </form>
      </div>
    </SkyDrawer>
  );
}
