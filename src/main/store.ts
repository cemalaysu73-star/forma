// Local persistence on SQLite (node:sqlite, bundled with Electron's Node).
// One file in userData. Nothing here leaves the machine.
//
// Encryption at rest (docs/ENCRYPTION.md): the saved session, space notes, favorites and
// guard preferences (kv), every history row, every remembered permission and every favicon
// are sealed with AES-256-GCM before they reach SQLite. Rows that used to be looked up by a
// readable value (a URL, an origin, a host) are now keyed by a keyed hash of it, so the
// database holds neither the data nor an index of it. History is decrypted into memory and
// searched there; the database never sees a query.
//
// Speed (engine workstream): with `lazyHistory` the history rows are decrypted after the first
// window is up, in small slices that yield to the event loop (50,000 rows took 1.3 s in one
// block); anything that needs the full list before then finishes the load first, and visits
// recorded meanwhile are applied in order once it completes. With `writeBehindMs` history and
// favicon writes are coalesced and written in one transaction a moment later (and on close).
//
// When no OS secret store exists the same code runs with encryption off, and the UI says so.

import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { HistoryEntry, PermissionKind, SitePermission } from '../shared/types';
import { fuzzyMatch, frecency } from '../shared/fuzzy';
import { hostOf } from '../shared/url';
import { isSealed, type Sealing } from './features/guard/seal';

const HISTORY_CAP = 50_000;
const FAVICON_CAP = 600;
/** Favicons are pruned back to the cap only once this many extra rows have accumulated. */
const FAVICON_SLACK = 60;
/** Rows decrypted per slice of a background history load (about 15 ms of work each). */
const HISTORY_SLICE = 1000;
const SEARCH_CANDIDATES = 400;

/** kv keys that hold browsing data and are therefore sealed. Settings and spaces carry none. */
const SEALED_KV_KEYS = new Set(['session', 'notes', 'favorites', 'guard']);
/** Studio colour palettes (per space) are sealed too: colours picked from pages say where you were. */
const SEALED_KV = { has: (key: string): boolean => SEALED_KV_KEYS.has(key) || key.startsWith('studio.palette.') || key === 'guard.proxy' };

interface HRow {
  id: string;
  e: HistoryEntry;
  lcUrl: string;
  lcTitle: string;
}

interface PRow {
  id: string;
  p: SitePermission;
}

type Table = 'history2' | 'permissions2' | 'favicons2';

export interface StoreOptions {
  /** Do not decrypt history in the constructor; call loadHistoryInBackground() (or let the
   *  first history call finish it). Default false: everything is loaded before the constructor returns. */
  lazyHistory?: boolean;
  /** Coalesce history and favicon writes for this many ms (0 = write immediately). */
  writeBehindMs?: number;
}

export class Store {
  private db: DatabaseSync;
  private stmts: Record<string, StatementSync> = {};
  private hist = new Map<string, HRow>(); // by url
  private perms = new Map<string, PRow>(); // by origin|permission
  private favs = new Map<string, string | null>(); // small read cache by host
  private bad: Record<Table, string[]> = { history2: [], permissions2: [], favicons2: [] };
  private badKv = new Set<string>();
  readonly sealing: Sealing;
  private readonly writeBehindMs: number;
  // History loading: rows not decrypted yet, writes waiting for the load, rows to rewrite.
  /** Rows with a rowid above this are not read yet; null once history is fully loaded. The table
   *  does not change while loading: visits wait in `histWaiting`, deletions finish the load first. */
  private histPending: { after: number } | null = { after: -1 };
  private histWaiting: (() => void)[] = [];
  private histRewrites: { oldId: string; newId: string; data: string }[] = [];
  private histLoading: Promise<void> | null = null;
  // Write-behind.
  private dirtyHist = new Set<HRow>();
  private dirtyFavs = new Map<string, { id: string; data: string; updated: number }>();
  private flushTimer: NodeJS.Timeout | null = null;
  private favCount = 0;

