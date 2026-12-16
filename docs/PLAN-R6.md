# Round 6 plan: presence, motion, lightness

His verdict on the first island demo (16 Dec 2026): not good enough; not lightweight; UI still bad; the animations must be extraordinary; the capsule "gözükmüyor" (has no presence). On the call: two agents on design and all motion, one agent on lightweight and a usable daily driver.

Direction stays Ada (one capsule at the top that every surface grows out of). Look and motion changes ship as **try-outs behind settings** so he can pick from a side-by-side film; lightness is **measured** before and after, never claimed.

## Agents and file ownership (no two writers on one file)

| Agent | Owns | Delivers |
|---|---|---|
| **D1: Presence (capsule, chrome, pages)** | `src/renderer/chrome/**`, `styles/chrome.css`, `styles/base.css`, `styles/tokens.css`, `src/renderer/island/island.css`, `src/renderer/island/face.tsx`, `src/renderer/pages/**`, `styles/pages.css`, the start page | 3 capsule variants behind `settings.capsuleStyle` (default stays the current one until he picks), each filmed on dark and light sites; band treatment; internal pages and start page to reference grade |
| **D2: Motion (every surface)** | `src/renderer/island/**` except `island.css` and `face.tsx`, `src/renderer/overlay/**`, `styles/palette.css`, `styles/deck.css`, `src/renderer/lib/motion.ts`, `lib/spring.ts`, `lib/Tick.tsx`, `src/renderer/features/{guard,studio,flow,desk}/**` and their css | an r6 motion pass behind `settings.motionSet = 'r5' | 'r6'`: window opening, tab switching with a carried page, page-load life in the capsule, palette/deck/shield/inspector choreography, every hover/press/focus; 60 fps proven with frame timings |
| **L: Light and daily driver** | `src/main/**`, `src/preload/**`, `src/shared/**` (the settings keys D1/D2 need are added by L first — see below), `scripts/**` except `qa-r5-film.mjs` (D2 may extend that), `package.json`, `vite.config.ts`, docs | baseline numbers (cold start, memory per process type with 1/6/20 tabs, idle CPU, install size), then cuts with before/after; daily-driver gaps fixed (downloads retry and danger flag, crash/hang recovery, password manager prompt policy, middle-click, tab restore, keyboard completeness, default-browser registration if safe, etc.) |

**Settings keys (L adds them first, within ~20 minutes, and writes "Keys landed" in `notes/r6-light.md`):** `capsuleStyle: 'graphite' | 'lit' | 'glass' | 'ada'` (default `'ada'` = today's) and `motionSet: 'r5' | 'r6'` (default `'r5'`), validated and persisted like the other settings, shown in Settings › Appearance (D1 renders the rows).

Requests across ownership go to `notes/r6-<agent>.md` under "Integration requests".

## Bars
- Capsule: it must read as an object on any page and on the band at a glance, at 1x and 1.25x, dark and light, without glow, blur-as-decoration or neon. No emoji, no stock icons, Geist only.
- Motion: springs only (`island/springs.ts`, `lib/spring.ts`), transforms and opacity, interruptible, nothing scales from 0, reduced motion complete, 60 fps on this machine (frame timings reported). One signature moment per surface.
- Light: numbers from `scripts/qa-perf.mjs` (extend it), compared to the r5 baseline; no security control weakened to save memory.
- Everything: no dead controls, no mock; typecheck, vitest and build green; seen in the real app.
