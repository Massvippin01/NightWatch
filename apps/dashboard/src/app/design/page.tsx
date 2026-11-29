"use client";

import React, { useState } from "react";
import { ShieldCheck, Sparkles } from "lucide-react";
import { DecisionCard } from "@/components/DecisionCard";
import { HealthLine, SegmentHeat, UserRiver, type VizEvent } from "@/components/viz/FlightViz";
import {
  SkyBudgetBar,
  SkyButton,
  SkyCard,
  SkyCodeBlock,
  SkyDiffView,
  SkyDrawer,
  SkyEmptyState,
  SkyModal,
  SkySkeleton,
  SkyStageBar,
  SkyStat,
  SkyStatusPill,
  SkyTable,
  SkyTabs,
  SkyTimeline,
  useSkyToast,
} from "@/components/ui/sky";

const UNIFIED_STATUSES = [
  { label: "Protecting", tone: "green" as const },
  { label: "Shadow testing", tone: "sky" as const },
  { label: "Needs you", tone: "amber" as const },
  { label: "Contained", tone: "orange" as const },
  { label: "Off", tone: "neutral" as const },
  { label: "Released", tone: "green" as const },
];

const NOW = 1_700_000_000_000;
const SAMPLE_EVENTS: VizEvent[] = Array.from({ length: 24 }, (_, i) => ({
  id: `sample-${i}`,
  timestamp: new Date(NOW + i * 30_000).toISOString(),
  kind: i % 7 === 3 ? "regression_recovered" : "execution",
  parachuteOpened: i % 7 === 3,
  traits: { user_type: i % 3 === 0 ? "guest" : "logged_in", platform: i % 2 ? "web" : "ios" },
}));
const SWATCHES = [
  ["--sky-bg", "Background"],
  ["--sky-surface", "Surface"],
  ["--sky-surface-muted", "Surface muted"],
  ["--sky-border", "Border"],
  ["--sky-ink", "Ink"],
  ["--sky-muted", "Muted ink"],
  ["--sky-accent", "Accent"],
  ["--sky-healthy", "Healthy (green)"],
  ["--sky-needs-you", "Needs you (amber)"],
  ["--sky-canopy", "Canopy (safety orange)"],
  ["--sky-harm", "Real harm (red)"],
];

