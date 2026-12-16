import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCipheriv, randomBytes } from 'node:crypto';
import { Plain, Sealer, SEAL_PREFIX, isSealed, newMasterKey } from '../src/main/features/guard/seal';
import { KEY_FILE, Vault, type KeyWrapper } from '../src/main/features/guard/vault';

const sealer = () => new Sealer(newMasterKey());

describe('Sealer (AES-256-GCM)', () => {
  it('round-trips text, including unicode and empty strings', () => {
    const s = sealer();
    for (const text of ['', 'https://example.com/a?b=c#d', 'Ünïcödé 日本語 🌍', 'x'.repeat(100_000)]) {
      const sealed = s.seal('history', 'row1', text);
      expect(sealed.startsWith(SEAL_PREFIX)).toBe(true);
      expect(s.open('history', 'row1', sealed)).toBe(text);
    }
  });

  it('never stores the plaintext in the sealed form', () => {
    const s = sealer();
    const sealed = s.seal('kv', 'session', 'https://secret.example/path-to-find');
    expect(sealed).not.toContain('secret');
    expect(Buffer.from(sealed.slice(4), 'base64url').toString('latin1')).not.toContain('secret.example');
  });

  it('uses a fresh IV for every record: the same input never seals the same way twice', () => {
    const s = sealer();
    const seen = new Set<string>();
    const ivs = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const sealed = s.seal('t', 'k', 'same');
      seen.add(sealed);
      ivs.add(Buffer.from(sealed.slice(4), 'base64url').subarray(0, 12).toString('hex'));
    }
    expect(seen.size).toBe(500);
    expect(ivs.size).toBe(500);
  });

  it('rejects any flipped bit, in the IV, the ciphertext or the tag', () => {
    const s = sealer();
    const sealed = s.seal('t', 'k', 'important');
    const raw = Buffer.from(sealed.slice(4), 'base64url');
    for (const at of [0, 5, 12, raw.length - 17, raw.length - 1]) {
      const bad = Buffer.from(raw);
      bad[at] = bad[at]! ^ 0x01;
      expect(s.open('t', 'k', SEAL_PREFIX + bad.toString('base64url'))).toBeNull();
    }
  });

  it('rejects truncated, extended and malformed input without throwing', () => {
    const s = sealer();
    const sealed = s.seal('t', 'k', 'important');
    expect(s.open('t', 'k', sealed.slice(0, -4))).toBeNull();
    expect(s.open('t', 'k', sealed + 'AAAA')).toBeNull();
    expect(s.open('t', 'k', SEAL_PREFIX)).toBeNull();
    expect(s.open('t', 'k', SEAL_PREFIX + 'AAAA')).toBeNull();
    expect(s.open('t', 'k', 'not sealed at all')).toBeNull();
    expect(s.open('t', 'k', '')).toBeNull();
  });

  it('binds a record to its table and key: a copied row does not open elsewhere', () => {
    const s = sealer();
    const sealed = s.seal('history2', 'rowA', 'data');
    expect(s.open('history2', 'rowA', sealed)).toBe('data');
    expect(s.open('history2', 'rowB', sealed)).toBeNull(); // wrong key (row swap)
    expect(s.open('permissions2', 'rowA', sealed)).toBeNull(); // wrong table
    expect(s.open('history2', 'rowA\0', sealed)).toBeNull();
    // Moving the NUL separator does not give the same binding.
    expect(s.open('a\0b', 'c', s.seal('a', 'b\0c', 'x'))).toBeNull();
  });

  it('does not open under a different key', () => {
    const a = sealer();
    const b = sealer();
    expect(b.open('t', 'k', a.seal('t', 'k', 'data'))).toBeNull();
  });

  it('is plain AES-256-GCM underneath: GCM sizes, and a foreign GCM blob does not open', () => {
    const s = sealer();
    const raw = Buffer.from(s.seal('t', 'k', 'abcd').slice(4), 'base64url');
    expect(raw.length).toBe(12 + 4 + 16);
    const key = randomBytes(32);
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', key, iv);
    const ct = Buffer.concat([c.update('abcd'), c.final()]);
    const foreign = SEAL_PREFIX + Buffer.concat([iv, ct, c.getAuthTag()]).toString('base64url');
    expect(s.open('t', 'k', foreign)).toBeNull();
  });

  it('rejects a master key of the wrong size', () => {
    expect(() => new Sealer(Buffer.alloc(16))).toThrow();
    expect(() => new Sealer(Buffer.alloc(33))).toThrow();
  });

  it('blind indexes are deterministic per key, differ per label and per key, and hide the value', () => {
    const k = newMasterKey();
    const a = new Sealer(k);
    const b = new Sealer(k);
    const c = sealer();
    const v = 'https://example.com/';
    expect(a.index('history', v)).toBe(b.index('history', v));
    expect(a.index('history', v)).not.toBe(a.index('favicon', v));
    expect(a.index('history', v)).not.toBe(c.index('history', v));
    expect(a.index('history', v)).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe('Plain (the explicit no-secret-store fallback)', () => {
  it('stores as-is, refuses sealed data, and says it is disabled', () => {
    const p = new Plain();
    expect(p.enabled).toBe(false);
    expect(p.seal('t', 'k', 'x')).toBe('x');
    expect(p.open('t', 'k', 'x')).toBe('x');
    expect(p.open('t', 'k', `${SEAL_PREFIX}abc`)).toBeNull();
    expect(isSealed('fv1:abc')).toBe(true);
  });
});

// A stand-in for safeStorage. It only has to be reversible and to fail for another "account";
// the real wrapper is the OS (DPAPI, Keychain, libsecret).
const fakeWrapper = (account: string, available = true): KeyWrapper => ({
  name: 'Test store',
  available: () => available,
  wrap: (plain) => Buffer.concat([Buffer.from(`${account}|`), plain]),
  unwrap: (wrapped) => {
    if (!wrapped.toString('latin1').startsWith(`${account}|`)) throw new Error('cannot unwrap');
    return wrapped.subarray(account.length + 1);
  },
});

describe('Vault key management', () => {
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'forma-vault-'));

  it('creates a key on first run, wraps it, and reopens with the same key', () => {
    const dir = tmp();
    const first = Vault.open(dir, fakeWrapper('alice'));
    expect(first.state).toBe('on');
    expect(first.enabled).toBe(true);
    const sealed = first.seal('t', 'k', 'hello');
    const file = JSON.parse(fs.readFileSync(path.join(dir, KEY_FILE), 'utf8'));
    expect(file.v).toBe(1);
    expect(Buffer.from(file.wrapped, 'base64').length).toBeGreaterThan(32);
    const second = Vault.open(dir, fakeWrapper('alice'));
    expect(second.state).toBe('on');
    expect(second.open('t', 'k', sealed)).toBe('hello');
  });

  it('with no secret store: state is unavailable, nothing is encrypted, no key file is written', () => {
    const dir = tmp();
    for (const w of [null, fakeWrapper('x', false)]) {
      const v = Vault.open(dir, w);
      expect(v.state).toBe('unavailable');
      expect(v.enabled).toBe(false);
      expect(v.seal('t', 'k', 'plain')).toBe('plain');
    }
    expect(fs.existsSync(path.join(dir, KEY_FILE))).toBe(false);
  });

  it('a copied profile (different account) cannot read it, and the old key file is set aside, not destroyed', () => {
    const dir = tmp();
    const mine = Vault.open(dir, fakeWrapper('alice'));
    const sealed = mine.seal('t', 'k', 'private');
    const theirs = Vault.open(dir, fakeWrapper('mallory'));
    expect(theirs.state).toBe('key-replaced');
    expect(theirs.open('t', 'k', sealed)).toBeNull();
    const kept = fs.readdirSync(dir).filter((f) => f.startsWith(`${KEY_FILE}.unreadable-`));
    expect(kept).toHaveLength(1);
    // Given her old key file back, the original account still reads its data.
    fs.renameSync(path.join(dir, KEY_FILE), path.join(dir, 'new.key'));
    fs.renameSync(path.join(dir, kept[0]!), path.join(dir, KEY_FILE));
    expect(Vault.open(dir, fakeWrapper('alice')).open('t', 'k', sealed)).toBe('private');
  });

  it('a corrupt key file is replaced with a visible state, never silently', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, KEY_FILE), '{not json');
    expect(Vault.open(dir, fakeWrapper('alice')).state).toBe('key-replaced');
  });
});
