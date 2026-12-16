// Is Chromium's cookie store encrypted in this run? That is decided by Electron's
// EnableCookieEncryption fuse, a byte in the Electron binary, so FORMA reads it from the binary
// it is running from (process.execPath) instead of assuming. Read once, off the startup path,
// by streaming the file and looking for the fuse sentinel (engine/fuses.ts).
//
// Development and QA runs use node_modules/electron's stock binary, where the fuse is OFF:
// cookies are stored unencrypted in the profile. A packaged build flips it on (FORMA_FUSES).

import fs from 'node:fs';
import { FUSE_SENTINEL, parseFuseWire } from '../../engine/fuses';

let state: 'on' | 'off' | 'unknown' = 'unknown';
let reading: Promise<void> | null = null;

export const cookieEncryptionState = (): 'on' | 'off' | 'unknown' => state;

/** Where the answer is remembered between runs (the kv store), keyed by the binary's identity. */
export interface FuseCache {
  get<T>(key: string, fallback: T): T;
  set(key: string, value: unknown): void;
}
const CACHE_KEY = 'guard.cookieFuse';
interface Cached {
  file: string;
  size: number;
  mtimeMs: number;
  state: 'on' | 'off';
}

/**
 * Find the fuse wire in `file` without loading it whole (the binary is ~200 MB). One 4 MB buffer
 * is reused for every read (r6: streaming with Buffer.concat left ~200 MB of garbage in the main
 * process after every start), and the scan stops as soon as the wire is found.
 */
export async function readFuseWireFromFile(file: string): Promise<Record<string, string> | null> {
  const overlap = FUSE_SENTINEL.length + 64;
  const CHUNK = 4 * 1024 * 1024;
  const buf = Buffer.allocUnsafe(CHUNK + overlap);
  const fh = await fs.promises.open(file, 'r');
  try {
    let carry = 0;
    let pos = 0;
    for (;;) {
      const { bytesRead } = await fh.read(buf, carry, CHUNK, pos);
      if (!bytesRead) break;
      pos += bytesRead;
      const view = buf.subarray(0, carry + bytesRead);
      const parsed = parseFuseWire(view);
      if (parsed && view.indexOf(FUSE_SENTINEL, 0, 'latin1') + overlap <= view.length) return parsed;
      carry = Math.min(overlap, view.length);
      view.copy(buf, 0, view.length - carry);
    }
    return carry ? parseFuseWire(buf.subarray(0, carry)) : null;
  } finally {
    await fh.close();
  }
}

/**
 * Read the fuse once per Electron binary: the answer is cached with the binary's path, size and
 * modification time, so later starts only stat the file.
 */
export function readCookieEncryption(file = process.execPath, cache?: FuseCache): Promise<void> {
  return (reading ??= (async () => {
    let stat: fs.Stats | null = null;
    try {
      stat = await fs.promises.stat(file);
      const hit = cache?.get<Cached | null>(CACHE_KEY, null);
      if (hit && hit.file === file && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs && (hit.state === 'on' || hit.state === 'off')) {
        state = hit.state;
        return;
      }
    } catch {
      /* fall through to a fresh read */
    }
    try {
      const w = await readFuseWireFromFile(file);
      const v = w?.EnableCookieEncryption;
      state = v === 'on' ? 'on' : v === 'off' || v === 'removed' ? 'off' : 'unknown';
      if (cache && stat && state !== 'unknown') cache.set(CACHE_KEY, { file, size: stat.size, mtimeMs: stat.mtimeMs, state } satisfies Cached);
    } catch {
      state = 'unknown';
    }
  })());
}
