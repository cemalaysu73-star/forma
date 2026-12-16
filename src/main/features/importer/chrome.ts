// Reading a Chromium-family profile folder (Chrome, Edge, Brave, Chromium): bookmarks, history,
// default search engine, profile names. No Electron imports, so tests run it directly.
//
// Everything in a profile folder is untrusted input: JSON and SQLite written by another program
// (or tampered with). Sizes are capped before parsing, every field is type-checked, and every
// failure is an Error with a message the UI can show; nothing here throws past its caller's catch.
//
// Files this module may open, and nothing else:
//   Local State   profile display names (profile.info_cache[dir].name only)
//   Bookmarks     JSON
//   History       SQLite, copied to a temporary folder first (Chrome locks the original)
//   Preferences   JSON, the default search provider's URL only
// It never opens Login Data, Cookies, Web Data, Network, Extensions, Sessions or any encrypted blob.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { IMPORT_LIMITS, type SearchOutcome, type SourceBrowser, type SourceProfile } from '../../../shared/features/importer';
import type { SearchEngineId } from '../../../shared/types';

/** Size caps, checked with stat() before a file is read or copied. */
export const FILE_CAPS = {
  localState: 8 * 1024 * 1024,
  bookmarks: 32 * 1024 * 1024,
  preferences: 32 * 1024 * 1024,
  history: 1024 * 1024 * 1024,
} as const;

const MAX_DEPTH = 32;
const MAX_NODES = 200_000;
const MAX_URL = 2048;
const MAX_TITLE = 200;
const MAX_PROFILES = 64;

/**
 * Test and QA override: when FORMA_CHROME_DATA_DIR is set, it is the only "User Data" folder
 * looked at (reported as Chrome), so a fake profile built from fixtures can stand in. It is
 * honoured only when set; a normal run never reads this variable's absence as anything.
 */
export const DATA_DIR_ENV = 'FORMA_CHROME_DATA_DIR';

export interface Root {
  browser: SourceBrowser;
  name: string;
  dir: string;
}

export interface Env {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  home: string;
}

export function systemEnv(): Env {
  return { platform: process.platform, env: process.env, home: os.homedir() };
}

/** The "User Data" folders where each browser keeps its profiles on this platform. */
export function browserRoots(e: Env): Root[] {
  const override = e.env[DATA_DIR_ENV];
  if (override) return [{ browser: 'chrome', name: 'Chrome', dir: override }];
  const j = (...p: string[]) => path.join(...p);
  if (e.platform === 'win32') {
    const base = e.env.LOCALAPPDATA ?? j(e.home, 'AppData', 'Local');
    return [
      { browser: 'chrome', name: 'Chrome', dir: j(base, 'Google', 'Chrome', 'User Data') },
      { browser: 'edge', name: 'Edge', dir: j(base, 'Microsoft', 'Edge', 'User Data') },
      { browser: 'brave', name: 'Brave', dir: j(base, 'BraveSoftware', 'Brave-Browser', 'User Data') },
      { browser: 'chromium', name: 'Chromium', dir: j(base, 'Chromium', 'User Data') },
    ];
  }
  if (e.platform === 'darwin') {
    const base = j(e.home, 'Library', 'Application Support');
    return [
      { browser: 'chrome', name: 'Chrome', dir: j(base, 'Google', 'Chrome') },
      { browser: 'edge', name: 'Edge', dir: j(base, 'Microsoft Edge') },
      { browser: 'brave', name: 'Brave', dir: j(base, 'BraveSoftware', 'Brave-Browser') },
      { browser: 'chromium', name: 'Chromium', dir: j(base, 'Chromium') },
    ];
  }
  const base = e.env.XDG_CONFIG_HOME ?? j(e.home, '.config');
  return [
    { browser: 'chrome', name: 'Chrome', dir: j(base, 'google-chrome') },
    { browser: 'edge', name: 'Edge', dir: j(base, 'microsoft-edge') },
    { browser: 'brave', name: 'Brave', dir: j(base, 'BraveSoftware', 'Brave-Browser') },
    { browser: 'chromium', name: 'Chromium', dir: j(base, 'chromium') },
  ];
}

const PROFILE_DIR = /^(Default|Profile \d{1,4})$/;
const profileOrder = (d: string): number => (d === 'Default' ? -1 : Number(d.slice(8)));

