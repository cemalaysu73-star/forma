// r6 motion film + frame timings (agent D2). Same walk for both motion sets, so r5 and r6 can be
// put side by side:
//   node scripts/build.mjs && node scripts/qa-r6-film.mjs --set=r6 --out=.qa/r6-motion/r6 [--size=1440x900]
//   node scripts/qa-r6-film.mjs --set=r5 --out=.qa/r6-motion/r5
//   node scripts/qa-r6-film.mjs --set=r6 --perf --tabs=1,6,20 --out=.qa/r6-motion/perf   (no film, timings only)
// Writes film.mp4 (window only: Windows Graphics Capture of the FORMA window by HWND; never the
// screen), moments.json (start/end of every moment in film seconds, plus rAF frame timings in the
// overlay and chrome surfaces), steps.log.
// The window is shown inactive (FORMA_QA_INACTIVE) and never set on top: it does not take focus.
// Needs Playwright + sharp (DEPS) and ffmpeg (FFMPEG).

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const set = args.set === 'r5' ? 'r5' : 'r6';
const out = path.resolve(args.out ?? `.qa/r6-motion/${set}`);
const [W, H] = (args.size ?? '1440x900').split('x').map(Number);
const perfOnly = 'perf' in args;
const only = args.moments ? new Set(args.moments.split(',')) : null;
const deps = process.env.DEPS ?? process.cwd() + '/';
const ffmpeg = process.env.FFMPEG ?? 'ffmpeg';
const require = createRequire(deps.endsWith('/') ? deps : `${deps}/`);
const { _electron } = require('playwright');

const SITES = [
  'https://linear.app/',
  'https://vercel.com/',
  'https://stripe.com/',
  'https://www.apple.com/',
  'https://github.com/',
  'https://en.wikipedia.org/wiki/Bauhaus',
];

fs.mkdirSync(out, { recursive: true });
const logLines = [];
const log = (s) => {
  console.log(s);
  logLines.push(s);
};

const electronPath = createRequire(import.meta.url)('electron');

async function launch() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'forma-r6-'));
  const app = await _electron.launch({
    executablePath: electronPath,
    // CalculateNativeWinOcclusion off: a covered window keeps painting, so it can be filmed under other windows.
    args: ['.', '--enable-features=OverlayScrollbar', '--disable-features=CalculateNativeWinOcclusion'],
    env: { ...process.env, FORMA_USER_DATA: profile, FORMA_DEV_URL: '', FORMA_QA_INACTIVE: '1' },
  });
  await app.firstWindow();
  let ui;
  for (let i = 0; i < 100 && !ui; i++) {
    ui = app.windows().find((p) => p.url().includes('surface=chrome'));
    if (!ui) await new Promise((r) => setTimeout(r, 100));
  }
  await ui.waitForSelector('.app:not(.app--loading)');
  return { app, ui, profile };
}

const { app, ui, profile } = await launch();
const pid = app.process().pid;
log(`electron pid ${pid}, motion set ${set}`);
const main = (fn, arg) => app.evaluate(fn, arg);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const send = (cmd) => ui.evaluate((c) => window.forma.send(c), cmd);
const snap = () => ui.evaluate(() => window.forma.hello());
const errors = [];
ui.on('pageerror', (e) => errors.push(`chrome: ${e.message}`));
ui.on('console', (m) => { if (m.type() === 'error') errors.push(`chrome console: ${m.text()}`); });

const overlay = async () => {
  for (let i = 0; i < 30; i++) {
    const p = app.windows().find((x) => x.url().includes('surface=overlay'));
    if (p) return p;
    await wait(100);
  }
  throw new Error('no overlay page');
};

