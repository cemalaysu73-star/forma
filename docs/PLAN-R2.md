# Round 2 plan: from "a sidebar browser" to a designer's browser

Verdict (r2, user): "this is just a copy of zen … i want a real BROWSER … add things that make my and others' workflows easier."

What made it read as Zen: a vertical tab sidebar beside a rounded framed page is the whole
identity, and nothing in the window exists only because the user designs for the web.
Round 2 answers with the brief's own defining features (§9 Split view, §10 Forma Studio,
§11 Developer experience, §13 Privacy and security) and an owned chrome direction.

## Workstreams and file ownership (no two writers on one file)

| Workstream | Who | Owns |
|---|---|---|
| Chrome, layout, split view, responsive artboard, integration, QA | main session | everything not listed below; `DESIGN.md` |
| Studio: colour picker, element + type inspector, screenshot studio, design overlay | Opus agent | `src/{shared,main,renderer}/features/studio*`, `styles/studio.css` |
| Guard: encryption at rest, tracking protection, connection + site info, permission gaps, security tests | Sonnet agent | `src/{shared,main,renderer}/features/guard*`, `styles/guard.css`, `src/main/store.ts`, `permissions.ts`, `downloads.ts`, `pages/Settings.tsx`, `styles/pages.css`, SECURITY/PRIVACY/THREAT_MODEL docs |
| Flow: inspiration library, environment labels, dev endpoints, QR, saved sessions, duplicate tabs | Sonnet agent | `src/{shared,main,renderer}/features/flow*`, `styles/flow.css` |

Extension points (built before the agents start): `src/shared/validate.ts`, feature command
and query tables merged in `commands.ts`, per-feature snapshot fields on `WindowSnapshot`,
`src/main/features/index.ts` (init, session, tab, run, query, snapshot hooks),
`WindowController.holdOverlay/releaseOverlay`, palette rows via `renderer/features/index.ts`,
UI slots `StudioLayer`, `StudioDock`, `SiteInfo`, `EnvBadge`, `LibraryPage`.
A change a workstream needs outside its files goes into `notes/r2-<name>.md` under
"Integration requests" with the exact snippet; the main session applies it.

## Rules for every workstream
Real behaviour only (no mock, no dead control); trusted UI never runs in page content;
page scripts run only in an isolated world and only on an explicit user action; no
background collection of page content; every new outbound connection is opt-in and listed
in PRIVACY.md; tokens and motion tokens only; reduced motion complete; keyboard complete;
typecheck, tests and build green before reporting.
