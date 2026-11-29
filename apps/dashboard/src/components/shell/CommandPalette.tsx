"use client";

import React, { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useDialogA11y } from "@/components/ui/sky";

interface Item {
  id: string;
  label: string;
  hint: string;
  run: () => void;
}

export function CommandPalette({
  open,
  onClose,
  onAskJumpmaster,
  onShortcuts,
}: {
  open: boolean;
  onClose: () => void;
  onAskJumpmaster: () => void;
  onShortcuts: () => void;
}) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const [flags, setFlags] = useState<string[]>([]);
  const ref = useDialogA11y<HTMLDivElement>(open, onClose);

  useEffect(() => {
    if (!open) return;
    setQ("");
    setIdx(0);
    fetch("/api/parachute/releases", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { releases: [] }))
      .then((j) => setFlags((j.releases ?? []).map((r: any) => r.flag)))
      .catch(() => setFlags([]));
  }, [open]);

  const items = useMemo<Item[]>(() => {
    const go = (href: string) => () => {
      onClose();
      router.push(href);
    };
    const base: Item[] = [
      { id: "inbox", label: "Go to Inbox", hint: "g o", run: go("/") },
      { id: "releases", label: "Go to Releases", hint: "g r", run: go("/releases") },
      { id: "runs", label: "Go to Jumpmaster runs", hint: "", run: go("/runs") },
      { id: "explain", label: "Explain a user", hint: "", run: go("/explain-user") },
      { id: "settings", label: "Go to Settings", hint: "g s", run: go("/settings") },
      { id: "setup", label: "Connect a flag", hint: "g c", run: go("/setup") },
      { id: "audit", label: "Open audit log", hint: "g a", run: go("/audit") },
      { id: "design", label: "Open design system", hint: "", run: go("/design") },
      { id: "chat", label: "Ask Jumpmaster", hint: "Ctrl J", run: onAskJumpmaster },
      {
        id: "theme",
        label: "Toggle light / dark",
        hint: "t",
        run: () => {
          const next = !document.documentElement.classList.contains("dark");
          document.documentElement.classList.toggle("dark", next);
          try {
            localStorage.setItem("nw-theme", next ? "dark" : "light");
          } catch {
            /* ignore */
          }
          onClose();
        },
      },
      { id: "keys", label: "Keyboard shortcuts", hint: "?", run: onShortcuts },
    ];
    const rel = flags.map<Item>((f) => ({
      id: `rel-${f}`,
      label: `Open release ${f}`,
      hint: "release",
      run: go(`/releases/${encodeURIComponent(f)}`),
    }));
    return [...base, ...rel];
  }, [flags, router, onClose, onAskJumpmaster, onShortcuts]);

  const shown = items.filter((i) => i.label.toLowerCase().includes(q.trim().toLowerCase()));

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center bg-black/50 p-4 pt-[12vh] backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg overflow-hidden rounded-2xl border border-[var(--sky-border)] bg-[var(--sky-surface)] shadow-2xl"
      >
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-label="Search commands and releases"
          placeholder="Type a command or release name…"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setIdx(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setIdx((i) => Math.min(shown.length - 1, i + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setIdx((i) => Math.max(0, i - 1));
            } else if (e.key === "Enter") {
              e.preventDefault();
              shown[idx]?.run();
            }
          }}
          className="w-full border-b border-[var(--sky-border)] bg-transparent px-4 py-3.5 text-sm outline-none placeholder:text-[var(--sky-muted)]"
        />
        <ul id="palette-list" role="listbox" className="max-h-80 overflow-y-auto p-1.5">
          {shown.length === 0 && (
            <li className="px-3 py-6 text-center text-xs text-[var(--sky-muted)]">No match. Try “releases” or a flag name.</li>
          )}
          {shown.map((it, i) => (
            <li
              key={it.id}
              role="option"
              aria-selected={i === idx}
              onMouseEnter={() => setIdx(i)}
              onClick={it.run}
              className={`flex cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-sm ${
                i === idx ? "bg-sky-500/12 text-sky-900 dark:bg-sky-400/15 dark:text-sky-100" : ""
              }`}
            >
              <span>{it.label}</span>
              {it.hint && <kbd className="rounded bg-[var(--sky-surface-muted)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--sky-muted)]">{it.hint}</kbd>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
