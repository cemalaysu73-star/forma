# Known issues

Honest list of what is missing, partial or unverified. Updated by the main session.

## Browser engine and platform
- No Safe Browsing (no malware/phishing list). Tracker blocking is list-based (Ghostery engine, bundled lists).
- No Widevine: DRM video (Netflix, Spotify web) will not play.
- Google sign-in may refuse embedded-browser user agents in some flows.
- Only Windows 11 has been run. macOS and Linux paths (traffic lights, Keychain/libsecret vault) are untested.
- Custom window controls on Windows: no Snap Layouts flyout on hover over maximize.
- Spellcheck uses the OS locale list; no language picker yet.
- Geolocation has no provider configured; sites asking for location get nothing after allow.

## Security and privacy
- Chromium's own profile (cookies, cache, local storage) is not encrypted by FORMA; that needs the `EnableCookieEncryption` fuse in a packaged build. No packaging yet, so no fuses are flipped (the reviewed fuse set is in `src/main/engine/fuses.ts`).
- `library.db` (Flow) and Studio palettes in `kv` are not sealed by the vault yet.
- Third-party cookie blocking covers headers only; cookies written by script inside a third-party frame are not intercepted (they are never sent on third-party requests).
- Tracker list updates are fetched over TLS but not signature-checked.
- No independent security review. FORMA is not production-secure.

