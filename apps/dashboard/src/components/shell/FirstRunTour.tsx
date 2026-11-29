"use client";

import React, { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { SkyButton, SkyModal } from "@/components/ui/sky";

const STEPS = [
  { title: "1. Rehearse", body: "Jumpmaster runs your change on real (or synthetic) traffic in the shadows. Nobody sees it, and every mismatch becomes a test." },
  { title: "2. Release", body: "You sign a budget with your passkey: how many users, which segments, for how long. Inside it Jumpmaster moves step by step. Beyond it, it asks you." },
  { title: "3. Rescue", body: "If the new code still fails, the parachute opens in the same request: that user gets the current version, and the cause is investigated." },
  { title: "Your Inbox", body: "Anything that needs a human lands in the Inbox. Press Ctrl/⌘ K anywhere to jump, and Ctrl/⌘ J to ask Jumpmaster." },
];

const KEY = "parachute-tour-done";

export function FirstRunTour() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);

  useEffect(() => {
    try {
      if (pathname === "/" && !localStorage.getItem(KEY) && !navigator.webdriver) setOpen(true);
    } catch {
      /* storage blocked: skip tour */
    }
  }, [pathname]);

  // Allow a re-run from the palette/anywhere: window.dispatchEvent(new Event("parachute-tour"))
  useEffect(() => {
    const h = () => {
      setStep(0);
      setOpen(true);
    };
    window.addEventListener("parachute-tour", h);
    return () => window.removeEventListener("parachute-tour", h);
  }, []);

  const finish = () => {
    try {
      localStorage.setItem(KEY, "1");
    } catch {
      /* ignore */
    }
    setOpen(false);
  };
  const s = STEPS[step];
  return (
    <SkyModal open={open} title="Welcome to Parachute" onClose={finish}>
      <div data-testid="first-run-tour" className="space-y-4">
        <div className="text-xs font-semibold uppercase tracking-wider text-[var(--sky-muted)]">
          Step {step + 1} of {STEPS.length}
        </div>
        <h3 className="text-lg font-bold">{s.title}</h3>
        <p className="text-sm leading-relaxed text-[var(--sky-muted)]">{s.body}</p>
        <div className="flex items-center justify-between pt-2">
          <SkyButton variant="ghost" onClick={finish}>
            Skip tour
          </SkyButton>
          <SkyButton variant="primary" onClick={() => (step < STEPS.length - 1 ? setStep(step + 1) : finish())}>
            {step < STEPS.length - 1 ? "Next" : "Got it"}
          </SkyButton>
        </div>
      </div>
    </SkyModal>
  );
}
