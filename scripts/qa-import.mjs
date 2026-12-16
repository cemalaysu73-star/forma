// QA for Import from Chrome: launches the real built app with a throwaway profile and a FAKE
// "User Data" folder made from tests/fixtures (never a real browser profile), drives it with
// window.forma.send, and saves window-only screenshots (webContents.capturePage) to --out.
//   DEPS=<folder with playwright and sharp>/ node scripts/qa-import.mjs --out=.qa/import
// The app is shown without taking focus (FORMA_QA_INACTIVE). Temp folders are deleted at the end.

import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const out = path.resolve(args.out ?? '.qa/import');
const deps = process.env.DEPS ?? process.cwd() + '/';
const { _electron } = createRequire(deps.endsWith('/') ? deps : `${deps}/`)('playwright');
const electronPath = createRequire(import.meta.url)('electron');
const FIX = path.resolve('tests/fixtures/chrome');
fs.mkdirSync(out, { recursive: true });

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'forma-qa-import-'));
const profile = path.join(base, 'forma-profile');
const userData = path.join(base, 'User Data'); // the fake Chrome folder
fs.mkdirSync(profile);
fs.mkdirSync(userData);

// ── the fake Chrome folder ──
const DAY = 86_400_000;
const chromeTime = (ms) => (BigInt(ms) + 11_644_473_600_000n) * 1000n;
fs.copyFileSync(path.join(FIX, 'Local State.json'), path.join(userData, 'Local State'));
for (const [dir, prefs] of [['Default', 'Preferences.brave.json'], ['Profile 1', 'Preferences.custom.json']]) {
  fs.mkdirSync(path.join(userData, dir));
  fs.copyFileSync(path.join(FIX, 'Bookmarks.json'), path.join(userData, dir, 'Bookmarks'));
  fs.copyFileSync(path.join(FIX, prefs), path.join(userData, dir, 'Preferences'));
}
{
  const db = new DatabaseSync(path.join(userData, 'Default', 'History'));
  db.exec(`CREATE TABLE urls (id INTEGER PRIMARY KEY AUTOINCREMENT, url LONGVARCHAR, title LONGVARCHAR,
    visit_count INTEGER DEFAULT 0 NOT NULL, typed_count INTEGER DEFAULT 0 NOT NULL, last_visit_time INTEGER NOT NULL, hidden INTEGER DEFAULT 0 NOT NULL)`);
  const ins = db.prepare('INSERT INTO urls (url, title, visit_count, last_visit_time) VALUES (?, ?, ?, ?)');
  const now = Date.now();
  for (let i = 0; i < 120; i++) ins.run(`https://site${i}.example.test/page`, `Synthetic page ${i}`, 1 + (i % 9), chromeTime(now - (i + 1) * 6 * 3_600_000));
  for (let i = 0; i < 10; i++) ins.run(`https://ancient${i}.example.test/`, 'Too old', 2, chromeTime(now - (120 + i) * DAY));
  ins.run('chrome://settings/', 'Chrome settings', 1, chromeTime(now - 1000));
  ins.run('javascript:alert(1)', 'bookmarklet', 1, chromeTime(now - 1000));
  db.close();
}

const log = [];
const pids = new Set();
const say = (...a) => { const l = a.join(' '); log.push(l); console.log(l); };

async function launch() {
  const app = await _electron.launch({
    executablePath: electronPath,
    args: ['.', '--enable-features=OverlayScrollbar', `--user-data-dir=${profile}`],
    env: { ...process.env, FORMA_USER_DATA: profile, FORMA_CHROME_DATA_DIR: userData, FORMA_DEV_URL: '', FORMA_QA_INACTIVE: '1' },
  });
  const pid = app.process().pid;
  pids.add(pid);
  await app.firstWindow();
  const find = (surface) => app.windows().find((p) => p.url().includes(`surface=${surface}`));
  let ui = find('chrome');
  for (let i = 0; !ui && i < 100; i++) { await new Promise((r) => setTimeout(r, 100)); ui = find('chrome'); }
  if (!ui) throw new Error('chrome surface not found');
  await ui.waitForSelector('.app:not(.app--loading)');
  await ui.waitForTimeout(500);
  return { app, ui, pid, find };
}

/** Window-only capture: the window's own webContents, then any visible overlay view on top. */
async function shot(app, name) {
  const b64 = await app.evaluate(async ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    const img = await w.webContents.capturePage();
    return img.toPNG().toString('base64');
  });
  fs.writeFileSync(path.join(out, name), Buffer.from(b64, 'base64'));
  say('shot', name);
}

