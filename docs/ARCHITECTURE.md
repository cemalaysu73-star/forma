# Architecture

This describes the code as it is. For why it is shaped this way, see [DECISIONS.md](DECISIONS.md). For what it defends against, see [THREAT_MODEL.md](THREAT_MODEL.md).

## Stack

Electron 45.7.0 (Chromium 156.0.8078.129, Node 24.23). TypeScript strict. React 19 for the trusted UI, built with Vite 8. Main (ESM) and preload (CJS) bundled with esbuild. Local data in SQLite through `node:sqlite`. Tests with vitest.

## Processes and trust boundaries

```
                                  OPERATING SYSTEM
 ┌───────────────────────────────────────────────────────────────────────────────┐
 │                                                                               │
 │  BROWSER (MAIN) PROCESS  ── Node.js, full privileges ── src/main              │
 │  Browser · WindowController · Tab · Store(forma.db) · Permissions · Downloads │
 │                                                                               │
 │      ▲  forma:hello / forma:cmd / forma:query (invoke)                        │
 │      │  validated: isCommand / isQuery, sender registered, frame origin == UI │
 │      │  ▼  forma:state (snapshot, coalesced ~8 ms) · forma:event              │
 │ ═════╪═══════════════════ TRUST BOUNDARY 1 (IPC) ═════════════════════════════│
 │      │                                                                        │
 │  TRUSTED UI  (sandboxed renderers, preload = src/preload/ui.ts, 4 functions)  │
 │  partition 'forma-ui' (in-memory) · loads forma-ui://app (CSP) or Vite (dev)  │
 │  ┌──────────────────────────────────┐  ┌──────────────────────────────────┐  │
 │  │ "chrome" surface                 │  │ "overlay" surface                │  │
 │  │ = the window's own WebContents   │  │ = WebContentsView, on top,       │  │
 │  │ sidebar, tabs, address, find,    │  │ hidden until the command center  │  │
 │  │ permission prompts, downloads,   │  │ opens; transparent background    │  │
 │  │ start page, internal pages       │  │                                  │  │
 │  └──────────────────────────────────┘  └──────────────────────────────────┘  │
 │                                                                               │
 │ ═══════════════════ TRUST BOUNDARY 2 (web content is untrusted) ══════════════│
 │                                                                               │
 │  UNTRUSTED PAGES: one WebContentsView per tab, attached at the canvas rect    │
 │  sandbox · contextIsolation · no Node · NO preload · webSecurity on           │
 │  partition 'persist:web'  (private window: its own in-memory partition)       │
 │  ┌────────────┐ ┌────────────┐ ┌────────────┐                                 │
 │  │ tab A      │ │ tab B      │ │ tab C ...  │   each in a Chromium renderer   │
 │  └────────────┘ └────────────┘ └────────────┘   process, OS-sandboxed         │
 │                                                                               │
 │ ═══════════════════ TRUST BOUNDARY 3 (network) ═══════════════════════════════│
 └───────────────────────────────────────────────────────────────────────────────┘
                                       │
                                  the internet
```

