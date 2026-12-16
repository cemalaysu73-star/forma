// Performance probe on the real built app.
//   node scripts/qa-perf.mjs [--app=<dir with package.json and out/>] [--runs=3] [--out=file.json]
//                            [--tabs=1,6,20] [--idle=30] [--skip-start] [--skip-tabs] [--label=text]
//
// Launches FORMA with Playwright's _electron on throwaway profiles (FORMA_USER_DATA) with
// --enable-features=OverlayScrollbar, and FORMA_QA_INACTIVE=1 so the window is shown without
// taking focus (QA only; see window.ts). Nothing is captured from the screen.
//
// 1. Cold start, `runs` rounds: a first run on a fresh profile, then a returning start on it.
//    Wall time from launch to an interactive chrome (`.app:not(.app--loading)`) and the main
//    process marks (src/main/engine/perf.ts). Then a start with a URL on the command line: time
//    from launch to that page's first contentful paint (the page's own paint timing, on the
//    same clock as the launch).
// 2. Memory by process type (getAppMetrics: working set and private bytes), with the renderers
//    split into trusted UI (`Tab:ui`) and web pages (`Tab:web`), and utility processes by name:
//    the start window, then with each tab count in --tabs, then after every background tab sleeps.
// 3. With 6 tabs, idle: CPU seconds per process type over --idle seconds; JS heap (CDP
//    Runtime.getHeapUsage after a GC) and script/layout/style work (CDP Performance.getMetrics
//    over 10 s) of the chrome and overlay surfaces; snapshots received by the chrome while idle
//    and the snapshot size.
// 4. Sleep/wake on a local page: the renderer is released, and waking restores the
//    back/forward list and the scroll position.
// 5. Size of out/ (with and without source maps).
// 6. The same memory steps (start, 1, 6, 20 tabs) and the idle CPU window without Playwright:
//    Playwright's CDP attach makes every page report `visibilityState: 'visible'`, so background
//    tabs keep their GPU tiles and unthrottled timers. FORMA is started as a plain process, tabs
//    are opened through the single-instance hand-off (`electron . <url>`), and memory and CPU
//    time are read per process from Windows (Win32_Process) for the process tree this script
//    started. These are the headline numbers; steps 2-3 are kept for the per-surface detail.
// Needs the internet for the sample pages in step 2 (ordinary page loads); steps 1 and 4 use a
// loopback server only. Medians are reported for step 1.

import { createRequire } from 'node:module';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, ...v] = a.replace(/^--/, '').split('='); return [k, v.join('=')]; }));
const RUNS = Number(args.runs || 3);
const TAB_STEPS = (args.tabs || '1,6,20').split(',').map(Number).filter((n) => n > 0);
const IDLE_S = Number(args.idle || 30);
const APP = path.resolve(args.app || process.cwd());
const deps = process.env.DEPS ?? process.cwd() + '/';
const require = createRequire(deps.endsWith('/') ? deps : `${deps}/`);
const { _electron } = require('playwright');
const electronPath = createRequire(import.meta.url)('electron');

const URLS = [
  'https://example.com/',
  'https://en.wikipedia.org/wiki/Bauhaus',
  'https://developer.mozilla.org/en-US/docs/Web/CSS',
  'https://github.com/electron/electron',
  'https://news.ycombinator.com/',
  'https://www.w3.org/TR/WCAG22/',
  'https://en.wikipedia.org/wiki/Dieter_Rams',
  'https://web.dev/',
  'https://react.dev/',
  'https://tailwindcss.com/',
  'https://www.smashingmagazine.com/',
  'https://css-tricks.com/',
  'https://en.wikipedia.org/wiki/Swiss_Style_(design)',
  'https://developer.mozilla.org/en-US/docs/Web/JavaScript',
  'https://github.com/facebook/react',
  'https://www.bbc.com/news',
  'https://www.theverge.com/',
  'https://vercel.com/',
  'https://fonts.google.com/',
  'https://dribbble.com/',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 10000, step = 100) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => null);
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
const log = (...a) => console.error('[qa-perf]', ...a);

