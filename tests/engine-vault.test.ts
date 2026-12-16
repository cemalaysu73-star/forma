// Engine workstream: the vault on safeStorage's asynchronous API, and migration of key files
// written with the deprecated synchronous one (v1) to v2.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KEY_FILE, Vault, type AsyncKeyWrapper, type KeyWrapper } from '../src/main/features/guard/vault';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'forma-vault-async-'));
const readKeyFile = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, KEY_FILE), 'utf8')) as { v: number; wrapped: string };

// Stand-ins for safeStorage. The async one uses a different tag than the sync one, so a test can
// tell which API wrapped a blob, and can choose whether async reads sync blobs.
function syncWrapper(account: string, available = true): KeyWrapper & { calls: number } {
  const w = {
    calls: 0,
    name: 'Test store',
    available: () => available,
    wrap: (plain: Buffer) => Buffer.concat([Buffer.from(`S:${account}|`), plain]),
    unwrap: (wrapped: Buffer) => {
      w.calls++;
      const tag = `S:${account}|`;
      if (!wrapped.toString('latin1').startsWith(tag)) throw new Error('cannot unwrap');
      return wrapped.subarray(tag.length);
    },
  };
  return w;
}
function asyncWrapper(account: string, o: { available?: boolean; readsSync?: boolean; rewrap?: boolean; brokenWrap?: boolean } = {}): AsyncKeyWrapper {
  return {
    name: 'Test store',
    available: async () => o.available ?? true,
    wrap: async (plain) => (o.brokenWrap ? Buffer.from('garbage') : Buffer.concat([Buffer.from(`A:${account}|`), plain])),
    unwrap: async (wrapped) => {
      const s = wrapped.toString('latin1');
      for (const tag of [`A:${account}|`, ...(o.readsSync ? [`S:${account}|`] : [])]) {
        if (s.startsWith(tag)) return { plain: wrapped.subarray(tag.length), rewrap: !!o.rewrap };
      }
      throw new Error('cannot unwrap');
    },
  };
}

