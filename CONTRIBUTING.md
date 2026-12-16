# Contributing to FORMA

FORMA is pre-alpha. Small, well-scoped changes are easiest to review. For anything larger than a bug fix, open an issue first so the direction can be agreed before code is written.

By contributing you agree that your contribution is licensed under [MPL-2.0](LICENSE). Participation is governed by the [Code of Conduct](CODE_OF_CONDUCT.md). Security problems go through [SECURITY.md](SECURITY.md), not public issues.

## Set up

Requires Node.js 24 or newer.

```
npm install
npm run dev
```

Before opening a pull request:

```
npm run typecheck
npm test
```

`npm run check` runs both. CI runs the same two commands on Windows and Ubuntu.

## Where things live

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) has the process model and module map. In short:

- `src/main` is the browser process: windows, tabs, sessions, storage, permissions, downloads.
- `src/preload/ui.ts` is the only preload; it is attached to trusted UI only.
- `src/shared` is plain TypeScript with no Electron imports: URL logic, command validation, shortcuts, fuzzy matching, shared types. Keep it that way so it stays unit-testable.
- `src/renderer` is the trusted UI (React), shared by the sidebar window and the command-center overlay.

## Rules that protect users

These are not style preferences. A change that breaks one will not be merged.

1. **Web content is untrusted and gets nothing.** No preload, no Node, no IPC for page `WebContents`. Do not widen `webPreferences` for tabs.
2. **Everything that asks or shows a decision lives in trusted UI.** Permission prompts, the address, find, downloads and internal pages are drawn by the UI, never by web content.
3. **Every UI-to-main message is a command or query validated in `src/shared/commands.ts`.** Add the type, add a strict shape (every field checked, strings length-capped, numbers range-capped), handle it in main, and add tests to `tests/commands.test.ts`. Do not accept free-form objects.
4. **No network calls from FORMA itself** beyond those listed in [PRIVACY.md](PRIVACY.md). A change that adds one must update that table in the same pull request and explain why it cannot be avoided. No telemetry, analytics, crash upload or remote logging, ever.
5. **Do not add a way to bypass certificate errors**, and do not navigate `javascript:`, `data:` or `chrome:` from the address field.
6. **Do not claim what does not exist.** Docs, UI strings and changelog entries must match the code. Mark unbuilt things "Planned". No unmeasured performance or security claims.

## Code style

- TypeScript strict, with `noUncheckedIndexedAccess`. No `any` without a comment saying why.
- Colours, spacing, radii, type sizes and durations come from `src/renderer/styles/tokens.css`. No raw hex or pixel values in component CSS where a token exists. See [docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md).
- Motion must respect `--travel` (reduced motion); see [docs/MOTION.md](docs/MOTION.md).
- Icons come from `src/renderer/icons/Icon.tsx`: 16px grid, 1.5px stroke, round caps. No emoji as icons.
- Comments explain why, not what. User-facing text is plain, specific and calm: verb plus object, no exclamation marks.
- Prefer small pure functions in `src/shared` or next to the component over new abstractions.

## Tests

Vitest, Node environment, files in `tests/`. Logic that can be pure should be pure and tested. If a test finds a real bug in `src/shared`, keep the test, mark it `it.fails` with a comment naming the bug, and file an issue; fix the bug in a separate commit. See [docs/TESTING.md](docs/TESTING.md) for what is and is not covered.

## Pull requests

- One logical change per pull request.
- Describe what changed and why; list how you tested it, including any manual run.
- UI changes: include screenshots in both themes, and say whether you checked reduced motion.
- Update docs in the same pull request when behaviour, privacy surface or architecture changes. Add a line to [CHANGELOG.md](CHANGELOG.md) under Unreleased.
- The root [LICENSE](LICENSE) is the licence notice for the repository; source files do not currently carry a per-file header.

## Dependencies

Adding a dependency needs a reason in the pull request: what it does, its license, its size, and why a small local implementation is not enough. Update [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Licenses incompatible with MPL-2.0 distribution (for example strong copyleft that cannot combine with MPL files) are not accepted.
