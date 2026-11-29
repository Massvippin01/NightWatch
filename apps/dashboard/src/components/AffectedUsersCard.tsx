"use client";

import React, { useEffect, useState } from "react";
import { Download, Users } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/primitives";

interface AffectedUserRow {
  maskedId: string;
  sawNewVersionAt: string;
  hitError: boolean;
  errorAt?: string;
  errorMessage?: string;
  platform?: string;
  userType?: string;
  country?: string;
}

interface AffectedSegmentGroup {
  trait: string;
  value: string;
  label: string;
  exposedCount: number;
  errorCount: number;
}

interface AffectedUsersReport {
  featureName: string;
  totalNewVersionUsers: number;
  totalErrorUsers: number;
  bySegment: AffectedSegmentGroup[];
  users: AffectedUserRow[];
}

export function AffectedUsersCard({ rolloutId }: { rolloutId: string }) {
  const [data, setData] = useState<AffectedUsersReport | null>(null);
  const [filterMode, setFilterMode] = useState<"errors" | "all">("errors");
  const [loading, setLoading] = useState(true);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const res = await fetch(`/api/rollouts/${encodeURIComponent(rolloutId)}/affected-users`, {
          cache: "no-store",
        });
        const json = await res.json();
        if (!active) return;
        if (res.ok && json.affectedUsers) {
          setData(json.affectedUsers);
          setErrMsg(null);
        } else {
          setErrMsg(json.error || "Unable to load affected users");
        }
      } catch (err: any) {
        if (active) setErrMsg(err?.message || "Unable to load affected users");
      } finally {
        if (active) setLoading(false);
      }
    };
    load();
    const t = setInterval(load, 10000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [rolloutId]);

  const rows = data
    ? (filterMode === "errors" ? data.users.filter((u) => u.hitError) : data.users).slice(0, 50)
    : [];

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <Users className="h-5 w-5 text-zinc-600 dark:text-slate-400" />
          <CardTitle className="text-lg">Affected users</CardTitle>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-zinc-200 dark:border-slate-700 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setFilterMode("errors")}
              className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                filterMode === "errors"
                  ? "bg-zinc-900 text-white dark:bg-slate-100 dark:text-slate-900"
                  : "text-zinc-600 dark:text-slate-300"
              }`}
            >
              Hit error ({data?.totalErrorUsers ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setFilterMode("all")}
              className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                filterMode === "all"
                  ? "bg-zinc-900 text-white dark:bg-slate-100 dark:text-slate-900"
                  : "text-zinc-600 dark:text-slate-300"
              }`}
            >
              Saw new version ({data?.totalNewVersionUsers ?? 0})
            </button>
          </div>
          <a
            href={`/api/rollouts/${encodeURIComponent(rolloutId)}/affected-users?format=csv`}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-zinc-50 dark:hover:bg-slate-800 text-xs font-semibold text-zinc-800 dark:text-slate-200 transition-colors"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </a>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {loading && !data ? (
          <p className="text-sm text-zinc-600 dark:text-slate-400">Loading affected users...</p>
        ) : errMsg && !data ? (
          <p className="text-sm text-zinc-600 dark:text-slate-400">{errMsg}</p>
        ) : data && (
          <>
            {data.bySegment.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {data.bySegment.slice(0, 8).map((seg) => (
                  <div
                    key={`${seg.trait}-${seg.value}`}
                    className={`rounded-lg border px-3 py-1.5 text-xs ${
                      seg.errorCount > 0
                        ? "border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 text-red-900 dark:text-red-200"
                        : "border-zinc-200 dark:border-slate-800 bg-zinc-50 dark:bg-slate-900/60 text-zinc-700 dark:text-slate-300"
                    }`}
                  >
                    <span className="font-semibold">{seg.trait}={seg.value}</span>
                    {" · "}
                    <span>{seg.exposedCount} saw new</span>
                    {" · "}
                    <span className="font-semibold">{seg.errorCount} errors</span>
                  </div>
                ))}
              </div>
            )}

            {rows.length === 0 ? (
              <p className="text-sm text-zinc-600 dark:text-slate-400">
                {filterMode === "errors"
                  ? "No users hit an error on the new version."
                  : "No users have seen the new version yet."}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs sm:text-sm text-left border-collapse">
                  <thead>
                    <tr className="border-b border-zinc-200 dark:border-slate-800 text-zinc-600 dark:text-slate-400">
                      <th className="py-2 pr-3 font-medium">User ID (masked)</th>
                      <th className="py-2 pr-3 font-medium">Segment</th>
                      <th className="py-2 pr-3 font-medium">Status</th>
                      <th className="py-2 font-medium">Error</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-slate-800/80">
                    {rows.map((u, idx) => (
                      <tr key={`${u.maskedId}-${idx}`}>
                        <td className="py-2 pr-3 font-mono text-zinc-800 dark:text-slate-200">
                          {u.maskedId}
                        </td>
                        <td className="py-2 pr-3 text-zinc-600 dark:text-slate-300">
                          {[u.platform, u.userType, u.country].filter(Boolean).join(" · ") || "—"}
                        </td>
                        <td className="py-2 pr-3">
                          {u.hitError ? (
                            <span className="inline-flex px-2 py-0.5 rounded-full text-xs font-semibold bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300">
                              Hit error
                            </span>
                          ) : (
                            <span className="inline-flex px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                              Healthy
                            </span>
                          )}
                        </td>
                        <td className="py-2 text-zinc-600 dark:text-slate-300 truncate max-w-xs">
                          {u.errorMessage || "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