// Loopback pages: a first page, a long page (sleep/wake) and a paint page (first paint timing).
const longPage = `<!doctype html><meta charset=utf-8><title>long page</title><body style="margin:0">${Array.from({ length: 400 }, (_, i) => `<p style="height:40px;margin:0">row ${i}</p>`).join('')}`;
const server = await new Promise((resolve) => {
  const s = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    if (req.url.startsWith('/long')) res.end(longPage);
    else if (req.url.startsWith('/paint')) res.end('<!doctype html><meta charset=utf-8><title>paint</title><h1 style="font:600 48px system-ui">First paint</h1>');
    else res.end('<!doctype html><title>first</title>first');
  });
  s.listen(0, '127.0.0.1', () => resolve(s));
});
const LOCAL = `http://127.0.0.1:${server.address().port}`;

const profiles = [];
async function launch(reuse, extraArgs = []) {
  const profile = reuse ?? fs.mkdtempSync(path.join(os.tmpdir(), 'forma-perf-'));
  if (!reuse) profiles.push(profile);
  const wall0 = Date.now();
  const t0 = performance.now();
  const app = await _electron.launch({
    executablePath: electronPath,
    cwd: APP,
    args: [APP, '--enable-features=OverlayScrollbar', ...extraArgs],
    env: { ...process.env, FORMA_USER_DATA: profile, FORMA_DEV_URL: '', FORMA_QA_INACTIVE: '1' },
  });
  // The overlay surface can be the first window Playwright sees; the chrome is the other one.
  const ui = await until(
    async () => app.windows().find((w) => w.url().startsWith('forma-ui://app/') && !w.url().includes('surface=overlay')),
    20000,
  );
  if (!ui) throw new Error('chrome surface never appeared');
  await ui.waitForSelector('.app:not(.app--loading)', { timeout: 20000 });
  const readyMs = Math.round(performance.now() - t0);
  const marks = await until(() => app.evaluate(() => (globalThis.__formaPerf && globalThis.__formaPerf.firstReadyToShow ? { ...globalThis.__formaPerf } : null)), 5000);
  const usedProfile = await app.evaluate(({ app }) => app.getPath('userData'));
  return { app, ui, readyMs, wall0, marks: marks ?? {}, profile, usedProfile };
}

/** Memory and CPU per process, with renderers split into trusted UI and web pages. */
const metrics = (app) =>
  app.evaluate(({ app, webContents, session }) => {
    const uiPids = new Set();
    const webPids = new Set();
    for (const wc of webContents.getAllWebContents()) {
      const pid = wc.getOSProcessId();
      if (!pid) continue;
      if (wc.getURL().startsWith('forma-ui://')) uiPids.add(pid);
      else {
        webPids.add(pid);
        // Out-of-process iframes (site isolation) belong to the page too.
        for (const f of wc.mainFrame?.framesInSubtree ?? []) if (f.osProcessId) webPids.add(f.osProcessId);
      }
    }
    return app.getAppMetrics().map((m) => {
      let type = m.type;
      if (type === 'Tab') type = uiPids.has(m.pid) ? 'Tab:ui' : webPids.has(m.pid) ? 'Tab:web' : 'Tab:other';
      if (type === 'Utility') type = `Utility:${m.serviceName || m.name || '?'}`;
      return { pid: m.pid, type, ws: (m.memory?.workingSetSize ?? 0) / 1024, priv: (m.memory?.privateBytes ?? 0) / 1024, cpuS: m.cpu?.cumulativeCPUUsage ?? null };
    });
  });

