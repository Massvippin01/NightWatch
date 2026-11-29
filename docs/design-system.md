# Parachute Design System — "Sky" (`docs/design-system.md`)

**Sky** is Parachute's UI design system across light (**Daylight**) and dark (**Night-Sky Navy**) themes, showcased live at `/design` (`apps/dashboard/src/app/design/page.tsx`) and implemented in [sky.tsx](file:///C:/Users/massv/Desktop/NightWatch/apps/dashboard/src/components/ui/sky.tsx) + [globals.css](file:///C:/Users/massv/Desktop/NightWatch/apps/dashboard/src/app/globals.css).

## 1. Color & Semantic Tokens

| Token | Daylight (Light) | Night-Sky Navy (Dark) | Usage Rule |
|---|---|---|---|
| `--sky-bg` | `#f6f9fc` | `#070c17` | Page background canvas |
| `--sky-surface` | `#ffffff` | `#0d1526` | Elevated cards & panels |
| `--sky-surface-muted` | `#f1f5f9` | `#131f36` | Subtle wells & headers |
| `--sky-border` | `#dce5f0` | `#1e2d4a` | Hairline 1px borders |
| `--sky-ink` | `#0b1220` | `#f1f5f9` | Primary headings & copy |
| `--sky-muted` | `#475569` | `#94a3b8` | Secondary descriptions |
| `--sky-accent` | `#0284c7` | `#38bdf8` | Primary interactive chrome |
| `--sky-healthy` | `#10b981` | `#34d399` | Healthy & protected states |
| `--sky-needs-you` | `#f59e0b` | `#fbbf24` | Human passkey/budget requests |
| `--sky-canopy` | `#f97316` | `#fb923c` | **Strictly reserved** for parachute rescue events |
| `--sky-harm` | `#ef4444` | `#f87171` | **Strictly reserved** for confirmed real user harm / faults |

## 2. Typography, Spacing & Motion
- **Typography**: `Inter` (`--font-inter`) globally with tabular numerals (`font-feature-settings: "tnum" on, "lnum" on`); monospace strictly for code snippets, CLI commands, and hashes.
- **Spacing**: 8-pt grid (`4px`, `8px`, `12px`, `16px`, `24px`, `32px`).
- **Motion**: `150–250ms` transitions; `@media (prefers-reduced-motion: reduce)` collapses animations to `0.01ms` and switches the user river canvas (`components/viz/FlightViz.tsx`) to a calm static flow view.

## 3. Unified Status Model (`src/lib/statusModel.ts`)
Every release displays one plain-English status everywhere (`Inbox`, `Releases`, `Release Flight Deck`, `/design`):
1. `Protecting`
2. `Shadow testing`
3. `Needs you`
4. `Contained`
5. `Off`
6. `Released`

## 4. Components (`src/components/ui/sky.tsx`)
`Button` (`SkyButton`), `StatusPill` (`SkyStatusPill`), `Card` (`SkyCard`), `Stat` (`SkyStat`), `Tabs` (`SkyTabs`), `Table` (`SkyTable`), `EmptyState` (`SkyEmptyState`), `Toast` (`SkyToastProvider` + Undo), `Modal` (`SkyModal`), `Drawer` (`SkyDrawer`), `CodeBlock` (`SkyCodeBlock` with copy), `Timeline` (`SkyTimeline`), `DiffView` (`SkyDiffView`), `Skeleton` (`SkySkeleton`), `BudgetBar` (`SkyBudgetBar`), `StageBar` (`SkyStageBar`).

## 5. Flight-deck visuals and shell (W4)
- `UserRiver` (canvas, ~30 fps cap, paused when hidden, static frame under reduced motion), `HealthLine` (health, signed exposure steps, rescue markers), `SegmentHeat` (per-trait rescue heat, orange = parachute, never red) in `components/viz/FlightViz.tsx`.
- `DecisionCard` (proof, who moves, confidence, budget, Sign with passkey / Reject), `UnifiedStatusPill`, `statusFromRelease()` for the single status model.
- App shell in `components/shell/`: left nav, project/environment switcher, Ctrl/Cmd+K palette, Ctrl/Cmd+J Jumpmaster drawer, pending-approvals badge, account menu, Judge Mode banner (shown when the core runs with DEMO_MODE), first-run tour.
- Accessibility: dialogs trap focus, close on Escape and restore focus; tabs support arrow keys; every page passes axe WCAG 2 A/AA in both themes (`apps/dashboard/e2e/test_w4_ui.py`). Light-theme primary buttons use sky-700 (5.9:1 with white).
- Screenshots of every page in light and dark (desktop and 390 px) are regenerated into `docs/ui/` by that test.
