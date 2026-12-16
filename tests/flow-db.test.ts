import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FlowDb } from '../src/main/features/flow/db';
import { decodeDataUrl, sniffImage } from '../src/main/features/flow/sniff';

let dir: string;
let db: FlowDb;
const page = (o: Record<string, unknown> = {}) => ({ kind: 'page' as const, title: 'A page', url: 'https://example.com/a', site: 'example.com', favicon: null, ...o });
const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forma-flowdb-'));
  db = new FlowDb(path.join(dir, 'library.db'), path.join(dir, 'library'));
});
afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('library items', () => {
  it('stores a page with its thumbnail and palette and reads it back', () => {
    const it = db.add(page({ thumb: { data: jpg, ext: 'jpg', w: 720, h: 450 }, palette: [{ hex: '#C5D8B7', weight: 0.6 }, { hex: 'bad', weight: 1 }] }));
    expect(it).toMatchObject({ kind: 'page', title: 'A page', site: 'example.com', w: 720, h: 450, hasThumb: true, collectionId: null, tags: [], note: '' });
    expect(it.palette).toEqual([{ hex: '#c5d8b7', weight: 0.6 }]); // invalid colours dropped, hex lower-cased
    expect(fs.readFileSync(db.files(it.id).thumb!)).toEqual(jpg);
    expect(db.list().map((x) => x.id)).toEqual([it.id]);
    expect(db.pictureDataUrl(it.id)).toMatch(/^data:image\/jpeg;base64,/);
  });

  it('lists newest first and finds a saved page by address', () => {
    const a = db.add(page({ url: 'https://a.com/' }));
    const b = db.add(page({ url: 'https://b.com/' }));
    expect(db.findPage('https://a.com/')?.id).toBe(a.id);
    expect(db.findPage('https://nope.com/')).toBeNull();
    expect(new Set(db.list().map((x) => x.id))).toEqual(new Set([a.id, b.id]));
  });

  it('keeps text selections as text with their attribution', () => {
    const it = db.add({ kind: 'text', title: 'Essay', url: 'https://essays.net/x', site: 'essays.net', favicon: null, text: 'x'.repeat(9000) });
    expect(it.text).toHaveLength(5000);
    expect(it.hasThumb).toBe(false);
    expect(it.url).toBe('https://essays.net/x');
  });

  it('updates title, note, tags and collection with normalisation', () => {
    const c = db.createCollection('Type')!;
    const it = db.add(page());
    const u = db.update(it.id, { title: '  New title ', note: 'a note', tags: ['#Hero', 'hero', ' Grid '], collectionId: c.id })!;
    expect(u).toMatchObject({ title: 'New title', note: 'a note', tags: ['hero', 'grid'], collectionId: c.id });
    expect(db.update(it.id, { collectionId: 'does-not-exist' })!.collectionId).toBeNull();
    expect(db.update(it.id, { title: '   ' })!.title).toBe('New title'); // an empty title is ignored
    expect(db.update('missing', { note: 'x' })).toBeNull();
  });

  it('removes with undo and purges later, files included', () => {
    const it = db.add(page({ thumb: { data: jpg, ext: 'jpg', w: 10, h: 10 } }));
    const file = db.files(it.id).thumb!;
    expect(db.remove(it.id)).toBe(true);
    expect(db.list()).toEqual([]);
    expect(db.get(it.id)).toBeNull();
    expect(db.remove(it.id)).toBe(false);
    expect(fs.existsSync(file)).toBe(true); // still there for Undo
    expect(db.restore(it.id)).toBe(true);
    expect(db.list()).toHaveLength(1);
    expect(db.purge(1000)).toBe(0); // restored items are never purged
    db.remove(it.id);
    expect(db.purge(1000, Date.now() + 5000)).toBe(1);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('refreshes a saved page in place', () => {
    const it = db.add(page({ thumb: { data: jpg, ext: 'jpg', w: 10, h: 10 } }));
    const next = db.refreshPage(it.id, { title: 'Retitled', favicon: null, thumb: { data: Buffer.concat([jpg, jpg]), ext: 'png', w: 20, h: 12 }, palette: [{ hex: '#000000', weight: 1 }] })!;
    expect(next).toMatchObject({ id: it.id, title: 'Retitled', w: 20, h: 12 });
    expect(fs.existsSync(path.join(db.dir, `${it.id}.t.jpg`))).toBe(false);
    expect(fs.existsSync(path.join(db.dir, `${it.id}.t.png`))).toBe(true);
  });

  it('attaches a thumbnail to an image saved without one, and shows the original until then', () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
    const it = db.add({ kind: 'image', title: 'logo', url: 'https://a.com/', site: 'a.com', favicon: null, imageUrl: 'https://a.com/l.svg', original: { data: svg, ext: 'svg' } });
    expect(it.hasThumb).toBe(false);
    expect(db.pictureDataUrl(it.id)).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(db.setThumb(it.id, jpg, 'jpg', 300, 200, [{ hex: '#112233', weight: 1 }])).toBe(true);
    expect(db.get(it.id)).toMatchObject({ hasThumb: true, w: 300, h: 200 });
    expect(db.pictureDataUrl(it.id)).toMatch(/^data:image\/jpeg/);
    const p = db.add(page());
    expect(db.setThumb(p.id, jpg, 'jpg', 1, 1, [])).toBe(false); // pages are thumbnailed by capture only
  });

});

describe('collections', () => {
  it('creates, dedupes by name, renames, and releases items on removal', () => {
    const a = db.createCollection('  Type   specimens ')!;
    expect(a.name).toBe('Type specimens');
    expect(db.createCollection('TYPE SPECIMENS')!.id).toBe(a.id);
    expect(db.createCollection('   ')).toBeNull();
    const b = db.createCollection('Client A')!;
    expect(db.renameCollection(b.id, 'Client B')).toBe(true);
    expect(db.renameCollection(b.id, 'type specimens')).toBe(false);
    expect(db.collections().map((c) => c.name)).toEqual(['Client B', 'Type specimens']);
    const it = db.add(page({ collectionId: a.id }));
    expect(it.collectionId).toBe(a.id);
    expect(db.removeCollection(a.id)).toBe(true);
    expect(db.get(it.id)!.collectionId).toBeNull();
    expect(db.list()).toHaveLength(1); // the item is not deleted with its collection
  });
});

describe('revisions, sessions and settings', () => {
  it('bumps the revision on every library change', () => {
    const r0 = db.rev;
    const it = db.add(page());
    expect(db.rev).toBeGreaterThan(r0);
    const r1 = db.rev;
    db.update(it.id, { note: 'x' });
    db.createCollection('c');
    expect(db.rev).toBeGreaterThan(r1);
  });

  it('keeps saved sessions in order, renames and deletes them', () => {
    const a = db.addSession({ name: 'Brand work', space: 'Studio', tabs: [{ url: 'https://a.com/', title: 'A', pinned: true }] })!;
    expect(db.session(a.id)).toMatchObject({ name: 'Brand work', space: 'Studio', tabs: [{ url: 'https://a.com/', title: 'A', pinned: true }] });
    expect(db.renameSession(a.id, '  Renamed ')).toBe(true);
    expect(db.session(a.id)!.name).toBe('Renamed');
    expect(db.renameSession(a.id, '  ')).toBe(false);
    expect(db.deleteSession(a.id)).toBe(true);
    expect(db.sessions()).toEqual([]);
  });

  it('persists settings as JSON and survives reopening', () => {
    db.setKv('settings', { rules: [1, 2] });
    const it = db.add(page());
    db.close();
    db = new FlowDb(path.join(dir, 'library.db'), path.join(dir, 'library'));
    expect(db.getKv('settings', null)).toEqual({ rules: [1, 2] });
    expect(db.getKv('missing', 7)).toBe(7);
    expect(db.get(it.id)?.title).toBe('A page');
  });
});

describe('sniffImage', () => {
  const bytes = (...xs: number[]) => Uint8Array.from([...xs, ...new Array(16).fill(0)]);
  it('recognises formats by their first bytes', () => {
    expect(sniffImage(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))?.ext).toBe('png');
    expect(sniffImage(bytes(0xff, 0xd8, 0xff, 0xe0))?.ext).toBe('jpg');
    expect(sniffImage(Buffer.from('GIF89a......'))?.ext).toBe('gif');
    expect(sniffImage(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]))?.ext).toBe('webp');
    expect(sniffImage(Buffer.concat([Buffer.alloc(4), Buffer.from('ftypavif'), Buffer.alloc(8)]))?.ext).toBe('avif');
    expect(sniffImage(Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>'))?.ext).toBe('svg');
    expect(sniffImage(Buffer.from('  <svg viewBox="0 0 1 1"/>'))?.mime).toBe('image/svg+xml');
  });

  it('refuses everything else, whatever the server called it', () => {
    expect(sniffImage(Buffer.from('<html><body><svg/></body></html>'))).toBeNull();
    expect(sniffImage(Buffer.from('MZ\x90\x00 executable bytes here'))).toBeNull();
    expect(sniffImage(Buffer.from('{"not":"an image"}'))).toBeNull();
    expect(sniffImage(new Uint8Array(0))).toBeNull();
  });

  it('decodes data URLs within a size limit', () => {
    const png = decodeDataUrl(`data:image/png;base64,${Buffer.from('hello').toString('base64')}`, 100);
    expect(png?.mime).toBe('image/png');
    expect(png?.data.toString()).toBe('hello');
    expect(decodeDataUrl(`data:image/png;base64,${Buffer.alloc(300).toString('base64')}`, 100)).toBeNull();
    expect(decodeDataUrl('https://x.com/a.png', 100)).toBeNull();
    expect(decodeDataUrl('data:image/svg+xml,%3Csvg%20xmlns%3D%22x%22%2F%3E', 100)?.data.toString()).toBe('<svg xmlns="x"/>');
  });
});
