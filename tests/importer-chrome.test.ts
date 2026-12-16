// Importer: parsing Bookmarks, History and Preferences from a Chromium profile folder, the
// timestamp conversion, caps, malformed input and the profile listing. Every input is a synthetic
// fixture (tests/fixtures/chrome) or built here; no real browser profile is ever opened.
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DATA_DIR_ENV, FILE_CAPS, browserRoots, chromeTimeToMs, dedupeKey, detectProfiles, engineForUrl, msToChromeTime, normalizeUrl,
  parseBookmarks, parseSearchEngine, readBookmarks, readHistory, readSearchEngine, resolveProfile, scanProfiles,
} from '../src/main/features/importer/chrome';
import { IMPORTER_COMMANDS } from '../src/shared/features/importer';
import { isCommand, isQuery } from '../src/shared/commands';

const FIX = path.join(__dirname, 'fixtures', 'chrome');
const fixture = (name: string) => path.join(FIX, name);
const dirs: string[] = [];
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'forma-importer-test-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);

/** A History file shaped like Chrome's `urls` table, with times in Chrome's own unit. */
function makeHistory(file: string, rows: { url: string; title?: string; visits?: number; at: number; hidden?: number }[], wal = false) {
  const db = new DatabaseSync(file);
  if (wal) db.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;');
  db.exec(`CREATE TABLE urls (id INTEGER PRIMARY KEY AUTOINCREMENT, url LONGVARCHAR, title LONGVARCHAR,
    visit_count INTEGER DEFAULT 0 NOT NULL, typed_count INTEGER DEFAULT 0 NOT NULL, last_visit_time INTEGER NOT NULL, hidden INTEGER DEFAULT 0 NOT NULL)`);
  const ins = db.prepare('INSERT INTO urls (url, title, visit_count, last_visit_time, hidden) VALUES (?, ?, ?, ?, ?)');
  for (const r of rows) ins.run(r.url, r.title ?? '', r.visits ?? 1, msToChromeTime(r.at), r.hidden ?? 0);
  return db;
}

/** A fake "User Data" folder: Local State plus profiles built from the fixtures. */
function fakeUserData(): string {
  const root = tmp();
  fs.copyFileSync(fixture('Local State.json'), path.join(root, 'Local State'));
  for (const [dir, prefs] of [['Default', 'Preferences.brave.json'], ['Profile 1', 'Preferences.custom.json']] as const) {
    fs.mkdirSync(path.join(root, dir));
    fs.copyFileSync(fixture('Bookmarks.json'), path.join(root, dir, 'Bookmarks'));
    fs.copyFileSync(fixture(prefs), path.join(root, dir, 'Preferences'));
  }
  makeHistory(path.join(root, 'Default', 'History'), [{ url: 'https://example.com/', title: 'Example', at: NOW - DAY }]).close();
  return root;
}

describe('chromeTimeToMs', () => {
  it('converts microseconds since 1601 to Unix milliseconds', () => {
    // 2024-01-01T00:00:00Z is 13348540800000000 in Chrome time.
    expect(chromeTimeToMs(13_348_540_800_000_000n)).toBe(Date.UTC(2024, 0, 1));
    expect(chromeTimeToMs(13_348_540_800_123_456n)).toBe(Date.UTC(2024, 0, 1) + 123);
  });
  it('is exact for values past 2^53, where a plain number would round', () => {
    expect(Number.isSafeInteger(13_400_000_000_000_001)).toBe(false);
    expect(chromeTimeToMs(13_400_000_000_000_001n)).toBe(Number(13_400_000_000_000_001n / 1000n - 11_644_473_600_000n));
  });
  it('round-trips with msToChromeTime', () => {
    for (const ms of [Date.UTC(2020, 5, 1), NOW, Date.UTC(1999, 0, 1)]) expect(chromeTimeToMs(msToChromeTime(ms))).toBe(ms);
  });
  it('rejects zero, negatives, times before 1970 and absurd values', () => {
    for (const v of [0n, -5n, 100n, 11_644_473_600_000_000n, 99_999_999_999_999_999_999n]) expect(chromeTimeToMs(v)).toBeNull();
    expect(chromeTimeToMs(Number.NaN)).toBeNull();
  });
});