Z-order inside one window, bottom to top: the chrome surface (the window's own `WebContents`), the active tab's `WebContentsView` (placed at the rectangle the UI measures and sends as `layout.canvas`), then the overlay `WebContentsView`. Only the active tab's view is attached. The overlay is re-added to the top when the command center opens.

### Trusted UI

- Two surfaces per window, one React bundle, selected by `?surface=chrome|overlay`.
- Session partition `forma-ui` is in memory. Its permission request handler denies everything and its check handler returns false.
- Production: the custom scheme `forma-ui` (registered privileged: standard, secure, fetch, code cache) is handled by `protocol.handle` on that session. Files are served only from `out/renderer`, with a path-traversal guard. Every response gets `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` and `X-Content-Type-Options: nosniff`.
- Development: the Vite dev server (`FORMA_DEV_URL`) is the UI origin, with no CSP header.
- UI `WebContents` cannot navigate (`will-navigate` prevented) or open windows (`setWindowOpenHandler` denies).
- Internal pages (settings, history, downloads) and the start page are React views drawn inside the canvas by the chrome surface. No web content is involved, and no `forma://` URL is ever loaded in a `WebContents`; `forma://settings` is a label in the tab list and in the address.

### Untrusted pages

- Each `WebContentsView` is created with `sandbox`, `contextIsolation`, `nodeIntegration: false`, `webSecurity`, `allowRunningInsecureContent: false`, `webviewTag: false`, `navigateOnDragDrop: false`, `safeDialogs`, and no preload (`webPreferences` in `src/main/tab.ts`).
- `<webview>` is blocked globally (`will-attach-webview`).
- Popups (`window.open`, `target=_blank`) with an `http(s)` or `about:blank` URL become tabs in the opener's space that keep `window.opener`; other schemes are denied. Adopted popup preferences are forced to sandbox and context isolation.
- `will-navigate` is limited to `http`, `https`, `file`, `about`, `data` and `blob`.
- Key events on page contents pass through `before-input-event`; matched shortcuts are handled by main and not delivered to the page.
- `beforeunload` is honoured with a native dialog. A hung renderer does not trap the user: a tab close falls back after 3 seconds.
- The user agent has the Electron and app tokens removed.

### Sessions

| Partition | Used by | Persistence |
| --- | --- | --- |
| `forma-ui` | Trusted UI | In memory |
| `persist:web` | Pages in normal windows | On disk (Chromium profile in `userData`) |
| `forma-private-N` | Pages in private window N, created per window, `cache: false` | In memory, gone when the window closes |

Permission handlers, the download handler, user agent and spellcheck languages are attached to each web session by `Browser.configureWebSession`.

## IPC

Three `ipcMain.handle` channels, set up in `src/main/index.ts`:

- `forma:hello`: returns the window snapshot for the sender, or `null`.
- `forma:cmd`: a `Command`. Dropped unless `isCommand` accepts it.
- `forma:query`: a `Query` (`history.search`, `history.recent`, `permissions.list`). Dropped unless `isQuery` accepts it.

Every call first resolves the sender with `Browser.uiWindow(webContents, senderFrame.url)`: the `WebContents` must be registered as a UI surface of a window **and** the frame's origin must equal the UI origin. Anything else gets `null`.

Main to UI: `forma:state` carries a full `WindowSnapshot` (tabs, spaces, favorites, downloads, permission requests, settings, UI state, find state, versions). `WindowController.changed()` coalesces bursts with an 8 ms timer. The overlay receives snapshots only while the command center is open. `forma:event` carries `palette:open`, `palette:close`, `find:open`, `copied`, `toast`.

The preload (`src/preload/ui.ts`, CJS, sandboxed) exposes `window.forma` with `platform`, `hello`, `send`, `query`, `onState`, `onEvent`, and nothing else.

Validation lives in `src/shared/commands.ts`: a table of per-type shapes, each field a predicate (strings length-capped, numbers range-capped, enums closed). A message is accepted only if it is a plain object, its type is a known own key, it has no keys outside the shape, and every field passes. `settings.set` validates each patch key against the `Settings` type. Known defects in this validator are listed in [TESTING.md](TESTING.md).

## Data

`Store` (`src/main/store.ts`) opens `forma.db` in `userData` with `node:sqlite` (WAL, `synchronous = NORMAL`). Tables: `kv`, `history`, `permissions`, `favicons`. All statements are prepared and parameterised. The `kv` table holds `settings`, `spaces`, `favorites`, `notes` and `session` as JSON. The session is saved on a 1.2 s debounce after changes and on quit; private windows are excluded. Details of what is stored are in [PRIVACY.md](../PRIVACY.md).

## Module map

```
src/
  main/                      Browser process (Node, full privileges)
    index.ts                 Entry: single-instance lock, forma-ui protocol and CSP, IPC wiring, global hardening
    env.ts                   Platform flags, UI scheme/origin, output paths, surface URLs
    browser.ts               Singleton: sessions, store, settings/spaces/favorites/notes, session persistence, command routing
    window.ts                WindowController: BrowserWindow + overlay, tabs, layout, palette, find, keyboard, snapshots
    tab.ts                   Tab: WebContentsView lifecycle, navigation events, errors, favicons, zoom, sleep
    store.ts                 SQLite access (kv, history, permissions, favicons)
    permissions.ts           Permission policy, prompt queue, remembered answers, device APIs denied
    downloads.ts             Download tracking and file naming
    menus.ts                 Native context menus (page, tab)
  preload/
    ui.ts                    The four-function bridge, attached to trusted UI only
  shared/                    Pure TypeScript, no Electron imports, unit-tested
    types.ts                 Snapshots, settings, defaults, events
    commands.ts              Command and Query types and their validators
    url.ts                   Input resolution, search engines, security state, display form, error classification
    shortcuts.ts             Shortcut registry and key matching
    fuzzy.ts                 Fuzzy matching, Turkish folding, frecency
  renderer/                  Trusted UI (React 19)
    index.html, main.tsx     Entry; picks the surface
    chrome/                  App, Sidebar, TabList, Canvas, FindBar, PermissionPrompt, StartPage
    overlay/                 OverlayApp, Palette (command center), ranking.ts (pure ranking)
    pages/                   Settings, History, Downloads
    lib/                     bridge.ts (snapshot store, commands), motion.ts (presence, FLIP)
    icons/Icon.tsx           Icon set, the mark, the loading pivot
    styles/                  tokens.css, base.css, chrome.css, pages.css, palette.css
scripts/
  dev.mjs                    Vite dev server + esbuild watch + Electron restart
  build.mjs                  esbuild (main ESM, preload CJS) then Vite (renderer) into out/
assets/                      Fonts (Geist, OFL), app icon
tests/                       vitest, Node environment
```

## Build and run

- `npm run dev`: starts Vite on port 5174, builds main and preload with esbuild in watch mode, launches Electron with `FORMA_DEV_URL`, restarts Electron when main or preload rebuild.
- `npm run build`: esbuild writes `out/main/index.js` (ESM) and `out/preload/ui.cjs`; Vite writes `out/renderer`.
- `npm start`: build, then `electron .`.

There is no packaging step yet. See [RELEASE.md](RELEASE.md).

## Not yet implemented in main

Behaviour that does not exist, so nothing here should be assumed:

- No handler for HTTP authentication prompts (`login` event); such requests are not answered by FORMA.
- No display-capture (screen share) request handler.
- No device chooser UI, so USB, HID and serial are denied outright.
- No Electron fuses configuration and no packaged build.
- No automated end-to-end tests; see [TESTING.md](TESTING.md).
