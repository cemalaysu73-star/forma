# Architecture

The full document is [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Summary:

- **Browser (main) process** owns windows, tabs, sessions, storage, permissions and downloads (`src/main`).
- **Trusted UI** is React, drawn in two surfaces per window: the window's own `WebContents` (the sidebar and the frame around the page) and an overlay `WebContentsView` (the command center). Both live in the in-memory `forma-ui` partition and load from `forma-ui://app`.
- **Untrusted pages** are one sandboxed `WebContentsView` per tab, with no preload and no Node, in the `persist:web` partition (or one in-memory partition per private window).
- **IPC** is three invoke channels, `forma:hello`, `forma:cmd` and `forma:query`, with every message validated in `src/shared/commands.ts`. Main pushes `forma:state` snapshots and `forma:event` events back.

See also [docs/DECISIONS.md](docs/DECISIONS.md) for why, and [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) for what it defends against.
