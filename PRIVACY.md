# Privacy

FORMA collects nothing. There is no telemetry, analytics, account, advertising identifier, crash upload or remote logging, and none is planned. This document says what is stored on your machine and lists every outbound connection FORMA itself makes. It describes the current source, not a promise about the engine's own behaviour; see "Not yet verified".

## What is stored locally

All of it stays on your machine, in Electron's `userData` folder.

| Data | Where | Notes |
| --- | --- | --- |
| Settings, spaces, favorites, per-space notes, saved session (open tabs and their back/forward entries, window bounds), guard preferences | `forma.db`, table `kv` (JSON; session, notes, favorites and guard preferences encrypted) | Session is saved on a short delay and when quitting. Private windows are never saved. |
| History: URL, title, host, visit count, last visit | `forma.db`, table `history2` (encrypted) | Only `http`, `https` and `file` pages. Not recorded in private windows. Capped at 50,000 entries (oldest pruned shortly after startup). Written in batches, at most a second after a visit and always on quit. Clear it in Settings. |
| Site permission decisions (allow or block per origin and permission) | `forma.db`, table `permissions2` (encrypted) | Revocable in Settings. |
| Favicons, per host | `forma.db`, table `favicons2` (encrypted) | Capped at 600 hosts. Not stored for private windows. |
| Cookies, cache, local storage, IndexedDB and other site data | Chromium profile in `userData`, partition `persist:web`; each isolated space has its own partition `persist:space-<id>` | Cleared by Settings > Privacy, or on exit if you choose; both cover isolated spaces too. Deleting an isolated space deletes its site data. Turning isolation off keeps that data on disk (unused) until you clear site data. Managed by Chromium: **not** covered by FORMA's encryption. |
| Encryption key (wrapped by the operating system's secret store) | `vault.key` in `userData` | Useless without your OS account. See [docs/ENCRYPTION.md](docs/ENCRYPTION.md). |
| Tracker filter lists | `assets/guard/engine.bin` (bundled); `userData/guard/` after you press Update | Public data, no personal content. |
| Downloaded files | The OS Downloads folder | The list of recent downloads (up to 60) is kept in memory only. |
| Library: pages, images, text selections you save, with thumbnails, palettes, collections, tags and notes | `library.db` and the `library/` folder in `userData` | Only what you explicitly save. Not used in private windows. Encrypted: every row's titles, addresses, notes, tags and palettes, collection names, saved sessions and Library settings are sealed, and each image file is encrypted with its own key. Export writes a plain (unencrypted) folder to Downloads, because you asked for files. |
| Studio colour palettes, per space | `forma.db`, table `kv` (`studio.palette.<spaceId>`, encrypted) | In private windows palettes live in memory only. Screenshots and palette exports are written to Downloads only when you press Save; nothing leaves the machine. |
| Inspector "Copy for AI" | Nothing stored; written to the clipboard only | Only when you press Copy for AI on a locked element: its selector, box, layout, type, visible text (400 chars) and markup without scripts or styles (2,000 chars) are read in Studio's isolated world. Password fields are never read. Nothing is sent anywhere; you paste it where you choose. |
| Viewport widths per tab, split layout | `forma.db` (inside the encrypted saved session) | Layout only. |
| Tab thumbnails for the deck: a picture of each tab's visible page, at most 640 px wide (JPEG, quality 72) | Memory only, in the main process; sent only to the window's own trusted UI (`tabs.thumbs`) | Taken when the deck opens (the current tab), when you switch away from a tab, and when the tab on screen finishes loading. Tabs in the background are never captured. With the r6 motion set, a full-size picture of the page you leave is also handed to the overlay for the switch animation (about half a second, then discarded). Never written to disk, never sent anywhere else. Dropped when the tab closes; all gone when the window closes. Private windows too, and they vanish with the window. |
| The page's top colour, for the capsule (r6 capsule styles): one `#rrggbb` per tab, the median of the page's top 2 px row, plus the page's own `theme-color` | Memory only, in the main process; sent only to the window's own trusted UI in the tab snapshot | Sampled from a 2 px strip capture of the page on screen after it loads (and ~0.7 s later), after in-page navigations, and when you switch to a tab whose sample is older than 2 s. Nothing else from the strip is kept. Background tabs are not sampled. Never written to disk or sent anywhere. |

`forma.db` encrypts the browsing data listed above with AES-256-GCM, with the key held by Windows DPAPI, the macOS Keychain or the Linux secret store. That stops another account or a copied disk from reading it; it does not stop software running as you. Where no secret store exists (some Linux setups) nothing is encrypted and Settings > Encryption says so. Details and limits: [docs/ENCRYPTION.md](docs/ENCRYPTION.md), [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).

### Import from Chrome

Settings > Import from Chrome (also in the command center, and offered once on an empty start page) brings bookmarks, history and the default search engine from Chrome, Edge, Brave or Chromium on this computer.

- **When anything is read.** Only when you press Import. Opening Settings lists the profile folders it finds (a directory listing, plus the profile display names from `Local State`) and checks which files exist; it does not open bookmarks, history or preferences. The start-page invitation uses a directory listing only, and only while FORMA has no favorites and you have not dismissed it. There is no background reading and no automatic import.
- **What is read.** `Bookmarks` (JSON), `History` (SQLite: URL, title, visit count and last visit time, from the `urls` table), and from `Preferences` the default search provider's URL. Chrome's `History` file is copied, with its `-wal` file, to a private temporary folder, opened read-only there, and the copy is deleted right after. Your browser's own files are never written, moved or locked.
- **What is kept.** Bookmarks become favorites of the current space (folders are flattened into the title; only http and https; repeats skipped; at most 5,000). History goes into FORMA's own history, encrypted like the rest: the last 90 days, newest 20,000 pages at most, merged without duplicates, and within the 50,000-entry history cap. The search engine is taken only if FORMA offers it. Favicons are not imported. Nothing is sent anywhere.
- **Never read.** Passwords (`Login Data`), cookies, saved cards and addresses (`Web Data`), extensions, open tabs and sessions, or any encrypted file. Chrome encrypts cookies with a key bound to its own app, and FORMA does not try to open or bypass that, so you sign in to sites again. FORMA stores no passwords.
- **Private windows** keep nothing, so Import is not available in them.
- Setting the environment variable `FORMA_CHROME_DATA_DIR` makes FORMA look in that folder instead of the real browsers' folders (used for tests and QA with fake profiles); it is not set in normal use.

### Isolated spaces

A space can be isolated: its tabs get their own cookies, storage and cache (`persist:space-<id>`), so a site signed in there does not see the cookies of the same site in other spaces, and the other way round. Tracker blocking, third-party cookie stripping, GPC, HTTPS-Only, permissions and downloads work there exactly as in other spaces. History, favicons and the saved session are shared with the rest of FORMA (encrypted as above). Isolation is not anonymity: the site still sees your IP address. Fingerprinting protection (below) applies in isolated spaces as everywhere.

### Private windows

Each private window gets its own in-memory session (`forma-private-N`, no disk cache) that is discarded when the window closes. FORMA records no history, saves no favicons and does not include the window in the saved session. Permission answers you choose to remember in a private window last only until FORMA quits; a remembered "block" from normal windows applies in private windows, a remembered "allow" does not. Private windows do not hide your activity from sites, your network, or your operating system.

### Fingerprinting protection

Sites can recognise a computer without cookies by reading how it draws (canvas, WebGL), processes sound, and what hardware and screen it reports. FORMA changes those readouts (Settings > Tracking and cookies, Standard by default):

- **Off**: real values.
- **Standard**: canvas and WebGL pixel readouts get a few pixels changed by one shade, audio data gets noise around -80 dB; the GPU is reported as a common integrated one, CPU cores as 4 or 8, memory as 8 GB, the screen as the window size, no gamepads, and the Battery API is removed. Small reads (under 256 pixels, such as colour pickers) stay exact.
- **Strict**: as Standard, and canvas/WebGL readouts become a noise image and the GPU name is hidden. Map and drawing sites can show broken labels or images.
- **Per site**: the site panel next to the address turns it off for one site.

The noise comes from a random key made fresh each time FORMA starts (and for each private window), combined with the site's registrable domain (HMAC-SHA256). So a site sees the same values all session (it does not break), a different site sees different values (it cannot link you), and the next session is different again. The key never leaves memory and is never stored.

How it works, and the one rule it changes: a small script FORMA ships runs in every frame of every page before the page's own scripts, and replaces those functions. It reads nothing from the page and sends nothing anywhere; the only thing it tells FORMA is a number (how many reads it changed, shown in the site panel). Details and limits: [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) (B1-I2, "Rule change"), [docs/KNOWN_ISSUES.md](docs/KNOWN_ISSUES.md). Not covered: web workers, fonts, time zone and others listed there.

## Outbound connections made by FORMA

"By FORMA" means requests initiated by FORMA's own code. Web pages you open make their own requests like in any browser; those are not listed here.

| # | What | When | Destination | Data sent | Avoidable |
| --- | --- | --- | --- | --- | --- |
| 1 | Startup | Never | None | None | n/a. FORMA makes no request at startup. |
| 2 | Page loads | When you navigate, open a link, or restore a sleeping tab | The site you chose, and whatever that page loads | Normal browser requests, including cookies for that site. The user agent, `navigator.userAgentData` and the `Sec-CH-UA` headers name stable Google Chrome of the same engine version, with no Electron or FORMA token. With "Language sites see: Common", `Accept-Language` is `en-US,en;q=0.9` | Do not open the page |
| 3 | Web search | Only when you submit text that is not an address, or use "Search for" in the context menu | The search engine you selected: DuckDuckGo (default), Google, Bing, Brave Search, Startpage or Ecosia | Your query in the URL, plus normal request metadata (IP address, user agent) | Type addresses instead; the engine's own privacy terms apply |
| 4 | Favicons | After a page declares an icon | The icon URL the page declared, fetched through that page's own session with credentials omitted. `data:` icons are read locally | A plain GET for the image. Only images up to 150 kB are kept | Not currently configurable |
| 5 | Downloads | When you start one | The URL you chose to download | Normal request | Do not download |
| 6 | Tracker list update | **Only** when you press "Update lists" in Settings > Tracking and cookies (or run the command-center row). Never automatically | `raw.githubusercontent.com`: 14 list files from `ghostery/adblocker`'s `packages/adblocker/assets` (EasyList, EasyPrivacy, uBlock Origin lists, Peter Lowe's list, and one resources file); exact URLs are in `scripts/guard-lists.mjs` via the package's `adsAndTrackingLists` | Plain GETs. No cookies, no identifiers; GitHub sees your IP address and user agent | Do not press it. The bundled lists are used otherwise |
| 7 | Secure DNS | **Off by default.** Only if you turn it on in Settings > Connection | The provider you pick: Cloudflare, Quad9, Mullvad or Google DNS over HTTPS | The name of every site you visit (not the page or its content), encrypted, instead of going to your network's resolver | Leave it off |
| 8 | Saving an image to the Library | Only when you choose "Save image to Library" | The image URL you clicked, fetched through that tab's own session | A plain GET like the page's own image request. Capped at 15 MB; content type and file signature checked | Do not save images |
| 9 | Local UI | Always | `forma-ui://app` (custom scheme served from the app's own files) in production; `localhost` Vite server in development only | None leaves the machine | n/a |

Site requests are different from FORMA's: with tracking protection on, FORMA stops a page from loading known trackers (nothing is sent to them), and with third-party cookie blocking on it removes cookies from requests a page makes to other sites. It adds the `Sec-GPC: 1` header to requests unless you turn that off. These change what a page's own requests carry; they are not requests FORMA makes. Also:

- **Tracking parameters.** With "Remove tracking from links" on (default), when you open a page whose address carries parameters that only identify the click (such as `utm_source`, `fbclid`, `gclid`; the list is in `src/shared/cleanurl.ts`), FORMA removes them before the request leaves, for top-level page loads only. If the site puts them back with a redirect, FORMA lets it (once per address within 10 seconds) rather than loop. Not applied to sites excepted from tracker protection.
- **Referrer.** A request to a different site carries at most the referring page's origin (`https://example.com/`), never its path or query, even if the page asks for more. Same-site requests are unchanged.
- **Proxy.** On Windows FORMA uses the proxy you set in Windows (a manual proxy server or a setup script address), or none, read from the registry with `reg query` (a local read; the last answer is kept sealed in `forma.db` so startup needs no read, and Windows is read again 2 s after start and when a window regains focus, at most once a minute). It does **not** search the network for a proxy (WPAD, "Automatically detect settings") unless it is turned on (guard preference `proxyAutoDetect`; its Settings > Connection row is requested from the pages workstream and is not there yet, see notes/r6-light.md): that search sends a DHCP query and a DNS lookup for `wpad` on your local network, and a network that answers can route your browsing through its proxy. Off, FORMA's first page also loads about 1 second sooner (docs/PERF.md). If your network needs WPAD (some offices do), it has to be turned on; until the Settings row lands that is not possible from the UI, which is listed in docs/KNOWN_ISSUES.md.
- **Spellcheck makes no connection** (measured r6 on Windows with a network log). Spellchecking in text fields uses the operating system's spellchecker (Windows, macOS) for the OS locale plus `en-US`; what you type is checked on the machine. For a language the OS spellchecker lacks, Chromium would download a Hunspell dictionary from Google (`redirector.gvt1.com`, measured before the fix); FORMA points that download at a local address Chromium refuses, so no dictionary is fetched and such a language is simply not checked. On Linux, where there is no OS spellchecker, this means no spellchecking until FORMA ships or offers dictionaries (opt-in). Dictionaries are never downloaded silently.
- **WebRTC.** Web pages may only use the default route's public interface for WebRTC (`default_public_interface_only`), so a page cannot read your local network addresses through it. Calls and screen sharing still work; some peer-to-peer connections may fall back to a relay.

FORMA does **not**: check for updates, send crash reports, contact any sync or account service, fetch Safe Browsing lists, look up fonts or icons from a CDN (Geist fonts and all icons are bundled), or resolve links through a proxy service. The source contains no use of Electron's `crashReporter` or `autoUpdater`.

Opening a page, link or download in another application (the "open in app" permission, "Show in folder", "Open file") is a local action handed to the operating system.

## Not yet verified

FORMA is built on Electron, which embeds Chromium. Chromium and Electron components can make network requests that FORMA's code does not initiate. These have **not** yet been measured; a network review is planned for phase 6 ([ROADMAP.md](ROADMAP.md)). Known or suspected items to check:

- **DNS.** Name resolution uses the platform resolver, or the DNS-over-HTTPS provider you chose in Settings. With Secure DNS set to Off, FORMA tells Chromium explicitly not to use DoH, so Chromium's own automatic upgrade does not run unannounced. When DoH is on, resolving the provider's own name still uses the system resolver once.
- **TLS certificate handling.** Fetching intermediate certificates during connection setup is up to Chromium's network stack. Measured: this Electron build does not check revocation (a revoked test certificate loads). Certificate Transparency enforcement could not be measured and should be assumed absent.
- **Chromium field trials and component updates.** Believed inactive in Electron, not verified.
- **Developer tools.** Opening DevTools may fetch resources (for example frontend assets or source maps); to be checked.

Until the review is done, do not read this document as a guarantee that no unlisted packet leaves the machine. When it is done, the method and results will be added here.

## Your controls

Settings > Privacy clears history (last hour or all), cookies, cache, or all site data. Settings > Site permissions revokes remembered answers. Settings > Tracking and cookies controls tracker blocking, third-party cookies, the Global Privacy Control header, fingerprinting protection and the language sites see; Settings > Connection controls HTTPS-Only and Secure DNS; the site panel next to the address changes protection for one site. HTTPS-first can be turned off in Settings > Search; it is on by default. There is no telemetry setting because there is nothing to turn off.