/** Profile folders that hold something importable. Existence checks only: no file is read. */
export function scanProfiles(root: Root): SourceProfile[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root.dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: SourceProfile[] = [];
  for (const d of entries) {
    if (!d.isDirectory() || !PROFILE_DIR.test(d.name)) continue;
    const dir = path.join(root.dir, d.name);
    const has = (f: string) => isFile(path.join(dir, f));
    const p: SourceProfile = {
      id: `${root.browser}:${d.name}`, browser: root.browser, browserName: root.name, name: d.name,
      hasBookmarks: has('Bookmarks'), hasHistory: has('History'), hasPreferences: has('Preferences'),
    };
    if (p.hasBookmarks || p.hasHistory || p.hasPreferences) out.push(p);
  }
  out.sort((a, b) => profileOrder(a.id.slice(a.id.indexOf(':') + 1)) - profileOrder(b.id.slice(b.id.indexOf(':') + 1)));
  return out.slice(0, MAX_PROFILES);
}

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Parse a JSON file with a size cap; throws an Error whose message is fit for the UI. */
function readJson(file: string, cap: number, what: string): unknown {
  let size: number;
  try {
    size = fs.statSync(file).size;
  } catch {
    throw new Error(`${what} could not be found.`);
  }
  if (size > cap) throw new Error(`${what} is larger than ${Math.round(cap / 1048576)} MB, so it was not read.`);
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    throw new Error(`${what} could not be read.`);
  }
  try {
    return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    throw new Error(`${what} is not valid JSON.`);
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Display names from Local State (`profile.info_cache`). Missing or malformed Local State is not
 * an error: profiles keep their folder name. Only the `name` string is taken from each entry.
 */
export function profileNames(root: Root): Map<string, string> {
  const names = new Map<string, string>();
  try {
    const state = readJson(path.join(root.dir, 'Local State'), FILE_CAPS.localState, 'Local State');
    const cache = isObj(state) && isObj(state.profile) ? state.profile.info_cache : null;
    if (!isObj(cache)) return names;
    for (const [dir, info] of Object.entries(cache)) {
      if (!PROFILE_DIR.test(dir) || !isObj(info) || typeof info.name !== 'string') continue;
      const n = info.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60);
      if (n) names.set(dir, n);
    }
  } catch {
    /* folder names stand in */
  }
  return names;
}

/** Every importable profile of every installed browser, with display names. Reads Local State only. */
export function detectProfiles(e: Env = systemEnv()): SourceProfile[] {
  const out: SourceProfile[] = [];
  for (const root of browserRoots(e)) {
    const names = profileNames(root);
    for (const p of scanProfiles(root)) {
      const dir = p.id.slice(p.id.indexOf(':') + 1);
      out.push({ ...p, name: names.get(dir) ?? dir });
    }
  }
  return out;
}

/** Resolve a profile id against the detected list; the renderer never supplies a path. */
export function resolveProfile(id: string, e: Env = systemEnv()): { profile: SourceProfile; dir: string } | null {
  for (const root of browserRoots(e)) {
    const names = profileNames(root);
    for (const p of scanProfiles(root)) {
      if (p.id !== id) continue;
      const dir = p.id.slice(p.id.indexOf(':') + 1);
      return { profile: { ...p, name: names.get(dir) ?? dir }, dir: path.join(root.dir, dir) };
    }
  }
  return null;
}

// ── bookmarks ───────────────────────────────────────────────────────────────

export interface ImportedBookmark {
  url: string;
  /** Title as it will be shown: folder path, then the bookmark's own title. */
  title: string;
  /** Folder names below the root (bookmark bar, other, synced), outermost first. */
  folder: string[];
}

const ROOT_ORDER = ['bookmark_bar', 'other', 'synced'] as const;

const clean = (s: string, max: number): string =>
  s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** http(s) URLs only, normalised; anything else (javascript:, chrome:, file:, data:) is dropped. */
export function normalizeUrl(raw: string): string | null {
  if (raw.length > MAX_URL) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname) return null;
    u.hash = '';
    return u.href;
  } catch {
    return null;
  }
}

/** The key two bookmarks are compared by: scheme-sensitive, trailing slash and fragment ignored. */
export const dedupeKey = (url: string): string => {
  const u = normalizeUrl(url);
  return u ? u.replace(/\/$/, '') : url;
};

/**
 * Bookmarks from the parsed Bookmarks file, in order: bookmark bar, other bookmarks, synced
 * bookmarks. Folders are flattened into the title ("Design / Awwwards") because favorites have
 * no folders. A repeated URL keeps its first place. Capped at `max`.
 */
