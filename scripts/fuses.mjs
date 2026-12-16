// Read-only report of the Electron fuses in a binary, against FORMA's packaging configuration
// (src/main/engine/fuses.ts FORMA_FUSES). Changes nothing.
//   node scripts/fuses.mjs [path-to-electron-binary]     (default: the development Electron)
// Exits 0 when every fuse matches FORMA_FUSES, 2 when some do not (expected for the stock
// development binary: EnableCookieEncryption is off there, so dev runs keep cookies unencrypted).
// To apply the configuration at packaging time, see the comment at the top of fuses.ts.

import fs from 'node:fs';
import { createRequire } from 'node:module';

const SENTINEL = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX', 'latin1');
const ORDER = ['RunAsNode', 'EnableCookieEncryption', 'EnableNodeOptionsEnvironmentVariable', 'EnableNodeCliInspectArguments', 'EnableEmbeddedAsarIntegrityValidation', 'OnlyLoadAppFromAsar', 'LoadBrowserProcessSpecificV8Snapshot', 'GrantFileProtocolExtraPrivileges', 'WasmTrapHandlers'];
// Kept in step with FORMA_FUSES by tests/engine-fuses.test.ts.
export const WANT = { RunAsNode: false, EnableCookieEncryption: true, EnableNodeOptionsEnvironmentVariable: false, EnableNodeCliInspectArguments: false, EnableEmbeddedAsarIntegrityValidation: true, OnlyLoadAppFromAsar: true, GrantFileProtocolExtraPrivileges: false };

const file = process.argv[2] ?? createRequire(import.meta.url)('electron');
const buf = fs.readFileSync(file);
const at = buf.indexOf(SENTINEL);
if (at < 0) {
  console.error(`No fuse wire in ${file}`);
  process.exit(1);
}
const version = buf[at + SENTINEL.length];
const count = buf[at + SENTINEL.length + 1];
console.log(`${file}\nfuse wire v${version}, ${count} fuses`);
let mismatch = 0;
for (let i = 0; i < count; i++) {
  const c = String.fromCharCode(buf[at + SENTINEL.length + 2 + i]);
  const name = ORDER[i] ?? `fuse${i}`;
  const state = c === '1' ? 'on' : c === '0' ? 'off' : c === 'r' ? 'removed' : `?(${c})`;
  const want = name in WANT ? (WANT[name] ? 'on' : 'off') : '-';
  const ok = want === '-' || want === state;
  if (!ok) mismatch++;
  console.log(`  ${ok ? '   ' : 'DIFF'} ${name.padEnd(40)} ${state.padEnd(8)} want ${want}`);
}
console.log(mismatch ? `\n${mismatch} fuse(s) differ from FORMA_FUSES: this binary is not a packaged FORMA.` : '\nAll fuses match FORMA_FUSES.');
process.exit(mismatch ? 2 : 0);
