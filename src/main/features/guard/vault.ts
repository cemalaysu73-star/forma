// The vault: one random 256-bit data key, wrapped by the operating system's secret store
// (Electron safeStorage: DPAPI on Windows, Keychain on macOS, libsecret/kwallet on Linux)
// and kept on disk only in wrapped form. This file is pure of Electron so it can be tested
// with a stand-in wrapper; the real wrapper is in vault-electron.ts.
//
// Key file versions:
//   v1  wrapped with safeStorage's synchronous API (deprecated in Electron 45)
//   v2  wrapped with the asynchronous API (encryptStringAsync / decryptStringAsync)
// `Vault.openAsync` reads both. A v1 file is unwrapped with the async API (which reads data
// from the sync one), or, if that fails, with the sync API as a one-time fallback; the same
// key is then re-wrapped with the async API, checked by unwrapping it again, and written as v2.
// The data key never changes during this, so no record has to be rewritten.

import fs from 'node:fs';
import path from 'node:path';
import { Plain, Sealer, newMasterKey, type Sealing } from './seal';
import type { VaultState } from '../../../shared/features/guard';

/** The asynchronous wrapper (safeStorage's async API, or a stand-in in tests). */
export interface AsyncKeyWrapper {
  readonly name: string;
  available(): Promise<boolean>;
  wrap(plain: Buffer): Promise<Buffer>;
  /** `rewrap`: the OS asks for the data to be wrapped again (key rotated or upgraded). Throws when it cannot unwrap. */
  unwrap(wrapped: Buffer): Promise<{ plain: Buffer; rewrap: boolean }>;
}

/** How the key file was found and what was done with it; shown nowhere, used by tests and QA. */
export type VaultOrigin = 'new' | 'v2' | 'v1-async' | 'v1-legacy' | 'replaced' | 'unavailable' | 'legacy-only';

export interface KeyWrapper {
  /** Human name shown in the UI, e.g. "Windows DPAPI". */
  readonly name: string;
  /** False when the OS offers no genuine secret store (for example Linux without a keyring). */
  available(): boolean;
  wrap(plain: Buffer): Buffer;
  /** Throws when this account cannot unwrap (different user or machine, reset credentials). */
  unwrap(wrapped: Buffer): Buffer;
}

interface KeyFile {
  v: 1 | 2;
  store: string;
  wrapped: string; // base64
}

export const KEY_FILE = 'vault.key';

export class Vault implements Sealing {
  /** Records this key cannot open; set by the store while loading. Informational. */
  unreadable = 0;
  /** Set by openAsync: how the key was obtained. */
  origin: VaultOrigin = 'v2';
  private constructor(
    readonly state: VaultState,
    readonly keyStore: string,
    private readonly impl: Sealing,
  ) {}

  get enabled(): boolean {
    return this.impl.enabled;
  }
  seal(table: string, key: string, plaintext: string): string {
    return this.impl.seal(table, key, plaintext);
  }
  open(table: string, key: string, sealed: string): string | null {
    return this.impl.open(table, key, sealed);
  }
  index(label: string, value: string): string {
    return this.impl.index(label, value);
  }

