# Parachute Design System — "Sky" (`docs/design-system.md`)

**Sky** is Parachute's UI design system: a bright, light-only "sky" theme with a periwinkle primary, showcased live at `/design` (`apps/dashboard/src/app/design/page.tsx`) and implemented in `apps/dashboard/src/components/ui/sky.tsx`, `apps/dashboard/src/app/globals.css` and `apps/dashboard/tailwind.config.ts`.

## 1. Color & Semantic Tokens

| Token | Value | Usage Rule |
|---|---|---|
| `--sky-bg` | `#f4f7fd` | Page background canvas (a faint sky wash sits only at the very top) |
| `--sky-surface` | `#ffffff` | Cards & panels (1px `--sky-border` + soft two-layer shadow) |
| `--sky-surface-muted` | `#eef3fc` | Subtle wells, tracks & headers |
| `--sky-border` | `#e2e8f4` | Hairline 1px borders |
| `--sky-ink` | `#0b1533` | Primary headings & copy |
| `--sky-muted` | `#5b6787` | Secondary descriptions |
| `--sky-accent` | `#3b6cf6` (hover `#2f5be0`, tint `#e8effe`) | Primary buttons & interactive chrome; text links use the darker `sky-700` for AA |
| `--sky-blue` | `#7cc4ff` | Decorative sky only |
| `--sky-healthy` | `#12b76a` | Healthy & protected states |
| `--sky-needs-you` | `#f59e0b` | Human passkey/budget requests |
| `--sky-canopy` | `#ff6b2c` | **Strictly reserved** for parachute rescue moments |
| `--sky-harm` | `#e5484d` | **Strictly reserved** for confirmed real user harm / faults |

Tailwind's `slate`/`zinc` scales are remapped to one cool "mist" scale and `sky` to the periwinkle scale, so every page lands on the same palette. Radius follows hierarchy: panels 20px, rows 14px, inputs/buttons 12px, pills full. Only floating layers (modal, palette, drawer, popovers) get large shadows.

## 2. Typography, Spacing & Motion
- **Typography**: Geist (`geist` package) for UI and body, Geist Mono for code, ids and hashes, Bricolage Grotesque (600-800) only for page titles and big numbers (`.sky-title`, tracking -0.02em). Tabular numerals throughout.
- **Spacing**: 8-pt grid (`4px`, `8px`, `12px`, `16px`, `24px`, `32px`).
- **Motion** (`framer-motion`, app wrapped in `<MotionConfig reducedMotion="user">`): routes fade and rise 8px on entry (`app/template.tsx`), release rows and decisions stagger in once, the sidebar, release tabs and mode switcher use a sliding shared-layout indicator, live states breathe, "Needs you" gets a soft attention ring, new live-stream rows slide in and rescue rows flash canopy orange, the passkey dialog springs in and scans while WebAuthn waits. 150-300ms, ease-out or wobble-free springs. `@media (prefers-reduced-motion: reduce)` collapses CSS animation and the user river (`components/viz/FlightViz.tsx`) draws a calm static frame.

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
- Accessibility: dialogs trap focus, close on Escape and restore focus; tabs support arrow keys; every page passes axe WCAG 2 A/AA (`apps/dashboard/e2e/test_w4_ui.py`). Primary buttons are `#3b6cf6` with white text (4.5:1).
- Screenshots of every page (light, desktop and 390 px) are regenerated into `docs/ui/` by that test.
