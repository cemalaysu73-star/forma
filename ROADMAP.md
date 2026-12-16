# Roadmap

Phases follow the product brief. Status is stated plainly: **Done**, **In progress**, or **Planned**. Nothing marked Planned exists in the code. Dates are intentionally absent; ordering matters more than calendar.

## Phase 0: Research and decisions

Status: **Done** for the engine, UI, storage and licence choices. Recorded in [docs/DECISIONS.md](docs/DECISIONS.md).

- Compare engines (Electron, CEF, Chromium and Firefox forks, platform webviews).
- Pick the stack, process model, IPC shape and licence.
- Write the threat model ([docs/THREAT_MODEL.md](docs/THREAT_MODEL.md)).

## Phase 1: A working browser

Status: **In progress.** The core runs from source; see the Working list in [README.md](README.md).

- Tabs, navigation, address handling, history, downloads, permissions, private windows, find, zoom, session restore.
- Remaining: cross-platform verification (macOS and Linux have not been exercised), screen-share (display capture) wiring, context-menu and error-page polish, a manual test pass recorded in [docs/TESTING.md](docs/TESTING.md).

## Phase 2: Visual identity

Status: **In progress.** Tokens, type, spacing, icons and the quadrant mark exist ([docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md)).

- Finish states and empty/error screens; contrast and forced-colours checks across both themes.
- Packaged app icons per platform.

## Phase 3: Motion

Status: **In progress.** Duration/easing tokens, presence and reorder helpers, and the main moments exist ([docs/MOTION.md](docs/MOTION.md)).

- Review every moment under reduced motion; cap and measure frame cost before adding more.

## Phase 4: Productivity

Status: **Partly done.** Spaces exist (create, rename, delete, per-space tabs, favorites, notes). The rest is **Planned**.

- Planned: folders inside spaces.
- Planned: profiles with separate data.
- Planned: split view (two pages side by side).
- Planned: focus mode.

## Phase 5: Creative tools

Status: **Planned.** None of this exists.

- Colour picker.
- Type and element inspector.
- Screenshot studio.
- Responsive preview.
- Inspiration library.

Each tool must work locally, with no network dependency and no page-visible footprint.

## Phase 6: Privacy hardening

Status: **Planned.**

- Network review of everything Chromium and Electron do in the background; publish method and results in [PRIVACY.md](PRIVACY.md).
- Content blocking (design to be decided).
- Evaluate encrypting `forma.db` at rest with OS-provided key storage.
- Fuzz and negative-test the IPC validators; fix the defects already marked in the tests.
- Decide on Linux spellcheck dictionary source.

## Phase 7: Developer and optional AI tools

Status: **Planned.**

- Developer tools beyond Chromium DevTools where they add value for creative developers.
- Optional AI features, if built: off by default, no data leaves the machine without a visible, per-use action, documented in [PRIVACY.md](PRIVACY.md) before they ship. No AI feature is committed to.

## Phase 8: Release preparation

Status: **Planned.** Policy is drafted in [docs/RELEASE.md](docs/RELEASE.md).

- Signed installers (Windows, macOS, Linux), notarization where applicable.
- SBOM with `npm sbom`, reproducible-enough build notes, licence audit against [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- Independent security review, results published.
- Update channel and engine update process.
- Accessibility review with real assistive technology.

## Not planned in the near term

Safe Browsing, Widevine DRM, Chrome Web Store extension support, account sync. Each depends on a third party's terms or a large cost; see [docs/DECISIONS.md](docs/DECISIONS.md).