  constructor(file: string, sealing: Sealing, opts: StoreOptions = {}) {
    this.sealing = sealing;
    this.writeBehindMs = opts.writeBehindMs ?? 0;
    this.db = new DatabaseSync(file);
    // Deleted and replaced content is overwritten with zeros, not left in free pages.
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS history2 (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS permissions2 (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS favicons2 (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL);
    `);
    const migrated = this.migrateLegacy();
    const resealed = this.load();
    if (!opts.lazyHistory) this.finishHistory();
    if (migrated || resealed) this.scrub();
  }

  /** True once every history row has been read. */
  get historyLoaded(): boolean {
    return this.histPending === null;
  }

  /**
   * Decrypt the remaining history rows in slices, yielding between them so windows and input
   * stay responsive. Resolves when history is complete. Safe to call more than once.
   */
  loadHistoryInBackground(): Promise<void> {
    if (!this.histPending) return Promise.resolve();
    return (this.histLoading ??= new Promise<void>((resolve) => {
      const step = (): void => {
        if (!this.histPending) return resolve(); // finished synchronously meanwhile
        if (!this.loadHistorySlice(HISTORY_SLICE)) {
          this.finishHistory();
          resolve();
        } else setImmediate(step);
      };
      setImmediate(step);
    }));
  }

  /** Read up to `n` more rows in rowid order. Returns true if more may remain. */
  private loadHistorySlice(n: number): boolean {
    const cursor = this.histPending;
    if (!cursor) return false;
    const rows = this.stmt('SELECT rowid AS r, id, data FROM history2 WHERE rowid > ? ORDER BY rowid LIMIT ?').all(cursor.after, n) as unknown as {
      r: number; id: string; data: string;
    }[];
    for (const row of rows) {
      cursor.after = row.r;
      const r = this.unseal<{ url?: unknown; title?: unknown; host?: unknown; visitCount?: unknown; lastVisit?: unknown }>('history2', row.id, row.data);
      if (!r || typeof r.url !== 'string' || typeof r.lastVisit !== 'number') {
        this.bad.history2.push(row.id);
        continue;
      }
      const e: HistoryEntry = {
        url: r.url,
        title: typeof r.title === 'string' ? r.title : '',
        host: typeof r.host === 'string' ? r.host : hostOf(r.url),
        visitCount: typeof r.visitCount === 'number' ? r.visitCount : 1,
        lastVisit: r.lastVisit,
      };
      // A sealed record that opened under this key was written by this key at this id (the id is
      // bound into the record), so the id is current. Only readable rows need their id recomputed.
      const sealedHere = this.sealing.enabled && isSealed(row.data);
      const id = sealedHere ? row.id : this.sealing.index('history', e.url);
      this.hist.set(e.url, { id, e, lcUrl: e.url.toLowerCase(), lcTitle: e.title.toLowerCase() });
      if (!sealedHere && (id !== row.id || this.sealing.enabled)) {
        this.histRewrites.push({ oldId: row.id, newId: id, data: this.seal('history2', id, e) });
      }
    }
    return rows.length === n;
  }

  /** Read whatever history is left right now, apply rewrites, then the writes that waited. */
  private finishHistory(): void {
    if (!this.histPending) return;
    while (this.loadHistorySlice(5000)) {
      /* read the rest now */
    }
    this.histPending = null;
    if (this.histRewrites.length) {
      this.db.exec('BEGIN');
      try {
        for (const r of this.histRewrites) {
          this.stmt('DELETE FROM history2 WHERE id = ?').run(r.oldId);
          this.stmt('INSERT INTO history2 (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(r.newId, r.data);
        }
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
      this.histRewrites = [];
      this.scrub();
    }
    const waiting = this.histWaiting;
    this.histWaiting = [];
    for (const fn of waiting) fn();
  }

  /** History calls that need every row: finish the load first (synchronously). */
  private ensureHistory(): void {
    if (this.histPending) this.finishHistory();
  }

  private stmt(sql: string): StatementSync {
    return (this.stmts[sql] ??= this.db.prepare(sql));
  }

  /** Number of stored records this key cannot open (a copied profile, a replaced key). */
  get unreadable(): number {
    return this.bad.history2.length + this.bad.permissions2.length + this.bad.favicons2.length + this.badKv.size;
  }

  // ── plumbing ──
  private seal(table: string, key: string, value: unknown): string {
    return this.sealing.seal(table, key, JSON.stringify(value));
  }

  /** Parsed record, or null when unreadable (bad key, tampered, or not valid JSON). */
  private unseal<T>(table: string, key: string, data: string): T | null {
    const text = isSealed(data) ? this.sealing.open(table, key, data) : data;
    if (text === null) return null;
    try {
      return JSON.parse(text) as T;
    } catch {
      return null;
    }
  }

  private tableExists(name: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  }

  /** Move rows from the readable pre-encryption tables into the sealed ones, then drop them. */
  private migrateLegacy(): boolean {
    let moved = false;
    this.db.exec('BEGIN');
    try {
      if (this.tableExists('history')) {
        const rows = this.db.prepare('SELECT url, title, host, visit_count, last_visit FROM history').all() as unknown as RawHistory[];
        for (const r of rows) {
          const id = this.sealing.index('history', r.url);
          const rec = { url: r.url, title: r.title, host: r.host, visitCount: r.visit_count, lastVisit: r.last_visit };
          this.stmt('INSERT INTO history2 (id, data) VALUES (?, ?) ON CONFLICT(id) DO NOTHING').run(id, this.seal('history2', id, rec));
        }
        this.db.exec('DROP TABLE history');
        moved = true;
      }
      if (this.tableExists('permissions')) {
        const rows = this.db.prepare('SELECT origin, permission, decision, updated FROM permissions').all() as unknown as SitePermission[];
        for (const p of rows) {
          const id = this.sealing.index('permission', `${p.origin}|${p.permission}`);
          this.stmt('INSERT INTO permissions2 (id, data) VALUES (?, ?) ON CONFLICT(id) DO NOTHING').run(id, this.seal('permissions2', id, p));
        }
        this.db.exec('DROP TABLE permissions');
        moved = true;
      }
      if (this.tableExists('favicons')) {
        const rows = this.db.prepare('SELECT host, data, updated FROM favicons').all() as unknown as { host: string; data: string; updated: number }[];
        for (const f of rows) {
          const id = this.sealing.index('favicon', f.host);
          this.stmt('INSERT INTO favicons2 (id, data, updated) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING').run(
            id, this.seal('favicons2', id, { host: f.host, data: f.data }), f.updated,
          );
        }
        this.db.exec('DROP TABLE favicons');
        moved = true;
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return moved;
  }

  /**
   * Read the sealed tables into memory. Rows that are still plaintext (written while encryption
   * was off) or keyed with an old index are re-sealed in place. Returns true if anything was rewritten.
   */
  private load(): boolean {
    let rewrote = false;
    const rewrite = (table: Table, oldId: string, newId: string, data: string, updated?: number): void => {
      this.stmt(`DELETE FROM ${table} WHERE id = ?`).run(oldId);
      if (table === 'favicons2') {
        this.stmt('INSERT INTO favicons2 (id, data, updated) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(newId, data, updated ?? Date.now());
      } else {
        this.stmt(`INSERT INTO ${table} (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data`).run(newId, data);
      }
      rewrote = true;
    };
    const stale = (data: string, oldId: string, newId: string): boolean =>
      oldId !== newId || (this.sealing.enabled && !isSealed(data));

    this.db.exec('BEGIN');
    try {
      // History rows are read separately (loadHistorySlice), possibly after startup.
      for (const row of this.db.prepare('SELECT id, data FROM permissions2').all() as unknown as { id: string; data: string }[]) {
        const p = this.unseal<SitePermission>('permissions2', row.id, row.data);
        if (!p || typeof p.origin !== 'string' || typeof p.permission !== 'string' || (p.decision !== 'allow' && p.decision !== 'block')) {
          this.bad.permissions2.push(row.id);
          continue;
        }
        const id = this.sealing.enabled && isSealed(row.data) ? row.id : this.sealing.index('permission', `${p.origin}|${p.permission}`);
        this.perms.set(`${p.origin}|${p.permission}`, { id, p });
        if (stale(row.data, row.id, id)) rewrite('permissions2', row.id, id, this.seal('permissions2', id, p));
      }
      for (const row of this.db.prepare('SELECT id, data, updated FROM favicons2').all() as unknown as { id: string; data: string; updated: number }[]) {
        this.favCount++;
        const f = this.unseal<{ host?: unknown; data?: unknown }>('favicons2', row.id, row.data);
        if (!f || typeof f.host !== 'string' || typeof f.data !== 'string') {
          this.bad.favicons2.push(row.id);
          continue;
        }
        if (this.sealing.enabled && isSealed(row.data)) continue; // opened under this key at this id: current
        const id = this.sealing.index('favicon', f.host);
        if (stale(row.data, row.id, id)) rewrite('favicons2', row.id, id, this.seal('favicons2', id, f), row.updated);
      }
      for (const row of this.db.prepare('SELECT key, value FROM kv').all() as unknown as { key: string; value: string }[]) {
        if (!SEALED_KV.has(row.key)) continue;
        if (isSealed(row.value)) {
          if (this.sealing.open('kv', row.key, row.value) === null) this.badKv.add(row.key);
        } else if (this.sealing.enabled) {
          this.stmt('UPDATE kv SET value = ? WHERE key = ?').run(this.sealing.seal('kv', row.key, row.value), row.key);
          rewrote = true;
        }
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return rewrote;
  }

  /** After plaintext was dropped or replaced: truncate the WAL and compact so no old bytes remain. */
  private scrub(): void {
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    this.db.exec('VACUUM');
  }

  /** Delete the stored records this key cannot open (they are unreadable and useless). */
  purgeUnreadable(): number {
    this.ensureHistory();
    const n = this.unreadable;
    for (const t of ['history2', 'permissions2', 'favicons2'] as const) {
      for (const id of this.bad[t]) this.stmt(`DELETE FROM ${t} WHERE id = ?`).run(id);
      this.bad[t] = [];
    }
    for (const key of this.badKv) this.stmt('DELETE FROM kv WHERE key = ?').run(key);
    this.badKv.clear();
    if (n) this.scrub();
    return n;
  }

  // ── key/value ──
  get<T>(key: string, fallback: T): T {
    const row = this.stmt('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
    if (!row) return fallback;
    let text = row.value;
    if (isSealed(text)) {
      const opened = this.sealing.open('kv', key, text);
      if (opened === null) {
        this.badKv.add(key);
        return fallback;
      }
      text = opened;
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      return fallback;
    }
  }

  set(key: string, value: unknown): void {
    const json = JSON.stringify(value);
    const stored = SEALED_KV.has(key) ? this.sealing.seal('kv', key, json) : json;
    this.badKv.delete(key);
    this.stmt('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, stored);
  }

  // ── history ──
  private writeHistory(r: HRow): void {
    if (this.writeBehindMs > 0) {
      this.dirtyHist.add(r);
      this.scheduleFlush();
      return;
    }
    this.stmt('INSERT INTO history2 (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(
      r.id, this.seal('history2', r.id, r.e),
    );
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, this.writeBehindMs);
    this.flushTimer.unref?.();
  }

  /** Write every coalesced history and favicon change now, in one transaction. */
  flush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.dirtyHist.size && !this.dirtyFavs.size) return;
    const hist = [...this.dirtyHist];
    const favs = [...this.dirtyFavs.values()];
    this.dirtyHist.clear();
    this.dirtyFavs.clear();
    this.db.exec('BEGIN');
    try {
      for (const r of hist) {
        this.stmt('INSERT INTO history2 (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(
          r.id, this.seal('history2', r.id, r.e),
        );
      }
      for (const f of favs) this.writeFavicon(f.id, f.data, f.updated);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    if (favs.length) this.pruneFavicons();
  }

  recordVisit(url: string, title: string): void {
    if (!/^https?:|^file:/.test(url)) return;
    if (this.histPending) {
      const at = Date.now();
      this.histWaiting.push(() => this.applyVisit(url, title, at));
      return;
    }
    this.applyVisit(url, title, Date.now());
  }

  private applyVisit(url: string, title: string, now: number): void {
    const existing = this.hist.get(url);
    if (existing) {
      existing.e.visitCount += 1;
      existing.e.lastVisit = now;
      if (title) {
        existing.e.title = title;
        existing.lcTitle = title.toLowerCase();
      }
      this.writeHistory(existing);
      return;
    }
    const e: HistoryEntry = { url, title, host: hostOf(url), visitCount: 1, lastVisit: now };
    const row: HRow = { id: this.sealing.index('history', url), e, lcUrl: url.toLowerCase(), lcTitle: title.toLowerCase() };
    this.hist.set(url, row);
    this.writeHistory(row);
  }

  /**
   * Merge visits from another browser (the importer). A URL already known keeps its title, takes
   * the larger visit count and the later time, so importing twice changes nothing; a new URL is
   * added, until the history cap is reached. Written in one transaction.
   */
  importHistory(rows: { url: string; title: string; visitCount: number; lastVisit: number }[]): { added: number; merged: number; capped: boolean } {
    this.ensureHistory();
    let added = 0;
    let merged = 0;
    let capped = false;
    const touched: HRow[] = [];
    for (const r of rows) {
      if (!/^https?:/.test(r.url)) continue;
      const existing = this.hist.get(r.url);
      if (existing) {
        const e = existing.e;
        const count = Math.max(e.visitCount, r.visitCount);
        const last = Math.max(e.lastVisit, r.lastVisit);
        const title = e.title || r.title;
        if (count === e.visitCount && last === e.lastVisit && title === e.title) continue;
        e.visitCount = count;
        e.lastVisit = last;
        e.title = title;
        existing.lcTitle = title.toLowerCase();
        touched.push(existing);
        merged++;
        continue;
      }
      if (this.hist.size >= HISTORY_CAP) {
        capped = true;
        continue;
      }
      const e: HistoryEntry = { url: r.url, title: r.title, host: hostOf(r.url), visitCount: r.visitCount, lastVisit: r.lastVisit };
      const row: HRow = { id: this.sealing.index('history', r.url), e, lcUrl: r.url.toLowerCase(), lcTitle: r.title.toLowerCase() };
      this.hist.set(r.url, row);
      touched.push(row);
      added++;
    }
    for (const row of touched) this.dirtyHist.add(row);
    this.flush();
    return { added, merged, capped };
  }

  updateTitle(url: string, title: string): void {
    if (this.histPending) {
      this.histWaiting.push(() => this.updateTitle(url, title));
      return;
    }
    const row = this.hist.get(url);
    if (!row || !title) return;
    row.e.title = title;
    row.lcTitle = title.toLowerCase();
    this.writeHistory(row);
  }

  recent(limit: number): HistoryEntry[] {
    this.ensureHistory();
    return [...this.hist.values()]
      .map((r) => r.e)
      .sort((a, b) => b.lastVisit - a.lastVisit)
      .slice(0, limit)
      .map((e) => ({ ...e }));
  }

  /** Candidates by substring, ranked by fuzzy score + frecency. Runs on the in-memory copy. */
  search(q: string, limit: number): HistoryEntry[] {
    this.ensureHistory();
    const term = q.trim();
    if (!term) return this.recent(limit);
    const needle = term.toLowerCase();
    const candidates = [...this.hist.values()]
      .filter((r) => r.lcUrl.includes(needle) || r.lcTitle.includes(needle))
      .sort((a, b) => b.e.visitCount - a.e.visitCount || b.e.lastVisit - a.e.lastVisit)
      .slice(0, SEARCH_CANDIDATES);
    const now = Date.now();
    return candidates
      .map((r) => {
        const e = r.e;
        const m = fuzzyMatch(term, e.title) ?? { score: 0 };
        const h = fuzzyMatch(term, e.host) ?? { score: 0 };
        return { e, s: Math.max(m.score, h.score * 1.1) + frecency(e.visitCount, e.lastVisit, now) };
      })
      .sort((a, b) => b.s - a.s)
      .slice(0, limit)
      .map((x) => ({ ...x.e }));
  }

  private dropHistory(rows: HRow[]): void {
    if (!rows.length) return;
    this.db.exec('BEGIN');
    for (const r of rows) {
      this.stmt('DELETE FROM history2 WHERE id = ?').run(r.id);
      this.hist.delete(r.e.url);
      this.dirtyHist.delete(r); // a pending write must not bring it back
    }
    this.db.exec('COMMIT');
  }

  removeHistory(url: string): void {
    this.ensureHistory();
    const r = this.hist.get(url);
    if (r) this.dropHistory([r]);
  }

  clearHistory(since: number): void {
    this.ensureHistory();
    this.dropHistory([...this.hist.values()].filter((r) => r.e.lastVisit >= since));
  }

  pruneHistory(): void {
    this.ensureHistory();
    if (this.hist.size <= HISTORY_CAP) return;
    const sorted = [...this.hist.values()].sort((a, b) => b.e.lastVisit - a.e.lastVisit);
    this.dropHistory(sorted.slice(HISTORY_CAP));
  }

  // ── permissions ──
  permission(origin: string, permission: PermissionKind): 'allow' | 'block' | null {
    return this.perms.get(`${origin}|${permission}`)?.p.decision ?? null;
  }

  setPermission(origin: string, permission: PermissionKind, decision: 'allow' | 'block'): void {
    const key = `${origin}|${permission}`;
    const p: SitePermission = { origin, permission, decision, updated: Date.now() };
    const id = this.perms.get(key)?.id ?? this.sealing.index('permission', key);
    this.perms.set(key, { id, p });
    this.stmt('INSERT INTO permissions2 (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(
      id, this.seal('permissions2', id, p),
    );
  }

  revokePermission(origin: string, permission: string): void {
    const key = `${origin}|${permission}`;
    const row = this.perms.get(key);
    if (!row) return;
    this.perms.delete(key);
    this.stmt('DELETE FROM permissions2 WHERE id = ?').run(row.id);
  }

  permissions(): SitePermission[] {
    return [...this.perms.values()].map((r) => ({ ...r.p })).sort((a, b) => b.updated - a.updated);
  }

  // ── favicons (bounded cache) ──
  favicon(host: string): string | null {
    if (this.favs.has(host)) return this.favs.get(host) ?? null;
    this.flushFavicons();
    const id = this.sealing.index('favicon', host);
    const row = this.stmt('SELECT data FROM favicons2 WHERE id = ?').get(id) as { data: string } | undefined;
    const f = row ? this.unseal<{ host?: unknown; data?: unknown }>('favicons2', id, row.data) : null;
    const data = f && f.host === host && typeof f.data === 'string' ? f.data : null;
    this.rememberFavicon(host, data);
    return data;
  }

  private rememberFavicon(host: string, data: string | null): void {
    if (this.favs.size >= 64) this.favs.delete(this.favs.keys().next().value as string);
    this.favs.set(host, data);
  }

  setFavicon(host: string, data: string): void {
    if (this.favs.get(host) === data) return; // unchanged: nothing to write
    const id = this.sealing.index('favicon', host);
    this.rememberFavicon(host, data);
    const sealed = this.seal('favicons2', id, { host, data });
    if (this.writeBehindMs > 0) {
      this.dirtyFavs.set(id, { id, data: sealed, updated: Date.now() });
      this.scheduleFlush();
      return;
    }
    this.writeFavicon(id, sealed, Date.now());
    this.pruneFavicons();
  }

  /** A cache miss reads the table: write pending icons first so the read sees them. */
  private flushFavicons(): void {
    if (this.dirtyFavs.size) this.flush();
  }

  private writeFavicon(id: string, sealed: string, updated: number): void {
    this.stmt(
      'INSERT INTO favicons2 (id, data, updated) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated = excluded.updated',
    ).run(id, sealed, updated);
    this.favCount++; // counts updates too; pruneFavicons recounts before trusting it
  }

  /** Keep the newest FAVICON_CAP icons. The sort runs only once the table may have grown past a slack. */
  private pruneFavicons(): void {
    if (this.favCount <= FAVICON_CAP + FAVICON_SLACK) return;
    this.favCount = (this.stmt('SELECT COUNT(*) AS n FROM favicons2').get() as { n: number }).n;
    if (this.favCount <= FAVICON_CAP + FAVICON_SLACK) return;
    this.stmt(`DELETE FROM favicons2 WHERE id IN (SELECT id FROM favicons2 ORDER BY updated DESC LIMIT -1 OFFSET ${FAVICON_CAP})`).run();
    this.favCount = FAVICON_CAP;
  }

  /** Favicons are keyed by host, so they reveal visited hosts: cleared with history on exit. */
  clearFavicons(): void {
    this.dirtyFavs.clear();
    this.stmt('DELETE FROM favicons2').run();
    this.favs.clear();
    this.favCount = 0;
  }

  close(): void {
    this.ensureHistory();
    this.flush();
    this.db.close();
  }
}

interface RawHistory {
  url: string;
  title: string;
  host: string;
  visit_count: number;
  last_visit: number;
}
