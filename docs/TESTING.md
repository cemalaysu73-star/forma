# Testing

## Run

```
npm test           # vitest run: all files in tests/
npm run typecheck  # tsc --noEmit over src, tests and vite.config.ts
npm run check      # both
```

One file: `npx vitest run tests/url.test.ts`. Watch mode: `npx vitest`.

Configuration: `vitest.config.ts`, Node environment, `tests/**/*.test.ts`. No DOM, no Electron. CI (`.github/workflows/ci.yml`) runs `npm ci`, `npm run typecheck` and `npm test` on `windows-latest` and `ubuntu-latest`.

## What is tested

Unit tests of pure logic. Code is kept pure on purpose: `src/shared` imports nothing from Electron, and the command-center ranking is a pure module.

| File | Covers |
| --- | --- |
| `tests/url.test.ts` | `resolveInput` (bare domain upgraded to https, `localhost:3000` and private IPs as http, `.test` hosts as local http, spaces become a search, `javascript:`, `data:` and `chrome:` become searches, `forma://` internal pages, `file:`), `searchUrl`, `securityOf`, `isLocalHost`, `displayUrl` (www stripped, punycode for Unicode and look-alike hosts), `originOf`, `hostOf`, `isUpgradeFailure`, `isCertificateError` |
| `tests/commands.test.ts` | `isCommand` and `isQuery`: valid commands accepted; unknown type, extra keys, missing fields, wrong types, oversize strings, out-of-range numbers, non-plain prototypes rejected; `settings.set` unknown keys and the `sidebarWidth` range |
| `tests/shortcuts.test.ts` | `matchShortcut` for Windows/Linux and macOS (Ctrl versus Cmd, Meta ignored on Windows), tab index keys, function keys, registry uniqueness, `keyParts` |
| `tests/fuzzy.test.ts` | `fuzzyMatch` ordering (prefix over middle, word start over inside), Turkish and accent folding, non-matches, hit indices, `frecency` decay and cap |
| `tests/ranking.test.ts` | Command-center ranking (`src/renderer/overlay/ranking.ts`) |

## Known defects recorded as expected failures

A test that finds a real bug in `src/shared` is kept and marked `it.fails` with a comment, so the suite stays green and the bug stays visible. When the bug is fixed the test starts passing, vitest reports the `it.fails` as failed, and the marker is removed.

| Test | Defect |
| --- | --- |
| `commands`: extra key `constructor` is rejected | The extra-key check in `matches()` uses `key in shape`, which also matches inherited `Object.prototype` names, so these keys pass validation |
| `commands`: extra key `toString` is rejected | Same cause |
| `commands`: own `__proto__` key is rejected | Same cause (`'__proto__' in shape` is true) |
| `commands`: settings patch with `constructor` is rejected | `validSettingsPatch` uses `k in checks`; `checks.constructor` is the built-in `Object` function, whose result is truthy |
| `commands`: settings patch with `toString` is rejected | Same cause |
| `commands`: own `__proto__` in a settings patch returns false instead of throwing | `checks['__proto__']` is `Object.prototype`, not a function, so calling it throws |
| `shortcuts`: Ctrl+Shift+= (key `+`) zooms in | Any chord with Shift goes through the shift branch, which has no `+` case; only the numpad `+` reaches `zoom.in` |

Fix direction: use `Object.hasOwn` in both places. Impact assessment is in [THREAT_MODEL.md](THREAT_MODEL.md) (B3).

## Not tested

Stated plainly so nothing is assumed.

- **Electron code.** `src/main` (windows, tabs, permissions, downloads, store, menus), the preload and the IPC handlers have no automated tests. They need Electron and a display.
- **React components and the trusted UI.** No component tests, no rendered screenshots, no visual regression, no accessibility tests (axe or similar), no keyboard-navigation tests.
- **SQLite store.** `store.ts` is not exercised by tests.
- **End to end.** No automated launch of the app, no navigation, no permission flow, no download flow, no private-window check.
- **Security properties.** No fuzzing of the IPC validators, no test that web content cannot reach the bridge, no test that private windows write nothing to disk, no network capture to confirm [PRIVACY.md](../PRIVACY.md).
- **Platforms.** CI runs unit tests only. macOS is not in CI, and no manual pass on macOS or Linux is recorded.
- **Performance.** No benchmarks. No performance claim is made anywhere in the docs.

## Manual checklist before any release

This is a to-do list, not a record. Nothing here has been signed off.

1. Fresh profile: start, create tabs, quit, restart; the session restores.
2. HTTPS-first: type a bare host; force a failed upgrade; check the "Load without HTTPS" offer. Visit a site with an invalid certificate: no way to proceed.
3. Permission prompts: camera, microphone, location, notifications, clipboard read, external app; allow, block, remember; revoke in Settings; close the tab mid-prompt.
4. Private window: no history entry, no favicon saved, not in restored session; cookies gone after close.
5. Downloads: start, pause, resume, cancel, open, show in folder; name collisions.
6. Popups keep `window.opener`; `target=_blank`; blocked schemes are denied.
7. `beforeunload` dialog; closing a hung tab.
8. Full screen from a page; Esc exits; chrome returns.
9. Shortcuts from inside a focused page, from the command center and from the sidebar.
10. Both themes and Motion set to Full and Reduced; forced-colours mode; keyboard-only operation; a screen reader pass.
11. Sidebar collapse, left and right placement, resize, snapping of the page view to the frame at each size.
12. Windows, macOS and Linux each, on a clean machine.
13. Network capture during a quiet 10 minute run with no page loaded, compared with [PRIVACY.md](../PRIVACY.md).

## Adding tests

- Put pure logic in `src/shared` or beside the component and test it there.
- Name tests by behaviour ("treats localhost:3000 as http").
- When validation changes, add accepting and rejecting cases for every field.
- Keep fixtures small and inline; the suite must run in seconds and need no network.
