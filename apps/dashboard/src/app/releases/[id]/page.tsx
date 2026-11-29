import React from "react";
import { ReleaseDetailView } from "@/components/ReleaseDetailView";
import { SandboxAccessBanner } from "@/components/SandboxAccessBanner";

export default function ReleaseDetailPage({ params }: { params: { id: string } }) {
  return (
    <>
      <SandboxAccessBanner flag={decodeURIComponent(params.id)} />
      <ReleaseDetailView id={params.id} />
    </>
  );
}