async function memory(app) {
  const list = await metrics(app);
  const by = {};
  const privateBy = {};
  const processes = {};
  let total = 0;
  let totalPrivate = 0;
  for (const m of list) {
    by[m.type] = (by[m.type] ?? 0) + m.ws;
    privateBy[m.type] = (privateBy[m.type] ?? 0) + m.priv;
    processes[m.type] = (processes[m.type] ?? 0) + 1;
    total += m.ws;
    totalPrivate += m.priv;
  }
  const round = (o) => Object.fromEntries(Object.entries(o).sort().map(([k, v]) => [k, Math.round(v)]));
  const mainJs = await app.evaluate(() => {
    const mu = process.memoryUsage();
    const r = (b) => Math.round(b / 1048576);
    return { rss: r(mu.rss), heapUsed: r(mu.heapUsed), heapTotal: r(mu.heapTotal), external: r(mu.external), arrayBuffers: r(mu.arrayBuffers) };
  });
  return { totalWS: Math.round(total), totalPrivate: Math.round(totalPrivate), processCount: list.length, workingSetBy: round(by), privateBy: round(privateBy), processes: Object.fromEntries(Object.entries(processes).sort()), mainJs };
}

async function cpuOver(app, seconds) {
  const a = new Map((await metrics(app)).map((m) => [m.pid, m]));
  await sleep(seconds * 1000);
  const b = await metrics(app);
  const by = {};
  let total = 0;
  for (const m of b) {
    const prev = a.get(m.pid);
    if (!prev || m.cpuS == null || prev.cpuS == null) continue;
    const d = m.cpuS - prev.cpuS;
    by[m.type] = (by[m.type] ?? 0) + d;
    total += d;
  }
  const r = (x) => Math.round(x * 1000) / 1000;
  // CPU seconds over the window, and the same as an average percent of one core.
  return { seconds, cpuSeconds: r(total), avgPercentOfOneCore: Math.round((total / seconds) * 1000) / 10, cpuSecondsBy: Object.fromEntries(Object.entries(by).sort().map(([k, v]) => [k, r(v)])) };
}

/** CDP probes of a trusted UI surface: JS heap after GC, and work done over `seconds` idle. */
async function surfaceProbe(app, page, seconds) {
  if (!page) return null;
  const cdp = await app.context().newCDPSession(page);
  await cdp.send('HeapProfiler.collectGarbage').catch(() => undefined);
  const heap = await cdp.send('Runtime.getHeapUsage');
  const dom = await page.evaluate(() => document.getElementsByTagName('*').length);
  await cdp.send('Performance.enable');
  const get = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const a = await get();
  await sleep(seconds * 1000);
  const b = await get();
  await cdp.send('Performance.disable');
  await cdp.detach().catch(() => undefined);
  const d = (k) => Math.round((b[k] - a[k]) * (k.endsWith('Duration') ? 1000 : 1) * 10) / 10;
  return {
    jsHeapUsedMB: Math.round((heap.usedSize / 1048576) * 10) / 10,
    jsHeapTotalMB: Math.round((heap.totalSize / 1048576) * 10) / 10,
    domNodes: dom,
    idle: { seconds, scriptMs: d('ScriptDuration'), taskMs: d('TaskDuration'), layouts: d('LayoutCount'), styleRecalcs: d('RecalcStyleCount') },
  };
}

function dirSize(dir) {
  let all = 0;
  let noMaps = 0;
  const files = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        const n = fs.statSync(p).size;
        all += n;
        if (!p.endsWith('.map')) {
          noMaps += n;
          files[path.relative(dir, p).replaceAll('\\', '/')] = Math.round(n / 1024);
        }
      }
    }
  };
  walk(dir);
  return { totalKB: Math.round(all / 1024), withoutMapsKB: Math.round(noMaps / 1024), filesKB: files };
}

const out = {
  when: new Date().toISOString(), label: args.label || null, app: APP, electron: null, machine: `${os.cpus()[0]?.model} x${os.cpus().length}, ${Math.round(os.totalmem() / 2 ** 30)} GB`,
  firstRun: [], returning: [], firstPagePaint: [], firstRunMedian: {}, returningMedian: {}, firstPagePaintMedianMs: null,
  memoryMB: {}, idle6: null, surfaces: null, snapshots: null, sleepWake: null, outSize: dirSize(path.join(APP, 'out')),
};