describe('normalizeUrl and dedupeKey', () => {
  it('keeps http and https only', () => {
    expect(normalizeUrl('https://example.com/a')).toBe('https://example.com/a');
    for (const bad of ['javascript:alert(1)', 'chrome://settings', 'file:///C:/x', 'ftp://x.test', 'data:text/html,hi', 'not a url', '']) {
      expect(normalizeUrl(bad)).toBeNull();
    }
  });
  it('drops the fragment and refuses very long addresses', () => {
    expect(normalizeUrl('https://a.test/p#frag')).toBe('https://a.test/p');
    expect(normalizeUrl(`https://a.test/${'x'.repeat(3000)}`)).toBeNull();
  });
  it('treats a trailing slash and a fragment as the same address', () => {
    expect(dedupeKey('https://example.com')).toBe(dedupeKey('https://example.com/#top'));
    expect(dedupeKey('http://example.com/')).not.toBe(dedupeKey('https://example.com/'));
  });
});

describe('parseBookmarks', () => {
  const data = JSON.parse(fs.readFileSync(fixture('Bookmarks.json'), 'utf8'));

  it('reads the bar, other and synced bookmarks, in that order', () => {
    const { items } = parseBookmarks(data);
    expect(items.map((i) => i.url)).toEqual([
      'https://example.com/',
      'https://www.awwwards.com/',
      'https://fonts.example/index.html',
      'http://empty-name.test/page',
      'https://news.test/a',
      'https://m.test/',
    ]);
  });
  it('flattens folders into the title and leaves the root folders out of it', () => {
    const t = Object.fromEntries(parseBookmarks(data).items.map((i) => [i.url, i.title]));
    expect(t['https://example.com/']).toBe('Example');
    expect(t['https://www.awwwards.com/']).toBe('Design / Awwwards');
    expect(t['https://fonts.example/index.html']).toBe('Design / Type / Fonts');
    expect(t['https://news.test/a']).toBe('Reading / Article');
    expect(t['https://m.test/']).toBe('Phone');
  });
  it('names a bookmark without a title after its host', () => {
    expect(parseBookmarks(data).items.find((i) => i.url.includes('empty-name'))!.title).toBe('empty-name.test');
  });
  it('skips duplicates by address and counts them', () => {
    const r = parseBookmarks(data);
    expect(r.items.filter((i) => i.url === 'https://example.com/')).toHaveLength(1);
    expect(r.items[0]!.title).toBe('Example');
    expect(r.duplicates).toBe(1);
  });
  it('drops javascript:, chrome:, ftp: and file: bookmarks and malformed nodes', () => {
    const urls = parseBookmarks(data).items.map((i) => i.url).join(' ');
    for (const bad of ['javascript', 'chrome:', 'ftp:', 'file:', 'secret']) expect(urls).not.toContain(bad);
  });
  it('caps the number of bookmarks', () => {
    const r = parseBookmarks(data, 3);
    expect(r.items).toHaveLength(3);
    expect(r.capped).toBe(true);
    expect(parseBookmarks(data, 6).capped).toBe(false);
  });
  it('strips control characters and bounds title length', () => {
    const r = parseBookmarks({ roots: { other: { type: 'folder', children: [{ type: 'url', name: `a\u0000b\n${'x'.repeat(500)}`, url: 'https://t.test/' }] } } });
    expect(r.items[0]!.title).not.toMatch(/[\u0000-\u001f]/);
    expect(r.items[0]!.title.length).toBeLessThanOrEqual(200);
  });
  it('survives a very deep tree without overflowing the stack', () => {
    let node: Record<string, unknown> = { type: 'url', name: 'deep', url: 'https://deep.test/' };
    for (let i = 0; i < 5000; i++) node = { type: 'folder', name: `f${i}`, children: [node] };
    expect(() => parseBookmarks({ roots: { bookmark_bar: node } })).not.toThrow();
    expect(parseBookmarks({ roots: { bookmark_bar: node } }).items).toHaveLength(0); // deeper than the depth limit
  });
  it('throws a readable error for input that is not a Bookmarks file', () => {
    for (const bad of [null, 5, 'x', [], {}, { roots: null }, { roots: [] }]) expect(() => parseBookmarks(bad)).toThrow(/no bookmarks section/);
  });
  it('ignores unknown roots', () => {
    expect(parseBookmarks({ roots: { sneaky: { type: 'folder', children: [{ type: 'url', name: 'x', url: 'https://x.test/' }] } } }).items).toHaveLength(0);
  });
});

