# Performance (r6, light)

How heavy FORMA is, measured on the real built app, and what r6 changed. Numbers come from
`scripts/qa-perf.mjs` (raw data: `docs/perf/r6-baseline.json` and `docs/perf/r6-after-light.json`).

Machine: AMD Ryzen AI 7 350 (Radeon 860M), 31 GB, Windows 11, display scale 2, window 1440x900.
Base = HEAD 221d40a (r5 island). After = the same tree plus only the r6 L changes (main, shared,
preload, scripts), so the presence and motion work of the other r6 workstreams is not in either
column. Medians of 5 runs for startup; one run for memory (run-to-run noise is about 3-5 %).

Two kinds of measurement:
- **CDP**: Playwright attached (needed to read heaps and frame metrics). It distorts memory:
  background pages count as visible and it keeps service workers alive.
- **Plain**: FORMA started as an ordinary process, tabs opened through the single-instance
  hand-off, memory read per process from Windows. Use these numbers for "how much RAM".

## Before and after

| Measure | Base | After | Note |
|---|---|---|---|
| Interactive chrome, first run | 1036 ms | 1077 ms | noise (runs 1042-1182, one outlier 1774) |
| Interactive chrome, returning | 903 ms | 882 ms | |
| First page painted (returning, page on the command line) | 1566 ms | 1203-1330 ms | two after runs; proxy fix + provisional canvas |
| Page commit (`firstPageCommit`) | ~1400 ms | ~470-550 ms | the 1.1 s WPAD wait is gone |
| Plain, start window | 302 MB | 376 MB | +74: GPU warm-up, see below (276 MB without it) |
| Plain, 1 tab | 467 MB | 464 MB | |
| Plain, 6 tabs | 814 MB | 853 MB | GPU +19, web renderers +11 (noise range) |
| Plain, 20 tabs | 2477 MB | 2512 MB | |
| Plain, 20 tabs after 60 s | 2353 MB | 2395 MB | |
| Plain, processes at 1 / 6 / 20 tabs | 6 / 11 / 28 | 6 / 11 / 28 | |
| Plain, idle CPU, 6 tabs, 30 s | 0.25 CPU-s (0.8 % of a core) | 0.14 CPU-s (0.5 %) | both near zero; noise |
| CDP, start | 320 MB | 412 MB | browser process 127 -> 95; GPU 100 -> 225 (warm-up) |
| CDP, 6 tabs | 1075 MB | 1113 MB | |
| CDP, 20 tabs | 3464 MB | 3436 MB | |
| CDP, after background tabs sleep | 1235 MB | 1206 MB | "Tab:other" 409 MB is a CDP artifact (0 MB plain) |
| Chrome surface JS heap | 3.9 MB | 3.9 MB | 99 DOM nodes, 0 layouts when idle |
| Overlay surface JS heap | 1.8 MB | 2.4 MB | palette and deck were mounted once by the warm-up |
| `out/` without source maps | 1618 KB | 1644 KB | +26 KB: proxy, sleep policy, tone, carry, daily-driver code |
| Snapshots sent while 6 tabs load | 33 | 40 | per-tab top colour (`tab.tone`) adds a few |
| Sleep and wake | scroll and history kept | same | |

## What was cut, and what it saved

1. **No WPAD wait on the first request** (PRIVACY.md "Proxy"). Chromium's default proxy mode
   auto-detects, and on this machine every run's first request waited about 1.1 s for that. FORMA
   now applies the Windows proxy setting itself (manual server, setup-script address, or none) and
   keeps the last answer sealed in the store, so startup needs no registry read. Page loads wait
   for the proxy to be applied, windows do not. Saved: first page paint ~1566 -> ~1203-1330 ms,
   page commit ~1400 -> ~500 ms. Auto-detect stays available as an opt-in (`proxyAutoDetect`).
