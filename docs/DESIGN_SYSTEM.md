# Design system

The source of truth is `src/renderer/styles/tokens.css` (tokens), `src/renderer/styles/base.css` (primitives) and `src/renderer/icons/Icon.tsx` (icons and the mark). This document records them; if they disagree, the code wins and this file is wrong. Component styles live in `chrome.css`, `pages.css` and `palette.css` and use tokens only.

Direction: editorial minimalism, industrial precision, a little warmth. Calm and exact. See [MOTION.md](MOTION.md) for movement and `DESIGN.md` in the repository root for the working design notes.

## Theme and attributes

The UI sets attributes on `<html>`; tokens react to them.

| Attribute | Values | Effect |
| --- | --- | --- |
| `data-theme` | `dark`, `light` | Colour roles below. From the setting; `system` follows the OS |
| `data-density` | `default`, `compact` | `--row-h` 32px or 28px |
| `data-motion` | `full`, `reduced` | `reduced` sets `--travel: 0` and shortens long durations. From the setting; `system` follows `prefers-reduced-motion` |

`--inset` (canvas outer spacing, 0, 6 or 10 px) is written from settings.

## Colour

Colours are sRGB hex with a role. A colour is chosen by role, never by value. Surfaces get lighter as they rise in dark mode; in light mode they rise toward white and gain a soft shadow.

### Surfaces

| Role | Dark | Light | Use |
| --- | --- | --- | --- |
| `--chrome` | `#151616` | `#efefea` | Sidebar and the frame around the page |
| `--canvas` | `#101111` | `#f7f7f4` | Internal pages, recessed into the frame |
| `--raised` | `#1c1d1d` | `#ffffff` | Field, menu, command center, prompts |
| `--hover` | `#1f2020` | `#e6e7e1` | Row under the pointer |
| `--selected` | `#262727` | `#ffffff` | The active tab |
| `--pressed` | `#2b2c2c` | `#dcddd6` | Pressed state |

### Ink

| Role | Dark | Light | Use |
| --- | --- | --- | --- |
| `--ink` | `#f1f1ee` | `#20211f` | Primary text |
| `--ink-2` | `#a2a5a3` | `#5d605a` | Secondary text, idle icons |
| `--ink-3` | `#828784` | `#6a6d66` | Tertiary text, placeholders, meta |

### Lines and effects

| Role | Dark | Light |
| --- | --- | --- |
| `--line` | `rgba(241, 241, 238, 0.075)` | `rgba(32, 33, 31, 0.08)` |
| `--line-strong` | `rgba(241, 241, 238, 0.13)` | `rgba(32, 33, 31, 0.14)` |
| `--highlight` (1px top edge of raised surfaces) | `rgba(255, 255, 255, 0.045)` | `rgba(255, 255, 255, 0.7)` |
| `--scrim` | `rgba(8, 9, 9, 0.5)` | `rgba(32, 33, 31, 0.18)` |

Hairlines are drawn at `--hair`: one *device* pixel (1px at 100 %, 0.8px at 125 %, 0.667px at
150 %, 0.5px at 200 % …, from resolution media queries in `tokens.css`), the weight of a
drafting pen at every display scale. Use it for rules, rings (`0 0 0 var(--hair)`) and leaders;
`1px` is for structure that must stay visible (the sidebar edge).

### Accent and signals

Each has exactly one job.

| Role | Dark | Light | Job |
| --- | --- | --- | --- |
| `--accent` | `#c5d8b7` | `#476442` | Where you are: focus ring, the mark, the active space, progress |
| `--accent-ink` | `#101111` | `#ffffff` | Text on accent |
| `--accent-soft` | `rgba(197, 216, 183, 0.13)` | `rgba(71, 100, 66, 0.12)` | Tinted fill |
| `--caution` | `#e3c48f` | `#80611f` | A connection that is not private |
| `--danger` | `#e8a698` | `#a3453a` | Destructive confirmation |

In forced-colours mode, `--accent` becomes `Highlight`, `--accent-ink` `HighlightText`, and lines become `CanvasText`.

### Space tints

A space stores an index 0 to 5 (`SpaceSnapshot.tint`), never a colour. The glyph colour comes from `--tint-N`.