const ONLY_PLAIN = 'only-plain' in args;
const ONLY_START = 'only-start' in args;
// ── 1. cold starts ─────────────────────────────────────────────────────────
if (!('skip-start' in args) && !ONLY_PLAIN) {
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
    // Launch with a URL: time from launch to the page's first contentful paint.
    const paintUrl = `${LOCAL}/paint?run=${i}`;
    const wall0 = Date.now();
    h = await launch(h.profile, [paintUrl]);
    const fcpEpoch = await until(() => h.app.evaluate(({ webContents }, u) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL() === u);
      return wc ? wc.executeJavaScript(`(() => { const p = performance.getEntriesByName('first-contentful-paint')[0]; return p ? performance.timeOrigin + p.startTime : null; })()`) : null;
    }, paintUrl), 20000, 50);
    out.firstPagePaint.push(fcpEpoch ? Math.round(fcpEpoch - wall0) : null);
    // The main process's marks for this start, and the page's paint on the same clock.
    const pm = await h.app.evaluate(() => ({ ...globalThis.__formaPerf, timeOrigin: performance.timeOrigin }));
    (out.firstPagePaintMarks ??= []).push({ ...pm, pageFcp: fcpEpoch ? Math.round((fcpEpoch - pm.timeOrigin) * 10) / 10 : null, timeOrigin: undefined });
    await h.app.close();
    log(`start round ${i + 1}/${RUNS}: first ${out.firstRun.at(-1).chromeReadyMs} ms, returning ${out.returning.at(-1).chromeReadyMs} ms, page paint ${out.firstPagePaint.at(-1)} ms`);
  }
  for (const [list, into] of [[out.firstRun, out.firstRunMedian], [out.returning, out.returningMedian]]) {
    const keys = new Set(list.flatMap((r) => Object.keys(r)));
    for (const k of keys) into[k] = median(list.map((r) => r[k]));
  }
  out.firstPagePaintMedianMs = median(out.firstPagePaint);
}

