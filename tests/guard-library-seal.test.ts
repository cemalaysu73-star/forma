import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FlowDb } from '../src/main/features/flow/db';
import { exportLibrary } from '../src/main/features/flow/exporter';
import { Plain, Sealer, isSealedFile, newMasterKey, openFile, sealFile, type Sealing } from '../src/main/features/guard/seal';

let dir: string;
const SECRET_URL = 'https://private-clinic.example/appointments/42';
const SECRET_NOTE = 'confidential-moodboard-note';
const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Buffer.from('JPEG-SECRET-PIXELS')]);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forma-libseal-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const dbBytes = () => ['library.db', 'library.db-wal', 'library.db-shm'].map((f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f)).toString('latin1') : '')).join('\0');
const open = (sealing: Sealing = new Sealer(key)) => new FlowDb(path.join(dir, 'library.db'), path.join(dir, 'library'), sealing);
let key = newMasterKey();

describe('file sealing (per-file key, AES-256-GCM)', () => {
  it('round-trips, binds to the file name, and detects changes', () => {
    const s = sealFile('a.t.jpg', jpg);
    expect(isSealedFile(s.bytes)).toBe(true);
    expect(s.bytes.includes(Buffer.from('JPEG-SECRET'))).toBe(false);
    expect(openFile('a.t.jpg', s.bytes, s.key)).toEqual(jpg);
    expect(openFile('b.t.jpg', s.bytes, s.key)).toBeNull(); // moved to another name
    const t = Buffer.from(s.bytes);
    t[t.length - 20] = t[t.length - 20]! ^ 1;
    expect(openFile('a.t.jpg', t, s.key)).toBeNull();
    expect(openFile('a.t.jpg', s.bytes, newMasterKey())).toBeNull();
  });
});

