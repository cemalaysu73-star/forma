# Changelog

All notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). FORMA uses [Semantic Versioning](https://semver.org/) once it has releases; before 1.0 anything may change.

## [0.1.0] - Unreleased

### Changed (16 Dec 2026): the island
- The interface is now one capsule at the top of the window, and the page runs edge to edge under it. The vertical sidebar, the inset page card and the rulers are gone.
- The command palette, the tab deck (`Ctrl+Shift+A`), the privacy shield and the Studio inspector are drawn as the same body growing out of the capsule.
- Studio tools slide out of the capsule's left end.
- The internal pages (settings, history, downloads, library) use the same material.
- Tab thumbnails for the deck are kept in memory only (see PRIVACY.md).

First pre-alpha. Runs from source only; no installers.

### Added

- Electron 45.7.0 shell (Chromium 156.0.8078.129, Node 24.23) with one sandboxed `WebContentsView` per tab. Web content has no preload, no Node, and runs with `contextIsolation` and `webSecurity` on, in the `persist:web` partition. Private windows use one in-memory partition each.
- Trusted UI in React 19, served from the `forma-ui://app` scheme with a strict Content-Security-Policy in production, in an in-memory `forma-ui` partition. Two surfaces: the window's own chrome and an overlay for the command center.
- IPC with three invoke channels (`forma:hello`, `forma:cmd`, `forma:query`), every message validated against a strict schema, sender and frame origin checked; coalesced state snapshots pushed on `forma:state`, events on `forma:event`.
- Vertical tab sidebar: pin, mute, duplicate, close others, reopen closed tab, drag to reorder, sleeping restored tabs.
- Spaces with their own tabs, favorites and notes.
- Command center with fuzzy ranking (Turkish and accent folding) and history frecency.
- HTTPS-first for typed bare hosts with an explicit "Load without HTTPS" after a failed upgrade; punycode host display; non-navigable schemes rejected from the address field; certificate errors never bypassable.
- Permission prompts in trusted chrome with remembered answers; USB, HID and serial denied; `<webview>` blocked; beforeunload dialog honoured.
- Private windows, downloads, find in page, zoom, developer tools, context menus, history, session restore.
- Settings page: theme, search engine, sidebar, canvas inset, density, motion, startup, HTTPS-first, clearing data, site permissions, shortcuts.
- Dark and light design tokens, bundled Geist fonts, FORMA icon set and the quadrant mark, reduced-motion support.
- Local storage in `forma.db` via `node:sqlite` (kv, history, permissions, favicons).
- Unit tests (vitest) for URL resolution, command validation, shortcuts, fuzzy matching and command-center ranking.
- Documentation, MPL-2.0 licence, CI workflow (typecheck and tests on Windows and Ubuntu).

### Known issues

- Tests mark several input-validation defects in `src/shared/commands.ts` and one shortcut gap as expected failures (`it.fails`); see [docs/TESTING.md](docs/TESTING.md).
- No Safe Browsing, no Widevine DRM, no Chrome Web Store extensions, screen sharing not wired. See [README.md](README.md).
- Not independently reviewed. Network behaviour of the Chromium/Electron layer not yet reviewed ([PRIVACY.md](PRIVACY.md)).
