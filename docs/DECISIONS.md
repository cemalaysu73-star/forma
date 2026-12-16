# Architecture decision records

Format: context, decision, consequences. Status is **Accepted** unless noted. Records are not edited after the fact; a later decision supersedes an earlier one by reference.

---

## ADR-001: Engine and stack

**Context.** FORMA needs a modern web engine with strong control over sessions, permissions, downloads and navigation, built by a very small team. Options considered:

- **CEF (Chromium Embedded Framework).** Same engine, but a C++ integration with a large build and maintenance cost for every feature.
- **Chromium or Firefox forks.** Full control, but a huge ongoing maintenance burden (rebasing patches on a fast-moving engine) and multi-hour builds.
- **Tauri or platform webviews.** WebView2, WKWebView and WebKitGTK behave differently on each OS and give weaker control over sessions, permissions and downloads.
- **Electron.** Bundled Chromium, one engine on every OS, a mature API for sessions, permissions, `WebContentsView` and downloads, TypeScript throughout.

**Decision.** Electron 45.7.0 (Chromium 156.0.8078.129, Node 24.23). One `WebContentsView` per tab. TypeScript strict. React 19 for the UI (ADR-002), Vite 8 for the renderer and esbuild for main (ESM) and preload (CJS). `node:sqlite` for local data (ADR-003). vitest for tests.

**Consequences.**

- Good: one engine everywhere, fast iteration, a large ecosystem, security fixes arrive by upgrading Electron.
- Cost: Electron ships a new Chromium about every 8 weeks, and FORMA must follow (policy in [RELEASE.md](RELEASE.md)). Being behind on Chromium means being exposed to known vulnerabilities.
- Gaps that come with the choice, all stated to users in [README.md](../README.md): no Safe Browsing; no Widevine DRM by default, so Netflix and Spotify on the web fail; no Chrome Web Store extensions, since Electron supports only a subset of the extension APIs; Google sign-in may refuse embedded browsers; display capture (screen share) is not wired yet; geolocation needs a provider key on some platforms.
- Larger install size and memory use than a native webview. Not measured.

---

## ADR-002: UI framework

**Context.** The trusted UI is a sidebar, a command center and a few internal pages. It must be keyboard-first, accessible, fast to build, and easy for contributors to join.

**Decision.** React 19 with TypeScript, built with Vite 8. Plain CSS with design tokens (no CSS-in-JS runtime). The UI draws in two surfaces from one bundle: the window's own chrome and the overlay.

**Consequences.**

- Good: widely known, so a low barrier to contribute; mature typings and accessibility patterns; state arrives as immutable snapshots, which suits `useSyncExternalStore` (`src/renderer/lib/bridge.ts`).
- Cost: a framework in the trusted surface increases the code that runs with access to the bridge. Mitigations: React escapes text by default and the codebase does not use `dangerouslySetInnerHTML`, `innerHTML` or `eval` (checked by search at the time of writing); production CSP is `script-src 'self'`, `connect-src 'none'`; the bridge is four functions and main validates every message.
- Alternatives such as Svelte, Solid or web components would give a smaller bundle; they were not chosen because contributor familiarity mattered more at this stage. Revisit if bundle size or startup time becomes a measured problem.

---

## ADR-003: Storage

**Context.** FORMA stores settings, spaces, favorites, notes, the saved session, history, remembered permissions and favicons. Needs: local only, transactional, queryable for history search, no native add-on to compile.

**Decision.** One SQLite file, `forma.db`, in `userData`, accessed with Node's built-in `node:sqlite` (`DatabaseSync`). Tables `kv`, `history`, `permissions`, `favicons`. WAL mode. Prepared statements everywhere. History capped at 50,000 rows and favicons at 600 hosts. Settings and small collections are JSON values in `kv`.

**Consequences.**

