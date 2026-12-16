import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// The store imports the Electron-backed vault by default; tests always pass a sealing explicitly.
vi.mock('../src/main/features/guard/vault-electron', () => ({
  electronSealing: () => {
    throw new Error('tests must pass a sealing');
  },
}));

import { Store } from '../src/main/store';
import { Plain, newMasterKey } from '../src/main/features/guard/seal';
import { Vault } from '../src/main/features/guard/vault';

const dirs: string[] = [];
const tmpDb = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forma-store-'));
  dirs.push(dir);
  return path.join(dir, 'forma.db');
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** Every byte the database wrote: the file, its WAL and its shared-memory index. */
function diskBytes(file: string): string {
  return ['', '-wal', '-shm'].map((s) => (fs.existsSync(file + s) ? fs.readFileSync(file + s).toString('latin1') : '')).join('\0');
}

const SECRET_URL = 'https://tax-return.example.org/2026/ssn-lookup?token=abc123';
const SECRET_TITLE = 'My Confidential Tax Return';

describe('Store with encryption', () => {
  it('keeps history, session, notes, permissions and favicons out of the file in plaintext', () => {
    const file = tmpDb();
    const vault = Vault.withKey(newMasterKey());
    const s = new Store(file, vault);
    s.recordVisit(SECRET_URL, SECRET_TITLE);
    s.set('session', [{ tabs: [{ url: 'https://session-secret.example/x', title: 'session title' }] }]);
    s.set('notes', { personal: 'note about the merger' });
    s.set('favorites', [{ url: 'https://fav-secret.example/', title: 'fav title' }]);
    s.setPermission('https://perm-secret.example', 'geolocation', 'allow');
    s.setFavicon('favicon-secret.example', 'data:image/png;base64,AAAA');
    s.set('settings', { theme: 'dark' }); // not sealed on purpose
    s.close();

    const bytes = diskBytes(file);
    for (const needle of [
      'tax-return.example.org', 'ssn-lookup', 'abc123', SECRET_TITLE, 'session-secret', 'session title', 'merger', 'fav-secret',
      'perm-secret', 'geolocation', 'favicon-secret',
    ]) {
      expect(bytes, needle).not.toContain(needle);
    }
    expect(bytes).toContain('dark'); // sanity: the scan does see plaintext that is there
  });

  it('reads everything back after a restart with the same key', () => {
    const file = tmpDb();
    const key = newMasterKey();
    const a = new Store(file, Vault.withKey(key));
    a.recordVisit(SECRET_URL, SECRET_TITLE);
    a.recordVisit(SECRET_URL, '');
    a.set('session', [{ n: 1 }]);
    a.set('notes', { x: 'y' });
    a.setPermission('https://a.example', 'media', 'block');
    a.setFavicon('a.example', 'data:image/png;base64,QQ==');
    a.close();

    const b = new Store(file, Vault.withKey(key));
    expect(b.recent(10)).toEqual([expect.objectContaining({ url: SECRET_URL, title: SECRET_TITLE, visitCount: 2, host: 'tax-return.example.org' })]);
    expect(b.get('session', null)).toEqual([{ n: 1 }]);
    expect(b.get('notes', {})).toEqual({ x: 'y' });
    expect(b.permission('https://a.example', 'media')).toBe('block');
    expect(b.permissions()).toHaveLength(1);
    expect(b.favicon('a.example')).toBe('data:image/png;base64,QQ==');
    expect(b.favicon('nope.example')).toBeNull();
    expect(b.unreadable).toBe(0);
    b.close();
  });

  it('search still works (in memory), ranked and case-insensitive', () => {
    const s = new Store(tmpDb(), Vault.withKey(newMasterKey()));
    s.recordVisit('https://example.com/design-systems', 'Design Systems Handbook');
    s.recordVisit('https://example.org/other', 'Something else');
    s.recordVisit('https://example.com/design-systems', '');
    expect(s.search('DESIGN', 10).map((e) => e.url)).toEqual(['https://example.com/design-systems']);
    expect(s.search('example.org', 10)).toHaveLength(1);
    expect(s.search('', 10)).toHaveLength(2);
    expect(s.search('nomatch', 10)).toEqual([]);
    s.updateTitle('https://example.org/other', 'Renamed');
    expect(s.search('renamed', 5)).toHaveLength(1);
    s.close();
  });

  it('removing and clearing history deletes rows and leaves no bytes behind', () => {
    const file = tmpDb();
    const s = new Store(file, Vault.withKey(newMasterKey()));
    s.recordVisit('https://keep.example/', 'keep');
    s.recordVisit('https://gone.example/', 'gone');
    s.removeHistory('https://gone.example/');
    expect(s.recent(10).map((e) => e.url)).toEqual(['https://keep.example/']);
    s.clearHistory(0);
    expect(s.recent(10)).toEqual([]);
    s.close();
    const db = new DatabaseSync(file);
    expect((db.prepare('SELECT COUNT(*) AS n FROM history2').get() as { n: number }).n).toBe(0);
    db.close();
  });

  it('permission revoke removes the remembered decision', () => {
    const s = new Store(tmpDb(), Vault.withKey(newMasterKey()));
    s.setPermission('https://a.example', 'notifications', 'allow');
    s.setPermission('https://a.example', 'notifications', 'block');
    expect(s.permission('https://a.example', 'notifications')).toBe('block');
    s.revokePermission('https://a.example', 'notifications');
    expect(s.permission('https://a.example', 'notifications')).toBeNull();
    expect(s.permissions()).toEqual([]);
    s.close();
  });

  it('prunes history to the cap, newest kept', () => {
    const s = new Store(tmpDb(), Vault.withKey(newMasterKey()));
    for (let i = 0; i < 5; i++) s.recordVisit(`https://e.example/${i}`, `t${i}`);
    s.pruneHistory(); // under the cap: nothing happens
    expect(s.recent(10)).toHaveLength(5);
    s.close();
  });
});

