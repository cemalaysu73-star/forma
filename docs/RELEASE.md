# Release

Status: policy only. FORMA has **no releases, no installers, no signing certificates and no update channel yet**. This document says how releases will be made. Nothing here has been done unless a step says so.

## Principles

1. **Nothing is published without the maintainer's explicit approval.** CI has no release or publish job. Tags, release notes, uploads and announcements are manual steps taken by the maintainer.
2. Releases are signed, with published checksums.
3. Every release ships with an SBOM and an up-to-date [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).
4. The engine is kept current (see below).
5. What the docs say matches what the build does. [PRIVACY.md](../PRIVACY.md) and [THREAT_MODEL.md](THREAT_MODEL.md) are re-read for every release.

## Versioning

Semantic Versioning. Before 1.0, minor versions may break things. The version in `package.json` is the source; `app.getVersion()` reports it in the UI. Changes are recorded in [CHANGELOG.md](../CHANGELOG.md), moved from Unreleased to a dated version when released.

## Engine update policy

FORMA is a thin layer on Electron, so its security is mostly Chromium's.

- Track Electron **stable**. Do not ship on a prerelease or an unsupported Electron line.
- When Chromium publishes a security release that Electron picks up, FORMA moves to the matching Electron release **within 2 weeks**. For a Chromium fix known to be exploited in the wild, as fast as possible, with a release only for that update.
- Otherwise follow each new stable Electron major in the weeks after it appears, since Electron supports only a few recent majors. Never stay on an Electron major that no longer receives security fixes.
- Each engine bump: update `package.json` and the lockfile, record the Electron, Chromium and Node versions in [README.md](../README.md), [ARCHITECTURE.md](ARCHITECTURE.md) and [DECISIONS.md](DECISIONS.md) where they appear, run `npm run check`, and run the manual checklist in [TESTING.md](TESTING.md). Read the Electron breaking-changes notes; several APIs FORMA uses (`WebContentsView`, session permission handlers, `navigationHistory`, `node:sqlite`) have changed between majors.
- Until an update channel exists, a release note must tell users to install the new build. FORMA does not update itself.

Maintainer duty: watch Electron and Chromium release announcements. This is a manual process today; a scheduled check that opens an issue is planned.

## Release checklist

For a version `X.Y.Z`:

1. Branch from the default branch; confirm CI is green (`typecheck` and `test` on Windows and Ubuntu).
2. Run `npm audit` and review the result. Fix or document each finding.
3. Confirm the Electron version meets the engine policy.
4. Update [CHANGELOG.md](../CHANGELOG.md), `package.json` version, [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).
5. Generate the SBOM from the lockfile: `npm sbom --sbom-format cyclonedx` (or `spdx`), and review it against the notices file for missing or changed licences.
6. Re-read [PRIVACY.md](../PRIVACY.md): any new outbound request or stored data must be listed. Once the network review (phase 6) exists, repeat it against the release build.
7. Re-read [THREAT_MODEL.md](THREAT_MODEL.md) and update open risks.
8. Run the manual checklist in [TESTING.md](TESTING.md) on each platform being released.
9. Build packages (see below), sign them, compute checksums, and test installing on a clean machine.
10. Ask the maintainer for approval. Only then tag, upload and publish release notes.

## Packaging and signing

Not implemented. The plan, to be confirmed when phase 8 starts:

- A packaging tool for Electron (to be chosen) producing a Windows installer, a macOS app bundle and disk image, and Linux packages.
- Windows: Authenticode signing. macOS: Developer ID signing and notarization, hardened runtime. Linux: detached signature and checksums.
- Electron fuses set for production (disable `RunAsNode`, node CLI inspect options and similar; enable ASAR integrity where supported), so that a packaged build cannot be turned into a Node interpreter. The fuse configuration is not done because no packaged build exists.
- Packages include Electron's `LICENSE` and `LICENSES.chromium.html` unmodified.
- Signing keys and certificates are held by the maintainer, never in the repository or in CI logs. CI does not hold them until a deliberate decision is recorded here.

## Publishing

Checksums (SHA-256) and signatures are published next to each artifact, together with the SBOM. Release notes name the Electron and Chromium versions. A release that fixes a security issue says so, after the fix is available, following [SECURITY.md](../SECURITY.md).

## Update channel

Planned, undecided. Any updater that contacts a server must be documented in [PRIVACY.md](../PRIVACY.md) (what is sent, to whom, how to turn it off) before it ships, and must verify signatures.