const snap = (ui) => ui.evaluate(() => window.forma.hello());
const state = async (ui) => {
  const s = await snap(ui);
  const hist = await ui.evaluate(() => window.forma.query({ type: 'history.recent', limit: 200 }));
  return { s, hist };
};

let first;
let ok = true;
const check = (cond, what) => { say(cond ? 'PASS' : 'FAIL', what); if (!cond) ok = false; };
try {
  first = await launch();
  const { app, ui } = first;
  await ui.setViewportSize?.({ width: 1280, height: 860 }).catch(() => {});

  // 1. Start page: empty, Chrome folder found -> invitation.
  let { s, hist } = await state(ui);
  say('initial snapshot importer:', JSON.stringify(s.importer), 'favorites:', s.favorites.length, 'history:', hist.length);
  check(s.importer.found === 'Chrome' && !s.importer.dismissed, 'start page invitation data (found Chrome, not dismissed)');
  check(s.favorites.length === 0 && hist.length === 0, 'FORMA starts empty');
  await ui.waitForSelector('.start-invite', { timeout: 5000 }).catch(() => {});
  check(!!(await ui.$('.start-invite')), 'invitation is rendered on the start page');
  await shot(app, 'start-invite.png');

  // 2. The palette row.
  await ui.evaluate(() => window.forma.send({ type: 'palette.open', mode: 'command', initial: 'import' }));
  await new Promise((r) => setTimeout(r, 1200));
  const overlay = first.find('overlay');
  const text = overlay ? await overlay.evaluate(() => document.body.innerText) : '';
  check(/Import from Chrome/.test(text), 'palette lists "Import from Chrome…" for the query "import"');
  await ui.evaluate(() => window.forma.send({ type: 'palette.close', refocus: false }));

  // 3. Open the section (what the palette row and the invitation button send).
  await ui.evaluate(() => window.forma.send({ type: 'importer.open' }));
  await ui.waitForSelector('#sec-import .imp', { timeout: 8000 });
  await ui.waitForSelector('#sec-import .imp-checks', { timeout: 8000 });
  await ui.waitForTimeout(1200);
  const inView = await ui.evaluate(() => {
    const el = document.getElementById('sec-import');
    const main = document.querySelector('.settings-main');
    const r = el.getBoundingClientRect(); const m = main.getBoundingClientRect();
    return { top: Math.round(r.top - m.top), scrolled: main.scrollTop };
  });
  say('section position within the settings pane:', JSON.stringify(inView));
  check(inView.scrolled > 0 && inView.top < 200, 'Settings scrolled to the import section');
  check(!(await snap(ui)).importer.focus, 'focus request acknowledged');
  const picker = await ui.$$eval('#sec-import select option', (o) => o.map((x) => x.textContent));
  say('profile picker:', JSON.stringify(picker));
  check(picker.length === 2 && picker[0] === 'Chrome / Person 1' && picker[1] === 'Chrome / Work', 'profile picker shows both profiles by display name');
  const boxes = await ui.$$eval('#sec-import .imp-check-title', (o) => o.map((x) => x.textContent));
  say('checkboxes:', JSON.stringify(boxes));
  check(boxes.join() === 'Bookmarks,History,Search engine', 'Bookmarks, History and Search engine offered for Default');
  await shot(app, 'settings-before.png');

  // 4. Import.
  await ui.click('#sec-import .btn-primary');
  await ui.waitForSelector('#sec-import .imp-ok', { timeout: 20000 });
  const line = await ui.textContent('#sec-import .imp-ok');
  const notes = await ui.$$eval('#sec-import .imp-note', (o) => o.map((x) => x.textContent));
  say('result line:', line);
  say('result notes:', JSON.stringify(notes));
  ({ s, hist } = await state(ui));
  say('after import: favorites', s.favorites.length, 'history', hist.length, 'searchEngine', s.settings.searchEngine);
  check(line === '6 favorites, 120 history entries, search engine Brave Search', 'result line shows the real counts');
  check(s.favorites.length === 6 && s.favorites.every((f) => /^https?:/.test(f.url)), 'favorites in the snapshot: 6, http(s) only');
  check(hist.length === 120, 'history: 120 entries (10 older than 90 days and 2 non-http skipped)');
  check(s.settings.searchEngine === 'brave', 'search engine set to brave');
  check(s.favorites.some((f) => f.title === 'Design / Type / Fonts'), 'folder path kept in the title');
  const found = await ui.evaluate(() => window.forma.query({ type: 'history.search', q: 'page 7', limit: 5 }));
  check(found.some((e) => e.url === 'https://site7.example.test/page' && e.visitCount === 8), 'history.search finds an imported page with its visit count');
  const newest = hist[0];
  check(newest.url === 'https://site0.example.test/page' && Math.abs(Date.now() - 6 * 3_600_000 - newest.lastVisit) < 120_000, 'newest entry has the converted Chrome timestamp (about 6 h ago)');
  await shot(app, 'settings-after.png');

  // 5. A second import adds nothing.
  await ui.click('#sec-import .btn-primary');
  await ui.waitForFunction(() => /Nothing new/.test(document.querySelector('#sec-import .imp-ok')?.textContent ?? ''), null, { timeout: 20000 });
  const again = (await ui.$$eval('#sec-import .imp-result p', (o) => o.map((x) => x.textContent)));
  say('second import:', JSON.stringify(again));
  ({ s, hist } = await state(ui));
  check(s.favorites.length === 6 && hist.length === 120, 'second import: still 6 favorites and 120 history entries');
  await shot(app, 'settings-again.png');

  // 6. Profile 1 (no History file): the checkbox is not offered.
  await ui.selectOption('#sec-import select', 'chrome:Profile 1');
  await ui.waitForTimeout(300);
  const boxes2 = await ui.$$eval('#sec-import .imp-check-title', (o) => o.map((x) => x.textContent));
  say('Profile 1 checkboxes:', JSON.stringify(boxes2));
  check(boxes2.join() === 'Bookmarks,Search engine', 'History checkbox hidden for a profile without a History file');

  // 7. Dismiss persists across a restart.
  await ui.evaluate(() => window.forma.send({ type: 'importer.dismiss' }));
  check((await snap(ui)).importer.dismissed === true, 'dismiss recorded');
  await first.app.close();
  first = null;

  const second = await launch();
  const s2 = await snap(second.ui);
  const h2 = await second.ui.evaluate(() => window.forma.query({ type: 'history.recent', limit: 200 }));
  say('after restart: favorites', s2.favorites.length, 'history', h2.length, 'importer', JSON.stringify(s2.importer), 'searchEngine', s2.settings.searchEngine);
  check(s2.favorites.length === 6 && h2.length === 120 && s2.importer.dismissed === true && s2.settings.searchEngine === 'brave', 'imported data and the dismissal survive a restart');
  await second.app.close();

  // 8. The "Chrome not found" state: a folder with nothing in it.
  const empty = path.join(base, 'Empty User Data');
  fs.mkdirSync(empty);
  const app3 = await _electron.launch({
    executablePath: electronPath,
    args: ['.', '--enable-features=OverlayScrollbar', `--user-data-dir=${path.join(base, 'p3')}`],
    env: { ...process.env, FORMA_USER_DATA: path.join(base, 'p3'), FORMA_CHROME_DATA_DIR: empty, FORMA_DEV_URL: '', FORMA_QA_INACTIVE: '1' },
  });
  pids.add(app3.process().pid);
  await app3.firstWindow();
  let ui3; for (let i = 0; !ui3 && i < 100; i++) { await new Promise((r) => setTimeout(r, 100)); ui3 = app3.windows().find((p) => p.url().includes('surface=chrome')); }
  await ui3.waitForSelector('.app:not(.app--loading)');
  await ui3.evaluate(() => window.forma.send({ type: 'importer.open' }));
  await ui3.waitForSelector('#sec-import .imp-state', { timeout: 8000 });
  await ui3.waitForTimeout(1000);
  const nf = await ui3.textContent('#sec-import .imp-state');
  say('not-found state:', nf.replace(/\s+/g, ' ').slice(0, 120));
  check(/Chrome not found/.test(nf), '"Chrome not found" state shown');
  check(!(await snap(ui3)).importer.found, 'no invitation data when nothing is found');
  await shot(app3, 'settings-not-found.png');
  await app3.close();
} catch (e) {
  ok = false;
  say('ERROR', e && e.stack ? e.stack : String(e));
  /* the finally block stops it by PID */
} finally {
  // Processes are stopped by PID only; the folders are deleted after they let go.
  for (const pid of pids) { spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } // by PID, with its own children
  await new Promise((r) => setTimeout(r, 1500));
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  say('temp folders deleted:', !fs.existsSync(base));
  fs.writeFileSync(path.join(out, 'qa-import.log'), log.join('\n') + '\n');
  process.exitCode = ok ? 0 : 1;
}
