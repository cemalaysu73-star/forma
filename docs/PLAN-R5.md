# Round 5 plan: Ada, docked at the top, built into the real app (first demo)

His pick (16 Dec 2026, verbatim): "En iyisi birinci olmuş, çok iyi. Ama o kapsül aşağıda değil yukarıda olsun. Aşağıda gözükmez. Gerçekten animasyonlar falan iyi ama yeterince iyi değil. 3 ajan. Tamamlayalım bu projeyi hadi. İlk demo prototype'ını yapalım."

The reference is the Ada prototype (`design/concepts/ada/`, a local design folder that is not part of the public repository) (open `index.html` via `node design/concepts/ada/tools/serve.mjs`, port 4817; film `film/ada-film.mp4`; spec `NOTES.md`). Everything there is frozen in grammar and material. Two changes he named: **the capsule sits at the top** (everything that grew upward now grows downward), and **the motion must be better than the prototype** (same springs, more finish: no muddy overlaps, no late layers, no flashes, every control with rest/hover/press/focus).

## The shape of the window

```
┌──────────────────────────────────────────────────────────────┐
│ band 56 px (ground colour, window drag region)               │
│        ╭──────────── capsule 44 px ─────────────╮            │
│        │ ▣ host.com/path ─ load hairline  ⛨ 12 │ – □ ×      │
│        ╰─────────────────────────────────────────╯           │
├──────────────────────────────────────────────────────────────┤
│ the page: native WebContentsView, edge to edge, radius 0     │
│ (split panes and sheet sets tile this area)                  │
└──────────────────────────────────────────────────────────────┘
```

- No sidebar, no inset card, no rulers. The chrome surface draws only the band and the capsule; the `.canvas` element (measured, sent as `layout.canvas`) is the full area under the band, radius 0.
- Window controls live inside the capsule's right end (or just right of it, inside the band) in the island's line weight; close turns `--island-close` on hover.
- The band is `-webkit-app-region: drag`; every control in it is `no-drag`.
- HTML fullscreen: band hides, page fills the window. Focus mode (`ui.focus`): band hides; moving the pointer to the top edge brings it back.
- Private window: the capsule carries a quiet "Private" mark; the body stays the same material.

## The one rule that makes it work: the overlay body starts pixel-identical on the capsule

The page is a native view: nothing in the chrome surface can draw over it. Every surface that grows over the page (palette, deck, shield, inspector) is drawn in the **overlay view** (`holdOverlay(holder)`), which sits above the page while held.

1. The chrome publishes the capsule's rect (and the page area's rect) on the existing per-window BroadcastChannel (`lib/anchor.ts`, extended: `{ type: 'anchor', rect, capsule, page }`).
2. When a surface opens, the overlay creates an `IslandBody` (`island/body.ts`) at exactly the capsule's rect, with exactly the capsule's content row drawn on top (mark, host/field, count). Frame 0 must be pixel-identical to the chrome's capsule, so the hand-off is invisible.
3. The body then morphs (width leads, then height grows downward; rows revealed by geometry with `body.inside()`), and on close mirrors back to the capsule rect (sinks first, then narrows within 110 px), then the overlay releases. The capsule underneath never moved.

## Contracts (main session owns `src/shared/commands.ts` and `src/shared/types.ts` changes; agent A applies them)

Commands:
- `island.open { surface: 'deck' | 'shield' }` → main holds the overlay with holder `island`, emits UI event `island:open { surface }` to the overlay.
- `island.close { refocus: boolean }` → releases holder `island`; emits `island:close`.
- The palette keeps `palette.open` / `palette.close` (holder `palette`), but its panel is drawn as the island body.
- Studio keeps its own commands and holder `studio`.

Query:
- `tabs.thumbs {}` → `{ id: string; url: string; w: number; h: number }[]`, where `url` is a `data:image/jpeg` thumbnail (max 640 px wide, quality 0.72) from an in-memory cache. Main captures the active tab when the deck opens (fresh) and a tab when it is switched away from or finishes loading while active. Never written to disk, dropped when the tab closes, cleared with the window. Listed in PRIVACY.md (local UI only, never leaves the machine).

