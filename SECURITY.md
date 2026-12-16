# Security policy

## Status

FORMA is pre-alpha. It has **not** been independently reviewed or audited, and no penetration test has been done. Its security rests on Chromium's sandbox, Electron's isolation features used as documented, and the design choices in [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md). That document lists the known gaps. Treat FORMA as unsuitable for high-risk browsing until a review has been done and published (planned for phase 8 in [ROADMAP.md](ROADMAP.md)).

## Supported versions

| Version | Supported |
| --- | --- |
| Current default branch (pre-alpha, 0.1.0 unreleased) | Yes, fixes land here |
| Anything else | No. There are no releases yet |

Once releases exist, only the latest release will be supported, and engine updates follow the policy in [docs/RELEASE.md](docs/RELEASE.md).

## What FORMA does for you today

Stated plainly, with the limits next to each item (full detail in [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md)):

- **Isolation**: every page runs in a sandboxed renderer with context isolation and no Node. The trusted UI has a strict CSP, cannot navigate, open windows or make network requests, has no hidden menu accelerators, and closes DevTools in production builds; only registered UI surfaces can send commands, each validated against a schema. Spaces can be isolated (own cookies and storage). Checked automatically by `scripts/qa-guard.mjs`.
- **Encryption at rest**: history, open tabs, notes, favorites, permissions and site icons are AES-256-GCM encrypted with a key kept by the OS ([docs/ENCRYPTION.md](docs/ENCRYPTION.md)). It protects against a copied profile or another account, not against malware running as you, and not Chromium's cookies and cache.
- **Tracking protection**: known trackers blocked (also during startup), third-party cookies stripped, Global Privacy Control sent, cross-site referrers cut to the origin, click-tracking parameters removed from links, WebRTC limited to the public interface, per-site exceptions. List-based, so not complete.
- **Connection**: certificate errors cannot be bypassed; optional HTTPS-Only mode; optional DNS over HTTPS (off by default).
- **Prompts in trusted chrome**: permissions, HTTP sign-in, screen sharing.
- **Downloads**: safe file names, Mark-of-the-Web, a confirmation before opening programs and scripts.

**Packaged builds** (none yet) are to set these Electron fuses, defined in `src/main/engine/fuses.ts`: `RunAsNode` off (the binary cannot be used as a Node runtime), `EnableCookieEncryption` on (Chromium's cookie store encrypted with an OS-protected key), `EnableNodeOptionsEnvironmentVariable` and `EnableNodeCliInspectArguments` off (no code or debugger injection through the environment or command line), `EnableEmbeddedAsarIntegrityValidation` and `OnlyLoadAppFromAsar` on (only the signed, hash-checked app archive loads), `GrantFileProtocolExtraPrivileges` off.

FORMA is still not independently audited, has no Safe Browsing, and is not an anonymity tool: sites, your network and your DNS or VPN provider can still see your activity.

## Reporting a vulnerability

Please report privately. Do not open a public issue or pull request with exploit details.

- Email: `security@<to be decided>`

  **TODO (maintainer): choose and publish the security contact address, and enable private vulnerability reporting on the repository if it is hosted on a platform that supports it. Until then, contact the maintainer directly and do not disclose publicly.**

Include: affected commit or version, platform, steps to reproduce, impact as you understand it, and whether the issue involves FORMA's own code or the Chromium/Electron engine.

### What to expect

These are intentions for a small volunteer project, not guarantees:

- Acknowledgement within 7 days.
- An initial assessment within 14 days.
- Coordinated disclosure: a fix first, then a public note in [CHANGELOG.md](CHANGELOG.md), crediting you if you want to be credited.

There is no bug bounty.

## Scope

In scope: FORMA's own code in this repository, including the main process, the trusted UI, the IPC bridge and command validation, permission handling, URL handling and the local database.

Of particular interest:

- A way to read `forma.db` contents without the key, or to make FORMA accept a forged sealed record.
- Third-party cookies or tracker requests that pass while the protection is on and not excepted.
- Any way for web content to reach the preload bridge, send an IPC command, or obtain Node access.
- Any way for a page to draw over or imitate trusted chrome (permission prompts, the address, internal pages).
- Address spoofing: a displayed host that differs from the loaded host.
- Bypassing certificate-error handling or HTTPS-first behaviour.
- Permission decisions applied to the wrong origin, or remembered in a private window.
- Data written to disk by private windows.
- Any network request from FORMA that is not listed in [PRIVACY.md](PRIVACY.md).

Out of scope here: vulnerabilities in Chromium, Electron or Node.js themselves. Report those upstream (and tell us so we can update the engine; see the update policy in [docs/RELEASE.md](docs/RELEASE.md)). Known limitations listed in the threat model (for example no Safe Browsing, an unencrypted Chromium profile) are documented risks, not new findings, unless you show a worse impact than described.
