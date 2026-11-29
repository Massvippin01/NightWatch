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
  const [needSignIn, setNeedSignIn] = useState(false);

  const load = useCallback(async () => {
    try {
      const qs = category ? `?category=${encodeURIComponent(category)}` : "";
      const res = await fetch(`/api/parachute/audit${qs}`, { cache: "no-store" });
      setNeedSignIn(res.status === 401 || res.status === 403);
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
      <div className="space-y-2">
        <div className="inline-flex items-center gap-2 text-xs font-medium text-sky-700">
          <FileText className="h-3.5 w-3.5" />
          Compliance &amp; Control Trail
        </div>
        <h1 className="sky-title text-[28px] sm:text-[34px] text-zinc-950">
          Audit log
        </h1>
        <p className="text-sm text-zinc-600">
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
                  ? "bg-zinc-900 text-white border-zinc-900 "
                  : "border-zinc-200 text-zinc-700 hover:bg-zinc-100 "
              }`}
            >
              {c ? c[0].toUpperCase() + c.slice(1) : "All"}
            </button>
          ))}
        </div>

        <div className="relative min-w-[240px]">
          <Search className="h-3.5 w-3.5 text-zinc-600 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            aria-label="Search audit log"
            placeholder="Filter by flag, actor, action..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-8 pr-3 py-1.5 rounded-xl border border-zinc-300 bg-white text-xs text-zinc-900"
          />
        </div>
      </div>

      {entries === null ? (
        <SkeletonCard lines={5} />
      ) : visible.length === 0 ? (
        <Card>
          <CardContent className="py-14 text-center space-y-2">
            <h2 className="text-base font-semibold text-zinc-900">
              {needSignIn ? "Sign in to see the audit log" : "No audit events match this filter"}
            </h2>
            <p className="text-xs text-zinc-600 max-w-md mx-auto">
              Every Flagsmith push, human approval confirmation, quarantine, and key change is recorded here automatically.
            </p>
            {needSignIn && (
              <Link href="/login" className="inline-block pt-2 text-sm font-semibold text-sky-700 hover:underline">
                Sign in
              </Link>
            )}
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
                <tr className="border-b border-zinc-200 text-zinc-600 bg-zinc-50/70">
                  <th className="py-3 px-4 font-semibold">Timestamp</th>
                  <th className="py-3 px-4 font-semibold">Category</th>
                  <th className="py-3 px-4 font-semibold">Flag</th>
                  <th className="py-3 px-4 font-semibold">Actor</th>
                  <th className="py-3 px-4 font-semibold">Action &amp; Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {visible.map((item) => (
                  <tr key={item.id} className="hover:bg-zinc-50/60">
                    <td className="py-3 px-4 whitespace-nowrap tabular-nums text-zinc-600">
                      {new Date(item.timestamp).toLocaleString()}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span className="px-2 py-0.5 rounded-full bg-zinc-100 text-zinc-800 font-semibold uppercase text-[10px]">
                        {item.category}
                      </span>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap font-mono">
                      {item.flag ? (
                        <Link
                          href={`/releases/${encodeURIComponent(item.flag)}`}
                          className="text-sky-700 hover:underline font-semibold"
                        >
                          {item.flag}
                        </Link>
                      ) : (
                        <span className="text-zinc-600">—</span>
                      )}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap text-zinc-800">
                      {item.actor}
                      {item.actorRole ? ` (${item.actorRole})` : ""}
                    </td>
                    <td className="py-3 px-4 text-zinc-700">
                      <span className="font-mono font-semibold text-zinc-900 mr-1.5">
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
