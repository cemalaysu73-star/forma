# Third-party notices

FORMA's own source is licensed under [MPL-2.0](LICENSE). It depends on the components below. Versions are those in `package.json` and `package-lock.json` at the time of writing; the lockfile is authoritative.

This file is maintained by hand. Before a release it is checked against the SBOM produced by `npm sbom` (see [docs/RELEASE.md](docs/RELEASE.md)). Planned, not yet done: an automated check that fails when a dependency's license is missing here.

## Shipped with the app

| Component | Version | License | Use |
| --- | --- | --- | --- |
| [Electron](https://www.electronjs.org/) | 45.7.0 | MIT | Application shell; bundles Chromium and Node.js |
| Chromium (inside Electron) | 156.0.8078.129 | BSD-3-Clause and many bundled third-party licenses | Web engine |
| Node.js (inside Electron) | 24.23 | MIT, with bundled third-party licenses | Main process runtime, `node:sqlite` |
| SQLite (inside Node.js) | as bundled | Public domain | Local storage |
| [React](https://react.dev/) | 19.3.1 | MIT | Trusted UI |
| react-dom | 19.3.1 | MIT | Trusted UI |
| [Geist and Geist Mono](https://vercel.com/font) (npm `geist` 1.10.0) | 1.10.0 | SIL Open Font License 1.1 | UI typefaces, bundled in `assets/fonts` |

An Electron distribution ships `LICENSE` and `LICENSES.chromium.html` listing the full set of Chromium and Node.js component licenses. Packaged FORMA builds must include them unmodified (see [docs/RELEASE.md](docs/RELEASE.md)).

### Geist fonts

`assets/fonts/Geist-Variable.woff2` and `assets/fonts/GeistMono-Variable.woff2` are unmodified font files from the `geist` package. Copyright (c) 2023 Vercel, in collaboration with basement.studio. Licensed under the SIL Open Font License 1.1; the full text is in [assets/fonts/OFL-Geist.txt](assets/fonts/OFL-Geist.txt). The fonts are bundled, not sold separately, and are not renamed.

## Build and test tooling (not shipped)

| Component | Version | License |
| --- | --- | --- |
| TypeScript | 5.9.3 | Apache-2.0 |
| Vite | 8.4.4 | MIT |
| @vitejs/plugin-react | 6.3.1 | MIT |
| esbuild | 0.28.2 | MIT |
| vitest | 5.1.2 | MIT |
| @types/node | 26.6.12 | MIT |
| @types/react | 19.3.4 | MIT |
| @types/react-dom | 19.3.0 | MIT |

Transitive dependencies of the tooling carry their own licenses; they are not listed here and do not ship in the app bundle except where Vite or esbuild inline library code into `out/`.

## Not included

FORMA does not bundle Widevine, Google services, Safe Browsing data, analytics SDKs or any proprietary component.

## Tracking protection and site logic (guard)

| Component | Version | License | Use |
| --- | --- | --- | --- |
| [@ghostery/adblocker](https://github.com/ghostery/adblocker) (Ghostery GmbH) | 2.20.3 | MPL-2.0 | Filter-matching engine, used as a library for network filters only. FORMA does not use its Electron glue package (`@ghostery/adblocker-electron`): that one registers its own webRequest handlers, injects a preload script into pages and judges third-party status from the Referer header. |
| [tldts-experimental](https://github.com/remusao/tldts) | 7.6.8 | MIT | Public Suffix List lookup (registrable domain) for third-party cookie decisions |

MPL-2.0 is file-level copyleft; FORMA is MPL-2.0 as well and does not modify these packages. Their sources are available at the links above.

### Bundled filter lists (`assets/guard/engine.bin`)

A serialized build of the lists below, produced by `scripts/guard-lists.mjs` from `ghostery/adblocker`'s mirrored copies (`packages/adblocker/assets/` on raw.githubusercontent.com). Network rules only; metadata in `assets/guard/lists.json`.

| List | License (upstream) |
| --- | --- |
| EasyList, EasyPrivacy | GPL-3.0 or CC BY-SA 3.0 (dual) |
| uBlock Origin filter lists (filters, privacy, badware, unbreak, quick-fixes, resource-abuse, yearly filters) | GPL-3.0 |
| Peter Lowe's ad and tracking server list | CC BY-SA 4.0 |

These are data files consumed by the engine, shipped separately from FORMA's code. Packaged releases must keep this notice and the upstream attribution, and the maintainers should confirm the license terms for redistributing the compiled form before a release.