describe('readBookmarks (files)', () => {
  it('reads a profile folder', () => {
    const dir = tmp();
    fs.copyFileSync(fixture('Bookmarks.json'), path.join(dir, 'Bookmarks'));
    expect(readBookmarks(dir).items).toHaveLength(6);
  });
  it('accepts a UTF-8 byte order mark', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'Bookmarks'), '\ufeff' + fs.readFileSync(fixture('Bookmarks.json'), 'utf8'));
    expect(readBookmarks(dir).items).toHaveLength(6);
  });
  it('reports malformed JSON, a missing file and an oversized file as errors, not crashes', () => {
    const dir = tmp();
    expect(() => readBookmarks(dir)).toThrow(/could not be found/);
    fs.writeFileSync(path.join(dir, 'Bookmarks'), '{"roots": {');
    expect(() => readBookmarks(dir)).toThrow(/not valid JSON/);
    fs.writeFileSync(path.join(dir, 'Bookmarks'), Buffer.alloc(FILE_CAPS.bookmarks + 1, 0x20));
    expect(() => readBookmarks(dir)).toThrow(/larger than/);
  });
});

describe('readHistory', () => {
  it('converts times, orders newest first and skips what is not importable', () => {
    const dir = tmp();
    makeHistory(path.join(dir, 'History'), [
      { url: 'https://old.test/', at: NOW - 200 * DAY }, // outside 90 days
      { url: 'https://a.test/', title: 'A', visits: 7, at: NOW - 3 * DAY },
      { url: 'https://b.test/', title: 'B', at: NOW - 1 * DAY },
      { url: 'https://hidden.test/', at: NOW - DAY, hidden: 1 },
      { url: 'chrome://settings/', at: NOW - DAY },
      { url: 'file:///C:/x.html', at: NOW - DAY },
      { url: 'javascript:alert(1)', at: NOW - DAY },
      { url: 'https://future.test/', at: NOW + 30 * DAY }, // a clock that was wrong
      { url: 'http://edge.test/', title: 'Edge', at: NOW - 89 * DAY },
    ]).close();
    const { items, capped } = readHistory(dir, { now: NOW });
    expect(items.map((i) => i.url)).toEqual(['https://b.test/', 'https://a.test/', 'http://edge.test/']);
    expect(items[1]).toEqual({ url: 'https://a.test/', title: 'A', visitCount: 7, lastVisit: NOW - 3 * DAY });
    expect(capped).toBe(false);
  });
  it('honours the day window and the entry cap', () => {
    const dir = tmp();
    makeHistory(path.join(dir, 'History'), Array.from({ length: 50 }, (_, i) => ({ url: `https://h${i}.test/`, at: NOW - (i + 1) * DAY }))).close();
    expect(readHistory(dir, { now: NOW, days: 10 }).items).toHaveLength(10);
    const r = readHistory(dir, { now: NOW, max: 20 });
    expect(r.items).toHaveLength(20);
    expect(r.capped).toBe(true);
    expect(r.items[0]!.url).toBe('https://h0.test/'); // the newest are kept
    expect(readHistory(dir, { now: NOW, max: 50 }).capped).toBe(false);
  });
  it('keeps each address once and clamps visit counts to at least 1', () => {
    const dir = tmp();
    makeHistory(path.join(dir, 'History'), [
      { url: 'https://x.test/p', at: NOW - 2 * DAY, visits: 0 },
      { url: 'https://x.test/p#again', at: NOW - 3 * DAY, visits: 4 },
    ]).close();
    const { items } = readHistory(dir, { now: NOW });
    expect(items).toHaveLength(1);
    expect(items[0]!.visitCount).toBe(1);
  });
  it('reads visits that are still in the -wal file (Chrome running)', () => {
    const dir = tmp();
    const live = makeHistory(path.join(dir, 'History'), [{ url: 'https://wal.test/', title: 'In the WAL', at: NOW - DAY }], true);
    try {
      expect(fs.existsSync(path.join(dir, 'History-wal'))).toBe(true);
      expect(readHistory(dir, { now: NOW }).items.map((i) => i.url)).toEqual(['https://wal.test/']);
    } finally {
      live.close();
    }
  });
  it('works from a copy, leaves the original alone and deletes the copy', () => {
    const dir = tmp();
    const scratch = tmp();
    makeHistory(path.join(dir, 'History'), [{ url: 'https://a.test/', at: NOW - DAY }]).close();
    const before = fs.readFileSync(path.join(dir, 'History'));
    readHistory(dir, { now: NOW, tmp: scratch });
    expect(fs.readFileSync(path.join(dir, 'History')).equals(before)).toBe(true);
    expect(fs.readdirSync(scratch)).toEqual([]);
    expect(fs.readdirSync(dir).sort()).toEqual(['History']);
  });
  it('deletes the copy and reports an error for a file that is not SQLite', () => {
    const dir = tmp();
    const scratch = tmp();
    fs.writeFileSync(path.join(dir, 'History'), 'this is not a database, it is text '.repeat(40));
    expect(() => readHistory(dir, { now: NOW, tmp: scratch })).toThrow(/could not be read/);
    expect(fs.readdirSync(scratch)).toEqual([]);
  });
  it('rejects a database without Chrome’s urls columns', () => {
    const dir = tmp();
    const db = new DatabaseSync(path.join(dir, 'History'));
    db.exec("CREATE TABLE urls (id INTEGER, url TEXT); INSERT INTO urls VALUES (1, 'https://a.test/')");
    db.close();
    expect(() => readHistory(dir, { now: NOW })).toThrow(/not a Chrome history database/);
  });
  it('reports a missing file', () => {
    expect(() => readHistory(tmp())).toThrow(/could not be found/);
  });
  it('tolerates hostile column contents (blobs, nulls, huge titles)', () => {
    const dir = tmp();
    const db = makeHistory(path.join(dir, 'History'), [{ url: 'https://ok.test/', title: 'x'.repeat(5000), at: NOW - DAY }]);
    db.prepare('INSERT INTO urls (url, title, visit_count, last_visit_time) VALUES (?, ?, ?, ?)').run(
      Buffer.from('https://blob.test/'), null, 'many', msToChromeTime(NOW - DAY),
    );
    db.close();
    const { items } = readHistory(dir, { now: NOW });
    expect(items.map((i) => i.url)).toEqual(['https://ok.test/']);
    expect(items[0]!.title.length).toBeLessThanOrEqual(300);
  });
});

