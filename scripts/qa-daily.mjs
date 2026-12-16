// r6 daily-driver checks on the real built app (agent L). Each check prints PASS, FAIL or SKIP
// with what it saw; nothing is assumed.
//   node scripts/build.mjs && node scripts/qa-daily.mjs [--app=<dir>] [--only=name,name]
// Uses a throwaway profile (FORMA_USER_DATA), a throwaway downloads folder (FORMA_DOWNLOADS_DIR),
// and FORMA_QA_NO_DIALOGS=1 so no native dialog (print, "page not responding") is put on the
// screen: those paths are answered in code and counted instead. FORMA_QA_INACTIVE=1: the window
// never takes focus. Pages come from a loopback server; nothing goes to the internet.
// Keyboard checks send real key events to the page with webContents.sendInputEvent (they pass
// through main's before-input-event like typed keys; CDP key presses do not).

import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, ...v] = a.replace(/^--/, '').split('='); return [k, v.join('=')]; }));
const APP = path.resolve(args.app || process.cwd());
const ONLY = args.only ? new Set(args.only.split(',')) : null;
const deps = process.env.DEPS ?? process.cwd() + '/';
const require = createRequire(deps.endsWith('/') ? deps : `${deps}/`);
const { _electron } = require('playwright');
const electronPath = createRequire(import.meta.url)('electron');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 100) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => null);
    if (v || Date.now() > end) return v;
    await sleep(step);
  }
}

// ── loopback pages ───────────────────────────────────────────────────────────
// A tiny valid PDF (one page, "FORMA PDF").
const PDF = (() => {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const stream = 'BT /F1 24 Tf 40 70 Td (FORMA PDF) Tj ET';
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
})();
let cutFlaky = true; // the download is cut half-way until the test has seen it interrupted
const BIG = Buffer.alloc(2 * 1024 * 1024, 0x5a);
const server = await new Promise((resolve) => {
  const s = http.createServer((req, res) => {
    const u = req.url;
    if (u.startsWith('/links')) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(`<!doctype html><title>links</title><body style="margin:0;font:16px system-ui">
        <a id=a href="/target?n=1" style="display:block;padding:40px">link one</a>
        <a id=b href="/target?n=2" style="display:block;padding:40px">link two</a>
        <a id=c href="/target?n=3" style="display:block;padding:40px">link three</a></body>`);
    }
    if (u.startsWith('/target')) { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(`<!doctype html><title>target ${u}</title>target`); }
    if (u.startsWith('/doc.pdf')) { res.writeHead(200, { 'Content-Type': 'application/pdf' }); return res.end(PDF); }
    if (u.startsWith('/setup.exe')) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="setup.exe"' });
      return res.end(Buffer.alloc(1024, 1));
    }
    if (u.startsWith('/flaky.bin')) {
      // First request: promise 2 MB, send half, then cut the connection (an interrupted download).
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="flaky.bin"', 'Content-Length': BIG.length });
      if (cutFlaky) { res.write(BIG.subarray(0, BIG.length / 2)); setTimeout(() => res.socket.destroy(), 300); return; }
      return res.end(BIG);
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<!doctype html><title>page ${u}</title><body>page ${u}</body>`);
  });
  s.listen(0, '127.0.0.1', () => resolve(s));
});
const L = `http://127.0.0.1:${server.address().port}`;

// ── app ──────────────────────────────────────────────────────────────────────
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'forma-daily-'));
const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'forma-daily-dl-'));
const env = { ...process.env, FORMA_USER_DATA: profile, FORMA_DEV_URL: '', FORMA_QA_INACTIVE: '1', FORMA_QA_NO_DIALOGS: '1', FORMA_DOWNLOADS_DIR: downloads };
async function launch() {
  const app = await _electron.launch({ executablePath: electronPath, cwd: APP, args: [APP, '--enable-features=OverlayScrollbar'], env });
  const ui = await until(async () => app.windows().find((w) => w.url().includes('surface=chrome')), 20000);
  await ui.waitForSelector('.app:not(.app--loading)', { timeout: 20000 });
  return { app, ui };
}
let { app, ui } = await launch();
const send = (c) => ui.evaluate((x) => window.forma.send(x), c);
const snap = () => ui.evaluate(() => window.forma.hello());
const marks = () => app.evaluate(() => ({ ...globalThis.__formaPerf }));
const tabByUrl = async (prefix) => (await snap()).tabs.find((t) => t.url.startsWith(prefix));
const pageFor = async (prefix) => until(async () => app.windows().find((w) => w.url().startsWith(prefix)), 8000);
/** Real key input through the chrome surface's webContents (reaches main's before-input-event). */
const key = (_where, keyCode, modifiers = []) =>
  app.evaluate(({ webContents }, [k, m]) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().includes('surface=chrome'));
    if (!wc) return false;
    wc.sendInputEvent({ type: 'keyDown', keyCode: k, modifiers: m });
    wc.sendInputEvent({ type: 'keyUp', keyCode: k, modifiers: m });
    return true;
  }, [keyCode, modifiers]);
