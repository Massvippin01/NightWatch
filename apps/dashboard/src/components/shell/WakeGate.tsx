"use client";

import React, { useEffect, useState } from "react";

/**
 * Hosted free tiers sleep. In hosted builds (NEXT_PUBLIC_PARACHUTE_HOSTED=true) poll the core's health through the
 * same-origin proxy and show a friendly screen until it answers. Local builds render children immediately.
 */
const HOSTED = process.env.NEXT_PUBLIC_PARACHUTE_HOSTED === "true";

export function WakeGate({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(!HOSTED);
  const [slow, setSlow] = useState(false);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    if (!HOSTED || ready) return;
    let stop = false;
    const slowTimer = setTimeout(() => !stop && setSlow(true), 2500);
    const ping = async () => {
      while (!stop) {
        try {
          const r = await fetch("/api/parachute/health", { cache: "no-store", signal: AbortSignal.timeout(9000) });
          if (r.ok) {
            if (!stop) setReady(true);
            return;
          }
        } catch {
          /* keep waiting */
        }
        if (stop) return;
        setTries((n) => n + 1);
        await new Promise((res) => setTimeout(res, 3000));
      }
    };
    void ping();
    return () => {
      stop = true;
      clearTimeout(slowTimer);
    };
  }, [ready]);

  if (ready) return <>{children}</>;
  if (!slow) return null;
  return (
    <main className="flex min-h-screen items-center justify-center p-6" data-testid="wake-screen" role="status" aria-live="polite">
      <div className="max-w-md text-center">
        <div className="mx-auto mb-4 h-10 w-10 animate-spin rounded-full border-4 border-sky-500/30 border-t-sky-500" aria-hidden="true" />
        <h1 className="text-xl font-semibold">Waking up the free server (about 1 minute)</h1>
        <p className="mt-2 text-sm text-[var(--sky-muted)]">
          Parachute runs on free hosting that sleeps when nobody is around. This page continues on its own as soon as the core answers.
          {tries > 6 ? " Still starting, thank you for waiting." : ""}
        </p>
      </div>
    </main>
  );
}
