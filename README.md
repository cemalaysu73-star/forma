# FORMA

A calm, private desktop browser for creative work. Open source, MPL-2.0.

**Status: pre-alpha (0.1.0, unreleased).** FORMA runs from source. There are no installers, no signed builds and no auto-update. It has not had an independent security review. Do not rely on it for sensitive browsing yet; see [SECURITY.md](SECURITY.md) and [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).

## What it is

FORMA is a Chromium-based browser built on Electron, for designers, creative developers and people who build on the web.

The whole interface is **one object**: a capsule at the top of the window. Each surface grows out of it and folds back into it, so the chrome never shows up as a separate panel:
- the command palette
- the tab deck
- the privacy shield
- the inspector

The page runs edge to edge under it. There is no sidebar and no tab strip.

<p align="center">
  <img src="docs/media/deck.png" alt="The tab deck: numbered cards with live thumbnails fanned out of the capsule" width="49%">
  <img src="docs/media/shield.png" alt="The shield: blocked requests, fingerprint protection and what is encrypted, for the current site" width="49%">
</p>
<p align="center">
  <img src="docs/media/palette.png" alt="The command palette growing out of the capsule" width="49%">
  <img src="docs/media/inspector.png" alt="The element inspector with Copy for AI" width="49%">
</p>

It collects nothing: no telemetry, no analytics, no account and no remote logging. [PRIVACY.md](PRIVACY.md) lists every outbound connection FORMA makes and everything it stores.

## Features

"Working" means the code exists, is wired and has been exercised in the real app on Windows 11. It does not mean audited, or tested on every platform.

### The island
- **Capsule:** back, forward and reload; the site mark and address; a load line; an environment badge (local, staging); the blocked-request count; the tab count; downloads; window controls.
- **Motion:** one spring system, interruptible, transforms only. Every hover, press and focus state is designed, and reduced motion is complete.
- **Command palette** (`Ctrl+K`, `Ctrl+L`, `Ctrl+T`): one field for addresses, search, open tabs, favorites, history and every command. Fuzzy ranking with Turkish and accent folding, and frecency for history.
- **Tab deck** (`Ctrl+Shift+A`):
  - The page shrinks into its card. Numbered cards with thumbnails are grouped by space.
  - Scrub with momentum using wheel, drag or arrow keys.
  - The card you choose grows back into the page.
  - New, close and space switching all happen in the deck.
- **Spaces:** separate tab sets, optionally isolated, each with its own cookies and storage partition.
- **Focus mode** hides the band. HTML fullscreen and private windows are handled too.

### Privacy and security
- **Tracker and ad blocking:** Ghostery engine with bundled lists, so nothing is fetched at runtime. Third-party cookies blocked, Global Privacy Control, HTTPS-Only, tracking parameters stripped from links, cross-site Referer trimmed to the origin. DNS over HTTPS is opt-in.
- **Fingerprint protection:** small per-site, per-session noise on canvas, WebGL and audio readouts, with common values for hardware, at Off, Standard or Strict, plus per-site exceptions. The user agent and client hints carry no Electron or FORMA token.
  - Not covered yet: workers, fonts, timezone and WebGPU. See [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).
- **Encryption at rest:** history, session, favorites, permissions and the library are sealed with AES-256-GCM. The key is wrapped by the OS (`safeStorage`; DPAPI on Windows). FORMA uses no custom cryptography.
  - Chromium's own cookie encryption fuse is off in development builds and is planned for packaged builds; the shield says so.
- **Sandboxing:** every renderer is sandboxed with site isolation. Certificate errors are never bypassable. `file:` is unreachable from the web. Device APIs (USB, HID, serial, Bluetooth) grant nothing.
- **Permissions:** asked in the trusted UI, never inside the page; remembered and revocable.
- **The shield** shows all of this for the current site, with working toggles.

### Tools for designers and vibe coders
Studio tools come out of the capsule's left end and run only when you start them:
- **Inspector:** box model, computed CSS, Copy CSS, and **Copy for AI**, which copies a ready prompt with the element's selector, cleaned HTML, CSS and page context. Nothing is sent anywhere.
- Colour picker, screenshot studio and design overlay.
- **Sheet sets:** the same page at 390 · 768 · 1440 side by side, with real layout per width and linked scroll.
- Peek (Shift+click a link), split view and per-tab viewport width.
- **Flow:**
  - an inspiration library with palettes
  - environment badges and dev endpoints
  - a QR code for the current page, including LAN addresses for localhost
  - saved sessions and tab hygiene

### Everyday browser
- History and its search are local, capped at 50,000 entries.
- Downloads with pause and cancel, plus find in page, per-tab zoom, detached developer tools and context menus.
- Session restore, automatic tab sleeping, dark and light themes, and bundled Geist fonts with no network fetch.

### Not yet
- Signed installers and an update channel.
- Packaged builds with Chromium's cookie-encryption fuse on.
- macOS and Linux passes.
- An independent security review.

### Known limits of the engine choice

- No Safe Browsing.
- No Widevine DRM by default, so Netflix and Spotify on the web will not play.
- Electron supports only a subset of Chrome extension APIs; Chrome Web Store extensions are not supported.
- Google sign-in may refuse embedded browsers.
- Screen sharing (display capture) is not wired yet.
- Geolocation needs a provider key on some platforms.
- Chromium ships roughly every 8 weeks; FORMA is only as current as the Electron it is built on.

The reasoning is in [docs/DECISIONS.md](docs/DECISIONS.md).

## Run it

Requires Node.js 24 or newer and npm.

```
npm install        # install dependencies
npm run dev        # Vite dev server for the UI, esbuild watch for main and preload, Electron restarts on main changes
npm start          # production build, then launch Electron
npm run build      # production build only (out/)
npm run typecheck  # tsc --noEmit
npm test           # vitest run
```

`npm run check` runs typecheck and tests together.

Pinned stack: Electron 45.7.0 (Chromium 156.0.8078.129, Node 24.23), React 19, Vite 8, TypeScript 5.9 strict, vitest 5. Local data lives in `forma.db` (SQLite) in Electron's `userData` folder.

## Documentation

| File | Contents |
| --- | --- |
| [docs/PRODUCT.md](docs/PRODUCT.md) | Audience, principles, scope |
| [ARCHITECTURE.md](ARCHITECTURE.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Processes, trust boundaries, module map |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Architecture decision records |
| [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) | Assets, actors, threats, open risks |
| [docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md), [docs/MOTION.md](docs/MOTION.md) | Tokens, components, motion |
| [docs/TESTING.md](docs/TESTING.md) | What is tested and what is not |
| [docs/RELEASE.md](docs/RELEASE.md) | Release and engine update policy |
| [PRIVACY.md](PRIVACY.md) | Data stored, outbound connections |
| [ROADMAP.md](ROADMAP.md), [CHANGELOG.md](CHANGELOG.md) | Plan and history |
| [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), [SECURITY.md](SECURITY.md) | Community |

## License

[MPL-2.0](LICENSE). Third-party components and fonts: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