// ── rAF probe: frame intervals in both surfaces while a moment runs ──
// --trace=<selector>: also record that element's bottom edge every frame (overlay), to tell a motion
// that runs smoothly in the renderer from one that only looks jumpy in the capture.
const traceSel = args.trace ?? '';
const traces = {};
const probeStart = (page) => page.evaluate((sel) => {
  const P = (window.__probe = { t: [], h: [], on: true });
  const loop = (now) => {
    if (!P.on) return;
    P.t.push(now);
    if (sel) {
      const el = document.querySelector(sel);
      P.h.push(el ? Math.round(el.getBoundingClientRect().bottom) : -1);
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}, traceSel).catch(() => {});
const probeStop = (page) => page.evaluate(() => {
  const P = window.__probe;
  if (!P) return [];
  P.on = false;
  return P.h.length ? { t: P.t, h: P.h } : P.t;
}).catch(() => []);
function stats(ts) {
  const d = [];
  for (let i = 1; i < ts.length; i++) d.push(ts[i] - ts[i - 1]);
  if (!d.length) return { frames: 0 };
  const s = [...d].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return {
    frames: d.length,
    median: +q(0.5).toFixed(2),
    p95: +q(0.95).toFixed(2),
    max: +s[s.length - 1].toFixed(2),
    over16_7: d.filter((x) => x > 16.7).length,
    over20: d.filter((x) => x > 20).length,
    over33: d.filter((x) => x > 33.4).length,
  };
}

let t0 = 0;
const moments = [];
async function moment(name, fn, { ov } = {}) {
  if (only && !only.has(name.split(/[@:]/)[0])) return;
  const pages = [ui, ov].filter(Boolean);
  // main's UI thread: a 4 ms timer that records every late tick (a blocked UI thread stalls every
  // view's frames, so this tells main-side stalls from renderer-side ones)
  await main(() => {
    const L = (globalThis.__lag = { at: performance.now(), late: [], h: 0 });
    let last = performance.now();
    L.h = setInterval(() => {
      const now = performance.now();
      if (now - last > 24) L.late.push([+(last - L.at).toFixed(0), +(now - last).toFixed(0)]);
      last = now;
    }, 4);
  });
  await Promise.all(pages.map(probeStart));
  const start = (Date.now() - t0) / 1000;
  const t = Date.now();
  try {
    await fn();
    const end = (Date.now() - t0) / 1000;
    const lag = await main(() => {
      const L = globalThis.__lag;
      clearInterval(L.h);
      return L.late;
    });
    let [c, o] = await Promise.all([probeStop(ui), ov ? probeStop(ov) : Promise.resolve([])]);
    if (c && !Array.isArray(c)) c = c.t;
    if (o && !Array.isArray(o)) {
      traces[name] = o.t.map((t, i) => [+(t - o.t[0]).toFixed(1), o.h[i]]).filter((x, i, a) => i === 0 || x[1] !== a[i - 1][1] || i === a.length - 1);
      o = o.t;
    }
    const m = { name, start: +start.toFixed(2), end: +end.toFixed(2), chrome: stats(c), overlay: stats(o), mainBlocked: lag };
    moments.push(m);
    log(`ok   ${name} (${((Date.now() - t) / 1000).toFixed(1)} s)  chrome ${JSON.stringify(m.chrome)}  overlay ${JSON.stringify(m.overlay)}  main blocked [at ms, for ms] ${JSON.stringify(lag)}`);
  } catch (e) {
    await Promise.all(pages.map(probeStop));
    await main(() => clearInterval(globalThis.__lag?.h)).catch(() => {});
    log(`FAIL ${name}: ${e.message.split('\n')[0]}`);
  }
}

let rec = null;
try {
  const box = await main(({ BrowserWindow }, { W, H }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.unmaximize();
    w.setContentSize(W, H);
    w.center();
    return { hwnd: w.getNativeWindowHandle().readBigUInt64LE(0).toString() };
  }, { W, H });
  await send({ type: 'settings.set', patch: { theme: 'dark', motion: 'full', motionSet: set } });
  const tabCounts = perfOnly ? (args.tabs ?? '1,6,20').split(',').map(Number) : [SITES.length];
  const ov = await overlay();
  ov.on('pageerror', (e) => errors.push(`overlay: ${e.stack ?? e.message}`));
  ov.on('console', (m) => { if (m.type() === 'error') errors.push(`overlay console: ${m.text()}`); });

  if (!perfOnly) {
    for (const url of SITES) {
      await send({ type: 'tab.new', url });
      await wait(600);
    }
    await wait(5000);
    const s0 = await snap();
    const first = s0.tabs.find((t) => t.url.includes('linear.app')) ?? s0.tabs[0];
    await send({ type: 'tab.activate', id: first.id });
    await wait(1500);
    const even = 'crop=trunc(iw/2)*2:trunc(ih/2)*2';
    rec = spawn(ffmpeg, [
      '-y', '-loglevel', 'warning', '-f', 'lavfi',
      '-i', `gfxcapture=hwnd=${box.hwnd}:capture_cursor=0:max_framerate=60,hwdownload,format=bgra,${even},fps=60`,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', path.join(out, 'film.mp4'),
    ], { stdio: ['pipe', 'inherit', 'inherit'] });
    log(`ffmpeg pid ${rec.pid}`);
    await wait(1200);
    t0 = Date.now();
    await walk(ov);
    await wait(600);
  } else {
    t0 = Date.now();
    let open = 0;
    for (const n of tabCounts) {
      while (open < n) {
        await send({ type: 'tab.new', url: SITES[open % SITES.length], background: open > 0 });
        open++;
        await wait(250);
      }
      await wait(6000);
      const s0 = await snap();
      await send({ type: 'tab.activate', id: s0.tabs[0].id });
      await wait(1200);
      log(`── ${n} tabs ──`);
      await walk(ov, `@${n}`);
    }
  }
  log(`film length ≈ ${((Date.now() - t0) / 1000).toFixed(1)} s`);
} finally {
  if (rec) {
    rec.stdin.write('q');
    if (rec.exitCode === null) await new Promise((r) => { rec.on('close', r); setTimeout(r, 15000); });
  }
  await app.close().catch(() => {});
  try { process.kill(pid); } catch { /* already gone */ }
  fs.rmSync(profile, { recursive: true, force: true });
}

async function walk(ov, tag = '') {
  const tabs = async () => (await snap()).tabs;
  const nextTab = async (d) => {
    const s = await snap();
    const list = s.tabs.filter((t) => t.spaceId === s.activeSpaceId);
    const i = list.findIndex((t) => t.id === s.activeTabId);
    return list[(i + d + list.length) % list.length];
  };

  // Tab switching (the same path as Ctrl+Tab / Ctrl+Shift+Tab: tab.activate from trusted UI)
  await moment(`switch${tag}`, async () => {
    for (const d of [1, 1, -1]) {
      const t = await nextTab(d);
      if (t) await send({ type: 'tab.activate', id: t.id });
      await wait(900);
    }
  }, { ov });

  // Palette: open, type (re-rank), choose an open tab
  await moment(`palette${tag}`, async () => {
    await send({ type: 'palette.open', mode: 'current' });
    await wait(600);
    await ov.keyboard.type('st', { delay: 110 });
    await wait(500);
    await ov.keyboard.press('Backspace');
    await wait(300);
    await ov.keyboard.type('tripe', { delay: 70 });
    await wait(500);
    await ov.keyboard.press('ArrowDown');
    await wait(250);
    await ov.keyboard.press('ArrowUp');
    await wait(300);
    await ov.keyboard.press('Enter');
    await wait(1300);
  }, { ov });

  // Deck: open, scrub with the wheel (momentum, rubber band at the start), choose
  await moment(`deck${tag}`, async () => {
    await send({ type: 'island.open', surface: 'deck' });
    await wait(1000);
    const vw = W / 2;
    await ov.mouse.move(vw, H / 2);
    for (let i = 0; i < 6; i++) {
      await ov.mouse.wheel(0, -120);
      await wait(30);
    }
    await wait(700);
    for (let i = 0; i < 3; i++) {
      await ov.keyboard.press('ArrowRight');
      await wait(260);
    }
    await wait(300);
    await ov.keyboard.press('Enter');
    await wait(1500);
  }, { ov });

  // Shield: open, scroll, close
  await moment(`shield${tag}`, async () => {
    await send({ type: 'island.open', surface: 'shield' });
    await wait(1400);
    await ov.mouse.wheel(0, 300);
    await wait(700);
    await ov.keyboard.press('Escape');
    await wait(1100);
  }, { ov });

  // Studio satellites + inspector
  await moment(`studio${tag}`, async () => {
    const grip = await ui.locator('.sdock-grip').boundingBox();
    if (!grip) throw new Error('no grip');
    await ui.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2, { steps: 6 });
    await wait(900);
    await send({ type: 'studio.tool', tool: 'inspect' });
    await wait(700);
    await ov.mouse.move(380, 260, { steps: 8 });
    await wait(450);
    await ov.mouse.move(700, 420, { steps: 8 });
    await wait(450);
    await ov.mouse.move(520, 330, { steps: 8 });
    await wait(400);
    await ov.mouse.click(520, 330);
    await wait(1000);
    await ov.keyboard.press('Escape');
    await ov.keyboard.press('Escape');
    await wait(900);
    await ui.mouse.move(W / 2, H - 40);
    await wait(900);
  }, { ov });

  // Page load life in the capsule
  await moment(`load${tag}`, async () => {
    const s = await snap();
    await send({ type: 'tab.reload', id: s.activeTabId });
    await wait(3200);
  }, { ov });
  void tabs;
}

fs.writeFileSync(path.join(out, 'moments.json'), JSON.stringify({ set, size: [W, H], moments, traces }, null, 2));
if (errors.length) log(`errors:\n  ${errors.join('\n  ')}`);
fs.writeFileSync(path.join(out, 'steps.log'), logLines.join('\n') + '\n');
console.log('wrote', out);