export function parseBookmarks(
  data: unknown,
  max: number = IMPORT_LIMITS.bookmarksMax,
): { items: ImportedBookmark[]; duplicates: number; capped: boolean } {
  const items: ImportedBookmark[] = [];
  const seen = new Set<string>();
  let duplicates = 0;
  let capped = false;
  let nodes = 0;
  const roots = isObj(data) && isObj(data.roots) ? data.roots : null;
  if (!roots) throw new Error('This Bookmarks file has no bookmarks section.');

  const walk = (node: unknown, folder: string[], depth: number): void => {
    if (capped || depth > MAX_DEPTH || ++nodes > MAX_NODES || !isObj(node)) return;
    if (node.type === 'url') {
      if (typeof node.url !== 'string') return;
      const url = normalizeUrl(node.url);
      if (!url) return;
      const key = dedupeKey(url);
      if (seen.has(key)) {
        duplicates++;
        return;
      }
      if (items.length >= max) {
        capped = true;
        return;
      }
      seen.add(key);
      const own = typeof node.name === 'string' ? clean(node.name, MAX_TITLE) : '';
      const base = own || new URL(url).hostname;
      const title = clean([...folder, base].join(' / '), MAX_TITLE);
      items.push({ url, title, folder: [...folder] });
      return;
    }
    if (!Array.isArray(node.children)) return;
    const name = typeof node.name === 'string' ? clean(node.name, 60) : '';
    const next = depth === 0 || !name ? folder : [...folder, name];
    for (const c of node.children) walk(c, next, depth + 1);
  };

  for (const key of ROOT_ORDER) walk(roots[key], [], 0);
  return { items, duplicates, capped };
}

export function readBookmarks(profileDir: string): ReturnType<typeof parseBookmarks> {
  return parseBookmarks(readJson(path.join(profileDir, 'Bookmarks'), FILE_CAPS.bookmarks, 'The Bookmarks file'));
}

// ── history ─────────────────────────────────────────────────────────────────

/** Microseconds between 1601-01-01 (Chrome's epoch) and 1970-01-01. */
const EPOCH_DELTA_MS = 11_644_473_600_000n;

/**
 * Chrome time (microseconds since 1601-01-01 UTC) to Unix milliseconds. Chrome's values (about
 * 1.3e16) do not fit a JS double exactly, so SQLite integers are read as BigInt and converted
 * here. Returns null for zero, negative or out-of-range values.
 */
export function chromeTimeToMs(us: bigint | number): number | null {
  let v: bigint;
  try {
    v = typeof us === 'bigint' ? us : BigInt(Math.trunc(us));
  } catch {
    return null;
  }
  if (v <= 0n) return null;
  const ms = v / 1000n - EPOCH_DELTA_MS;
  if (ms <= 0n || ms > 8_640_000_000_000_000n) return null;
  return Number(ms);
}

/** The inverse, for the cutoff in the query. */
export const msToChromeTime = (ms: number): bigint => (BigInt(Math.trunc(ms)) + EPOCH_DELTA_MS) * 1000n;

export interface ImportedVisit {
  url: string;
  title: string;
  visitCount: number;
  lastVisit: number;
}

export interface HistoryOptions {
  now?: number;
  days?: number;
  max?: number;
  /** Where the temporary copy goes (default: the system temp folder). */
  tmp?: string;
}

/**
 * History from a profile's `History` SQLite file. The file (and its `-wal`, which holds recent
 * visits while Chrome runs) is copied to a private temporary folder, opened read-only there, and
 * the copy is deleted afterwards. The original is only ever read by the copy. Newest first.
 */
