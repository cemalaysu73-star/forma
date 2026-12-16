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

/** Find the fuse wire in `file` without loading it whole (the binary is ~200 MB). */
export async function readFuseWireFromFile(file: string): Promise<Record<string, string> | null> {
  const overlap = FUSE_SENTINEL.length + 64;
  let tail = Buffer.alloc(0);
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 4 * 1024 * 1024 })) {
    const buf = Buffer.concat([tail, chunk as Buffer]);
    const parsed = parseFuseWire(buf);
    if (parsed && buf.indexOf(FUSE_SENTINEL, 0, 'latin1') + overlap <= buf.length) return parsed;
    tail = buf.subarray(Math.max(0, buf.length - overlap));
  }
  return tail.length ? parseFuseWire(tail) : null;
}

export function readCookieEncryption(file = process.execPath): Promise<void> {
  return (reading ??= readFuseWireFromFile(file)
    .then((w) => {
      const v = w?.EnableCookieEncryption;
      state = v === 'on' ? 'on' : v === 'off' || v === 'removed' ? 'off' : 'unknown';
    })
    .catch(() => {
      state = 'unknown';
    }));
}
