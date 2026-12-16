// Flow's own SQLite file: the library, collections, saved sessions and the feature's settings.
// Images live next to it as files. Everything is local; nothing here is sent anywhere.
// No Electron imports so it is unit-tested against a temporary folder.
//
// Encryption at rest (guard workstream, docs/ENCRYPTION.md): with a vault that is enabled, every
// field that says something about the user is sealed with it (AES-256-GCM, record bound to its
// table and row id):
//   items        one sealed record per row ("data"): title, url, site, favicon, text, image url,
//                note, tags, palette, and the keys of the row's image files. Plain columns keep
//                only id, kind, collection id, sizes, file names (random ids) and times.
//                "url_key" is a keyed hash of the url, so a saved page is found without the url.
//   collections  sealed name;  sessions  sealed name, space and tabs;  kv  sealed value.
//   image files  each encrypted with its own random key (guard/seal.ts sealFile), that key kept
//                in the row's sealed record.
// Plaintext rows and files from an older FORMA are sealed on open, then the database is
// compacted with secure_delete so the old bytes are not left in free pages or the WAL.
// Without a secret store (Plain sealing) the same layout holds readable JSON, and files stay as
// they are.

import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { LIMITS, type Collection, type ItemKind, type LibraryItem } from '../../../shared/features/flow';
import { normalizeTags } from '../../../shared/features/flow-library';
import { isHex, type PaletteColor } from '../../../shared/features/flow-palette';
import { mimeOfExt } from './sniff';
import { Plain, isSealed, isSealedFile, openFile, sealFile, type Sealing } from '../guard/seal';

export interface NewItem {
  kind: ItemKind;
  title: string;
  url: string;
  site: string;
  favicon: string | null;
  text?: string;
  imageUrl?: string;
  collectionId?: string | null;
  palette?: PaletteColor[];
  thumb?: { data: Buffer; ext: 'jpg' | 'png'; w: number; h: number };
  original?: { data: Buffer; ext: string };
}

export interface SavedSession {
  id: string;
  name: string;
  space: string;
  createdAt: number;
  tabs: { url: string; title: string; pinned: boolean }[];
}

interface Row {
  id: string; kind: string; title: string; url: string; site: string; favicon: string | null; text: string; image_url: string;
  note: string; tags: string; collection_id: string | null; palette: string; w: number; h: number; thumb: string; file: string;
  created_at: number; updated_at: number; deleted_at: number | null; data: string;
}

/** What the sealed record of an item holds. `keys` are base64 file keys by file name. */
interface Payload {
  title: string;
  url: string;
  site: string;
  favicon: string | null;
  text: string;
  imageUrl: string;
  note: string;
  tags: string[];
  palette: PaletteColor[];
  keys: Record<string, string>;
}

const COLS = 'id, kind, title, url, site, favicon, text, image_url, note, tags, collection_id, palette, w, h, thumb, file, created_at, updated_at, deleted_at, data';
const FAVICON_MAX = 20_000;
const T_ITEMS = 'flow.items';
const T_COLL = 'flow.collections';
const T_SESS = 'flow.sessions';
const T_KV = 'flow.kv';

export class FlowDb {
  private db: DatabaseSync;
  private stmts = new Map<string, StatementSync>();
  /** Bumped on every change to the library, so open pages know to refetch. */
  rev = 1;
  /** Rows or values this key cannot open (another account's key, or edited bytes); skipped. */
  unreadable = 0;
  /** Plaintext rows or files sealed when this file was opened. */
  migrated = 0;

