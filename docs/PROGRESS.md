# Progress

## r3 — 15 Dec 2026 (night, owner asleep)
Verified in the real app (`.qa/r5`, dark + light, 1x + 1.25x) unless marked otherwise.

**Drafting table**
- Rulers, breakpoints, per-tab viewport width, split view, focus mode (r2).
- Micro-interactions: readouts count instead of jumping; a breakpoint detent when a dragged edge lands; a ghost width on the ruler when pointing at a breakpoint; panes joining a split open from nothing; sheet and ruler motion on the shared springs.
- **Sheet sets** (new): the same page at 390 · 768 · 1440 (or 2–4 widths) side by side, drawn at one scale, each pane head shows width and scale (1:2.3). Real layout at each width via Electron device emulation (no debugger). Scroll linking between sheets (isolated world, only on the user's scroll input) — verified: a wheel on the 1440 sheet moved the 390 sheet to the same fraction (0.208 = 0.208).
- **Peek** (new): Shift+click or "Peek at link" lays the page on a sheet over the current one; Esc puts it away, "Open as tab" keeps it.

**Privacy and security** (Guard + Engine)
- Encryption at rest (AES-256-GCM, key wrapped by the OS via async safeStorage), tracker blocking (Ghostery engine, bundled lists, held requests until ready), third-party cookie blocking, GPC, HTTPS-Only, opt-in DoH, WebRTC public-interface only, cross-site Referer cut to origin, tracking parameters stripped from links (and from copies, with a "−N trackers" note), isolated spaces (own partition), certificate capture, HTTP auth and screen-share prompts, dangerous download confirm, clear on exit, app.enableSandbox, trusted UI cannot navigate or open windows. qa-guard 76/76.

**Speed**: Browser.init 75 → 46 ms, history open 0.9–1.3 s → 32 ms, batched writes, automatic tab sleeping (default 30 min, Settings › Performance).

**Motion & craft**: spring system shared by CSS and JS, tab open/close/reorder physics, gliding indicators, palette grows from the address field, ticking numbers, designed hover/press/focus everywhere, start page arrival; internal pages (Settings index + search, History by day with undo, Downloads live progress, Library, empty states).

**Features**: Forma Studio (colour picker, inspector, screenshot studio, design overlay), Flow (Library with palettes, environment badges, dev endpoints, QR, sessions, tab hygiene).

Tests: 399 passing. Typecheck clean. Build clean.