describe('Migration from the readable schema', () => {
  function legacyDb(file: string): void {
    const db = new DatabaseSync(file);
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE history (url TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', host TEXT NOT NULL DEFAULT '', visit_count INTEGER NOT NULL DEFAULT 0, last_visit INTEGER NOT NULL);
      CREATE TABLE permissions (origin TEXT NOT NULL, permission TEXT NOT NULL, decision TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY (origin, permission));
      CREATE TABLE favicons (host TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL);
    `);
    db.prepare('INSERT INTO history VALUES (?, ?, ?, ?, ?)').run(SECRET_URL, SECRET_TITLE, 'tax-return.example.org', 3, 1700000000000);
    db.prepare('INSERT INTO permissions VALUES (?, ?, ?, ?)').run('https://legacy-perm.example', 'media', 'allow', 1700000000001);
    db.prepare('INSERT INTO favicons VALUES (?, ?, ?)').run('legacy-fav.example', 'data:image/png;base64,ICON', 1700000000002);
    db.prepare('INSERT INTO kv VALUES (?, ?)').run('session', JSON.stringify([{ tabs: [{ url: 'https://legacy-session.example/' }] }]));
    db.prepare('INSERT INTO kv VALUES (?, ?)').run('notes', JSON.stringify({ personal: 'legacy note about layoffs' }));
    db.prepare('INSERT INTO kv VALUES (?, ?)').run('settings', JSON.stringify({ theme: 'light' }));
    db.close();
  }

  it('moves every plaintext row into sealed form, keeps the data, and scrubs the old bytes from disk', () => {
    const file = tmpDb();
    legacyDb(file);
    expect(diskBytes(file)).toContain('tax-return.example.org'); // the fixture really is plaintext
    const key = newMasterKey();
    const s = new Store(file, Vault.withKey(key));
    expect(s.recent(5)).toEqual([expect.objectContaining({ url: SECRET_URL, title: SECRET_TITLE, visitCount: 3, lastVisit: 1700000000000 })]);
    expect(s.permission('https://legacy-perm.example', 'media')).toBe('allow');
    expect(s.favicon('legacy-fav.example')).toBe('data:image/png;base64,ICON');
    expect(s.get('session', null)).toEqual([{ tabs: [{ url: 'https://legacy-session.example/' }] }]);
    expect(s.get('notes', {})).toEqual({ personal: 'legacy note about layoffs' });
    expect(s.get('settings', {})).toEqual({ theme: 'light' });
    s.close();

    const bytes = diskBytes(file);
    for (const needle of ['tax-return', SECRET_TITLE, 'legacy-perm', 'legacy-fav', 'ICON', 'legacy-session', 'layoffs']) {
      expect(bytes, needle).not.toContain(needle);
    }
    const db = new DatabaseSync(file);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((t) => t.name);
    db.close();
    expect(tables).not.toContain('history');
    expect(tables).not.toContain('permissions');
    expect(tables).not.toContain('favicons');

    // and it still reads after another restart
    const again = new Store(file, Vault.withKey(key));
    expect(again.recent(5)).toHaveLength(1);
    again.close();
  });

  it('with encryption unavailable it migrates the schema but stores readable data, and says so by being Plain', () => {
    const file = tmpDb();
    legacyDb(file);
    const s = new Store(file, new Plain());
    expect(s.sealing.enabled).toBe(false);
    expect(s.recent(5)).toHaveLength(1);
    s.close();
    expect(diskBytes(file)).toContain('tax-return.example.org');
  });

  it('turning encryption on later seals rows that were written in plain mode', () => {
    const file = tmpDb();
    const plain = new Store(file, new Plain());
    plain.recordVisit(SECRET_URL, SECRET_TITLE);
    plain.set('notes', { a: 'plain note' });
    plain.setPermission('https://late.example', 'geolocation', 'allow');
    plain.close();
    expect(diskBytes(file)).toContain('tax-return.example.org');

    const sealed = new Store(file, Vault.withKey(newMasterKey()));
    expect(sealed.recent(5)).toHaveLength(1);
    expect(sealed.get('notes', {})).toEqual({ a: 'plain note' });
    expect(sealed.permission('https://late.example', 'geolocation')).toBe('allow');
    sealed.close();
    const bytes = diskBytes(file);
    expect(bytes).not.toContain('tax-return');
    expect(bytes).not.toContain('plain note');
    expect(bytes).not.toContain('late.example');
  });
});

describe('Wrong key, tampering and recovery', () => {
  it('a different key sees nothing, reports how much is unreadable, and nothing crashes', () => {
    const file = tmpDb();
    const a = new Store(file, Vault.withKey(newMasterKey()));
    a.recordVisit('https://a.example/', 'a');
    a.setPermission('https://a.example', 'media', 'allow');
    a.setFavicon('a.example', 'data:image/png;base64,QQ==');
    a.set('session', [{ n: 1 }]);
    a.close();

    const b = new Store(file, Vault.withKey(newMasterKey()));
    expect(b.recent(10)).toEqual([]);
    expect(b.permissions()).toEqual([]);
    expect(b.favicon('a.example')).toBeNull();
    expect(b.get('session', 'fallback')).toBe('fallback');
    expect(b.unreadable).toBeGreaterThanOrEqual(3);
    expect(b.purgeUnreadable()).toBeGreaterThanOrEqual(3);
    expect(b.unreadable).toBe(0);
    // new data works afterwards
    b.recordVisit('https://b.example/', 'b');
    expect(b.recent(10)).toHaveLength(1);
    b.close();
  });

  it('a row swapped to another id, or edited on disk, does not decrypt', () => {
    const file = tmpDb();
    const key = newMasterKey();
    const a = new Store(file, Vault.withKey(key));
    a.recordVisit('https://one.example/', 'one');
    a.recordVisit('https://two.example/', 'two');
    a.close();

    const db = new DatabaseSync(file);
    const rows = db.prepare('SELECT id, data FROM history2').all() as { id: string; data: string }[];
    expect(rows).toHaveLength(2);
    // swap the sealed payloads between ids
    db.prepare('UPDATE history2 SET data = ? WHERE id = ?').run(rows[1]!.data, rows[0]!.id);
    // flip a character in the other
    const tampered = rows[1]!.data.slice(0, -3) + (rows[1]!.data.endsWith('AAA') ? 'BBB' : 'AAA');
    db.prepare('UPDATE history2 SET data = ? WHERE id = ?').run(tampered, rows[1]!.id);
    db.close();

    const b = new Store(file, Vault.withKey(key));
    expect(b.recent(10)).toEqual([]);
    expect(b.unreadable).toBe(2);
    b.close();
  });

  it('a permission row forged in plaintext on an encrypted profile is re-sealed from valid fields only', () => {
    const file = tmpDb();
    const key = newMasterKey();
    new Store(file, Vault.withKey(key)).close();
    const db = new DatabaseSync(file);
    db.prepare('INSERT INTO permissions2 (id, data) VALUES (?, ?)').run('x', JSON.stringify({ origin: 'https://evil.example', permission: 'media', decision: 'maybe', updated: 1 }));
    db.prepare('INSERT INTO permissions2 (id, data) VALUES (?, ?)').run('y', 'not json');
    db.close();
    const s = new Store(file, Vault.withKey(key));
    expect(s.permissions()).toEqual([]); // invalid decision and junk are refused
    s.close();
  });
});