  constructor(
    file: string,
    readonly dir: string,
    private readonly sealing: Sealing = new Plain(),
  ) {
    fs.mkdirSync(dir, { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS collections (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS items (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '',
        site TEXT NOT NULL DEFAULT '', favicon TEXT, text TEXT NOT NULL DEFAULT '', image_url TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '[]', collection_id TEXT, palette TEXT NOT NULL DEFAULT '[]',
        w INTEGER NOT NULL DEFAULT 0, h INTEGER NOT NULL DEFAULT 0, thumb TEXT NOT NULL DEFAULT '', file TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS items_created ON items(created_at DESC);
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, space TEXT NOT NULL DEFAULT '', tabs TEXT NOT NULL, created_at INTEGER NOT NULL
      );
    `);
    this.addColumn('items', 'data', "TEXT NOT NULL DEFAULT ''");
    this.addColumn('items', 'url_key', "TEXT NOT NULL DEFAULT ''");
    this.addColumn('collections', 'data', "TEXT NOT NULL DEFAULT ''");
    this.addColumn('sessions', 'data', "TEXT NOT NULL DEFAULT ''");
    this.db.exec('CREATE INDEX IF NOT EXISTS items_url_key ON items(url_key)');
    this.migrate();
  }

  /** Whether rows and files are encrypted (false: no secret store, stored readable). */
  get sealed(): boolean {
    return this.sealing.enabled;
  }

  private addColumn(table: string, column: string, decl: string): void {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as unknown as { name: string }[];
    if (!cols.some((c) => c.name === column)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
  }

  private stmt(sql: string): StatementSync {
    let s = this.stmts.get(sql);
    if (!s) this.stmts.set(sql, (s = this.db.prepare(sql)));
    return s;
  }

  private touch(): void {
    this.rev++;
  }

  // ── sealing helpers ──
  private seal(table: string, id: string, value: unknown): string {
    return this.sealing.seal(table, id, JSON.stringify(value));
  }

  /** A sealed record, or a readable one written without a key store (re-sealed by `migrate`). */
  private open<T>(table: string, id: string, data: string): T | null {
    const text = isSealed(data) ? this.sealing.open(table, id, data) : data;
    if (text === null) return null;
    try {
      return JSON.parse(text) as T;
    } catch {
      return null;
    }
  }

  private urlKey(url: string): string {
    return this.sealing.index('flow.url', url);
  }

  /** Seal every plaintext row, value and file left by an older FORMA (or an earlier run without a key store). */
  private migrate(): void {
    let changed = 0;
    this.db.exec('BEGIN');
    try {
      const pending = this.sealing.enabled ? "data = '' OR data NOT LIKE 'fv1:%'" : "data = ''";
      for (const r of this.db.prepare(`SELECT ${COLS} FROM items WHERE ${pending}`).all() as unknown as Row[]) {
        const p = r.data ? this.open<Payload>(T_ITEMS, r.id, r.data) : legacyPayload(r);
        if (!p) continue;
        this.stmt(
          "UPDATE items SET data = ?, url_key = ?, title = '', url = '', site = '', favicon = NULL, text = '', image_url = '', note = '', tags = '[]', palette = '[]' WHERE id = ?",
        ).run(this.seal(T_ITEMS, r.id, p), this.urlKey(p.url), r.id);
        changed++;
      }
      for (const c of this.db.prepare(`SELECT id, name, created_at, data FROM collections WHERE ${pending}`).all() as unknown as { id: string; name: string; created_at: number; data: string }[]) {
        const name = this.collectionName(c);
        if (name === null) continue;
        this.stmt("UPDATE collections SET data = ?, name = '' WHERE id = ?").run(this.seal(T_COLL, c.id, { name }), c.id);
        changed++;
      }
      for (const { id } of this.db.prepare(`SELECT id FROM sessions WHERE ${pending}`).all() as unknown as { id: string }[]) {
        const s = this.session(id);
        if (!s) continue;
        this.stmt("UPDATE sessions SET data = ?, name = '', space = '', tabs = '[]' WHERE id = ?").run(this.seal(T_SESS, id, { name: s.name, space: s.space, tabs: s.tabs }), id);
        changed++;
      }
      if (this.sealing.enabled) {
        for (const k of this.db.prepare('SELECT key, value FROM kv').all() as unknown as { key: string; value: string }[]) {
          if (isSealed(k.value)) continue;
          this.stmt('UPDATE kv SET value = ? WHERE key = ?').run(this.sealing.seal(T_KV, k.key, k.value), k.key);
          changed++;
        }
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    if (this.sealing.enabled) changed += this.sealFiles();
    this.migrated = changed;
    if (changed && this.sealing.enabled) {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      this.db.exec('VACUUM');
    }
  }

  /**
   * Encrypt image files that are still plaintext. The key is committed to the row before the
   * file is replaced (write to a temporary name, then rename), so a crash in between leaves a
   * plaintext file next to a row that knows its key, which the next open finishes.
   */
  private sealFiles(): number {
    let n = 0;
    for (const r of this.db.prepare(`SELECT ${COLS} FROM items WHERE thumb != '' OR file != ''`).all() as unknown as Row[]) {
      const p = this.open<Payload>(T_ITEMS, r.id, r.data);
      if (!p) continue;
      p.keys ??= {};
      for (const name of [r.thumb, r.file]) {
        if (!name) continue;
        const full = path.join(this.dir, name);
        let bytes: Buffer;
        try {
          bytes = fs.readFileSync(full);
        } catch {
          continue;
        }
        if (isSealedFile(bytes)) continue;
        const sealed = sealFile(name, bytes);
        p.keys[name] = sealed.key.toString('base64');
        this.stmt('UPDATE items SET data = ? WHERE id = ?').run(this.seal(T_ITEMS, r.id, p), r.id);
        const tmp = `${full}.sealing`;
        fs.writeFileSync(tmp, sealed.bytes);
        fs.renameSync(tmp, full);
        n++;
      }
    }
    return n;
  }

  // ── key/value ──
  getKv<T>(key: string, fallback: T): T {
    const row = this.stmt('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
    if (!row) return fallback;
    let text: string | null = row.value;
    if (isSealed(text)) {
      text = this.sealing.open(T_KV, key, text);
      if (text === null) {
        this.unreadable++;
        return fallback;
      }
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      return fallback;
    }
  }

  setKv(key: string, value: unknown): void {
    const json = JSON.stringify(value);
    const stored = this.sealing.enabled ? this.sealing.seal(T_KV, key, json) : json;
    this.stmt('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, stored);
  }

  // ── items ──
  private payload(r: Row): Payload | null {
    if (!r.data) return legacyPayload(r);
    const p = this.open<Payload>(T_ITEMS, r.id, r.data);
    if (!p || typeof p.title !== 'string') return null;
    p.keys ??= {};
    return p;
  }

  private toItem(r: Row, p: Payload): LibraryItem {
    const tags = Array.isArray(p.tags) ? p.tags.filter((t) => typeof t === 'string') : [];
    const palette = Array.isArray(p.palette) ? p.palette.filter((c) => c && isHex(c.hex)) : [];
    return {
      id: r.id, kind: r.kind as ItemKind, title: p.title, url: p.url, site: p.site, favicon: p.favicon, text: p.text,
      imageUrl: p.imageUrl, note: p.note, tags, collectionId: r.collection_id, palette, w: r.w, h: r.h,
      hasThumb: !!r.thumb, createdAt: r.created_at,
    };
  }

  private row(id: string): Row | undefined {
    return this.stmt(`SELECT ${COLS} FROM items WHERE id = ?`).get(id) as Row | undefined;
  }

  private storePayload(id: string, p: Payload): void {
    this.stmt('UPDATE items SET data = ?, url_key = ? WHERE id = ?').run(this.seal(T_ITEMS, id, p), this.urlKey(p.url), id);
  }

  get(id: string): LibraryItem | null {
    const r = this.row(id);
    if (!r || r.deleted_at !== null) return null;
    const p = this.payload(r);
    return p ? this.toItem(r, p) : null;
  }

  list(): LibraryItem[] {
    const out: LibraryItem[] = [];
    let bad = 0;
    for (const r of this.stmt(`SELECT ${COLS} FROM items WHERE deleted_at IS NULL ORDER BY created_at DESC`).all() as unknown as Row[]) {
      const p = this.payload(r);
      if (p) out.push(this.toItem(r, p));
      else bad++;
    }
    this.unreadable = bad;
    return out;
  }

  count(): number {
    return (this.stmt('SELECT COUNT(*) AS n FROM items WHERE deleted_at IS NULL').get() as { n: number }).n;
  }

  findPage(url: string): LibraryItem | null {
    const rows = this.stmt(`SELECT ${COLS} FROM items WHERE kind = 'page' AND url_key = ? AND deleted_at IS NULL`).all(this.urlKey(url)) as unknown as Row[];
    for (const r of rows) {
      const p = this.payload(r);
      if (p && p.url === url) return this.toItem(r, p);
    }
    return null;
  }

  /** Write an image file; returns its key (base64) when it was encrypted. */
  private write(name: string, data: Buffer): string | null {
    const full = path.join(this.dir, name);
    if (!this.sealing.enabled) {
      fs.writeFileSync(full, data);
      return null;
    }
    const s = sealFile(name, data);
    fs.writeFileSync(full, s.bytes);
    return s.key.toString('base64');
  }

  private unlink(name: string): void {
    if (!name) return;
    try {
      fs.rmSync(path.join(this.dir, name), { force: true });
    } catch {
      /* already gone */
    }
  }

  add(n: NewItem): LibraryItem {
    if (this.count() >= LIMITS.items) throw new Error('full');
    const id = randomUUID();
    const now = Date.now();
    const p: Payload = {
      title: n.title.slice(0, LIMITS.title), url: n.url.slice(0, 2048), site: n.site.slice(0, 120),
      favicon: n.favicon && n.favicon.length <= FAVICON_MAX ? n.favicon : null, text: (n.text ?? '').slice(0, LIMITS.text),
      imageUrl: (n.imageUrl ?? '').slice(0, 2048), note: '', tags: [], palette: cleanPalette(n.palette ?? []), keys: {},
    };
    let thumb = '';
    let file = '';
    if (n.thumb) {
      thumb = `${id}.t.${n.thumb.ext}`;
      const k = this.write(thumb, n.thumb.data);
      if (k) p.keys[thumb] = k;
    }
    if (n.original) {
      file = `${id}.${n.original.ext}`;
      const k = this.write(file, n.original.data);
      if (k) p.keys[file] = k;
    }
    const collection = n.collectionId && this.collection(n.collectionId) ? n.collectionId : null;
    this.stmt(
      'INSERT INTO items (id, kind, collection_id, w, h, thumb, file, created_at, updated_at, data, url_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(id, n.kind, collection, n.thumb?.w ?? 0, n.thumb?.h ?? 0, thumb, file, now, now, this.seal(T_ITEMS, id, p), this.urlKey(p.url));
    this.touch();
    return this.get(id)!;
  }

  /** Replace the picture and palette of a saved page that is saved again. */
  refreshPage(id: string, n: Pick<NewItem, 'title' | 'favicon' | 'thumb' | 'palette'>): LibraryItem | null {
    const r = this.row(id);
    if (!r || r.deleted_at !== null) return null;
    const p = this.payload(r);
    if (!p) return null;
    let thumb = r.thumb;
    let w = r.w;
    let h = r.h;
    if (n.thumb) {
      const name = `${id}.t.${n.thumb.ext}`;
      const k = this.write(name, n.thumb.data);
      if (k) p.keys[name] = k;
      else delete p.keys[name];
      if (thumb && thumb !== name) {
        this.unlink(thumb);
        delete p.keys[thumb];
      }
      thumb = name;
      w = n.thumb.w;
      h = n.thumb.h;
    }
    p.title = n.title.slice(0, LIMITS.title) || p.title;
    p.favicon = n.favicon && n.favicon.length <= FAVICON_MAX ? n.favicon : p.favicon;
    if (n.palette) p.palette = cleanPalette(n.palette);
    this.stmt('UPDATE items SET thumb = ?, w = ?, h = ?, updated_at = ? WHERE id = ?').run(thumb, w, h, Date.now(), id);
    this.storePayload(id, p);
    this.touch();
    return this.get(id);
  }

  /** A thumbnail made after saving (formats main cannot decode are decoded by the page). */
  setThumb(id: string, data: Buffer, ext: 'jpg' | 'png', w: number, h: number, palette: PaletteColor[]): boolean {
    const r = this.row(id);
    if (!r || r.deleted_at !== null || r.kind !== 'image') return false;
    const p = this.payload(r);
    if (!p) return false;
    const name = `${id}.t.${ext}`;
    const k = this.write(name, data);
    if (k) p.keys[name] = k;
    if (r.thumb && r.thumb !== name) {
      this.unlink(r.thumb);
      delete p.keys[r.thumb];
    }
    p.palette = cleanPalette(palette);
    this.stmt('UPDATE items SET thumb = ?, w = ?, h = ?, updated_at = ? WHERE id = ?').run(name, w, h, Date.now(), id);
    this.storePayload(id, p);
    this.touch();
    return true;
  }

  update(id: string, patch: { title?: string; note?: string; tags?: string[]; collectionId?: string | null }): LibraryItem | null {
    const r = this.row(id);
    if (!r || r.deleted_at !== null) return null;
    const p = this.payload(r);
    if (!p) return null;
    if (patch.title !== undefined) p.title = patch.title.trim().slice(0, LIMITS.title) || p.title;
    if (patch.note !== undefined) p.note = patch.note.slice(0, LIMITS.note);
    if (patch.tags !== undefined) p.tags = normalizeTags(patch.tags);
    let collection = r.collection_id;
    if (patch.collectionId !== undefined) collection = patch.collectionId && this.collection(patch.collectionId) ? patch.collectionId : null;
    this.stmt('UPDATE items SET collection_id = ?, updated_at = ? WHERE id = ?').run(collection, Date.now(), id);
    this.storePayload(id, p);
    this.touch();
    return this.get(id);
  }

  /** Soft delete: the row and files stay until `purge`, so Undo is exact. */
  remove(id: string): boolean {
    const r = this.stmt('UPDATE items SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL').run(Date.now(), id);
    if (r.changes) this.touch();
    return r.changes > 0;
  }

  restore(id: string): boolean {
    const r = this.stmt('UPDATE items SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL').run(id);
    if (r.changes) this.touch();
    return r.changes > 0;
  }

  /** Really delete items removed more than `olderThanMs` ago, with their files. */
  purge(olderThanMs: number, now = Date.now()): number {
    const rows = this.stmt('SELECT id, thumb, file FROM items WHERE deleted_at IS NOT NULL AND deleted_at < ?').all(now - olderThanMs) as unknown as {
      id: string; thumb: string; file: string;
    }[];
    for (const r of rows) {
      this.unlink(r.thumb);
      this.unlink(r.file);
      this.stmt('DELETE FROM items WHERE id = ?').run(r.id);
    }
    return rows.length;
  }

  /** Paths of an item's files on disk (encrypted when the vault is on: read them with `readFile`). */
  files(id: string): { thumb: string | null; file: string | null } {
    const r = this.row(id);
    return { thumb: r?.thumb ? path.join(this.dir, r.thumb) : null, file: r?.file ? path.join(this.dir, r.file) : null };
  }

  /** The decrypted bytes of an item's thumbnail or original, or null if missing or unreadable. */
  readFile(id: string, which: 'thumb' | 'file'): { data: Buffer; ext: string } | null {
    const r = this.row(id);
    if (!r) return null;
    const name = which === 'thumb' ? r.thumb : r.file;
    if (!name) return null;
    return this.readNamed(r, name);
  }

  private readNamed(r: Row, name: string): { data: Buffer; ext: string } | null {
    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(path.join(this.dir, name));
    } catch {
      return null;
    }
    const ext = path.extname(name).slice(1);
    if (!isSealedFile(bytes)) {
      // Plaintext: written without a key store, or not yet sealed (sealed at the next open).
      return { data: bytes, ext };
    }
    const p = this.payload(r);
    const key = p?.keys[name];
    if (!key) return null;
    const data = openFile(name, bytes, Buffer.from(key, 'base64'));
    return data ? { data, ext } : null;
  }

  /** The picture to show for an item: its thumbnail, or for an image still without one, the file itself. */
  pictureDataUrl(id: string): string | null {
    const r = this.row(id);
    if (!r || r.deleted_at !== null) return null;
    const name = r.thumb || (r.kind === 'image' ? r.file : '');
    if (!name) return null;
    const f = this.readNamed(r, name);
    return f ? `data:${mimeOfExt(f.ext)};base64,${f.data.toString('base64')}` : null;
  }

  // ── collections ──
  private collectionName(c: { id: string; name: string; data: string }): string | null {
    if (!c.data) return c.name;
    const v = this.open<{ name?: unknown }>(T_COLL, c.id, c.data);
    return v && typeof v.name === 'string' ? v.name : null;
  }

  collections(): Collection[] {
    const out: Collection[] = [];
    for (const c of this.stmt('SELECT id, name, created_at, data FROM collections').all() as unknown as { id: string; name: string; created_at: number; data: string }[]) {
      const name = this.collectionName(c);
      if (name !== null) out.push({ id: c.id, name, createdAt: c.created_at });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }

  collection(id: string): Collection | null {
    const c = this.stmt('SELECT id, name, created_at, data FROM collections WHERE id = ?').get(id) as { id: string; name: string; created_at: number; data: string } | undefined;
    if (!c) return null;
    const name = this.collectionName(c);
    return name === null ? null : { id: c.id, name, createdAt: c.created_at };
  }

  createCollection(name: string): Collection | null {
    const clean = name.replace(/\s+/g, ' ').trim().slice(0, LIMITS.collection);
    if (!clean) return null;
    const existing = this.collections().find((c) => c.name.toLowerCase() === clean.toLowerCase());
    if (existing) return existing;
    if (this.collections().length >= LIMITS.collections) return null;
    const id = randomUUID();
    this.stmt("INSERT INTO collections (id, name, created_at, data) VALUES (?, '', ?, ?)").run(id, Date.now(), this.seal(T_COLL, id, { name: clean }));
    this.touch();
    return this.collection(id);
  }

  renameCollection(id: string, name: string): boolean {
    const clean = name.replace(/\s+/g, ' ').trim().slice(0, LIMITS.collection);
    if (!clean || !this.collection(id)) return false;
    if (this.collections().some((c) => c.id !== id && c.name.toLowerCase() === clean.toLowerCase())) return false;
    this.stmt("UPDATE collections SET name = '', data = ? WHERE id = ?").run(this.seal(T_COLL, id, { name: clean }), id);
    this.touch();
    return true;
  }

  /** Items in the collection stay in the library, uncollected. */
  removeCollection(id: string): boolean {
    if (!this.collection(id)) return false;
    this.stmt('UPDATE items SET collection_id = NULL WHERE collection_id = ?').run(id);
    this.stmt('DELETE FROM collections WHERE id = ?').run(id);
    this.touch();
    return true;
  }

  // ── sessions ──
  addSession(s: Omit<SavedSession, 'id' | 'createdAt'>): SavedSession | null {
    if (this.sessions().length >= LIMITS.sessions) return null;
    const id = randomUUID();
    const createdAt = Date.now();
    const body = { name: s.name.slice(0, 60), space: s.space.slice(0, 48), tabs: s.tabs.slice(0, LIMITS.sessionTabs) };
    this.stmt("INSERT INTO sessions (id, name, space, tabs, created_at, data) VALUES (?, '', '', '[]', ?, ?)").run(id, createdAt, this.seal(T_SESS, id, body));
    return this.session(id);
  }

  session(id: string): SavedSession | null {
    const r = this.stmt('SELECT id, name, space, tabs, created_at, data FROM sessions WHERE id = ?').get(id) as
      | { id: string; name: string; space: string; tabs: string; created_at: number; data: string }
      | undefined;
    if (!r) return null;
    let body: { name?: unknown; space?: unknown; tabs?: unknown } | null;
    if (r.data) body = this.open(T_SESS, r.id, r.data);
    else {
      let tabs: unknown = [];
      try {
        tabs = JSON.parse(r.tabs);
      } catch {
        /* damaged JSON reads as empty */
      }
      body = { name: r.name, space: r.space, tabs };
    }
    if (!body || typeof body.name !== 'string') return null;
    return {
      id: r.id, name: body.name, space: typeof body.space === 'string' ? body.space : '', createdAt: r.created_at,
      tabs: Array.isArray(body.tabs) ? (body.tabs as SavedSession['tabs']) : [],
    };
  }

  sessions(): SavedSession[] {
    const ids = this.stmt('SELECT id FROM sessions ORDER BY created_at DESC').all() as unknown as { id: string }[];
    return ids.map((r) => this.session(r.id)).filter((s): s is SavedSession => !!s);
  }

  renameSession(id: string, name: string): boolean {
    const clean = name.replace(/\s+/g, ' ').trim().slice(0, 60);
    const s = clean ? this.session(id) : null;
    if (!s) return false;
    return this.stmt("UPDATE sessions SET name = '', space = '', tabs = '[]', data = ? WHERE id = ?").run(this.seal(T_SESS, id, { name: clean, space: s.space, tabs: s.tabs }), id).changes > 0;
  }

  deleteSession(id: string): boolean {
    return this.stmt('DELETE FROM sessions WHERE id = ?').run(id).changes > 0;
  }

  close(): void {
    this.db.close();
  }
}

/** The record of a row written by an older FORMA, from its plaintext columns. */
function legacyPayload(r: Row): Payload {
  let tags: string[] = [];
  let palette: PaletteColor[] = [];
  try {
    tags = JSON.parse(r.tags) as string[];
    palette = (JSON.parse(r.palette) as PaletteColor[]).filter((c) => isHex(c.hex));
  } catch {
    /* damaged JSON reads as empty */
  }
  return {
    title: r.title, url: r.url, site: r.site, favicon: r.favicon, text: r.text, imageUrl: r.image_url, note: r.note,
    tags, palette, keys: {},
  };
}

function cleanPalette(p: readonly PaletteColor[]): PaletteColor[] {
  return p
    .filter((c) => isHex(c.hex) && Number.isFinite(c.weight))
    .slice(0, 8)
    .map((c) => ({ hex: c.hex.toLowerCase(), weight: Math.max(0, Math.min(1, Math.round(c.weight * 1000) / 1000)) }));
}
