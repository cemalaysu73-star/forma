// Performance probe on the real built app.
//   node scripts/qa-perf.mjs [--tabs=6] [--runs=3] [--out=file.json] [--skip-tabs]
//
// 1. Cold start, `runs` rounds: a first run on a fresh throwaway profile (FORMA_USER_DATA), then a
//    returning start on that same profile (the everyday case). For each:
//    wall time from launch to an interactive chrome (`.app:not(.app--loading)`), and the main
//    process's own marks (src/main/engine/perf.ts): app ready, Browser.init and its parts,
//    first ready-to-show of the window (first paint of the chrome), chrome load.
// 2. Memory by process type (getAppMetrics working set): empty window, N tabs loaded, after
//    every background tab sleeps; renderer process count at each step.
// 3. Sleep/wake on a local page: the renderer is released, and waking restores the
//    back/forward list and the scroll position.
// Needs the internet for the sample pages in step 2 (they are ordinary page loads); the
// sleep/wake check uses a loopback server only. Medians are reported for step 1.

import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const N = Number(args.tabs ?? 6);
const RUNS = Number(args.runs ?? 3);
const deps = process.env.DEPS ?? process.cwd() + '/';
const require = createRequire(deps.endsWith('/') ? deps : `${deps}/`);
const { _electron } = require('playwright');
const electronPath = createRequire(import.meta.url)('electron');

const URLS = [
  'https://example.com',
  'https://en.wikipedia.org/wiki/Bauhaus',
  'https://developer.mozilla.org/en-US/docs/Web/CSS',
  'https://github.com/electron/electron',
  'https://news.ycombinator.com',
  'https://www.w3.org/TR/WCAG22/',
  'https://en.wikipedia.org/wiki/Dieter_Rams',
  'https://web.dev/',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 100) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await sleep(step);
  }
}
const median = (xs) => {
  const s = [...xs].filter((x) => typeof x === 'number').sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round(((s[m - 1] + s[m]) / 2) * 10) / 10;
};

const profiles = [];
async function launch(reuse) {
  const profile = reuse ?? fs.mkdtempSync(path.join(os.tmpdir(), 'forma-perf-'));
  if (!reuse) profiles.push(profile);
  const t0 = performance.now();
  const app = await _electron.launch({
    executablePath: electronPath,
    args: ['.'],
    env: { ...process.env, FORMA_USER_DATA: profile, FORMA_DEV_URL: '' },
  });
  // The overlay surface can be the first window Playwright sees; the chrome is the other one.
  const ui = await until(
    async () => app.windows().find((w) => w.url().startsWith('forma-ui://app/') && !w.url().includes('surface=overlay')),
    20000,
  );
  if (!ui) throw new Error('chrome surface never appeared');
  await ui.waitForSelector('.app:not(.app--loading)', { timeout: 20000 });
  const readyMs = Math.round(performance.now() - t0);
  const marks = await until(() => app.evaluate(() => globalThis.__formaPerf && globalThis.__formaPerf.firstReadyToShow ? { ...globalThis.__formaPerf } : null), 5000);
  const usedProfile = await app.evaluate(({ app }) => app.getPath('userData'));
  return { app, ui, readyMs, marks: marks ?? {}, profile, usedProfile };
}

const memory = (app) =>
  app.evaluate(({ app }) => {
    const by = {};
    const priv = {};
    const count = {};
    let total = 0;
    let totalPrivate = 0;
    for (const m of app.getAppMetrics()) {
      const mb = (m.memory?.workingSetSize ?? 0) / 1024;
      const pmb = (m.memory?.privateBytes ?? 0) / 1024;
      by[m.type] = (by[m.type] ?? 0) + mb;
      priv[m.type] = (priv[m.type] ?? 0) + pmb;
      count[m.type] = (count[m.type] ?? 0) + 1;
      total += mb;
      totalPrivate += pmb;
    }
    const round = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v)]));
    const mu = process.memoryUsage();
    const mainJs = round({ rss: mu.rss / 1048576, heapUsed: mu.heapUsed / 1048576, heapTotal: mu.heapTotal / 1048576, external: mu.external / 1048576, arrayBuffers: mu.arrayBuffers / 1048576 });
    return { total: Math.round(total), totalPrivate: Math.round(totalPrivate), by: round(by), privateBy: round(priv), processes: count, mainJs };
  });

const out = { when: new Date().toISOString(), electron: null, firstRun: [], returning: [], firstRunMedian: {}, returningMedian: {}, memoryMB: null, sleepWake: null };