describe('search engine', () => {
  it('maps the engines FORMA offers by host', () => {
    expect(engineForUrl('https://www.google.com/search?q={searchTerms}')).toBe('google');
    expect(engineForUrl('https://www.google.de/search?q={searchTerms}')).toBe('google');
    expect(engineForUrl('https://duckduckgo.com/?q={searchTerms}')).toBe('duckduckgo');
    expect(engineForUrl('https://www.bing.com/search?q={searchTerms}')).toBe('bing');
    expect(engineForUrl('https://search.brave.com/search?q={searchTerms}')).toBe('brave');
    expect(engineForUrl('https://www.startpage.com/do/search?q={searchTerms}')).toBe('startpage');
    expect(engineForUrl('https://www.ecosia.org/search?q={searchTerms}')).toBe('ecosia');
  });
  it('does not map look-alikes or unknown engines', () => {
    for (const u of ['https://kagi.com/search?q={searchTerms}', 'https://google.com.evil.test/?q=', 'https://notgoogle.com/', 'nonsense']) {
      expect(engineForUrl(u)).toBeNull();
    }
  });
  it('reads it from Preferences fixtures', () => {
    const read = (f: string) => JSON.parse(fs.readFileSync(fixture(f), 'utf8'));
    expect(parseSearchEngine(read('Preferences.brave.json'))).toEqual({ engine: 'brave', name: 'Brave' });
    expect(parseSearchEngine(read('Preferences.custom.json'))).toEqual({ engine: null, name: 'Kagi' });
    expect(parseSearchEngine(read('Preferences.plain.json'))).toBeNull();
    for (const bad of [null, 3, [], { default_search_provider_data: 'x' }, { default_search_provider_data: { template_url_data: { url: 5 } } }]) {
      expect(parseSearchEngine(bad)).toBeNull();
    }
  });
  it('reports set, same, unmapped and none', () => {
    const dir = tmp();
    const put = (f: string) => fs.copyFileSync(fixture(f), path.join(dir, 'Preferences'));
    put('Preferences.brave.json');
    expect(readSearchEngine(dir, 'duckduckgo')).toEqual({ status: 'set', engine: 'brave' });
    expect(readSearchEngine(dir, 'brave')).toEqual({ status: 'same', engine: 'brave' });
    put('Preferences.custom.json');
    expect(readSearchEngine(dir, 'duckduckgo')).toEqual({ status: 'unmapped', name: 'Kagi' });
    put('Preferences.plain.json');
    expect(readSearchEngine(dir, 'duckduckgo')).toEqual({ status: 'none' });
    fs.writeFileSync(path.join(dir, 'Preferences'), '{ nope');
    expect(() => readSearchEngine(dir, 'duckduckgo')).toThrow(/not valid JSON/);
  });
});

