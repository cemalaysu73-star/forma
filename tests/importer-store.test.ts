// Importer: merging imported history into the store without duplicating or inflating it.
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/main/store';
import { newMasterKey } from '../src/main/features/guard/seal';
import { Vault } from '../src/main/features/guard/vault';

const dirs: string[] = [];
const open = (key = newMasterKey(), file?: string) => {
  let f = file;
  if (!f) {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'forma-importer-store-'));
    dirs.push(d);
    f = path.join(d, 'forma.db');
  }
  return { store: new Store(f, Vault.withKey(key)), file: f, key };
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const visit = (n: number, extra = {}) => ({ url: `https://h${n}.test/`, title: `T${n}`, visitCount: 3, lastVisit: 1_700_000_000_000 + n, ...extra });

describe('Store.importHistory', () => {
  it('adds new entries with their own counts and times', () => {
    const { store } = open();
    expect(store.importHistory([visit(1), visit(2)])).toEqual({ added: 2, merged: 0, capped: false });
    const r = store.recent(10);
    expect(r.map((e) => e.url)).toEqual(['https://h2.test/', 'https://h1.test/']);
    expect(r[1]).toMatchObject({ title: 'T1', host: 'h1.test', visitCount: 3, lastVisit: 1_700_000_000_001 });
    store.close();
  });
  it('is idempotent: importing twice changes nothing the second time', () => {
    const { store } = open();
    store.importHistory([visit(1), visit(2)]);
    expect(store.importHistory([visit(1), visit(2)])).toEqual({ added: 0, merged: 0, capped: false });
    expect(store.recent(10)).toHaveLength(2);
    expect(store.recent(10)[0]!.visitCount).toBe(3);
    store.close();
  });
  it('merges into an existing entry: larger count, later time, own title kept', () => {
    const { store } = open();
    store.recordVisit('https://h1.test/', 'Mine');
    const mine = store.recent(1)[0]!;
    const r = store.importHistory([visit(1, { visitCount: 40, lastVisit: mine.lastVisit - 10_000, title: 'Theirs' })]);
    expect(r).toEqual({ added: 0, merged: 1, capped: false });
    expect(store.recent(1)[0]).toMatchObject({ title: 'Mine', visitCount: 40, lastVisit: mine.lastVisit });
    store.close();
  });
  it('fills an empty title and ignores non-http addresses', () => {
    const { store } = open();
    store.recordVisit('https://h1.test/', '');
    store.importHistory([visit(1), { ...visit(2), url: 'javascript:alert(1)' }, { ...visit(3), url: 'chrome://settings' }]);
    expect(store.recent(10).map((e) => [e.url, e.title])).toEqual([['https://h1.test/', 'T1']]);
    store.close();
  });
  it('survives a restart (written, sealed, in one transaction)', () => {
    const a = open();
    a.store.importHistory([visit(1), visit(2), visit(3)]);
    a.store.close();
    const b = open(a.key, a.file);
    expect(b.store.recent(10)).toHaveLength(3);
    expect(b.store.search('h2', 5)[0]!.url).toBe('https://h2.test/');
    b.store.close();
  });
  it('stops adding new entries at the history cap and says so', () => {
    const { store } = open();
    const r = store.importHistory(Array.from({ length: 50_010 }, (_, i) => visit(i)));
    expect(r.added).toBe(50_000);
    expect(r.capped).toBe(true);
    store.close();
  }, 60_000);
});
