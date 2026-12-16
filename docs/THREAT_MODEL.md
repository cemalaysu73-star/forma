# Threat model

Status: second version (guard workstream, round 2), written by the maintainers from the current source. It has **not** been independently reviewed. Mitigations listed are what the code does today, not what a test has proven; where a mitigation relies on Chromium or Electron it says so. Review the open risks at the end first.

Scope: FORMA 0.1.0 (pre-alpha, unreleased), run from source.

## 1. Assets

| Asset | Where | Why it matters |
| --- | --- | --- |
| Browsing session state: cookies, local storage, logged-in sessions | Chromium profile, `persist:web` | Account takeover if stolen or leaked across sites |
| Browsing history, favorites, notes, open tabs | `forma.db`, saved session | Privacy; reveals interests and activity |
| Remembered permission decisions | `forma.db`, `permissions` | A wrongly granted camera, mic or location |
| Camera, microphone, location, clipboard | OS, through Chromium | Surveillance, data theft |
| Files on disk | Downloads folder, user files | Malware delivery, overwrite |
| The user's trust in the address and prompts shown by FORMA | Trusted chrome | Phishing, spoofing |
| The integrity of the main process | `src/main` | Full user privileges if compromised |
| The build and its dependencies | npm, Electron binaries | Supply-chain compromise |

## 2. Actors

| Actor | Capability |
| --- | --- |
| Malicious or compromised website | Arbitrary HTML, JavaScript, WebAssembly, cookies, redirects, popups, downloads, permission requests, fullscreen |
| Third-party content in a page (ads, widgets, iframes) | As above within its frame, often in an unrelated origin |
| Network attacker | Observe or modify unencrypted traffic; present invalid certificates; DNS spoofing |
| Malicious file or link opened by the user | Document or executable delivered by download or `file:` |
| Local attacker with access to the user account | Read or edit `forma.db` and the profile; attach to dev server in development |
| Other local software | Same as local attacker, without physical access |
| Supply-chain attacker | Malicious package version, compromised release artifact |
| Renderer exploit author | Memory-safety bug in Chromium's renderer, aiming to escape the sandbox |

Out of scope: a state-level adversary, hardware attacks, a fully compromised OS, malicious maintainers.

## 3. Trust boundaries

See the diagram in [ARCHITECTURE.md](ARCHITECTURE.md).

- **B1** Web content to the rest of the browser (Chromium renderer sandbox and Mojo IPC).
- **B2** Web content to trusted chrome (what a page can see, draw, or imitate).
- **B3** Trusted UI to the main process (the FORMA IPC bridge).
- **B4** Browser to the network.
- **B5** Browser to local storage.
- **B6** Browser to the operating system (external applications, files).
- **B7** Build and dependencies to the shipped app.

## 4. Threats and mitigations (STRIDE-style)

S = spoofing, T = tampering, R = repudiation, I = information disclosure, D = denial of service, E = elevation of privilege. R is largely not applicable: FORMA has no accounts and keeps no audit log.

### B1: Web content to the browser

