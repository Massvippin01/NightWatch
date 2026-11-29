"use client";

import React from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { PageHeader } from "@/components/ui/sky";
import { ReleasesList, useReleases } from "@/components/ReleasesList";

export default function ReleasesPage() {
  const { releases, pendingFlags, reload } = useReleases();
  return (
    <div className="space-y-6">
      <PageHeader
        title="Releases"
        description="Rehearse. Release. Rescue. Every protected change and where it stands."
        actions={
          <Link
            href="/setup"
            className="sky-press inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-sm font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_4px_12px_-4px_rgba(59,108,246,0.45)] hover:bg-sky-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-offset-2"
          >
            <Plus className="h-4 w-4" aria-hidden="true" /> Connect another flag
          </Link>
        }
      />
      <ReleasesList releases={releases} pendingFlags={pendingFlags} reload={reload} />
    </div>
  );
}