Shortcuts (main's `before-input-event` / menus): `Ctrl+L` palette (address), `Ctrl+K` palette (commands), `Ctrl+T` palette (new tab), `Ctrl+Shift+A` or `Ctrl+E` the deck (pick one that does not clash; document it), `Esc` closes the open surface.

## Workstreams and file ownership (no two writers on one file)

| Agent | Owns | Delivers |
|---|---|---|
| **A — Shell (Opus)** | `src/main/**` except `features/{studio,guard,flow,desk}`; `src/shared/commands.ts`, `types.ts`, `validate.ts`; `src/renderer/chrome/**`; `src/renderer/lib/anchor.ts`, `lib/bridge.ts`; `styles/chrome.css`, `base.css`, `tokens.css`; `scripts/dev.mjs`, `build.mjs`, `qa-shot.mjs` | band + capsule in the chrome (mark, host, load hairline, env badge, shield count read from the guard snapshot, studio satellites slot, window controls), page edge to edge, the commands/query/shortcuts above, thumbnails service, anchor extension, sidebar retired (its functions reachable: tabs and spaces via deck and palette, favorites and notes via palette, downloads/history/settings via palette and internal pages). Light theme of the band and capsule. Focus mode and fullscreen. |
| **B — Surfaces (Opus)** | `src/renderer/island/**` (body.ts, springs.ts, island.css were written by the main session; B owns them now), `src/renderer/overlay/**`, `styles/palette.css`, new `styles/deck.css` | the palette as the capsule growing downward (host becomes the field in place; best match next to the field, i.e. ranked top-down now), the **deck** (signature: current page shrinks into its card, numbered cards fanned in space groups, momentum scrub, hover lift, chosen card grows into the page with `grow`, then `tab.activate` and the overlay releases with the native view revealed under the last frame), new-tab and close-tab in the deck, space switch in the deck. Exposes an `IslandSurface` helper other surfaces use (open from capsule, morph to a target size, reveal rows by geometry, close mirrored). |
| **C — Shield, tools, finish (Opus)** | `src/renderer/features/{guard,studio,flow,desk}/**`, `styles/{guard,studio,flow,peek,desk}.css`, `src/renderer/pages/**`, `styles/pages.css` | the **shield** surface (holder `island`, surface `shield`) built on B's `IslandSurface`: the count flies from the capsule into the panel's big number, true numbers only (blocked requests per site from guard, fingerprint level + randomised-call counter, cookie/https/GPC state, encryption facts exactly as true today: the cookie-encryption fuse is OFF in dev builds, say so); per-site toggles that already exist in guard. **Studio satellites** slide out from behind the capsule's left end (in the chrome band, `sat` spring, 34 ms stagger out / 18 ms back) and the inspector grows out of the body and moves aside to the right. Restyle internal pages (settings, history, downloads, library, start page) to the island material so nothing looks like the old shell. Film QA script for the demo. |

Until B's `IslandSurface` lands, C builds its content components standalone and mounts them once B reports the helper (B writes `notes/r5-surfaces.md` with the API as soon as it exists, first thing).

A change a workstream needs outside its files goes into `notes/r5-<agent>.md` under "Integration requests" with the exact snippet; the main session applies it.

## Motion bar (better than the prototype)
- Springs from `island/springs.ts` only; `lib/motion.ts` `onFrame` drives them; transforms and opacity only (the deck card's corner radius is the one exception, as in Ada).
- Interruptible everywhere: opening a surface while another closes retargets, never restarts from zero.
- Reveal by geometry, never a fade from nowhere; nothing scales from 0.
- One signature (the deck). Everything else settles in 250–400 ms without visible bounce, except satellites.
- No overlap of two pages at once (the prototype's muddy palette tab switch): when a tab changes, one page carries the move, the other is already gone or not yet shown.
- Reduced motion complete: springs jump, only opacity changes.
- 60 fps on this machine: no layout or paint per frame on the body; measure with the perf overlay.

## Rules for every workstream
Real behaviour only (no mock, no dead control); trusted UI never runs in page content; page scripts only in an isolated world and only on an explicit user action (the farble preload is the one documented exception); no background collection of page content beyond the in-memory tab thumbnails above; tokens only (`island.css` for the island, `tokens.css` otherwise); no emoji, no stock icons, free fonts only (Geist, Geist Mono); keyboard complete; `npm run typecheck`, `npx vitest run` and `node scripts/build.mjs` green before reporting. Only the main session writes `DESIGN.md`. Kill processes by PID only.