| ID | Threat | Mitigation today | Gap |
| --- | --- | --- | --- |
| B1-E1 | A renderer exploit escapes to the OS | Tab views use `sandbox: true`, `contextIsolation`, no Node, `webSecurity`; the only preload is the sandboxed page preload (see B1-I2); every renderer process reports `sandboxed` in `app.getAppMetrics()` and cross-site iframes run in their own process (both checked by `qa-guard`); the OS-level Chromium sandbox does the real work | Depends entirely on Chromium and on how current Electron is. No Electron fuses are configured (no packaged build). No independent review |
| B1-E2 | A page reaches Node or the FORMA bridge | No Node in tab contexts. The page preload (`out/preload/page.cjs`, session preload `forma-page`) runs sandboxed in every frame (`nodeIntegrationInSubFrames` only makes Chromium run it in subframes; with the sandbox it grants no Node). It exposes nothing to the page: it asks main for its frame's settings (`forma:page-config`, answered only for web sessions) and sends one integer, the count of randomised reads (`forma:fp-count`, validated). `<webview>` blocked; popups forced to sandbox and isolation; UI IPC rejects senders that are not registered UI surfaces (the page preload has no access to `forma:cmd`) | A page can send `forma:fp-count` messages itself only if it breaks the isolated world; the worst effect is a wrong counter |
| B1-E3 | A page opens a window that carries privileged preferences | `setWindowOpenHandler` allows only `http(s)` and `about:blank`, and adopted popup preferences are overridden to sandbox and isolation. A shift-click (`new-window`, no features) opens the link in Peek instead, which is a normal sandboxed tab view outside the tab list | Popups keep `window.opener` by design. Permission requests from a Peek view are refused (no tab to attribute them to) |
| B1-I1 | A page learns local network addresses through WebRTC | Every tab's WebRTC IP policy is `default_public_interface_only` (checked by `qa-guard`) | Peer-to-peer may fall back to a relay; the public address is visible to peers as in any browser |
| B1-I2 | A site identifies the machine by fingerprinting (canvas, WebGL, audio, GPU name, hardware, screen, user agent) | Fingerprinting protection, Standard by default (Off / Standard / Strict, per-site exception). A key per session (new each launch and per private window) and per site (HMAC-SHA256 of the registrable domain of the top-level page) drives small, deterministic noise: canvas and WebGL readouts get one-shade changes on a few pixels (reads under 256 pixels exact), audio data about -80 dB noise; GPU name, `hardwareConcurrency` (4 or 8), `deviceMemory` (8), screen (= window size), gamepads (empty) and Battery API (removed) report common values. Strict turns canvas/WebGL readouts into noise and hides the GPU name. The user agent, `userAgentData` brands and `Sec-CH-UA` headers name stable Google Chrome of the same version with no Electron or FORMA token. Patched in the page's main world before its first script, in every frame including cross-site and script-created `about:blank` frames, with native-looking functions. All checked by `qa-guard` with hashes | Dedicated, shared and service workers are not covered (real core count, unfarbled OffscreenCanvas, Chromium-only brands). Fonts, timezone, CSS media queries, speech voices and WebGPU limits are untouched. The patches are detectable by a determined script (timing, Proxy edge cases), and patched values must agree with each other. Not anonymity: IP address and behaviour still identify |
| B1-D1 | A page hangs or crashes its renderer, or traps the user with `beforeunload` | Crashed state shown in the UI; tab close falls back after 3 s if the page never answers `beforeunload` | A page can still consume CPU or memory; no per-tab resource limits, no throttling policy beyond Chromium's |
| B1-D2 | Many large downloads or favicon fetches | Favicons capped at 150 kB, enforced while streaming (a larger declared or actual body is abandoned), 600 hosts; downloads list capped at 60 | Downloads have no size or rate limit |

### B2: Web content to trusted chrome

