// The real key wrappers (Electron safeStorage) and the process-wide vault.
// Other features import `vault()` to seal their own records (see docs/ENCRYPTION.md).
//
// Electron 45 deprecates safeStorage's synchronous calls. The vault is opened with the
// asynchronous API (`openVault`, awaited in Browser.init before the store opens). The
// synchronous wrapper remains only as a one-time fallback to read a key file written by an
// older FORMA that the async API cannot read; see vault.ts.

import { app, safeStorage } from 'electron';
import { Vault, type AsyncKeyWrapper, type KeyWrapper } from './vault';

function linuxBackend(): string {
  return (safeStorage as { getSelectedStorageBackend?: () => string }).getSelectedStorageBackend?.() ?? 'unknown';
}

function storeName(): string {
  switch (process.platform) {
    case 'win32': return 'Windows DPAPI';
    case 'darwin': return 'macOS Keychain';
    default: return `Linux secret store (${linuxBackend()})`;
  }
}

/** 'basic_text' stores a hard-coded password: that is obfuscation, not a secret store. */
function genuineLinuxStore(): boolean {
  if (process.platform !== 'linux') return true;
  const backend = linuxBackend();
  return !!backend && backend !== 'basic_text' && backend !== 'unknown';
}

const asyncWrapper: AsyncKeyWrapper = {
  get name() {
    return storeName();
  },
  async available() {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) return false;
    return genuineLinuxStore();
  },
  async wrap(plain) {
    return safeStorage.encryptStringAsync(plain.toString('base64'));
  },
  async unwrap(wrapped) {
    const r = await safeStorage.decryptStringAsync(wrapped);
    return { plain: Buffer.from(r.result, 'base64'), rewrap: r.shouldReEncrypt };
  },
};

/** Deprecated synchronous calls: only for reading an old key file (see vault.ts). */
const legacyWrapper: KeyWrapper = {
  get name() {
    return storeName();
  },
  available() {
    return safeStorage.isEncryptionAvailable() && genuineLinuxStore();
  },
  wrap(plain) {
    return safeStorage.encryptString(plain.toString('base64'));
  },
  unwrap(wrapped) {
    return Buffer.from(safeStorage.decryptString(wrapped), 'base64');
  },
};

let current: Vault | null = null;
let opening: Promise<Vault> | null = null;

/** Open the process-wide vault. Call once after app 'ready', before the store opens. */
export function openVault(): Promise<Vault> {
  return (opening ??= Vault.openAsync(app.getPath('userData'), asyncWrapper, legacyWrapper).then((v) => (current = v)));
}

/** The process-wide vault. Only valid after `openVault()` resolved (Browser.init awaits it). */
export function vault(): Vault {
  if (!current) throw new Error('vault used before openVault() resolved');
  return current;
}
