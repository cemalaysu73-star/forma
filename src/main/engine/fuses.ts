// Electron fuses for the packaged build. Fuses are bits flipped in the Electron binary at
// packaging time; they cannot be changed at runtime, which is the point. FORMA is not packaged
// yet (packaging needs the owner's yes), so nothing flips these today. This file is the reviewed
// configuration to apply when it is, with @electron/fuses (not a dependency yet):
//
//   import { flipFuses, FuseVersion, FuseV1Options } from '@electron/fuses';
//   // FORMA_FUSES: the table below (import it from the packaging script's own TS build, or copy it)
//   await flipFuses(pathToPackagedElectronBinary, {
//     version: FuseVersion.V1,
//     resetAdHocDarwinSignature: process.platform === 'darwin',
//     ...Object.fromEntries(Object.entries(FORMA_FUSES).map(([k, v]) => [FuseV1Options[k], v])),
//   });
//
// Then verify with `npx @electron/fuses read --app <binary>`. tests/engine-policy.test.ts pins
// the values; SECURITY.md explains each one.

export const FORMA_FUSES = {
  /** ELECTRON_RUN_AS_NODE would turn the signed binary into a plain Node.js runtime. */
  RunAsNode: false,
  /** Encrypts Chromium's cookie store with an OS-protected key. One-way: turning it off later
   *  makes existing cookies unreadable (users are signed out), so it is on from the first release. */
  EnableCookieEncryption: true,
  /** NODE_OPTIONS could inject code or flags into the main process. */
  EnableNodeOptionsEnvironmentVariable: false,
  /** --inspect and friends would open a debugger on the main process. */
  EnableNodeCliInspectArguments: false,
  /** The app.asar is checked against the hash recorded at packaging time (macOS and Windows). */
  EnableEmbeddedAsarIntegrityValidation: true,
  /** Load the app only from app.asar, never from a loose folder dropped next to it. */
  OnlyLoadAppFromAsar: true,
  /** file:// pages get no extra privileges beyond what Chromium gives them. */
  GrantFileProtocolExtraPrivileges: false,
} as const;

export type FuseName = keyof typeof FORMA_FUSES;

// ── Reading the fuse wire of an Electron binary (read-only) ─────────────────────────────────
// Format, as written by @electron/fuses (FuseVersion.V1): the ASCII sentinel below, then one byte
// with the wire version (1), one byte with the number of fuses, then one byte per fuse in the
// order of FuseV1Options: '0' (0x30) off, '1' (0x31) on, 'r' (0x72) removed. FORMA only reads it,
// to show the real state of cookie encryption in Settings and in scripts/fuses.mjs. Flipping is
// left to @electron/fuses at packaging time (see the comment at the top of this file).

export const FUSE_SENTINEL = 'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX';

/** FuseV1Options in wire order (Electron 45). */
export const FUSE_ORDER = [
  'RunAsNode',
  'EnableCookieEncryption',
  'EnableNodeOptionsEnvironmentVariable',
  'EnableNodeCliInspectArguments',
  'EnableEmbeddedAsarIntegrityValidation',
  'OnlyLoadAppFromAsar',
  'LoadBrowserProcessSpecificV8Snapshot',
  'GrantFileProtocolExtraPrivileges',
  'WasmTrapHandlers',
] as const;

export type FuseState = 'on' | 'off' | 'removed' | 'unknown';

/** Parse the fuse wire from a buffer that contains the sentinel; null if it is not there or malformed. */
export function parseFuseWire(buf: Buffer): Record<string, FuseState> | null {
  const at = buf.indexOf(FUSE_SENTINEL, 0, 'latin1');
  if (at < 0) return null;
  const p = at + FUSE_SENTINEL.length;
  if (p + 2 > buf.length) return null;
  const version = buf[p];
  const count = buf[p + 1] ?? 0;
  if (version !== 1 || count === 0 || p + 2 + count > buf.length) return null;
  const out: Record<string, FuseState> = {};
  for (let i = 0; i < count; i++) {
    const c = buf[p + 2 + i];
    const name = FUSE_ORDER[i] ?? `Fuse${i}`;
    out[name] = c === 0x31 ? 'on' : c === 0x30 ? 'off' : c === 0x72 ? 'removed' : 'unknown';
  }
  return out;
}