| ID | Threat | Mitigation today | Gap |
| --- | --- | --- | --- |
| B2-S1 | Address spoofing with look-alike Unicode domains | Hosts are displayed in ASCII/punycode (`displayUrl`) | Only the host is normalised; very long paths or subdomain tricks are shown as-is |
| B2-S2 | A page forges a permission prompt or the lock indicator | Prompts, the address and the security state are drawn by trusted chrome outside the page's area (ADR-005) | A page can draw something that looks like FORMA chrome inside its own area; nothing prevents imitation of the sidebar in page content |
| B2-S3 | HTML fullscreen used to hide the chrome and imitate it | Fullscreen exits on Esc (Chromium default); the window leaves fullscreen when the tab closes | FORMA draws no "this page is full screen" notice; `fullscreen` is granted without asking |
| B2-S4 | A page captures keyboard shortcuts or the keyboard | FORMA shortcuts are matched in main (`before-input-event`) before the page sees them | `keyboardLock` and `pointerLock` are granted without a prompt |
| B2-S5 | Internal pages impersonated by a web page at `forma://...` | No `forma://` URL loads in a `WebContents`; internal pages are UI views, not documents (ADR-006) | A page's content can read like a settings page; the security indicator for internal tabs is the only distinction |
| B2-S6 | A page opens `javascript:`, `data:` or other dangerous URLs through the address field | The address field refuses them (`resolveInput` turns them into searches); in-page navigations are limited to `http(s)`, `file`, `about`, `data`, `blob` | Pages may still navigate to `data:` and `blob:` URLs, which Chromium restricts for top-level navigation on its own; not tested here |
| B2-I1 | Cross-origin leakage between normal and private windows | Separate sessions; private windows use in-memory partitions | A private window gets its own fingerprinting key, so its readouts differ from normal windows; workers and untouched surfaces (B1-I2) still link them |
| B2-I2 | A site links an identity across contexts the user keeps apart (work and personal) | Isolated spaces: each gets its own persistent partition (`persist:space-<id>`) with the same guard configuration as `persist:web`; tabs move partition when isolation changes or the tab moves space (asleep, then reloaded in the new partition); clear-data and clear-on-exit cover every isolated partition (checked by `qa-guard`) | Same IP address; spaces of one window share a fingerprinting key per site; history and favicons are shared FORMA-side |

### B3: Trusted UI to main (IPC)