| Token | Dark | Light |
| --- | --- | --- |
| `--tint-0` | `#c5d8b7` | `#476442` |
| `--tint-1` | `#d9b9a1` | `#8a5a3c` |
| `--tint-2` | `#a9bdcc` | `#3f5a70` |
| `--tint-3` | `#d6c592` | `#77622a` |
| `--tint-4` | `#c6b2c8` | `#6e4f70` |
| `--tint-5` | `#b9bab1` | `#5f5f57` |

### Platform colour

`--os-close: #c42b1c` is Windows' own close-button red, used for the window close control on hover. It is a platform convention, not a brand colour.

### Contrast

The maintainers computed WCAG 2.x contrast ratios for the opaque text colours above with the standard relative-luminance formula. These are calculations, not an accessibility audit, and ignore the alpha colours.

| Text colour on | Dark `chrome` / `canvas` / `raised` | Light `chrome` / `canvas` / `raised` |
| --- | --- | --- |
| `--ink` | 16.0 / 16.7 / 14.9 | 14.0 / 15.1 / 16.2 |
| `--ink-2` | 7.3 / 7.6 / 6.8 | 5.5 / 6.0 / 6.4 |
| `--ink-3` | 5.0 / 5.2 / 4.6 | 4.6 / 4.9 / 5.3 |
| `--accent` | 12.0 / 12.5 / 11.2 | 5.7 / 6.2 / 6.6 |
| `--caution` | 10.8 / 11.3 / 10.1 | 5.0 / 5.4 / 5.8 |
| `--danger` | 8.9 / 9.3 / 8.3 | 5.3 / 5.6 / 6.1 |

`--accent-ink` on `--accent`: 12.5 (dark), 6.6 (light). All are at or above 4.5:1. `--ink-3` is the tightest; do not lighten it in dark or darken the surfaces beneath it in light without recomputing.

## Type

Fonts: Geist (sans) and Geist Mono, variable, bundled in `assets/fonts` (SIL OFL 1.1, see [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)), loaded with `font-display: block` and no network. Fallbacks: `Segoe UI Variable Text`, `system-ui`, `sans-serif`; mono falls back to `ui-monospace`, `Cascadia Mono`. Weights: regular 400, medium 500, strong 600. `.mono` uses Geist Mono with tabular numbers and zero tracking. Body text is `user-select: none`; inputs are selectable.

Tracking is tuned per size: small sizes open slightly, large sizes tighten.

| Token | Size / line | Tracking | Use |
| --- | --- | --- | --- |
| `xs` | 11px / 14px | +0.02em | Captions, key hints |
| `sm` | 12px / 16px | +0.008em | Meta |
| `base` | 13px / 18px | -0.004em | Tab titles, controls (body default) |
| `md` | 15px / 20px | -0.011em | Panel titles |
| `lg` | 17px / 24px | -0.013em | Command field |
| `xl` | 28px / 32px | -0.02em | Page titles |
| `display` | 56px / 60px | -0.02em | The day's focus on the start page |

Variables: `--t-*`, `--lh-*`, `--tr-*`.

## Space

One 4px base: `--s-1` 4, `--s-2` 8, `--s-3` 12, `--s-4` 16, `--s-5` 24, `--s-6` 32, `--s-7` 48, `--s-8` 64. Rows are `--row-h` (32px, 28px compact) with a 44px header (`--header-h`). The sidebar is 264px by default (200 to 420 in settings) and 52px when collapsed to a rail.

## Radii

Controls 6, panels 10, floating surfaces 14, small chips 4. Nested corners stay concentric: the inner radius is the outer radius minus the gap.

| Token | px | Use |
| --- | --- | --- |
| `--r-xs` | 4 | Key caps, favicons, monograms |
| `--r-sm` | 6 | Buttons, rows, fields |
| `--r-md` | 10 | Canvas frame, prompts, panels |
| `--r-lg` | 14 | Command center, menus |

The canvas radius is sent to main (`layout.canvas`, 0 to 32) so the native page view is clipped to the same corners; it is 0 when the canvas is edge to edge or full screen.

## Elevation

- Dark: elevation is a lighter surface plus a 1px top highlight (`--highlight`). Shadow alone never carries elevation.
- Light: surfaces rise toward white; a soft layered shadow carries the rest.
- `--shadow-row`: the selected row. Dark: top highlight only. Light: `0 1px 2px rgba(32,33,31,0.07), 0 0 0 1px rgba(32,33,31,0.05)`.
- `--shadow-float`: floating surfaces (command center, a dragged tab). Dark: `0 24px 64px -12px rgba(0,0,0,0.6), 0 2px 8px rgba(0,0,0,0.35)`. Light: `0 24px 64px -16px rgba(32,33,31,0.28), 0 2px 6px rgba(32,33,31,0.08)`.
- Raised surfaces also carry a 1px `--line-strong` ring.