export function readHistory(profileDir: string, opts: HistoryOptions = {}): { items: ImportedVisit[]; capped: boolean } {
  const now = opts.now ?? Date.now();
  const days = opts.days ?? IMPORT_LIMITS.historyDays;
  const max = opts.max ?? IMPORT_LIMITS.historyMax;
  const src = path.join(profileDir, 'History');
  let size: number;
  try {
    size = fs.statSync(src).size;
  } catch {
    throw new Error('The History file could not be found.');
  }
  if (size > FILE_CAPS.history) throw new Error('The History file is larger than 1 GB, so it was not read.');

  let tmp: string;
  try {
    tmp = fs.mkdtempSync(path.join(opts.tmp ?? os.tmpdir(), 'forma-import-'));
  } catch {
    throw new Error('A temporary folder could not be created.');
  }
  let db: DatabaseSync | null = null;
  try {
    const copy = path.join(tmp, 'History');
    try {
      fs.copyFileSync(src, copy);
      for (const ext of ['-wal']) {
        if (isFile(src + ext)) fs.copyFileSync(src + ext, copy + ext);
      }
    } catch {
      throw new Error('The History file is locked. Close the other browser and try again.');
    }
    try {
      db = new DatabaseSync(copy, { readOnly: true });
      return queryHistory(db, now, days, max);
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('This is not')) throw e;
      throw new Error('The History file could not be read as a Chrome history database.');
    }
  } finally {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function queryHistory(db: DatabaseSync, now: number, days: number, max: number): { items: ImportedVisit[]; capped: boolean } {
  const cols = new Set((db.prepare('PRAGMA table_info(urls)').all() as { name: string }[]).map((c) => c.name));
  for (const c of ['url', 'title', 'visit_count', 'last_visit_time']) {
    if (!cols.has(c)) throw new Error('This is not a Chrome history database.');
  }
  const cutoff = msToChromeTime(now - days * 86_400_000);
  const stmt = db.prepare(
    `SELECT url, title, visit_count, last_visit_time FROM urls
     WHERE last_visit_time >= ? AND length(url) <= ${MAX_URL} AND (url LIKE 'http://%' OR url LIKE 'https://%')${cols.has('hidden') ? ' AND hidden = 0' : ''}
     ORDER BY last_visit_time DESC LIMIT ?`,
  );
  stmt.setReadBigInts(true);
  const rows = stmt.all(cutoff, max + 1) as { url: unknown; title: unknown; visit_count: unknown; last_visit_time: unknown }[];
  const items: ImportedVisit[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (items.length >= max) break;
    if (typeof r.url !== 'string') continue;
    const url = normalizeUrl(r.url);
    if (!url || seen.has(url)) continue;
    const at = typeof r.last_visit_time === 'bigint' ? chromeTimeToMs(r.last_visit_time) : null;
    if (at === null || at > now + 86_400_000) continue;
    seen.add(url);
    const count = typeof r.visit_count === 'bigint' ? Number(r.visit_count > 100_000n ? 100_000n : r.visit_count) : 1;
    items.push({
      url,
      title: typeof r.title === 'string' ? clean(r.title, 300) : '',
      visitCount: Math.max(1, count),
      lastVisit: at,
    });
  }
  return { items, capped: rows.length > max };
}

// ── default search engine ───────────────────────────────────────────────────

/** Host (without `www.`) of a search URL to the engine FORMA offers for it. */
const ENGINE_BY_HOST: [RegExp, SearchEngineId][] = [
  [/^google\.(com|[a-z]{2,3}|(co|com)\.[a-z]{2})$/, 'google'],
  [/^duckduckgo\.com$/, 'duckduckgo'],
  [/^bing\.com$/, 'bing'],
  [/^search\.brave\.com$/, 'brave'],
  [/^startpage\.com$/, 'startpage'],
  [/^ecosia\.org$/, 'ecosia'],
];

export function engineForUrl(url: string): SearchEngineId | null {
  let host: string;
  try {
    host = new URL(url.replace(/\{[^}]*\}/g, 'x')).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
  return ENGINE_BY_HOST.find(([re]) => re.test(host))?.[1] ?? null;
}

/** The default search provider recorded in Preferences, mapped to an engine FORMA has. */
export function parseSearchEngine(prefs: unknown): { engine: SearchEngineId | null; name: string } | null {
  if (!isObj(prefs) || !isObj(prefs.default_search_provider_data)) return null;
  const t = prefs.default_search_provider_data.template_url_data;
  if (!isObj(t) || typeof t.url !== 'string') return null;
  const name = typeof t.short_name === 'string' ? clean(t.short_name, 40) : '';
  const engine = engineForUrl(t.url);
  let fallback = name;
  if (!fallback) {
    try {
      fallback = new URL(t.url.replace(/\{[^}]*\}/g, 'x')).hostname;
    } catch {
      fallback = 'a custom engine';
    }
  }
  return { engine, name: fallback };
}

export function readSearchEngine(profileDir: string, current: SearchEngineId): SearchOutcome {
  const p = parseSearchEngine(readJson(path.join(profileDir, 'Preferences'), FILE_CAPS.preferences, 'The Preferences file'));
  if (!p) return { status: 'none' };
  if (!p.engine) return { status: 'unmapped', name: p.name };
  return { status: p.engine === current ? 'same' : 'set', engine: p.engine };
}