describe('library sealed with the vault', () => {
  beforeEach(() => {
    key = newMasterKey();
  });

  it('keeps titles, urls, notes, tags, collections, sessions, settings and image bytes out of the files', () => {
    const db = open();
    const c = db.createCollection('Secret client')!;
    const it = db.add({ kind: 'page', title: 'Clinic page', url: SECRET_URL, site: 'private-clinic.example', favicon: null, collectionId: c.id, thumb: { data: jpg, ext: 'jpg', w: 4, h: 4 } });
    db.update(it.id, { note: SECRET_NOTE, tags: ['hidden-tag'] });
    db.addSession({ name: 'Secret session', space: 'Work', tabs: [{ url: 'https://session-secret.example/', title: 'T', pinned: false }] });
    db.setKv('settings', { endpoints: ['http://192.168.1.50:9999/secret-endpoint'] });
    expect(db.sealed).toBe(true);
    expect(db.findPage(SECRET_URL)?.id).toBe(it.id);
    expect(db.get(it.id)).toMatchObject({ title: 'Clinic page', url: SECRET_URL, note: SECRET_NOTE, tags: ['hidden-tag'], collectionId: c.id });
    expect(db.readFile(it.id, 'thumb')?.data).toEqual(jpg);
    expect(db.pictureDataUrl(it.id)).toBe(`data:image/jpeg;base64,${jpg.toString('base64')}`);
    db.close();
    const bytes = dbBytes();
    for (const needle of ['private-clinic', 'Clinic page', SECRET_NOTE, 'hidden-tag', 'Secret client', 'Secret session', 'session-secret', 'secret-endpoint']) {
      expect(bytes.includes(needle), needle).toBe(false);
    }
    const thumbFile = fs.readFileSync(path.join(dir, 'library', `${it.id}.t.jpg`));
    expect(isSealedFile(thumbFile)).toBe(true);
    expect(thumbFile.includes(Buffer.from('JPEG-SECRET'))).toBe(false);
    // reopens with the same key
    const again = open();
    expect(again.get(it.id)?.note).toBe(SECRET_NOTE);
    expect(again.collections().map((x) => x.name)).toEqual(['Secret client']);
    expect(again.sessions()[0]?.tabs[0]?.url).toBe('https://session-secret.example/');
    expect(again.getKv('settings', null)).toEqual({ endpoints: ['http://192.168.1.50:9999/secret-endpoint'] });
    again.close();
  });

  it('cannot be read with another key: rows are skipped and counted, files stay unreadable', () => {
    const db = open();
    const it = db.add({ kind: 'page', title: 'x', url: SECRET_URL, site: 's', favicon: null, thumb: { data: jpg, ext: 'jpg', w: 1, h: 1 } });
    db.close();
    const other = open(new Sealer(newMasterKey()));
    expect(other.list()).toEqual([]);
    expect(other.unreadable).toBe(1);
    expect(other.readFile(it.id, 'thumb')).toBeNull();
    other.close();
  });

  it('rejects a row moved to another id (record bound to its row)', () => {
    const db = open();
    const a = db.add({ kind: 'page', title: 'A', url: 'https://a.example/', site: 'a', favicon: null });
    const b = db.add({ kind: 'page', title: 'B', url: 'https://b.example/', site: 'b', favicon: null });
    db.close();
    const raw = new DatabaseSync(path.join(dir, 'library.db'));
    const dataA = (raw.prepare('SELECT data FROM items WHERE id = ?').get(a.id) as { data: string }).data;
    raw.prepare('UPDATE items SET data = ? WHERE id = ?').run(dataA, b.id);
    raw.close();
    const again = open();
    expect(again.get(b.id)).toBeNull();
    expect(again.get(a.id)?.title).toBe('A');
    again.close();
  });

  it('migrates a plaintext library (rows and image files) and scrubs the old bytes', () => {
    const plain = open(new Plain());
    const it = plain.add({ kind: 'image', title: 'Legacy image', url: SECRET_URL, site: 'private-clinic.example', favicon: null, original: { data: jpg, ext: 'jpg' } });
    plain.update(it.id, { note: SECRET_NOTE });
    plain.createCollection('Legacy collection');
    plain.close();
    expect(dbBytes().includes('private-clinic')).toBe(true); // fixture really is plaintext
    expect(fs.readFileSync(path.join(dir, 'library', `${it.id}.jpg`))).toEqual(jpg);

    const sealed = open();
    expect(sealed.migrated).toBeGreaterThanOrEqual(3);
    expect(sealed.get(it.id)).toMatchObject({ title: 'Legacy image', note: SECRET_NOTE });
    expect(sealed.readFile(it.id, 'file')?.data).toEqual(jpg);
    sealed.close();
    const bytes = dbBytes();
    for (const needle of ['private-clinic', 'Legacy image', SECRET_NOTE, 'Legacy collection']) expect(bytes.includes(needle), needle).toBe(false);
    expect(isSealedFile(fs.readFileSync(path.join(dir, 'library', `${it.id}.jpg`)))).toBe(true);
  });

  it('migrates rows written by the FORMA before this change (old schema, plaintext columns)', () => {
    const raw = new DatabaseSync(path.join(dir, 'library.db'));
    raw.exec(`CREATE TABLE items (id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '',
      site TEXT NOT NULL DEFAULT '', favicon TEXT, text TEXT NOT NULL DEFAULT '', image_url TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '[]', collection_id TEXT, palette TEXT NOT NULL DEFAULT '[]',
      w INTEGER NOT NULL DEFAULT 0, h INTEGER NOT NULL DEFAULT 0, thumb TEXT NOT NULL DEFAULT '', file TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER);`);
    raw.prepare("INSERT INTO items (id, kind, title, url, site, tags, palette, created_at, updated_at) VALUES ('old1', 'page', 'Old title', ?, 'old.example', '[\"t\"]', '[{\"hex\":\"#112233\",\"weight\":1}]', 1, 1)").run(SECRET_URL);
    raw.close();
    const db = open();
    expect(db.get('old1')).toMatchObject({ title: 'Old title', url: SECRET_URL, tags: ['t'], palette: [{ hex: '#112233', weight: 1 }] });
    expect(db.findPage(SECRET_URL)?.id).toBe('old1');
    db.close();
    expect(dbBytes().includes('Old title')).toBe(false);
  });

  it('exports plaintext copies (the user asked for files)', () => {
    const db = open();
    db.add({ kind: 'image', title: 'Img', url: 'https://a.example/', site: 'a.example', favicon: null, original: { data: jpg, ext: 'jpg' }, thumb: { data: jpg, ext: 'jpg', w: 1, h: 1 } });
    const out = path.join(dir, 'export');
    fs.mkdirSync(out);
    const r = exportLibrary(db, null, out)!;
    expect(r.images).toBe(2);
    const imgs = fs.readdirSync(path.join(r.folder, 'images'));
    for (const f of imgs) expect(fs.readFileSync(path.join(r.folder, 'images', f))).toEqual(jpg);
    db.close();
  });
});