## Features
- Split view: tabs enter a split from the command center; dragging a tab onto the table to split is not built.
- Responsive preview is width only (the page's real viewport width); no device pixel ratio, touch or user-agent emulation.
- Focus mode reveals the sidebar on a left-edge hover by giving it its width back (the page reflows), not as a floating panel.
- Guard prompts (HTTP sign-in, screen picker) render in the sidebar; in the icon-only rail they are cramped.
- Downloads list is in memory only (lost on quit).
- Library: no drag-and-drop of image files.
- Rulers measure the viewport, not page scroll position.

## Tooling
- Running two builds at once (`node scripts/build.mjs`) can leave `out/renderer` empty; rebuild before QA.
- CDP key presses in Playwright do not reach main's `before-input-event`; QA drives commands with `window.forma.send`.

## Added r3 (15 Dec 2026, night)
- Memory: after the engine changes the browser process uses ~28 MB more private memory per run; main-process JS is only 9–13 MB, cause unexplained (notes/r2-engine.md).
- Overlay (thin) scrollbars on web pages need `--enable-features=OverlayScrollbar` on the real command line; `npm start`, dev and QA pass it. A packaged build needs the same flag from its launcher — not done.
- Sheet sets: scroll linking is proportional (same fraction of the page), not by element; it follows wheel, touchpad and scroll keys, not dragging the scrollbar. Emulated sheets report the emulated width, not a device (no touch, no mobile user agent).
- Peek: a peeked page cannot get site permissions (camera, location…) until it is opened as a tab; its prompts are refused.
- Peek's sheet fades in place; only the head and crop marks move (native views cannot be animated in CSS).
- QA downloads write to the real Downloads folder (needs a QA-only folder in main).
- No `download.retry` command and no dangerous flag in the downloads snapshot yet.

## Added r3 guard (16 Dec 2026): fingerprinting, encryption, hardening
- Fingerprinting protection does not reach workers: a dedicated, shared or service worker sees the real `hardwareConcurrency`, an unfarbled OffscreenCanvas and Chromium-only `userAgentData` brands (its `navigator.userAgent` is normalised). Electron offers no preload for workers. Measured by `qa-guard` (INFO line).
- Not changed by fingerprinting protection: installed fonts (text measurement), time zone and `Intl`, CSS media queries (`device-width`, `prefers-*`), speech synthesis voices, WebGPU limits and features, `getShaderPrecisionFormat`, `navigator.connection`.
- The patches are detectable by a determined script (Proxy edge cases, timing, `Error.stack` shapes). A same-origin frame that runs its own preload is patched by its own copy of the script; the parent's `Function.prototype.toString` called on that frame's patched functions answers `function () { [native code] }` (no name) instead of the named form, which a script comparing across frames can notice.
- Standard changes a few pixels by one shade in large canvas/WebGL readouts. Image editors that read the canvas back (export, filters) can see that; turn protection off for the site from the site panel. Single-pixel and small reads (under 256 pixels) are exact.
- Strict breaks sites that draw text to a canvas and read it back as a texture: Google Maps labels become noise (checked 16 Dec 2026). Standard renders Google Maps, a MapLibre WebGL map, the WebGL Aquarium, Wikipedia and GitHub normally.
- Fingerprinting keys are per window session: tabs of every space in a normal window share one key per site; each private window has its own.
- The user agent and client hints name Google Chrome of Electron's Chromium version (156), which trails stable Chrome (159 when measured). A site comparing the version with the current Chrome release can tell.
- Cookie encryption is off in development runs (stock Electron binary, fuse off); it needs the packaging step.
- No revocation checking in this Electron build (`revoked.badssl.com` loads). Certificate Transparency could not be measured (`no-sct.badssl.com` gave inconsistent results: its test certificate is also date-invalid); assume it is not enforced.
- Library image files that existed before encryption are re-encrypted by renaming a new file over them; the old plaintext blocks are not overwritten in place.

- Frames inside popups (window.open) are covered only if the popup inherits the tab's `nodeIntegrationInSubFrames`; the popup's own top frame is covered (session preload). Not tested.

## Added r5 (16 Dec 2026, the island)
- A tab that has never been shown has no deck thumbnail; its card shows the site mark and title until the tab is first activated. Choosing such a card reveals a page that may still be painting for a few hundred ms.
- Sheet sets: the emulated panes can stay blank for 1–3 s while the extra views load.
- Esc and Ctrl+Shift+A were verified by the shell agent only through commands; CDP key presses do not reach main's before-input-event.
- The first overlay open in a session could stall 1–2 frames; main now warms the overlay once after the window shows (not yet re-measured).
- Docs such as ARCHITECTURE.md and DESIGN_SYSTEM.md still describe the sidebar shell in places.

## Added r6 light (16 Dec 2026, lightness and daily driver)
- Proxy auto-detect (WPAD) is off by default and can only be turned on with the guard preference `proxyAutoDetect`; the Settings > Connection row is requested from the pages workstream (notes/r6-light.md) and is not there yet. Offices that need WPAD cannot use FORMA until it lands. A manual proxy or setup-script address set in Windows works.
- Spellcheck: no dictionary download (see PRIVACY.md). Languages the OS spellchecker lacks go unchecked; on Linux nothing is checked. No language picker.
- Passwords and autofill: FORMA saves no passwords and fills no forms (Chromium autofill is not wired in Electron; nothing is stored). A password manager extension is not supported either. This is a policy until there is an opt-in, encrypted design.
- Notifications: sites must ask (trusted prompt, answer remembered per site). The desktop toast itself was not exercised in r6 (it would appear on the owner's desktop); unpackaged on Windows the toast may show 'Electron' as the sender until an AppUserModelID is set by packaging.
- Default browser: not offered. On Windows, becoming the default needs a registered, installed app (ProgID, Capabilities, RegisteredApplications) and the user's choice in Windows Settings; an unpackaged dev build cannot register without writing per-user handler keys for a moving exe path. Comes with packaging.
- A link dragged onto a page does not open it (Chromium's navigate-on-drop stays off: turning it on in a WebContentsView did not navigate in a real drag, and a file dropped from the desktop must not open in a web page). Drag a link to the address field instead.
- The unresponsive-page prompt can only be tested without CDP (Chromium ignores a hung renderer while a debugger is attached): `scripts/qa-hang.mjs`.
- r6 carry (motionSet 'r6' only): the tab-switch image is encoded as JPEG on the main thread, about 50-60 ms at display scale 2 (20-25 ms at 1.25), once per switch.
- The first deck open per session still costs about 70-85 ms of frame time on the overlay even after the warm-up; the deck's own GPU work (about 1 s of GPU-process CPU per open) belongs to the deck's rendering.
- Deck thumbnails exist only for tabs captured while on screen; a tab left before it painted has none until it is shown again (the card shows its face).
- PDF: Chromium's built-in viewer renders PDFs in the tab (measured), including its own toolbar; printing a PDF uses the viewer's print.