2. **Provisional page area.** A restored tab's view used to get its bounds only after the chrome
   measured itself; it now gets a provisional rectangle (56 px band) at once and the page starts
   painting earlier. Part of the first-paint gain.
3. **Browser process -33 MB at start** (127 -> 94 MB plain). The cookie-encryption fuse check read
   the whole Electron binary into a new buffer every time; it now reads it once through a reused
   4 MB buffer and caches the answer (`features/guard/cookiecrypt.ts`).
4. **Sleeping tabs under memory pressure** (`engine/sleep.ts`). Background tabs still sleep after
   the idle timeout; when free memory drops below 10 % (at least 1 GB, at most 25 % of RAM) up to
   3 tabs idle for more than a minute sleep per check, oldest first. Not visible in the table
   (this machine never ran low); covered by unit tests.
5. **Restored tabs are woken.** Not a weight cut but a startup fix: before, a restored window's
   active tab stayed asleep and the page area was empty until clicked.

## What was added, and what it costs

- **GPU warm-up for the overlay.** The first time the overlay draws real content (palette, deck,
  shield), the GPU process does about 750 ms of extra CPU work and every surface stalls for
  160-280 ms. This is once per session and is not helped by a warm disk shader cache or by turning
  off Skia Graphite. FORMA now draws the palette and the deck once, at 1 % opacity, 1.2 s after the
  window shows (1.8 s under motion set r6). First palette open 279 -> 30-36 ms of frame time,
  first deck open 164-206 -> 79-85 ms; later opens 6-12 ms either way.
  **Cost: GPU process memory is paid before first use instead of at first use.** Measured: base
  99 MB at start, 263 MB after opening palette and deck; after 225 MB at start, 261 MB after use.
  So the session ends up the same, but until you first open the palette or deck FORMA holds about
  125 MB more GPU memory than before.
- **Carry image on tab switch (motion set r6 only).** A capture of the outgoing page plus a
  synchronous JPEG encode on main: 36-70 ms + 47-58 ms at display scale 2, 20-27 ms + ~22 ms at
  1.25. Nothing under r5.
- **Page top colour (`tab.tone`).** A 2 px strip capture after each load (and 0.7 s later), after
  in-page navigation, and on switching to a tab whose sample is older than 2 s. A few ms each.

## What did not help (measured, then dropped)

- **Lazy-loading the UI pages and overlay code** (`src/renderer/main.tsx` split): no measurable
  heap or memory gain, and it made the overlay app mount after the page finished loading, which
  broke the r6 window arrival. Reverted.
- **GPU memory flags** (smaller tile budgets, lower raster memory): no stable difference in GPU
  process memory with real pages. Not applied.
- **Turning off Skia Graphite**: no change to the first-use stall or to memory.
- **Re-adding the overlay view, or toggling its visibility instead of keeping it attached**: no
  change to the stalls.
- **V8 flags**: the UI heaps are already 2-4 MB and web renderers are Chromium's to manage;
  flags that trade speed for memory were not worth it. Rejected without applying.
- **Idle CPU**: already near zero (0.14-0.25 CPU-s per 30 s with 6 tabs, plain). Nothing to cut.
- **SQLite**: already tuned (WAL); the store opens in 7-25 ms.
- **Dependencies**: every runtime dependency is used; `out/` is 1.6 MB without maps.
- **Thumbnail memory**: thumbnails are small JPEGs, only of tabs you have seen; nothing worth
  discarding.
- **"Tab:other" after sleep** (416 MB in the baseline): only exists with CDP attached (Playwright
  keeps service workers alive); 0 MB in a plain run.

## How to measure

```
node scripts/build.mjs
DEPS=C:/path/to/dir-with-playwright/ node scripts/qa-perf.mjs --runs=5 --out=perf.json
```

`--only-plain`, `--skip-start`, `--skip-tabs`, `--skip-plain`, `--tabs=1,6,20` and `--idle=30`
narrow a run. The window is shown inactive and never takes focus; profiles are throwaway.