// ── 2 + 3. memory with 1/6/20 tabs, idle, surfaces, sleep ───────────────────
if (!ONLY_PLAIN && !ONLY_START) {
const h = await launch();
out.electron ??= await h.app.evaluate(() => process.versions.electron);
const send = (c) => h.ui.evaluate((x) => window.forma.send(x), c);
const snap = () => h.ui.evaluate(() => window.forma.hello());
const overlayPage = () => h.app.windows().find((w) => w.url().includes('surface=overlay'));
await h.ui.evaluate(() => {
  window.__qaSnaps = 0;
  window.forma.onState(() => { window.__qaSnaps++; });
});
await sleep(4000);
out.memoryMB.start = await memory(h.app);
log('start window', out.memoryMB.start.totalPrivate, 'MB private');

if (!('skip-tabs' in args)) {
  let opened = 0;
  const loadT0 = performance.now();
  for (const n of TAB_STEPS) {
    const snaps0 = await h.ui.evaluate(() => window.__qaSnaps);
    for (; opened < n && opened < URLS.length; opened++) {
      await send({ type: 'tab.new', url: URLS[opened] });
      await sleep(300);
      await until(async () => { const s = await snap(); const t = s.tabs.find((x) => x.id === s.activeTabId); return t && !t.loading; }, 15000, 200);
    }
    const loadSnaps = (await h.ui.evaluate(() => window.__qaSnaps)) - snaps0;
    await sleep(6000);
    const mem = await memory(h.app);
    out.memoryMB[`tabs${n}`] = mem;
    log(`${n} tabs:`, mem.totalPrivate, 'MB private,', mem.processCount, 'processes');
    if (n === 6) {
      // Idle with 6 tabs: the first (quiet) page in front, nothing touched.
      const s = await snap();
      const first = s.tabs.find((t) => t.url.startsWith('https://example.com'));
      if (first) await send({ type: 'tab.activate', id: first.id });
      await sleep(5000);
      const idleSnaps0 = await h.ui.evaluate(() => window.__qaSnaps);
      out.idle6 = await cpuOver(h.app, IDLE_S);
      const idleSnaps = (await h.ui.evaluate(() => window.__qaSnaps)) - idleSnaps0;
      const size = await h.ui.evaluate(async () => JSON.stringify(await window.forma.hello()).length);
      out.snapshots = { whileLoading6: loadSnaps, loadSeconds: Math.round((performance.now() - loadT0) / 1000), idle: idleSnaps, idleSeconds: IDLE_S, bytesWith6Tabs: size };
      log('idle 6 tabs:', out.idle6.cpuSeconds, 'CPU s over', IDLE_S, 's;', idleSnaps, 'snapshots idle');
      out.surfaces = { chrome: await surfaceProbe(h.app, h.ui, 10), overlay: await surfaceProbe(h.app, overlayPage(), 10) };
      log('surfaces:', JSON.stringify(out.surfaces));
    }
  }
  const s = await snap();
  out.snapshots && (out.snapshots.bytesWithAllTabs = JSON.stringify(s).length);
  await send({ type: 'flow.tabs.sleep' }).catch(() => undefined);
  await sleep(4000);
  out.memoryMB.afterSleep = await memory(h.app);
  log('after sleep:', out.memoryMB.afterSleep.totalPrivate, 'MB private');
}

// ── 4. sleep/wake ──────────────────────────────────────────────────────────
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
const webRenderers = async () => (await memory(h.app)).processes['Tab:web'] ?? 0;
const renderersBefore = await webRenderers();
await send({ type: 'tab.new', url: `${LOCAL}/first` });
await sleep(800);
await send({ type: 'flow.tabs.sleep' }).catch(() => undefined);
const asleep = await until(async () => (await snap()).tabs.find((t) => t.id === tabId)?.sleeping, 8000);
await sleep(1500);
const renderersAsleep = await webRenderers();
await send({ type: 'tab.activate', id: tabId });
await until(async () => (await snap()).tabs.find((t) => t.id === tabId && !t.sleeping && !t.loading), 8000);
await sleep(800);
const scrollAfter = await evalInTab('Math.round(window.scrollY)');
const woke = (await snap()).tabs.find((t) => t.id === tabId);
out.sleepWake = { slept: !!asleep, webRenderersBefore: renderersBefore, webRenderersAsleep: renderersAsleep, scrollBefore: 3000, scrollAfterWake: scrollAfter, canGoBackAfterWake: !!woke?.canGoBack };

await h.app.close();
}
server.close();
for (const p of profiles) {
  try {
    fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  } catch {
    /* Chromium may hold files for a moment */
  }
}

