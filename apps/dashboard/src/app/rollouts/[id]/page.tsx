import React from "react";
import { ReleaseDetailView } from "@/components/ReleaseDetailView";

export default function LegacyRolloutDetailPage({ params }: { params: { id: string } }) {
  return <ReleaseDetailView id={params.id} />;
}