async function openAndWait(url) {
  await send({ type: 'tab.new', url });
  return until(async () => { const t = await tabByUrl(url); return t && !t.loading ? t : null; }, 10000);
}

const results = [];
async function check(name, fn) {
  if (ONLY && !ONLY.has(name)) return;
  try {
    const r = await fn();
    results.push({ name, status: r.ok ? 'PASS' : r.skip ? 'SKIP' : 'FAIL', detail: r.detail });
  } catch (e) {
    results.push({ name, status: 'FAIL', detail: `threw: ${e.message.split('\n')[0]}` });
  }
  const last = results.at(-1);
  console.log(`${last.status.padEnd(4)} ${name}: ${last.detail}`);
}

// ── checks ───────────────────────────────────────────────────────────────────
await check('links-modifier-clicks', async () => {
  const t = await openAndWait(`${L}/links`);
  const page = await pageFor(`${L}/links`);
  const before = (await snap()).tabs.length;
  await page.click('#a', { modifiers: ['Control'] });
  await sleep(800);
  await page.click('#b', { button: 'middle' });
  await sleep(800);
  const s1 = await snap();
  const opened = s1.tabs.filter((x) => x.url.includes('/target?n=1') || x.url.includes('/target?n=2'));
  const stayed = s1.activeTabId === t.id;
  await page.click('#c', { modifiers: ['Shift'] });
  await sleep(800);
  const s2 = await snap();
  const peek = s2.peek?.url ?? null;
  if (peek) await send({ type: 'peek.close' });
  return {
    ok: s1.tabs.length === before + 2 && opened.length === 2 && stayed && !!peek?.includes('/target?n=3'),
    detail: `Ctrl+click and middle-click opened ${opened.length} background tab(s), focus stayed: ${stayed}; Shift+click peek: ${peek}`,
  };
});

await check('keyboard', async () => {
  const t = await openAndWait(`${L}/kb-1`);
  await openAndWait(`${L}/kb-2`);
  const m0 = await marks();
  // Ctrl+P (print request, answered in code), Ctrl+PageUp (previous tab), Ctrl+W then Ctrl+Shift+T.
  await key(`${L}/kb-2`, 'P', ['control']);
  await sleep(300);
  const printed = ((await marks()).printRequests ?? 0) - (m0.printRequests ?? 0);
  await key(`${L}/kb-2`, 'PageUp', ['control']);
  await sleep(400);
  const afterPgUp = (await snap()).activeTabId;
  const prevTab = (await snap()).tabs.find((x) => x.id === afterPgUp)?.url ?? '';
  const beforeW = (await snap()).tabs.map((x) => x.url.replace(L, '')).join(' ');
  await key(prevTab, 'W', ['control']);
  await sleep(600);
  const afterW = `${(await snap()).tabs.map((x) => x.url.replace(L, '')).join(' ')} closed=${(await snap()).closedCount}`;
  const closedGone = !(await snap()).tabs.some((x) => x.id === afterPgUp);
  await key(`${L}/kb-2`, 'T', ['control', 'shift']);
  const back = await until(async () => (await snap()).tabs.find((x) => x.url === prevTab), 5000);
  const afterReopen = (await snap()).tabs.map((x) => x.url.replace(L, '')).join(' ');
  // Ctrl+U opens the source; Ctrl+= zooms.
  await key(`${L}/kb-2`, 'U', ['control']);
  const source = await until(async () => (await snap()).tabs.find((x) => x.url.startsWith('view-source:')), 4000);
  void t;
  return {
    ok: printed === 1 && closedGone && !!back && !!source,
    detail: `Ctrl+P print requests: ${printed}; Ctrl+PageUp went to ${prevTab}; Ctrl+W closed it: ${closedGone}; Ctrl+Shift+T reopened: ${!!back}${back ? '' : ` (before W: ${beforeW}; after W: ${afterW}; after reopen: ${afterReopen})`}; Ctrl+U source tab: ${!!source}`,
  };
});