// ── 6. memory and idle CPU with no CDP attached (Windows only) ──────────────
// The headline numbers: Playwright's attach keeps background pages "visible" (and their GPU
// tiles and timers alive), so the steps above overstate what background tabs cost.
async function plainRun() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'forma-perf-'));
  const env = { ...process.env, FORMA_USER_DATA: profile, FORMA_DEV_URL: '', FORMA_QA_INACTIVE: '1' };
  const base = [APP, '--enable-features=OverlayScrollbar'];
  const main = spawn(electronPath, base, { cwd: APP, env, stdio: 'ignore' });
  let uiPids = new Set();
  const ps = () => JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command',
    `Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | Select-Object ProcessId,ParentProcessId,CommandLine,KernelModeTime,UserModeTime,PrivatePageCount,WorkingSetSize | ConvertTo-Json -Compress`], { encoding: 'utf8' }) || '[]')
    .filter((p) => p.ProcessId === main.pid || p.ParentProcessId === main.pid)
    .map((p) => {
      const t = /--type=([\w-]+)/.exec(p.CommandLine || '')?.[1] ?? 'browser';
      let kind = t === 'utility' ? `utility:${/--utility-sub-type=([\w.]+)/.exec(p.CommandLine)?.[1] ?? '?'}` : t;
      if (t === 'renderer') kind = uiPids.has(p.ProcessId) ? 'renderer:ui' : 'renderer:web';
      return { pid: p.ProcessId, kind, cpuS: (Number(p.KernelModeTime) + Number(p.UserModeTime)) / 1e7, priv: Number(p.PrivatePageCount) / 1048576, ws: Number(p.WorkingSetSize) / 1048576 };
    });
  const r3 = (x) => Math.round(x * 1000) / 1000;
  const sortR = (o, f) => Object.fromEntries(Object.entries(o).sort().map(([k, v]) => [k, f(v)]));
  const mem = () => {
    const list = ps();
    const privateBy = {};
    const workingSetBy = {};
    const processes = {};
    let priv = 0;
    let ws = 0;
    for (const p of list) {
      privateBy[p.kind] = (privateBy[p.kind] ?? 0) + p.priv;
      workingSetBy[p.kind] = (workingSetBy[p.kind] ?? 0) + p.ws;
      processes[p.kind] = (processes[p.kind] ?? 0) + 1;
      priv += p.priv;
      ws += p.ws;
    }
    return { totalPrivate: Math.round(priv), totalWS: Math.round(ws), processCount: list.length, privateBy: sortR(privateBy, Math.round), workingSetBy: sortR(workingSetBy, Math.round), processes: sortR(processes, (x) => x) };
  };
  const open = async (u) => {
    spawn(electronPath, [...base, u], { cwd: APP, env, stdio: 'ignore' });
    await sleep(4500);
  };
  const res = { note: 'Plain process, no CDP: tabs opened through the single-instance hand-off; renderer:ui = the renderers alive before the first tab.' };
  try {
    await sleep(5000);
    uiPids = new Set(ps().filter((p) => p.kind.startsWith('renderer')).map((p) => p.pid));
    res.start = mem();
    // 6 tabs with example.com opened last, so the quiet page is in front for the idle window.
    const order = [...URLS.slice(1, 6), URLS[0], ...URLS.slice(6)];
    await open(order[0]);
    await sleep(6000);
    res.tabs1 = mem();
    for (const u of order.slice(1, 6)) await open(u);
    await sleep(15000);
    res.tabs6 = mem();
    const a = new Map(ps().map((p) => [p.pid, p]));
    await sleep(IDLE_S * 1000);
    const b = ps();
    const cpuBy = {};
    let cpu = 0;
    for (const p of b) {
      const prev = a.get(p.pid);
      if (!prev) continue;
      cpuBy[p.kind] = (cpuBy[p.kind] ?? 0) + (p.cpuS - prev.cpuS);
      cpu += p.cpuS - prev.cpuS;
    }
    res.idle6 = { seconds: IDLE_S, cpuSeconds: r3(cpu), avgPercentOfOneCore: Math.round((cpu / IDLE_S) * 1000) / 10, cpuSecondsBy: sortR(cpuBy, r3) };
    if (!('skip-20' in args)) {
      for (const u of order.slice(6, 20)) await open(u);
      await sleep(15000);
      res.tabs20 = mem();
      await sleep(45000);
      res.tabs20after60s = mem();
    }
    return res;
  } finally {
    try { execFileSync('taskkill', ['/PID', String(main.pid), '/T'], { stdio: 'ignore' }); } catch { /* already gone */ }
    await sleep(3000);
    try { execFileSync('taskkill', ['/PID', String(main.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* already gone */ }
    await sleep(1000);
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* held */ }
  }
}
if (process.platform === 'win32' && !('skip-plain' in args) && !ONLY_START) {
  out.plain = await plainRun();
  log('plain (no CDP):', JSON.stringify({ start: out.plain.start?.totalPrivate, t1: out.plain.tabs1?.totalPrivate, t6: out.plain.tabs6?.totalPrivate, t20: out.plain.tabs20?.totalPrivate, idleCpuS: out.plain.idle6?.cpuSeconds }));
}

const json = JSON.stringify(out, null, 2);
console.log(json);
if (args.out) fs.writeFileSync(args.out, json);
