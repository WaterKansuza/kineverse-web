# SpaceMotion Design System (`Operate` Mode)

## Aesthetic Direction
- **Primary (Default — Light): Architectural Drafting Studio**
  - Built for technical clarity on lab monitors and bright NCKH presentation projectors.
  - Warm drafting-paper ground (`oklch(0.956 0.009 85)`), crisp off-white surfaces (`oklch(0.985 0.005 85)`), charcoal ink typography, **Technical Cobalt** (`oklch(0.48 0.19 262)`) for primary actions & active controls, and **Dragon Bridge Gold** (`oklch(0.56 0.14 68)`) for model highlights.
- **Secondary (Toggle — Dark): Warm Carbon Graphite**
  - Neutral carbon surfaces (`oklch(0.185 0.005 260)` → `oklch(0.26 0.007 260)`) with zero blue-slate cast.
  - Primary accent shifts to **Dragon Brass Gold** (`oklch(0.76 0.14 78)`) paired with **Steel Blue** (`oklch(0.72 0.13 248)`).
  - Preference persists in `localStorage["spacemotion.theme"]` (`"light"` | `"dark"`) and synchronizes the Three.js fallback lab environment (`DragonScene3D.setTheme`) while leaving Unity WebGL untouched (ADR-0002).

## Typography
- **UI & Vietnamese Prose:** `"Be Vietnam Pro", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`
- **Telemetry, Coordinates, Shortcuts & Percentages:** `"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` with `font-variant-numeric: tabular-nums`.
- **Hierarchy:** Fixed `14px` root scale, `11px` uppercase tracked section headings (`0.07em`), `12px–13px` controls & readouts.

## Layout & Component Rules
- **Topbar (`52px`):** Brand mark + title on the left; passive monospace telemetry strip + separated action group (`Theme`, `Reset`, `Xuất Log`, `Điều khiển`) on the right.
- **3D Viewport:** Uncluttered center; top-left `#stages-card` automatically collapses into a compact summary chip once all 3 stages are ready; top-right groups `#selection-hud` and `#unity-fullscreen` cleanly without magic offsets.
- **Controls Drawer (`#controls-popup`):** Flat sections separated by `1px solid var(--border)` hairlines (no nested cards). Supports pinning (`localStorage["spacemotion.controlsPinned"]`).
- **Iconography:** Unified inline SVG stroke icons (`stroke-width: 1.75`, `currentColor`) — zero emoji or circled-digit glyphs in chrome.
- **Browser Surfaces:** Themed `::selection`, `caret-color`, `:focus-visible` ring, custom scrollbars, range sliders, and checkboxes.