export default function DesignSystemPage() {
  const [tab, setTab] = useState("tokens");
  const [modalOpen, setModalOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const { pushToast } = useSkyToast();

  return (
    <div className="space-y-8">
      <div className="space-y-1.5">
        <span className="text-xs font-semibold uppercase tracking-wider text-sky-700 dark:text-sky-400">
          Design System v1 · Sky
        </span>
        <h1 className="text-3xl font-bold tracking-tight text-[var(--sky-ink)]">
          Sky Component &amp; Token Gallery
        </h1>
        <p className="text-sm text-[var(--sky-muted)]">
          Daylight light mode and night-sky navy dark mode. Safety orange strictly reserved for parachute rescue moments; red strictly for confirmed user harm.
        </p>
      </div>

      <p role="note" className="rounded-xl border border-amber-400/40 bg-amber-500/10 px-4 py-2 text-xs text-amber-950 dark:text-amber-200">
        Every number and event on this page is sample data for design review. Real screens never use it.
      </p>

      {/* Unified 6-Status Model */}
      <SkyCard className="p-5 space-y-3">
        <div className="text-xs font-semibold uppercase tracking-wider text-[var(--sky-muted)]">
          Unified Status Model
        </div>
        <div className="flex flex-wrap gap-2.5">
          {UNIFIED_STATUSES.map((s) => (
            <SkyStatusPill key={s.label} label={s.label} tone={s.tone} />
          ))}
        </div>
      </SkyCard>

      <SkyTabs
        tabs={[
          { id: "tokens", label: "Tokens & Buttons" },
          { id: "telemetry", label: "Flight Deck Components" },
          { id: "overlays", label: "Overlays & Code" },
        ]}
        activeId={tab}
        onSelect={setTab}
      />

      {tab === "tokens" && (
        <div className="space-y-6">
          <SkyCard className="p-5 space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-[var(--sky-muted)]">Color tokens (follow the theme)</div>
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="design-swatches">
              {SWATCHES.map(([v, name]) => (
                <li key={v} className="space-y-1.5 text-xs">
                  <div className="h-10 rounded-lg border border-[var(--sky-border)]" style={{ background: `var(${v})` }} />
                  <div className="font-semibold">{name}</div>
                  <div className="font-mono text-[10px] text-[var(--sky-muted)]">{v}</div>
                </li>
              ))}
            </ul>
          </SkyCard>
          <SkyCard className="p-5 space-y-1.5">
            <div className="text-xs font-semibold uppercase tracking-wider text-[var(--sky-muted)]">Typography</div>
            <p className="text-3xl font-bold tracking-tight">Display 30 / Inter bold</p>
            <p className="text-base">Body 16: plain English first, details one click away.</p>
            <p className="text-xs text-[var(--sky-muted)]">Caption 12 with tabular numbers: 1,234,567 · <code>mono is for code only</code></p>
          </SkyCard>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <SkyStat label="Zero-Harm Releases" value="6 of 6" hint="100% protected" tone="green" />
            <SkyStat label="Users Saved" value={142} hint="In-request fallbacks" tone="orange" />
            <SkyStat label="Decisions Needed" value={1} hint="Awaiting passkey" tone="amber" />
            <SkyStat label="Real Harm" value={0} hint="Confirmed regressions" tone="default" />
          </div>

          <SkyCard className="p-5 space-y-4">
            <div className="text-xs font-semibold uppercase tracking-wider text-[var(--sky-muted)]">
              Buttons
            </div>
            <div className="flex flex-wrap gap-3">
              <SkyButton variant="primary">Primary Action</SkyButton>
              <SkyButton variant="secondary">Secondary</SkyButton>
              <SkyButton variant="canopy">Parachute Rescue</SkyButton>
              <SkyButton variant="ghost">Ghost</SkyButton>
              <SkyButton variant="danger">Stop / Danger</SkyButton>
            </div>
          </SkyCard>

          <SkyTable
            headers={["Flag", "Status", "Exposure", "Users Saved"]}
            rows={[
              ["pc_checkout_v2", <SkyStatusPill key="1" label="Protecting" tone="green" />, "25%", "32"],
              ["pc_pricing_v2", <SkyStatusPill key="2" label="Contained" tone="orange" />, "0% guests", "14"],
              ["pc_shipping_v3", <SkyStatusPill key="3" label="Needs you" tone="amber" />, "0% -> 25%", "0"],
            ]}
          />
        </div>
      )}

      {tab === "telemetry" && (
        <div className="space-y-6">
          <SkyStageBar mode="live" hasPassingProof contained={false} exposurePct={25} />
          <SkyCard className="p-5 space-y-3">
            <div className="text-xs font-semibold text-[var(--sky-muted)]">User river (canvas, throttled, static under reduced motion)</div>
            <UserRiver events={SAMPLE_EVENTS} />
          </SkyCard>
          <div className="grid gap-4 lg:grid-cols-2">
            <SkyCard className="p-5 space-y-3">
              <div className="text-xs font-semibold text-[var(--sky-muted)]">Health line with budget steps and rescue markers</div>
              <HealthLine events={SAMPLE_EVENTS} exposureSteps={[{ t: NOW, pct: 5 }, { t: NOW + 240_000, pct: 25 }, { t: NOW + 480_000, pct: 50 }]} />
            </SkyCard>
            <SkyCard className="p-5 space-y-3">
              <div className="text-xs font-semibold text-[var(--sky-muted)]">Segment heat map</div>
              <SegmentHeat events={SAMPLE_EVENTS} stops={[{ trait: "user_type", value: "guest", active: true }]} />
            </SkyCard>
          </div>
          <DecisionCard
            proposal={{
              id: "sample",
              flag: "checkout_v2",
              kind: "raise_exposure",
              title: "Raise exposure from 25% to 50%",
              reason: "Health held for 10 minutes inside your budget.",
              evidenceSummary: "n=120",
              requiresConfirmationToken: true,
              confidence: { level: "statistical", basis: "SPRT", sampleSize: 120 },
            }}
            release={{ flag: "checkout_v2", exposurePct: 25, latestProof: { passed: true, summaryText: "Proof: 12/12 real cases · 500 synthetic · 0 mismatches" }, activeBudget: { status: "active", spec: { maxExposurePct: 50 } } }}
            busy={false}
            onApprove={() => pushToast({ message: "Sample card: nothing was signed" })}
            onReject={() => pushToast({ message: "Sample card: nothing was rejected" })}
          />
          <SkyCard className="p-5">
            <SkyBudgetBar exposurePct={25} maxPct={50} status="active" />
          </SkyCard>
          <SkyDiffView
            path="$.discount.totalCents"
            currentValue={11699}
            nextValue={99999}
          />
          <SkyCard className="p-5">
            <SkyTimeline
              items={[
                { id: "1", title: "Proof Gate Passed", subtitle: "12/12 real cases · 500 synthetic", timestamp: "09:41:02", tone: "sky" },
                { id: "2", title: "Jumpmaster Stepped to 25%", subtitle: "Inside passkey-signed autonomy budget", timestamp: "09:42:15", tone: "green" },
                { id: "3", title: "Canopy Deployed for guest-42", subtitle: "Fell back to current() in 4ms", timestamp: "09:43:08", tone: "orange" },
              ]}
            />
          </SkyCard>
        </div>
      )}

      {tab === "overlays" && (
        <div className="space-y-6">
          <div className="flex flex-wrap gap-3">
            <SkyButton variant="primary" onClick={() => setModalOpen(true)}>
              Open Modal
            </SkyButton>
            <SkyButton variant="secondary" onClick={() => setDrawerOpen(true)}>
              Open Drawer
            </SkyButton>
            <SkyButton
              variant="secondary"
              onClick={() =>
                pushToast({
                  message: "Ignored volatile field $.requestId",
                  undoLabel: "Undo",
                  onUndo: () => pushToast({ message: "Restored $.requestId compare check" }),
                })
              }
            >
              Show Toast with Undo
            </SkyButton>
          </div>

          <SkyCodeBlock
            label="flagsmith-cli"
            code={`flagsmith api /api/v1/environments/{env}/featurestates/11/ -X PATCH`}
          />

          <SkyEmptyState
            icon={<Sparkles className="h-5 w-5" />}
            title="No decisions need your passkey right now"
            description="Every release is healthy inside its signed budget. Use Jumpmaster to review a PR or connect a new Flagsmith flag."
            action={
              <SkyButton variant="primary" size="sm">
                <ShieldCheck className="h-3.5 w-3.5" /> Connect Flag
              </SkyButton>
            }
          />

          <SkyCard className="p-5 space-y-2">
            <div className="text-xs font-semibold text-[var(--sky-muted)]">Loading Skeletons</div>
            <SkySkeleton className="h-4 w-2/3" />
            <SkySkeleton className="h-4 w-1/2" />
          </SkyCard>
        </div>
      )}

      <SkyModal open={modalOpen} title="Passkey Confirmation Preview" onClose={() => setModalOpen(false)}>
        <p className="text-xs text-[var(--sky-muted)] mb-4">
          Sky modals center over blurred backdrop scrims with Escape and backdrop dismiss.
        </p>
        <div className="flex justify-end gap-2">
          <SkyButton variant="secondary" size="sm" onClick={() => setModalOpen(false)}>
            Close
          </SkyButton>
        </div>
      </SkyModal>

      <SkyDrawer open={drawerOpen} title="Jumpmaster Drawer" onClose={() => setDrawerOpen(false)}>
        <p className="text-xs text-[var(--sky-muted)]">
          Right-aligned slide-over drawer used for ⌘J Jumpmaster chat and inspection details.
        </p>
      </SkyDrawer>
    </div>
  );
}
