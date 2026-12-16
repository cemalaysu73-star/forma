// Engine workstream: the store's deferred history load, write-behind and favicon pruning.
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/main/store';
import { newMasterKey } from '../src/main/features/guard/seal';
import { Vault } from '../src/main/features/guard/vault';

const dirs: string[] = [];
const tmpDb = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forma-engine-store-'));
  dirs.push(dir);
  return path.join(dir, 'forma.db');
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const rows = (file: string, table: string) => {
  const db = new DatabaseSync(file);
  const n = (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  db.close();
  return n;
};

function seeded(n: number, key = newMasterKey()) {
  const file = tmpDb();
  const s = new Store(file, Vault.withKey(key));
  for (let i = 0; i < n; i++) s.recordVisit(`https://h${i}.example/p`, `title ${i}`);
  s.close();
  return { file, key };
}

describe('lazy history', () => {
  it('opens without reading history, then loads it in the background with every row', async () => {
    const { file, key } = seeded(2500);
    const s = new Store(file, Vault.withKey(key), { lazyHistory: true });
    expect(s.historyLoaded).toBe(false);
    await s.loadHistoryInBackground();
    expect(s.historyLoaded).toBe(true);
    expect(s.recent(5000)).toHaveLength(2500);
    expect(s.unreadable).toBe(0);
    s.close();
  });

  it('a search before the background load finishes the load first and finds everything', () => {
    const { file, key } = seeded(1500);
    const s = new Store(file, Vault.withKey(key), { lazyHistory: true });
    expect(s.search('title 1499', 5)[0]?.url).toBe('https://h1499.example/p');
    expect(s.historyLoaded).toBe(true);
    s.close();
  });

  it('visits recorded while loading wait and are applied in order, counting existing rows', async () => {
    const { file, key } = seeded(1200);
    const s = new Store(file, Vault.withKey(key), { lazyHistory: true });
    s.recordVisit('https://h3.example/p', 'renamed');
    s.recordVisit('https://new.example/', 'new');
    s.updateTitle('https://new.example/', 'new title');
    await s.loadHistoryInBackground();
    const all = s.recent(5000);
    expect(all).toHaveLength(1201);
    const h3 = all.find((e) => e.url === 'https://h3.example/p')!;
    expect(h3.visitCount).toBe(2);
    expect(h3.title).toBe('renamed');
    expect(all.find((e) => e.url === 'https://new.example/')!.title).toBe('new title');
    s.close();
  });

  it('removing or clearing during the load is exact', () => {
    const { file, key } = seeded(1100);
    const s = new Store(file, Vault.withKey(key), { lazyHistory: true });
    s.removeHistory('https://h7.example/p');
    expect(s.recent(5000).some((e) => e.url === 'https://h7.example/p')).toBe(false);
    s.clearHistory(0);
    expect(s.recent(5000)).toHaveLength(0);
    s.close();
    expect(rows(file, 'history2')).toBe(0);
  });

  it('counts rows this key cannot read, without crashing, after a lazy load', async () => {
    const { file } = seeded(30);
    const s = new Store(file, Vault.withKey(newMasterKey()), { lazyHistory: true });
    await s.loadHistoryInBackground();
    expect(s.recent(100)).toHaveLength(0);
    expect(s.unreadable).toBe(30);
    s.close();
  });
});

describe('write-behind', () => {
  it('coalesces history writes and writes them on flush, sealed', () => {
    const file = tmpDb();
    const s = new Store(file, Vault.withKey(newMasterKey()), { writeBehindMs: 60_000 });
    s.recordVisit('https://wb.example/secret-path', 'Secret title');
    s.updateTitle('https://wb.example/secret-path', 'Secret title 2');
    expect(rows(file, 'history2')).toBe(0); // nothing written yet
    expect(s.search('secret', 5)[0]?.title).toBe('Secret title 2'); // but visible at once
    s.flush();
    expect(rows(file, 'history2')).toBe(1);
    const disk = ['', '-wal'].map((x) => (fs.existsSync(file + x) ? fs.readFileSync(file + x).toString('latin1') : '')).join('');
    expect(disk).not.toContain('secret-path');
    s.close();
  });

  it('a removed entry is not brought back by a pending write', () => {
    const file = tmpDb();
    const s = new Store(file, Vault.withKey(newMasterKey()), { writeBehindMs: 60_000 });
    s.recordVisit('https://gone.example/', 'gone');
    s.removeHistory('https://gone.example/');
    s.flush();
    expect(rows(file, 'history2')).toBe(0);
    s.close();
  });

  it('close writes what is pending, and it reads back after a restart', () => {
    const file = tmpDb();
    const key = newMasterKey();
    const a = new Store(file, Vault.withKey(key), { writeBehindMs: 60_000 });
    a.recordVisit('https://kept.example/', 'kept');
    a.setFavicon('kept.example', 'data:image/png;base64,AAAA');
    a.close();
    const b = new Store(file, Vault.withKey(key));
    expect(b.recent(5)[0]?.url).toBe('https://kept.example/');
    expect(b.favicon('kept.example')).toBe('data:image/png;base64,AAAA');
    b.close();
  });

  it('a favicon written behind is readable for another host lookup before the flush', () => {
    const s = new Store(tmpDb(), Vault.withKey(newMasterKey()), { writeBehindMs: 60_000 });
    s.setFavicon('a.example', 'data:image/png;base64,QQ==');
    expect(s.favicon('a.example')).toBe('data:image/png;base64,QQ==');
    expect(s.favicon('b.example')).toBeNull(); // a miss flushes, then reads the table
    s.close();
  });
});

describe('favicon cap', () => {
  it('keeps the newest 600 icons, pruning only past a small slack', () => {
    const file = tmpDb();
    const s = new Store(file, Vault.withKey(newMasterKey()));
    for (let i = 0; i < 660; i++) s.setFavicon(`h${i}.example`, `data:image/png;base64,${i}`);
    expect(rows(file, 'favicons2')).toBe(660); // within the slack: no sort yet
    s.setFavicon('last.example', 'data:image/png;base64,last');
    expect(rows(file, 'favicons2')).toBe(600);
    expect(s.favicon('last.example')).toBe('data:image/png;base64,last');
    s.close();
  });

  it('an unchanged icon is not written again', () => {
    const file = tmpDb();
    const s = new Store(file, Vault.withKey(newMasterKey()));
    s.setFavicon('x.example', 'data:image/png;base64,AA');
    const db = new DatabaseSync(file);
    const before = (db.prepare('SELECT data FROM favicons2').get() as { data: string }).data;
    s.setFavicon('x.example', 'data:image/png;base64,AA');
    const after = (db.prepare('SELECT data FROM favicons2').get() as { data: string }).data;
    db.close();
    expect(after).toBe(before); // same sealed bytes: no rewrite (a rewrite has a fresh IV)
    s.close();
  });
});
