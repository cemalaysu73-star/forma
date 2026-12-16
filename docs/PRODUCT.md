# Product

## One job

FORMA is a desktop browser for people who make things: designers, creative developers and small studios. Its job is to let them move between thinking, researching, designing, building and shipping without friction, in one calm place.

It is not trying to be the browser for everyone, and it is not trying to win on engine features. It is Chromium (through Electron) wrapped in a different set of decisions about tabs, attention and privacy.

## Principles

1. **Calm.** The interface is quiet until needed. One accent colour, with one job: where you are. Motion explains, it does not decorate ([MOTION.md](MOTION.md)).
2. **The page is the object.** All chrome shares one surface; the page sits in a frame. Internal pages are recessed, never competing with the web.
3. **Keyboard first, pointer equal.** Every action has a command in the command center; common ones have shortcuts.
4. **Private by construction, not by setting.** No telemetry, accounts or remote logging exist to be turned off. Anything that touches the network is listed in [PRIVACY.md](../PRIVACY.md).
5. **Honest.** The UI and the docs say what is built. Limits of the engine choice are stated, not hidden.
6. **Workspaces, not piles.** Tabs belong to a space. Switching space switches context.
7. **Open.** MPL-2.0; improvements to FORMA's own files stay open.

## Who it is for

- Designers and creative developers who keep many references, tools and previews open at once and lose time re-finding them.
- Small studios that want a browser they can inspect and trust, without an account.

Not for: users who need Safe Browsing, DRM media (Netflix, Spotify web), Chrome Web Store extensions or cross-device sync. See the limits in [README.md](../README.md).

## Current scope (0.1.0, unreleased)

Built: vertical tabs, spaces with favorites and notes, a command center, HTTPS-first address handling, permission prompts in trusted chrome, private windows, downloads, find, zoom, history, session restore, settings, dark and light themes. The exact list is in the Working section of [README.md](../README.md).

Planned: see [ROADMAP.md](../ROADMAP.md). The creative tools (colour picker, type and element inspector, screenshot studio, responsive preview, inspiration library) are the reason FORMA exists and are not built yet.

## Non-goals

- Sync, accounts, a proprietary cloud.
- A built-in ad network, shopping features or sponsored content, ever.
- Competing with Chromium on web-platform features; FORMA follows Electron stable.
- Cloning another browser's look. References were studied for grammar, not copied; see `DESIGN.md` in the repository root.

## Platform status

The code has paths for Windows, macOS and Linux (for example modifier handling and window controls). No packaged builds exist, and no manual test pass on macOS or Linux is recorded in [TESTING.md](TESTING.md).