  /**
   * Load or create the data key in `dir`. Never silent about the outcome: the returned state is
   * 'on', 'unavailable' (no secret store, data stays unencrypted) or 'key-replaced' (a key file
   * existed but could not be unwrapped, so it was set aside and a new key made).
   */
  static open(dir: string, wrapper: KeyWrapper | null): Vault {
    if (!wrapper || !wrapper.available()) return new Vault('unavailable', '', new Plain());
    const file = path.join(dir, KEY_FILE);
    let replaced = false;
    if (fs.existsSync(file)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<KeyFile>;
        if ((parsed.v !== 1 && parsed.v !== 2) || typeof parsed.wrapped !== 'string') throw new Error('bad key file');
        const key = wrapper.unwrap(Buffer.from(parsed.wrapped, 'base64'));
        return new Vault('on', wrapper.name, new Sealer(key));
      } catch {
        // Keep the old file for forensics or a later fix of the cause (for example a locked
        // keyring); never overwrite a key we merely failed to read.
        fs.renameSync(file, path.join(dir, `${KEY_FILE}.unreadable-${Date.now()}`));
        replaced = true;
      }
    }
    const key = newMasterKey();
    const body: KeyFile = { v: 1, store: wrapper.name, wrapped: wrapper.wrap(key).toString('base64') };
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(body), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return new Vault(replaced ? 'key-replaced' : 'on', wrapper.name, new Sealer(key));
  }

  /**
   * The asynchronous open (Electron 45+). Same outcomes as `open`: 'on', 'unavailable' or
   * 'key-replaced', never silent. `legacy` is the synchronous wrapper, used only to read a v1
   * key file the async API cannot read, or when the async store is unavailable but the sync one
   * works (so an existing encrypted profile is never shown as unencrypted).
   */
  static async openAsync(dir: string, wrapper: AsyncKeyWrapper | null, legacy: KeyWrapper | null = null): Promise<Vault> {
    const asyncOk = !!wrapper && (await wrapper.available().catch(() => false));
    if (!asyncOk || !wrapper) {
      if (legacy?.available()) {
        const v = Vault.open(dir, legacy);
        v.origin = 'legacy-only';
        return v;
      }
      const v = new Vault('unavailable', '', new Plain());
      v.origin = 'unavailable';
      return v;
    }
    const file = path.join(dir, KEY_FILE);
    let parsed: Partial<KeyFile> | null = null;
    let exists = false;
    try {
      parsed = JSON.parse(await fs.promises.readFile(file, 'utf8')) as Partial<KeyFile>;
      exists = true;
    } catch (err) {
      exists = (err as NodeJS.ErrnoException).code !== 'ENOENT';
    }
    if (parsed && (parsed.v === 1 || parsed.v === 2) && typeof parsed.wrapped === 'string') {
      const wrapped = Buffer.from(parsed.wrapped, 'base64');
      let key: Buffer | null = null;
      let rewrap = parsed.v === 1;
      let origin: VaultOrigin = parsed.v === 1 ? 'v1-async' : 'v2';
      try {
        const r = await wrapper.unwrap(wrapped);
        key = r.plain;
        rewrap ||= r.rewrap;
      } catch {
        if (parsed.v === 1 && legacy?.available()) {
          try {
            key = legacy.unwrap(wrapped);
            origin = 'v1-legacy';
          } catch {
            key = null;
          }
        }
      }
      if (key && key.length === 32) {
        if (rewrap) await Vault.rewrap(dir, wrapper, key);
        const v = new Vault('on', wrapper.name, new Sealer(key));
        v.origin = origin;
        return v;
      }
    }
    // Unreadable or malformed: keep the old file for forensics or a later fix of the cause
    // (for example a locked keyring); never overwrite a key we merely failed to read.
    let replaced = false;
    if (exists) {
      await fs.promises.rename(file, path.join(dir, `${KEY_FILE}.unreadable-${Date.now()}`));
      replaced = true;
    }
    const key = newMasterKey();
    await Vault.writeKeyFile(dir, { v: 2, store: wrapper.name, wrapped: (await wrapper.wrap(key)).toString('base64') });
    const v = new Vault(replaced ? 'key-replaced' : 'on', wrapper.name, new Sealer(key));
    v.origin = replaced ? 'replaced' : 'new';
    return v;
  }

  /** Wrap `key` again with the async API, check it unwraps to the same bytes, then replace the file. */
  private static async rewrap(dir: string, wrapper: AsyncKeyWrapper, key: Buffer): Promise<void> {
    try {
      const wrapped = await wrapper.wrap(key);
      const check = await wrapper.unwrap(wrapped);
      if (!check.plain.equals(key)) return; // keep the old file: it still works
      await Vault.writeKeyFile(dir, { v: 2, store: wrapper.name, wrapped: wrapped.toString('base64') });
    } catch {
      /* the old file still opens; try again next start */
    }
  }

  private static async writeKeyFile(dir: string, body: KeyFile): Promise<void> {
    await fs.promises.mkdir(dir, { recursive: true });
    const file = path.join(dir, KEY_FILE);
    const tmp = `${file}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify(body), { mode: 0o600 });
    await fs.promises.rename(tmp, file);
  }

  /** A vault with no encryption, for tests and as the explicit fallback. */
  static plain(): Vault {
    return new Vault('unavailable', '', new Plain());
  }

  /** A vault over a given key, for tests. */
  static withKey(key: Buffer): Vault {
    return new Vault('on', 'test', new Sealer(key));
  }
}
