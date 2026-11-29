"use client";

import React from "react";
import Link from "next/link";
import { ReleasesList, useReleases } from "@/components/ReleasesList";

export default function ReleasesPage() {
  const { releases, pendingFlags, reload } = useReleases();
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-3xl font-bold tracking-tight">Releases</h1>
          <p className="text-sm text-[var(--sky-muted)]">Rehearse. Release. Rescue. Every protected change and where it stands.</p>
        </div>
        <Link href="/setup" className="text-sm font-semibold text-sky-700 hover:underline dark:text-sky-300">
          + Connect another flag
        </Link>
      </div>
      <ReleasesList releases={releases} pendingFlags={pendingFlags} reload={reload} />
    </div>
  );
}