- Good: no native module to build or ship; one file to inspect, back up or delete; parameterised SQL.
- Cost: `node:sqlite` is a newer Node module and its API may change between Node versions; the version is pinned through Electron. The file is **not encrypted at rest** (see [THREAT_MODEL.md](THREAT_MODEL.md)); encrypting it is evaluated in phase 6 of the [ROADMAP](../ROADMAP.md).
- JSON blobs in `kv` have no schema migration mechanism yet. A migration approach is needed before the first release that has users with data.
- Cookies, cache and other site data are Chromium's own, in the `persist:web` partition, not in `forma.db`.

---

## ADR-004: Licence

**Context.** FORMA will combine MIT-licensed dependencies (Electron, React, Vite), SIL OFL fonts, and bundled Chromium components. The project wants improvements to FORMA's own code to stay open without blocking people from combining it with permissively licensed code, and without the reach of a strong copyleft licence over a whole application.

**Decision.** Mozilla Public License 2.0. File-level copyleft: changes to FORMA's files must be shared under MPL, while the files can sit in a larger work with MIT or Apache-2.0 code. Third-party components keep their own licences ([THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)). The Geist fonts are SIL OFL 1.1, text in `assets/fonts/OFL-Geist.txt`.

**Consequences.**

- Good: permissive towards combination, explicit patent grant, a licence Mozilla maintains and many browser-adjacent projects know.
- Cost: contributors must understand file-level copyleft; MPL is not compatible with every other copyleft licence unless the "Secondary Licenses" provisions apply. The repository root `LICENSE` is the notice; source files carry no per-file header today.
- The licence covers the code, not the FORMA name, mark or logo. A trademark policy has not been written.

---

## ADR-005: Permissions are decided in trusted chrome

**Context.** Camera, microphone, location, notifications and similar prompts are a common target for spoofing: a page can draw something that looks like a browser prompt.

**Decision.** Permission requests from web content are intercepted in the main process (`src/main/permissions.ts`) and queued. The prompt is drawn by the trusted UI in the sidebar, outside the page's area, so a page cannot draw over or imitate it. A small set is granted without asking (`fullscreen`, `clipboard-sanitized-write`, `pointerLock`, `keyboardLock`, `midi`); a defined set is asked (`media`, `geolocation`, `notifications`, `clipboard-read`, `midiSysex`, `idle-detection`, `window-management`, `storage-access`, `openExternal`); everything else is denied. Answers can be remembered per origin and permission in SQLite. In private windows, remembered "allow" answers last only until quit and remembered "block" answers from normal windows apply. A tab that closes or leaves the origin drops its open requests (denied). USB, HID and serial are denied until a real chooser UI exists. The check handler only returns true for remembered allows.

**Consequences.**

- Good: the prompt cannot be forged by page content; decisions are auditable and revocable in Settings.
- Cost: the sidebar must be visible (or revealed) to show a prompt; behaviour when the sidebar is collapsed must be verified. Only one pending request of a kind per tab is kept; a repeat replaces the older one.
- `keyboardLock` and `pointerLock` are granted silently, which is a known trade-off ([THREAT_MODEL.md](THREAT_MODEL.md)).

---

## ADR-006: Internal pages are drawn by the UI, not loaded as web content

**Context.** Settings, History and Downloads need to look native and need data from main. The common approach is a privileged internal URL (like `chrome://settings`) loaded in a `WebContents` with a special preload. That makes an internal page a web page with extra powers, and a navigation or spoofing bug could expose those powers to the web.

**Decision.** Internal pages are React views rendered by the trusted chrome surface inside the canvas area. A tab of kind `internal` has no `WebContents`; its "URL" `forma://settings` is a label. The address field maps `forma://settings`, `forma://history` and `forma://downloads` to those views, and no other `forma://` URL is navigable. The start page is drawn the same way. The command center is likewise an overlay of trusted UI, not web content.

**Consequences.**

- Good: the only privileged surfaces are the two UI surfaces (same origin, same CSP, same four-function bridge); no page content ever shares a renderer with a privileged page; internal pages cannot be framed or fetched by web content.
- Cost: internal pages cannot be opened as normal URLs from outside (for example by a protocol handler), and they do not appear in per-tab navigation history in the same way as web pages. Pages that need rich native-like UI are built in React, not as plain HTML.
- When the canvas is covered by an internal page, no web `WebContentsView` is attached.
