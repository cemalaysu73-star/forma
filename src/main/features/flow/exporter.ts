// Exporting: a collection (or the whole library) as a folder of JSON plus image files, and
// the shared naming rules. Writes only inside the folder it creates.

import fs from 'node:fs';
import path from 'node:path';
import type { Collection, LibraryItem } from '../../../shared/features/flow';
import { fileSlug } from '../../../shared/features/flow-space';
import type { FlowDb } from './db';

export interface ExportResult {
  folder: string;
  items: number;
  images: number;
}

/** A folder name that does not exist yet: "name", "name 2", "name 3". */
export function freshFolder(root: string, base: string): string {
  let p = path.join(root, base);
  for (let n = 2; fs.existsSync(p) && n < 1000; n++) p = path.join(root, `${base} ${n}`);
  return p;
}

export function exportLibrary(db: FlowDb, collectionId: string | null, root: string, now = new Date()): ExportResult | null {
  const collection: Collection | null = collectionId ? db.collection(collectionId) : null;
  if (collectionId && !collection) return null;
  const all = db.list();
  const items = collection ? all.filter((i) => i.collectionId === collection.id) : all;
  if (!items.length) return null;

  const day = now.toISOString().slice(0, 10);
  const folder = freshFolder(root, `FORMA Library - ${collection ? collection.name.replace(/[\\/:*?"<>|]+/g, '-') : 'All'} - ${day}`);
  const images = path.join(folder, 'images');
  fs.mkdirSync(images, { recursive: true });

  const names = new Map(db.collections().map((c) => [c.id, c.name]));
  let copied = 0;
  const out = items.map((i: LibraryItem) => {
    const f = db.files(i.id);
    let thumbnail: string | null = null;
    let original: string | null = null;
    const slug = fileSlug(i.title || i.site).slice(0, 32);
    // Files are read through the db: decrypted from the vault-sealed library (an export is plaintext by intent).
    const t = f.thumb ? db.readFile(i.id, 'thumb') : null;
    if (f.thumb && t) {
      thumbnail = `images/${slug}-${i.id.slice(0, 8)}.thumb${path.extname(f.thumb)}`;
      fs.writeFileSync(path.join(folder, thumbnail), t.data);
      copied++;
    }
    const o = f.file ? db.readFile(i.id, 'file') : null;
    if (f.file && o) {
      original = `images/${slug}-${i.id.slice(0, 8)}${path.extname(f.file)}`;
      fs.writeFileSync(path.join(folder, original), o.data);
      copied++;
    }
    return {
      kind: i.kind, title: i.title, source: { url: i.url, site: i.site }, imageUrl: i.imageUrl || undefined, text: i.text || undefined,
      note: i.note || undefined, tags: i.tags, collection: i.collectionId ? (names.get(i.collectionId) ?? null) : null,
      palette: i.palette, savedAt: new Date(i.createdAt).toISOString(), thumbnail: thumbnail ?? undefined, file: original ?? undefined,
    };
  });

  fs.writeFileSync(
    path.join(folder, 'library.json'),
    JSON.stringify({ format: 'forma-library', version: 1, exportedAt: now.toISOString(), collection: collection?.name ?? null, items: out }, null, 2),
    'utf8',
  );
  return { folder, items: items.length, images: copied };
}