// ── 1. cold starts: each round is a first run on a new profile, then a returning start on it ──
for (let i = 0; i < RUNS; i++) {
  let h = await launch();
  if (path.resolve(h.usedProfile) !== path.resolve(h.profile)) throw new Error(`FORMA_USER_DATA not honoured: ${h.usedProfile}`);
  out.electron ??= await h.app.evaluate(() => process.versions.electron);
  out.firstRun.push({ chromeReadyMs: h.readyMs, ...h.marks });
  await sleep(1500); // let the session save land
  await h.app.close();
  h = await launch(h.profile);
  out.returning.push({ chromeReadyMs: h.readyMs, ...h.marks });
  await h.app.close();
}
for (const [list, into] of [[out.firstRun, out.firstRunMedian], [out.returning, out.returningMedian]]) {
  const keys = new Set(list.flatMap((r) => Object.keys(r)));
  for (const k of keys) into[k] = median(list.map((r) => r[k]));
}

// ── 2 + 3. memory, sleep, wake ───────────────────────────────────────────────
const longPage = `<!doctype html><meta charset=utf-8><title>long page</title><body style="margin:0">${Array.from({ length: 400 }, (_, i) => `<p style="height:40px;margin:0">row ${i}</p>`).join('')}`;
const server = await new Promise((resolve) => {
  const s = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(req.url.startsWith('/long') ? longPage : '<!doctype html><title>first</title>first');
  });
  s.listen(0, '127.0.0.1', () => resolve(s));
});
const LOCAL = `http://127.0.0.1:${server.address().port}`;

const h = await launch();
const send = (c) => h.ui.evaluate((x) => window.forma.send(x), c);
const snap = () => h.ui.evaluate(() => window.forma.hello());
await sleep(3000);
const empty = await memory(h.app);
let loaded = null;
let slept = null;
if (!('skip-tabs' in args)) {
  for (const url of URLS.slice(0, N)) {
    await send({ type: 'tab.new', url });
    await sleep(1800);
  }
  await sleep(4000);
  loaded = await memory(h.app);
  await send({ type: 'flow.tabs.sleep' }).catch(() => undefined);
  await sleep(2500);
  slept = await memory(h.app);
}
out.memoryMB = { empty, loaded, slept };

// Sleep/wake: page at /first, then /long scrolled to 3000 px; sleep it, wake it, compare.
await send({ type: 'tab.new', url: `${LOCAL}/first` });
await until(async () => (await snap()).tabs.find((t) => t.url.startsWith(`${LOCAL}/first`) && !t.loading));
let s = await snap();
const tabId = s.activeTabId;
await send({ type: 'tab.navigate', id: tabId, input: `${LOCAL}/long` });
await until(async () => (await snap()).tabs.find((t) => t.id === tabId && t.url.startsWith(`${LOCAL}/long`) && !t.loading));
await sleep(300);
const evalInTab = (code) =>
  h.app.evaluate(({ webContents }, [u, c]) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(u));
    return wc ? wc.executeJavaScript(c) : null;
  }, [`${LOCAL}/long`, code]);
await evalInTab('window.scrollTo(0, 3000); 1');
await sleep(1200); // Chromium commits page state (scroll) on an interval and before navigations
const renderersBefore = (await memory(h.app)).processes.Tab ?? 0;
// Switch to another tab so this one is in the background, then sleep background tabs.
await send({ type: 'tab.new', url: `${LOCAL}/first` });
await sleep(800);
await send({ type: 'flow.tabs.sleep' }).catch(() => undefined);
const asleep = await until(async () => (await snap()).tabs.find((t) => t.id === tabId)?.sleeping, 8000);
await sleep(1500);
const renderersAsleep = (await memory(h.app)).processes.Tab ?? 0;
await send({ type: 'tab.activate', id: tabId });
await until(async () => (await snap()).tabs.find((t) => t.id === tabId && !t.sleeping && !t.loading), 8000);
await sleep(800);
const scrollAfter = await evalInTab('Math.round(window.scrollY)');
const woke = (await snap()).tabs.find((t) => t.id === tabId);
out.sleepWake = {
  slept: !!asleep,
  tabRenderersBefore: renderersBefore,
  tabRenderersAsleep: renderersAsleep,
  scrollBefore: 3000,
  scrollAfterWake: scrollAfter,
  canGoBackAfterWake: !!woke?.canGoBack,
};

await h.app.close();
server.close();
for (const p of profiles) {
  try {
    fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  } catch {
    /* Chromium may hold files for a moment */
  }
}

const json = JSON.stringify(out, null, 2);
console.log(json);
if (args.out) fs.writeFileSync(args.out, json);