| ID | Threat | Mitigation today | Gap |
| --- | --- | --- | --- |
| B3-E1 | A compromised or buggy UI sends a crafted command | Every command and query is validated against a strict shape: known type, no extra keys, typed and bounded fields; `settings.set` patch keys and ranges checked | The validator has known defects (below). Validation does not check that ids refer to existing objects; main ignores unknown ids |
| B3-S1 | A non-UI `WebContents` calls the channels | `ipcMain.handle` calls are answered only for registered UI surfaces whose frame origin equals the UI origin | The origin check uses the sender frame URL; a bug in how origins are derived would defeat it. Not fuzzed |
| B3-T1 | Script injection into the UI (XSS) | React escapes text; no `dangerouslySetInnerHTML` or `innerHTML` in the codebase; production CSP forbids inline script and network connections | No CSP in development builds. The UI renders page-controlled strings (titles, URLs, favicons as `data:` images) so any escaping slip matters |
| B3-T2 | UI navigated away or made to open windows | `will-navigate`, `will-redirect` and `will-frame-navigate` outside `forma-ui://app/` prevented, window open denied on UI contents; the UI session cancels every `http(s)`/`ws(s)` request (only the dev server in development) and denies all permissions | None known |
| B3-E2 | Hidden accelerators or DevTools reach the trusted UI | Production builds set no application menu (Electron's default one carried reload and Ctrl+Shift+I for the UI) and close DevTools on UI contents as soon as they open; `<webview>` attachment is refused everywhere (checked by `qa-guard`) | Development builds keep DevTools on purpose |
| B3-D1 | Message flooding from the UI | Snapshots coalesced to one per ~8 ms; progress updates throttled to ~6 per second | No rate limit on incoming commands |

Known defects in `src/shared/commands.ts`, marked `it.fails` in `tests/commands.test.ts`: the extra-key check and the settings-key check use `key in object`, which also matches inherited names (`constructor`, `toString`, `__proto__`). Consequences today: a command may carry an extra key named like an `Object.prototype` member and still validate; a `settings.set` patch containing `constructor` or `toString` validates, and the value is then merged into stored settings; an own `__proto__` key in a settings patch makes the validator throw instead of returning false. None gives an attacker code execution; they weaken the "no unexpected keys" guarantee. To be fixed with `Object.hasOwn`.

### B4: Network

| ID | Threat | Mitigation today | Gap |
| --- | --- | --- | --- |
| B4-I1 | Passive observation of typed hosts | HTTPS-first for typed bare hosts; explicit "Load without HTTPS" after a failed upgrade | Explicit `http://` links and local hosts load as typed; no mixed-content upgrade beyond Chromium defaults |
| B4-T1 | Active MITM with a forged certificate | Certificate errors are never bypassable: no `certificate-error` handler exists, so Chromium's default (reject) applies, and the error page offers no proceed button | **Revocation, measured** (`qa-guard`, internet): this Electron build loads `revoked.badssl.com` (no online revocation check, no CRLSet updates), so a revoked certificate from a trusted CA is accepted. **Certificate Transparency, not measured**: the `no-sct.badssl.com` test certificate gave one load and one `ERR_CERT_DATE_INVALID` in two runs on 16 Dec 2026, so it proves nothing; Electron is not known to ship Chrome's CT log list, so assume CT is not enforced. Neither is fixable without the component updater or bundled data |
| B4-I2 | Search queries sent to a third party | The engine is a visible setting; searching is the only time FORMA sends text to it | The engine sees the query and IP address |
| B4-I4 | Cross-site tracking through third-party requests and cookies | Known trackers and ad networks are blocked before the request leaves (bundled Ghostery engine, network rules only, per-site exception). The engine loads asynchronously at startup; until it is ready, third-party requests that need a verdict are held, not let through (unit test and `qa-guard`). Cookies are removed from third-party requests and responses (registrable-domain comparison with the Public Suffix List, per-site allow); `Sec-GPC: 1` sent by default; cross-site `Referer` cut to the origin; click-tracking parameters removed from top-level navigations (on by default, loop-guarded) | Blocking is list-based and by network request only: first-party trackers and anything not on the lists get through. Cookies written by script inside a third-party frame (`document.cookie`) are not intercepted (they are still never sent on third-party requests). Fingerprinting: see B1-I2. Chromium's own storage partitioning is the only limit on other third-party storage |
| B4-T3 | Downgrade to plain http | HTTPS-first for typed hosts; optional HTTPS-Only mode upgrades every http frame (default port, non-private hosts) and fails closed, with a per-site exception | Off by default. Mixed scripts and fetches on https pages are blocked by Chromium (checked by `qa-guard`); mixed images are auto-upgraded by Chromium. Explicit non-default ports are not upgraded |
| B4-I5 | Hostnames visible to the network resolver | Optional DNS over HTTPS (Cloudflare, Quad9, Mullvad, Google), off by default, strict or automatic | Moves trust to the chosen provider. The provider's own name is resolved with the system resolver. Not verified against a packet capture |
| B4-S1 | Login credentials typed into a prompt a page drew | HTTP authentication is asked in trusted chrome, shows host, realm and whether the connection is encrypted, sends only on submit, stores nothing | A site can still show its own HTML login form; that is unrelated to this prompt |
| B4-T4 | A hostile local network answers proxy auto-discovery (WPAD over DHCP or DNS) and routes browsing through its proxy, which sees every host and all plain-http traffic and can block or fingerprint | Auto-detection is off by default (r6, `guard.proxyAutoDetect`): web sessions get an explicit proxy config from the Windows settings the user made (manual server or setup-script URL, read with `reg query`), otherwise direct. On only when the user turns it on (Settings row pending, r6) | A setup-script (PAC) URL the user or a policy configured is still fetched and trusted, like in Chrome. HTTPS content stays encrypted through any proxy; certificate errors stay unbypassable |
| B4-I3 | Unlisted background requests from Chromium or Electron | None beyond not enabling optional features | Not reviewed; planned network review ([PRIVACY.md](../PRIVACY.md)) |
| B4-T2 | Malicious sites, phishing, malware | None specific | No Safe Browsing, no reputation checks, no download scanning |

### B5: Local storage

| ID | Threat | Mitigation today | Gap |
| --- | --- | --- | --- |
| B5-I1 | Another account, a backup or a copied disk reads history, session, notes or permissions | `forma.db` data (now including Studio palettes) and the Library (`library.db` rows, collections, saved sessions, settings, and every image file with its own key) are sealed with AES-256-GCM under a key wrapped by DPAPI, Keychain or libsecret ([ENCRYPTION.md](ENCRYPTION.md)); row ids are keyed hashes; old plaintext is migrated and scrubbed. Verified by `scripts/qa-guard.mjs` (scans both databases, their WAL and the image files) | Software running as the user can unwrap the same key. The Chromium profile (cookies, cache, storage) is not encrypted by FORMA; cookie encryption needs the `EnableCookieEncryption` fuse, which is off in the development Electron binary (read from the binary, shown in Settings > Encryption, `scripts/fuses.mjs`). File sizes and write times are visible. Where no secret store exists (Linux without a keyring) nothing is encrypted; the UI says so |
| B5-T1 | Another process edits `forma.db` (for example to pre-approve a permission) | Records are authenticated: an edited, swapped or forged sealed row fails to open and is ignored. Plaintext rows on an encrypted profile are re-sealed only if they validate | Whoever can run as the user can use the key and write valid records. Without a secret store there is no integrity protection. Deleting rows is not detected |
| B5-I2 | Private-window data written to disk | In-memory partitions with no cache; no history or favicon writes; excluded from the saved session | Not verified by inspecting the disk after a private session. Swap files, OS crash dumps and DNS caches are outside FORMA's control |
| B5-T2 | SQL injection through history search | All statements parameterised; `LIKE` metacharacters escaped | None known |
| B5-D1 | Database corruption | WAL mode | No backup, repair or migration tooling |

### B6: Operating system

| ID | Threat | Mitigation today | Gap |
| --- | --- | --- | --- |
| B6-E1 | A page launches another application | `openExternal` is a permission that asks in trusted chrome, with the URL scheme shown | The decision can be remembered per origin; scheme-level policy is not implemented |
| B6-E2 | A downloaded file is run by mistake | Downloads go to the Downloads folder with sanitised names (no separators, bidi overrides, device names), non-clobbering; "Open" on a program, script, installer, shortcut or macro document asks in a native dialog first (extension-based); Windows Mark-of-the-Web is present (verified) or written by FORMA | A site can still start a download without a gesture or prompt. The warning is by file extension only: it does not inspect content and does not cover "Show in folder" then double-click. No malware scanning. Mark-of-the-Web not verified on macOS/Linux (not applicable) or on filesystems without alternate data streams |
| B6-E5 | A page captures the screen | `getDisplayMedia` goes through a source picker in trusted chrome, asked every time, refused if the picker cannot be shown | The user can choose to share a window that shows secrets. No indicator is drawn while sharing beyond Chromium's own |
| B6-E3 | Device access (USB, HID, serial, Bluetooth), sensors and other powerful features | Denied; device permission handler returns false; USB, HID, serial and Bluetooth selection events cancelled; sensors, local fonts, window management, idle detection and storage access denied by the permission check handler; MIDI asks like MIDI sysex instead of being granted silently. `qa-guard` calls each picker with a user gesture and queries each permission | None while denied; a future chooser needs its own review |
| B6-E4 | A web page reaching local files, or a local file page reading others | A tab may navigate to `file:` only when it is already showing a `file:` page or the user typed it: `will-navigate` from an http(s) page to `file:` is refused; Chromium refuses `file:` frames and fetches from web origins. `qa-guard` tries all three from an http page | A `file:` page the user opened is subject to Chromium's `file:` origin rules only |
| B6-I1 | Clipboard theft | Reading the clipboard asks; sanitized writes are allowed without asking | None known |

### B7: Build and supply chain

| ID | Threat | Mitigation today | Gap |
| --- | --- | --- | --- |
| B7-T1 | A compromised npm package | `package-lock.json` pins versions; the dependency list is short (React, react-dom, geist fonts at runtime; the rest are dev tools) | No automated audit in CI, no provenance checks, no reproducible builds, no SBOM in CI yet ([RELEASE.md](RELEASE.md)) |
| B7-T2 | Tampered release artifacts | None today: there are no releases | Signed releases and published checksums are planned (phase 8) |
| B7-E1 | A stale engine with known vulnerabilities | Update policy defined ([RELEASE.md](RELEASE.md)) | No auto-update; users must install new builds; nothing enforces the policy yet |

### B8: Another browser's profile folder (Import from Chrome)

The importer (`src/main/features/importer/`) reads files written by another program, so their contents are untrusted input: a damaged profile, a profile edited by malware, or a file planted to exploit a parser. Nothing is read before the user presses Import; detection is a directory listing and `Local State` (display names only).

| ID | Threat | Mitigation today | Gap |
| --- | --- | --- | --- |
| B8-T1 | A crafted `Bookmarks`, `Preferences` or `Local State` (huge file, deep nesting, wrong types, control characters, `javascript:` or `file:` URLs) | Size checked with `stat` before reading (32 MB, 8 MB for Local State); `JSON.parse` in a try; the walk has a depth limit (32), a node limit and a bookmark cap (5,000); every field type-checked; only http(s) URLs kept; titles stripped of control characters and truncated; unknown roots ignored. Imported favorites are plain data and open only through the normal navigation path | None known |
| B8-T2 | A crafted `History` SQLite file (malicious schema, huge table, hostile values) | Copied first (cap 1 GB) to a private temp folder and opened read-only with `node:sqlite`; the copy is deleted in `finally`; only the `urls` columns needed are queried with fixed SQL (no file-derived SQL); row count capped in the query (20,000); values type-checked, BigInt-safe timestamps range-checked, URLs filtered and bounded; any failure is a message, not a crash | SQLite's own parser still reads an untrusted file; it runs in the main process (no sandbox). Mitigated by the user choosing the profile and the cap on size, not eliminated |
| B8-E1 | The UI makes main read an arbitrary path | `importer.run` carries only a profile id; main re-detects profiles itself and resolves the id against that list (folder names must match `Default` or `Profile N`); the schema rejects extra keys; there is no path in any importer command | None known |
| B8-I1 | Reading secrets by accident | The module opens only `Local State`, `Bookmarks`, `History` and `Preferences`. It never opens `Login Data`, `Cookies`, `Web Data`, `Network`, `Extensions` or `Sessions`, and does not try to decrypt Chrome's app-bound encryption | A code change could add a read; the file list is stated at the top of `chrome.ts` and in PRIVACY.md |
| B8-D1 | A huge or locked import freezes the browser | Imports run only on the click, one at a time, in one transaction; a locked file gives a message ("close the other browser") | The import runs on the main thread (about 20,000 sealed rows); not measured on a slow disk |

## 5. Open risks

These are known and accepted for pre-alpha. They are not hidden by the mitigations above.

1. **No independent security review or penetration test.** All statements in this document are the authors' own.
2. **No Safe Browsing.** No warning for phishing or malware sites or downloads.
3. **Renderer exploits rely on the Chromium sandbox.** FORMA adds no second layer. If Electron lags behind Chromium security releases, known exploits apply. There is no auto-update.
4. **The Chromium profile is not encrypted at rest** (cookies, cache, storage) in development runs; a packaged build turns on Chromium's cookie encryption with the fuse. FORMA's own databases and Library files are, but the key is available to any process running as the user; and without an OS secret store there is no encryption at all.
5. **Unreviewed background network traffic** from Chromium and Electron. The inventory in [PRIVACY.md](../PRIVACY.md) covers FORMA's own requests only.
6. **IPC validator defects** described under B3 (prototype-name keys). Low impact, not yet fixed.
7. **Silent grants** of `fullscreen`, `keyboardLock` and `pointerLock`, and no fullscreen notice.
8. **Downloads start without a prompt**; the open-warning is extension-based only.
9. ~~Favicon fetch reads the full body before its size limit.~~ Resolved: the cap is enforced while streaming.
10. **No Electron fuses, ASAR integrity or code signing**, because there is no packaged build yet. `node scripts/fuses.mjs` reads the fuse wire of a binary (read-only) and compares it with the configuration; for the development binary it reports 7 differences, including cookie encryption off. The reviewed fuse set (RunAsNode off, cookie encryption on, NODE_OPTIONS and `--inspect` off, embedded ASAR integrity on, load only from ASAR, no extra `file:` privileges) is in `src/main/engine/fuses.ts`, pinned by a test, to apply when packaging is approved.
11. **Embedded-browser limitations** (for example Google sign-in refusal) push users toward other browsers for those sites; this is a usability risk, not a technical one.
12. **Cross-platform behaviour unverified.** The threat model assumes Chromium's sandbox works on each OS as documented by Electron; FORMA has not verified it on macOS or Linux.
13. **Dev-mode UI** is served from a local Vite server without the production CSP. Do not browse untrusted sites in a development run.
14. **Tracker blocking is list-based** and uses lists from a public GitHub mirror; an update is not signed, only fetched over TLS.
15. **Third-party cookie blocking does not cover script-written cookies** inside third-party frames.
16. ~~`safeStorage` sync API deprecated.~~ Resolved: the vault uses the async API and migrates v1 key files (see [ENCRYPTION.md](ENCRYPTION.md)). The sync API remains only as a one-time fallback for reading an old key file.
17. **Chromium command line**: FORMA enables only `OverlayScrollbar`; a test and `qa-guard` check that no switch weakening security (`--no-sandbox`, `--disable-web-security`, `--ignore-certificate-errors`, remote debugging, `--js-flags` and others in `src/main/engine/switches.ts`) is present.
18. **Fingerprinting protection is partial** (B1-I2): workers are not covered, several surfaces are untouched, and the patches are detectable. It reduces cross-site linking by the common canvas/WebGL/audio/hardware techniques; it does not make FORMA users indistinguishable.
19. **No revocation checking** (measured) **and, presumably, no Certificate Transparency enforcement** (not measurable with the current test site) (B4-T1).

## Rule change: the page preload (guard, round 3)

Before round 3 the rule was "no preload in tab contexts" and "page scripts only in an isolated world and only on an explicit user action". Fingerprinting protection cannot work that way: it must change what the page's own scripts see, before they run, in every frame. The owner asked for it, so the rule is now:

- **One** page preload, `forma-page`, registered per web session by the guard (`session.registerPreloadScript`), never in the UI session. It runs sandboxed, with no Node, in every frame.
- Its only main-world code is `installFarbling` (`src/preload/farble.ts`), passed by value with `contextBridge.executeInMainWorld`: it replaces native functions with native-looking wrappers and adds nothing to the page's globals.
- It reads nothing from the page and collects nothing. The only messages are the synchronous settings request and the integer count; main never receives page content from it.
- Studio's and Flow's page scripts keep the old rule (isolated world, explicit user action).

The hard rule in CLAUDE.md should be read with this exception.

## 6. Reviewing and updating this document

Update it in the same pull request as any change that touches a trust boundary: new IPC commands, new `webPreferences`, new permission handling, new network requests, new stored data. Phase 6 and phase 8 of the [ROADMAP](../ROADMAP.md) include revisiting every row above with tests and an external reviewer.


## Forma Studio (creative tools) — r2

- Tools run only while the user has one active; nothing reads page content in the background.
- The inspector runs a fixed function in isolated world 1717 via `executeJavaScriptInIsolatedWorld`, only on the user's pointer while the inspector or element capture is active. Main rebuilds the result field by field (`sanitizeInspect`) and the UI renders it as text only.
- `webContents.debugger` is attached for a single element or full-page capture and detached in `finally`; a capture refuses if a debugger is already attached.
- Exported image bytes coming from the UI are checked against the format's magic number before writing to Downloads. Design overlay files are read in main (≤ 40 MB, PNG/JPEG/WebP signature check) and passed to the overlay as a data URL.
- The overlay surface is trusted UI (forma-ui session, CSP); page content never draws into it.