await check('reopen-closed-window', async () => {
  const wins0 = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  await send({ type: 'window.new' });
  const second = await until(async () => {
    const w = app.windows().filter((p) => p.url().includes('surface=chrome'));
    return w.length >= 2 ? w.find((p) => p !== ui) : null;
  }, 8000);
  await second.waitForSelector('.app:not(.app--loading)', { timeout: 10000 });
  await second.evaluate((u) => window.forma.send({ type: 'tab.new', url: u }), `${L}/second-window`);
  await sleep(1500);
  await second.evaluate(() => window.forma.send({ type: 'window.close' }));
  await until(async () => (await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)) === wins0, 5000);
  const closedCount = (await snap()).closedCount;
  await send({ type: 'tab.reopenClosed' });
  const reopened = await until(async () => (await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)) === wins0 + 1, 5000);
  let hasTab = false;
  if (reopened) {
    const w = await until(async () => app.windows().filter((p) => p.url().includes('surface=chrome')).find((p) => p !== ui), 5000);
    await w.waitForSelector('.app:not(.app--loading)', { timeout: 10000 });
    hasTab = await until(() => w.evaluate(async (u) => (await window.forma.hello()).tabs.some((t) => t.url === u), `${L}/second-window`), 5000);
    await w.evaluate(() => window.forma.send({ type: 'window.close' }));
    await sleep(800);
  }
  return { ok: !!reopened && !!hasTab, detail: `closedCount after closing the window: ${closedCount}; reopened: ${!!reopened}; its tab back: ${!!hasTab}` };
});

await check('crash-recovery', async () => {
  const t = await openAndWait(`${L}/crash-me`);
  await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find((w) => w.getURL().startsWith(u))?.forcefullyCrashRenderer(), `${L}/crash-me`);
  const crashed = await until(async () => (await snap()).tabs.find((x) => x.id === t.id && x.crashed), 5000);
  const sadPage = crashed ? await until(() => ui.evaluate(() => [...document.querySelectorAll('.state-title')].some((h) => h.textContent.includes('stopped working'))), 3000) : false;
  await send({ type: 'tab.reload', id: t.id });
  const back = await until(async () => (await snap()).tabs.find((x) => x.id === t.id && !x.crashed && !x.loading), 8000);
  return { ok: !!crashed && !!sadPage && !!back, detail: `crashed flag: ${!!crashed}; "stopped working" page shown: ${!!sadPage}; reload brought it back: ${!!back}` };
});

await check('hang-prompt', async () => ({
  skip: true,
  detail: 'Chromium ignores a hung renderer while CDP is attached (Playwright attaches to every page): run scripts/qa-hang.mjs',
}));

await check('pdf', async () => {
  const dl0 = (await snap()).downloads.length;
  const t = await openAndWait(`${L}/doc.pdf`);
  await sleep(1500);
  const s = await snap();
  const tab = s.tabs.find((x) => x.id === t?.id);
  const downloaded = s.downloads.length > dl0;
  return { ok: !!tab && !tab.error && !tab.crashed && !downloaded, detail: `tab url ${tab?.url}, error: ${tab?.error?.description ?? 'none'}, became a download instead: ${downloaded}` };
});

await check('downloads', async () => {
  await send({ type: 'tab.new', url: `${L}/setup.exe` });
  const exe = await until(async () => (await snap()).downloads.find((d) => d.filename.startsWith('setup') && d.state === 'completed'), 8000);
  await send({ type: 'tab.new', url: `${L}/flaky.bin` });
  const broken = await until(async () => (await snap()).downloads.find((d) => d.filename.startsWith('flaky') && d.state !== 'progressing'), 15000);
  cutFlaky = false;
  if (broken?.canRetry) await send({ type: 'download.retry', id: broken.id });
  const done = broken?.canRetry ? await until(async () => (await snap()).downloads.find((d) => d.filename.startsWith('flaky') && d.state === 'completed'), 15000) : null;
  const inQaFolder = !!exe && exe.path.startsWith(downloads);
  return {
    ok: exe?.danger === 'program' && !!broken?.canRetry && !!done && inQaFolder,
    detail: `setup.exe danger=${exe?.danger} (QA folder: ${inQaFolder}); flaky.bin ended ${broken?.state} canRetry=${broken?.canRetry}; after download.retry: ${done ? `completed, ${done.received} bytes` : 'not completed'}`,
  };
});

await check('session-restore-after-crash', async () => {
  await openAndWait(`${L}/restore-1`);
  await openAndWait(`${L}/restore-2`);
  await sleep(2500); // the session is saved ~1.2 s after a change
  const pid = app.process().pid;
  execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  await sleep(2000);
  ({ app, ui } = await launch());
  const s = await until(async () => { const x = await snap(); return x.tabs.some((t) => t.url.includes('/restore-2')) ? x : null; }, 8000);
  const urls = (s ?? (await snap())).tabs.map((t) => t.url);
  return { ok: urls.some((u) => u.includes('/restore-1')) && urls.some((u) => u.includes('/restore-2')), detail: `after a forced kill, restored ${urls.length} tabs: ${urls.filter((u) => u.includes('/restore')).join(', ')}` };
});

await app.close().catch(() => undefined);
server.close();
for (const d of [profile, downloads]) {
  try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* held */ }
}
const failed = results.filter((r) => r.status === 'FAIL').length;
console.log(`\n${results.filter((r) => r.status === 'PASS').length} passed, ${failed} failed, ${results.filter((r) => r.status === 'SKIP').length} skipped`);
if (args.out) fs.writeFileSync(args.out, JSON.stringify(results, null, 2));
process.exit(failed ? 1 : 0);