## States

| State | Treatment |
| --- | --- |
| Hover | Fill `--hover`; ink moves from `--ink-2` to `--ink`. Arrives in `--hover-in` (90 ms), leaves in `--hover-out` (200 ms) |
| Selected / active | Fill `--selected` and `--shadow-row`. In the tab list one indicator element carries it and travels between rows |
| Pressed | Fill `--pressed` within `--press` (70 ms); icon buttons and space glyphs scale to 0.97, text buttons to 0.98 (scaled by `--travel`), released on the `snap` spring |
| Focus | `:focus-visible` only: 2px `--accent` outline, 2px offset, 6px radius. Never removed without a replacement |
| Disabled | `--ink-3`, 45% opacity, no fill, no press |
| Toggled icon button | `aria-pressed='true'`: `--ink` on `--selected` |
| Loading | The pivot (below) |
| Problem | Tabs with an error or crash use `data-problem`; caution and danger colours only for their one job |

Controls: icon button 28 x 28 (visual and target). Text button 32px tall, 12px side padding, 500 weight, verb plus object; variants primary (accent fill), secondary (raised with a strong ring), quiet, danger. `kbd` is a 18px tall Geist Mono key cap at 11px.

## The drawing index (tab list)

Tabs are the sheets of a drawing set. Each row: the sheet number in Geist Mono (`01`, `02` …; the
Ctrl+1…8 index, pinned first; 3 digits widen the column past 99 tabs), the favicon or a mono
monogram, the title, then audio and close. The number is `--ink-3`, `--accent` on the active row.

- Title: one line, ending in a soft fade mask that clears room for the close button on hover or
  focus; never an ellipsis.
- Audio: playing / muted button stays visible; on hover it slides aside (translate, no reflow)
  for close.
- A tab asking for permission carries an accent dot on its icon; a crashed tab shows `broken`.
- Group labels (`PINNED 01`) are small caps-tracked labels with a hairline leader to a mono count;
  pinned and unpinned are separated by a hairline rule.
- The new-tab row sits in the list as a row, with its key (`Ctrl T`) in mono.
- Drag: the row lifts (scale 1.012, solid fill, shadow); close is hidden while it is held.
- Keyboard: one tab stop; ↑ ↓ Home End, Enter, Delete, Alt+Shift+↑/↓ to move.

Motion of all of this: [MOTION.md](MOTION.md).

## Icons

`src/renderer/icons/Icon.tsx`. One hand:

- 16px grid, `viewBox 0 0 16 16`; drawn at 16px by default.
- 1.5px stroke, `round` caps and joins, `currentColor`, no fill. Filled shapes appear only for the mark (and selected states where a design calls for one).
- Defined as single path strings in one table, so additions cannot drift in weight.
- Decorative by default (`aria-hidden`); pass `title` to make one meaningful (`role="img"`).
- Color is inherited from text; icons take `--ink-2` idle and `--ink` active.
- No emoji, no stock icon packs, no gradients.

Current names: back, forward, reload, close, plus, search, sidebar, settings, download, lock, caution, pin, audio, muted, history, favorite, copy, check, code, minimize, maximize, restore, more, window, private, theme, folder, spaces, note, external, zoomIn, zoomOut, pause, play, trash, find, chevronDown, chevronUp, broken, offline.

### The mark: the quadrant

A square with one corner swung fully open: the plan symbol of a door, and the act a browser performs. Path in the `Mark` component, filled with `currentColor`. It appears as the app mark (`assets/icon.svg`: the `#C5D8B7` quadrant on `#151616`), as the space glyph (rotated -90 degrees when idle and 0 when selected, swinging between them on the `swing` spring), on the start page (where its leaf is drawn open once a day: `<Mark sweep>`), and as the basis of loading.

### Loading: the pivot

`Pivot`: the quadrant rotates about its corner, a quarter turn at a time, each turn landing on the `snap` curve like a detent, over a faint still ring (22 %), in `--accent`. Under reduced motion it breathes in opacity instead of turning. Details in [MOTION.md](MOTION.md).

## Writing in the UI

Plain and specific. Buttons are verb plus object ("Clear cache"). Destructive actions confirm in place. No exclamation marks, no marketing, no emoji.
