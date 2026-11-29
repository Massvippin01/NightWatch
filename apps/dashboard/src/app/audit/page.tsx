"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { FileText, Search } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, SkeletonCard } from "@/components/ui/primitives";

interface AuditEntry {
  id: string;
  timestamp: string;
  flag?: string;
  category: string;
  action: string;
  actor: string;
  actorRole?: string;
  detail: string;
}

const CATEGORIES = ["", "settings", "escalation", "security", "team", "connect", "agent"] as const;

export default function AuditLogPage() {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [category, setCategory] = useState<string>("");
  const [search, setSearch] = useState("");

  const load = useCallback(async () => {
    try {
      const qs = category ? `?category=${encodeURIComponent(category)}` : "";
      const res = await fetch(`/api/parachute/audit${qs}`, { cache: "no-store" });
      if (!res.ok) {
        setEntries([]);
        return;
      }
      const json = await res.json();
      setEntries(Array.isArray(json.entries) ? json.entries : []);
    } catch {
      setEntries((prev) => prev ?? []);
    }
  }, [category]);

  useEffect(() => {
    load();
    const timer = setInterval(load, 4000);
    return () => clearInterval(timer);
  }, [load]);

  const visible = (entries ?? []).filter((e) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      e.detail.toLowerCase().includes(q) ||
      e.actor.toLowerCase().includes(q) ||
      e.action.toLowerCase().includes(q) ||
      (e.flag || "").toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
          <FileText className="h-3.5 w-3.5" />
          Compliance &amp; Control Trail
        </div>
        <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-zinc-950 dark:text-white">
          Audit Log
        </h1>
        <p className="text-base text-zinc-600 dark:text-slate-400">
          Every settings change, Flagsmith escalation, key rotation, human approval, and agent action.
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by category">
          {CATEGORIES.map((c) => (
            <button
              key={c || "all"}
              type="button"
              onClick={() => setCategory(c)}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
                category === c
                  ? "bg-zinc-900 text-white border-zinc-900 dark:bg-white dark:text-zinc-900"
                  : "border-zinc-200 dark:border-slate-800 text-zinc-700 dark:text-slate-300 hover:bg-zinc-100 dark:hover:bg-slate-800"
              }`}
            >
              {c ? c[0].toUpperCase() + c.slice(1) : "All"}
            </button>
          ))}
        </div>

        <div className="relative min-w-[240px]">
          <Search className="h-3.5 w-3.5 text-zinc-600 dark:text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            aria-label="Search audit log"
            placeholder="Filter by flag, actor, action..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-8 pr-3 py-1.5 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-zinc-900 dark:text-white"
          />
        </div>
      </div>

      {entries === null ? (
        <SkeletonCard lines={5} />
      ) : visible.length === 0 ? (
        <Card>
          <CardContent className="py-14 text-center space-y-2">
            <h2 className="text-base font-semibold text-zinc-900 dark:text-white">
              No audit events match this filter
            </h2>
            <p className="text-xs text-zinc-600 dark:text-slate-400 max-w-md mx-auto">
              Every Flagsmith push, human approval confirmation, quarantine, and key change is recorded here automatically.
            </p>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Recorded Events ({visible.length})</CardTitle>
          </CardHeader>
          <CardContent className="p-0 overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="border-b border-zinc-200 dark:border-slate-800 text-zinc-600 dark:text-slate-400 bg-zinc-50/70 dark:bg-slate-900/50">
                  <th className="py-3 px-4 font-semibold">Timestamp</th>
                  <th className="py-3 px-4 font-semibold">Category</th>
                  <th className="py-3 px-4 font-semibold">Flag</th>
                  <th className="py-3 px-4 font-semibold">Actor</th>
                  <th className="py-3 px-4 font-semibold">Action &amp; Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-slate-800/80">
                {visible.map((item) => (
                  <tr key={item.id} className="hover:bg-zinc-50/60 dark:hover:bg-slate-900/40">
                    <td className="py-3 px-4 whitespace-nowrap tabular-nums text-zinc-600 dark:text-slate-400">
                      {new Date(item.timestamp).toLocaleString()}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span className="px-2 py-0.5 rounded-full bg-zinc-100 dark:bg-slate-800 text-zinc-800 dark:text-slate-200 font-semibold uppercase text-[10px]">
                        {item.category}
                      </span>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap font-mono">
                      {item.flag ? (
                        <Link
                          href={`/releases/${encodeURIComponent(item.flag)}`}
                          className="text-sky-700 dark:text-sky-400 hover:underline font-semibold"
                        >
                          {item.flag}
                        </Link>
                      ) : (
                        <span className="text-zinc-600 dark:text-slate-400">—</span>
                      )}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap text-zinc-800 dark:text-slate-200">
                      {item.actor}
                      {item.actorRole ? ` (${item.actorRole})` : ""}
                    </td>
                    <td className="py-3 px-4 text-zinc-700 dark:text-slate-300">
                      <span className="font-mono font-semibold text-zinc-900 dark:text-white mr-1.5">
                        {item.action}
                      </span>
                      {item.detail}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