describe('profiles', () => {
  const env = (root: string) => ({ platform: 'win32' as const, env: { [DATA_DIR_ENV]: root }, home: '' });

  it('lists profiles with display names from Local State, Default first', () => {
    const root = fakeUserData();
    const list = detectProfiles(env(root));
    expect(list.map((p) => [p.id, p.name])).toEqual([['chrome:Default', 'Person 1'], ['chrome:Profile 1', 'Work']]);
    expect(list[0]).toMatchObject({ browserName: 'Chrome', hasBookmarks: true, hasHistory: true, hasPreferences: true });
    expect(list[1]).toMatchObject({ hasBookmarks: true, hasHistory: false, hasPreferences: true });
  });
  it('falls back to the folder name when Local State is missing, malformed or has a bad name', () => {
    const root = fakeUserData();
    fs.writeFileSync(path.join(root, 'Local State'), '{{{');
    expect(detectProfiles(env(root)).map((p) => p.name)).toEqual(['Default', 'Profile 1']);
    fs.rmSync(path.join(root, 'Local State'));
    expect(detectProfiles(env(root)).map((p) => p.name)).toEqual(['Default', 'Profile 1']);
    fs.mkdirSync(path.join(root, 'Profile 2'));
    fs.copyFileSync(fixture('Bookmarks.json'), path.join(root, 'Profile 2', 'Bookmarks'));
    fs.copyFileSync(fixture('Local State.json'), path.join(root, 'Local State'));
    expect(detectProfiles(env(root)).find((p) => p.id === 'chrome:Profile 2')!.name).toBe('Profile 2'); // its name was a number
  });
  it('only lists Default and Profile N folders that hold something importable, in numeric order', () => {
    const root = tmp();
    for (const d of ['Default', 'Profile 10', 'Profile 2', 'Profile 3', 'System Profile', 'Guest Profile', 'Crashpad', 'Profile x']) {
      fs.mkdirSync(path.join(root, d));
    }
    for (const d of ['Default', 'Profile 10', 'Profile 2', 'System Profile', 'Crashpad']) fs.writeFileSync(path.join(root, d, 'Bookmarks'), '{}');
    // Profile 3 is empty; "Profile x" does not match; a folder named like the file is not a file.
    fs.mkdirSync(path.join(root, 'Profile 4'));
    fs.mkdirSync(path.join(root, 'Profile 4', 'Bookmarks'));
    expect(detectProfiles(env(root)).map((p) => p.id)).toEqual(['chrome:Default', 'chrome:Profile 2', 'chrome:Profile 10']);
  });
  it('returns nothing, without throwing, when the folder does not exist', () => {
    expect(detectProfiles(env(path.join(tmp(), 'nope')))).toEqual([]);
    expect(scanProfiles({ browser: 'chrome', name: 'Chrome', dir: path.join(tmp(), 'nope') })).toEqual([]);
  });
  it('resolves only ids it detected itself', () => {
    const root = fakeUserData();
    const ok = resolveProfile('chrome:Default', env(root));
    expect(ok?.dir).toBe(path.join(root, 'Default'));
    for (const bad of ['chrome:../Default', 'chrome:Profile 9', 'edge:Default', '..\\..\\x', path.join(root, 'Default'), '', 'chrome:', 'chrome:Default/../Profile 1']) {
      expect(resolveProfile(bad, env(root))).toBeNull();
    }
  });
  it('knows where each browser keeps its profiles on Windows, and honours LOCALAPPDATA', () => {
    const roots = browserRoots({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\L' }, home: 'C:\\H' });
    expect(roots.map((r) => r.browser)).toEqual(['chrome', 'edge', 'brave', 'chromium']);
    expect(roots[0]!.dir).toBe(path.join('C:\\L', 'Google', 'Chrome', 'User Data'));
    expect(roots[1]!.dir).toBe(path.join('C:\\L', 'Microsoft', 'Edge', 'User Data'));
    expect(roots[2]!.dir).toBe(path.join('C:\\L', 'BraveSoftware', 'Brave-Browser', 'User Data'));
  });
  it('uses the override folder alone when FORMA_CHROME_DATA_DIR is set, and ignores it when empty', () => {
    expect(browserRoots({ platform: 'win32', env: { [DATA_DIR_ENV]: 'X:\\fake' }, home: '' })).toEqual([{ browser: 'chrome', name: 'Chrome', dir: 'X:\\fake' }]);
    expect(browserRoots({ platform: 'win32', env: { [DATA_DIR_ENV]: '', LOCALAPPDATA: 'C:\\L' }, home: '' })).toHaveLength(4);
  });
});

describe('importer commands', () => {
  const run = { type: 'importer.run', profile: 'chrome:Default', bookmarks: true, history: true, searchEngine: false };
  it('accepts the commands and the detect query', () => {
    for (const c of [run, { type: 'importer.open' }, { type: 'importer.ack' }, { type: 'importer.dismiss' }]) expect(isCommand(c)).toBe(true);
    expect(isQuery({ type: 'importer.detect' })).toBe(true);
  });
  it('rejects extra keys (a path), missing or mistyped fields and over-long ids', () => {
    for (const c of [
      { ...run, path: 'C:\\Users\\x\\AppData\\Local\\Google\\Chrome' },
      { ...run, profile: 5 },
      { ...run, profile: 'x'.repeat(97) },
      { ...run, history: 'yes' },
      { type: 'importer.run' },
      { type: 'importer.open', profile: 'x' },
    ]) expect(isCommand(c)).toBe(false);
    expect(isQuery({ type: 'importer.detect', dir: 'C:\\' })).toBe(false);
  });
  it('has a validator for every importer command', () => {
    expect(Object.keys(IMPORTER_COMMANDS).sort()).toEqual(['importer.ack', 'importer.dismiss', 'importer.open', 'importer.run']);
  });
});
