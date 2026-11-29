"use client";

import React, { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import { fetchParachuteSession, notifySessionChanged, parachuteFetch } from "@/lib/parachuteAuth";

/** On sandbox releases, offers visitors a one-click demo account so mode changes and budgets work. */
export function SandboxAccessBanner({ flag }: { flag: string }) {
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!flag.startsWith("judge_")) return;
    fetchParachuteSession()
      .then((s) => setShow(!s.authenticated))
      .catch(() => {});
  }, [flag]);

  if (!show) return null;

  const signup = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await parachuteFetch("/api/parachute/judge/sandbox/signup", { method: "POST", body: "{}" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
      notifySessionChanged();
      setMsg(`You are @${j.user?.username}. Lowering risk works now; raising it asks for a passkey, bound to that one change.`);
      setShow(false);
      window.location.reload();
    } catch (e: any) {
      setMsg(e?.message || "Could not create a demo account.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-sky-200 bg-sky-50 px-4 py-3" data-testid="sandbox-access-banner">
      <p className="flex items-center gap-2 text-sm text-zinc-800">
        <Sparkles className="h-4 w-4 shrink-0 text-sky-600" aria-hidden="true" />
        <span>
          <b>This is a live sandbox release.</b> To change its mode, sign a budget or approve Jumpmaster, use a one-click demo account. No password.
        </span>
      </p>
      <button
        type="button"
        onClick={() => void signup()}
        disabled={busy}
        data-testid="sandbox-access-signup"
        className="sky-press rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-60"
      >
        {busy ? "Creating..." : "Get a demo account"}
      </button>
      {msg ? <p role="status" className="w-full text-sm text-zinc-700">{msg}</p> : null}
    </div>
  );
}