describe('Vault.openAsync', () => {
  it('first run: makes a key, writes a v2 key file, reopens to the same key', async () => {
    const dir = tmp();
    const a = await Vault.openAsync(dir, asyncWrapper('alice'));
    expect(a.state).toBe('on');
    expect(a.origin).toBe('new');
    expect(readKeyFile(dir).v).toBe(2);
    const sealed = a.seal('t', 'k', 'hello');
    const b = await Vault.openAsync(dir, asyncWrapper('alice'));
    expect(b.origin).toBe('v2');
    expect(b.open('t', 'k', sealed)).toBe('hello');
  });

  it('migrates a v1 file (sync API) through the async API: same key, file becomes v2', async () => {
    const dir = tmp();
    const old = Vault.open(dir, syncWrapper('alice'));
    const sealed = old.seal('history2', 'id', 'record');
    expect(readKeyFile(dir).v).toBe(1);
    const v = await Vault.openAsync(dir, asyncWrapper('alice', { readsSync: true }));
    expect(v.state).toBe('on');
    expect(v.origin).toBe('v1-async');
    expect(v.open('history2', 'id', sealed)).toBe('record');
    const file = readKeyFile(dir);
    expect(file.v).toBe(2);
    expect(Buffer.from(file.wrapped, 'base64').toString('latin1').startsWith('A:alice|')).toBe(true);
    expect(fs.readdirSync(dir).some((f) => f.includes('unreadable'))).toBe(false);
  });

  it('if the async API cannot read a v1 file, the sync API reads it once and it is re-wrapped async', async () => {
    const dir = tmp();
    const sealed = Vault.open(dir, syncWrapper('alice')).seal('t', 'k', 'data');
    const legacy = syncWrapper('alice');
    const v = await Vault.openAsync(dir, asyncWrapper('alice', { readsSync: false }), legacy);
    expect(v.origin).toBe('v1-legacy');
    expect(v.open('t', 'k', sealed)).toBe('data');
    expect(readKeyFile(dir).v).toBe(2);
    // next start needs no sync call at all
    legacy.calls = 0;
    const again = await Vault.openAsync(dir, asyncWrapper('alice'), legacy);
    expect(again.origin).toBe('v2');
    expect(again.open('t', 'k', sealed)).toBe('data');
    expect(legacy.calls).toBe(0);
  });

  it('a re-wrap that does not verify leaves the working v1 file in place', async () => {
    const dir = tmp();
    const sealed = Vault.open(dir, syncWrapper('alice')).seal('t', 'k', 'data');
    const v = await Vault.openAsync(dir, asyncWrapper('alice', { readsSync: true, brokenWrap: true }));
    expect(v.open('t', 'k', sealed)).toBe('data');
    expect(readKeyFile(dir).v).toBe(1);
  });

  it('re-wraps when the OS asks for it (shouldReEncrypt)', async () => {
    const dir = tmp();
    await Vault.openAsync(dir, asyncWrapper('alice'));
    const before = readKeyFile(dir).wrapped;
    fs.writeFileSync(path.join(dir, KEY_FILE), JSON.stringify({ v: 2, store: 'x', wrapped: before }));
    const v = await Vault.openAsync(dir, asyncWrapper('alice', { rewrap: true }));
    expect(v.state).toBe('on');
    expect(readKeyFile(dir).v).toBe(2);
  });

  it('another account: the key file is set aside, never overwritten, and the state says so', async () => {
    const dir = tmp();
    const sealed = (await Vault.openAsync(dir, asyncWrapper('alice'))).seal('t', 'k', 'private');
    const theirs = await Vault.openAsync(dir, asyncWrapper('mallory'), syncWrapper('mallory'));
    expect(theirs.state).toBe('key-replaced');
    expect(theirs.open('t', 'k', sealed)).toBeNull();
    const kept = fs.readdirSync(dir).filter((f) => f.startsWith(`${KEY_FILE}.unreadable-`));
    expect(kept).toHaveLength(1);
    fs.renameSync(path.join(dir, kept[0]!), path.join(dir, KEY_FILE));
    expect((await Vault.openAsync(dir, asyncWrapper('alice'))).open('t', 'k', sealed)).toBe('private');
  });

  it('a corrupt key file is replaced visibly', async () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, KEY_FILE), '{nope');
    expect((await Vault.openAsync(dir, asyncWrapper('alice'))).state).toBe('key-replaced');
  });

  it('async store unavailable but the sync one works: stays encrypted through the sync API', async () => {
    const dir = tmp();
    const sealed = Vault.open(dir, syncWrapper('alice')).seal('t', 'k', 'still mine');
    const v = await Vault.openAsync(dir, asyncWrapper('alice', { available: false }), syncWrapper('alice'));
    expect(v.state).toBe('on');
    expect(v.origin).toBe('legacy-only');
    expect(v.open('t', 'k', sealed)).toBe('still mine');
  });

  it('no secret store at all: unavailable, plaintext, no key file', async () => {
    const dir = tmp();
    for (const v of [
      await Vault.openAsync(dir, null),
      await Vault.openAsync(dir, asyncWrapper('x', { available: false }), syncWrapper('x', false)),
    ]) {
      expect(v.state).toBe('unavailable');
      expect(v.enabled).toBe(false);
    }
    expect(fs.existsSync(path.join(dir, KEY_FILE))).toBe(false);
  });

  it('the sync open still reads a v2 file (fallback path)', async () => {
    const dir = tmp();
    const sealed = (await Vault.openAsync(dir, { ...asyncWrapper('alice'), wrap: async (p) => Buffer.concat([Buffer.from('S:alice|'), p]) })).seal('t', 'k', 'x');
    expect(readKeyFile(dir).v).toBe(2);
    expect(Vault.open(dir, syncWrapper('alice')).open('t', 'k', sealed)).toBe('x');
  });
});
