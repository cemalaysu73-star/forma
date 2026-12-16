// Motion QA for FORMA.
//
//   node scripts/qa-motion.mjs --tokens
//       Regenerates the spring tokens in src/renderer/styles/tokens.css from SPRINGS.
//   node scripts/qa-motion.mjs [--out=.qa/motion] [--theme=dark] [--scale=1] [--only=tabs,palette,...]
//       Launches the real built app (throwaway profile), drives interactions and records
//       (a) every frame's geometry of the moving elements, sampled in the page by rAF, and
//       (b) a screencast of the surface, written as numbered PNG frames plus a contact sheet.
//       Prints a report: per-frame jumps, overshoot, settle time, layers left behind.
// Playwright and sharp come from DEPS (default: the current folder), as in qa-shot.mjs.

import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const root = path.resolve(import.meta.dirname, '..');

if ('tokens' in args) {
  const { SPRINGS, springEasing } = await import(pathToFileURL(path.join(root, 'src/renderer/lib/spring.ts')).href);
  const file = path.join(root, 'src/renderer/styles/tokens.css');
  const css = fs.readFileSync(file, 'utf8');
  const eol = css.includes('\r\n') ? '\r\n' : '\n';
  const lines = Object.entries(SPRINGS).map(([k, p]) => {
    const e = springEasing(p);
    return `  --spring-${k}: ${e.easing};${eol}  --spring-${k}-ms: ${e.ms}ms;`;
  });
  const out = css.replace(/(\/\* @spring-tokens:start \*\/)[\s\S]*?(\s*\/\* @spring-tokens:end \*\/)/, `$1${eol}${lines.join(eol)}$2`);
  fs.writeFileSync(file, out);
  console.log('spring tokens written:', Object.keys(SPRINGS).join(', '));
  process.exit(0);
}

// ── app run ────────────────────────────────────────────────────────────────

const out = path.resolve(args.out ?? '.qa/motion');
const theme = args.theme ?? 'dark';
const scale = args.scale ?? '1';
const only = args.only ? new Set(args.only.split(',')) : null;
const deps = process.env.DEPS ?? process.cwd() + '/';
const req = createRequire(deps.endsWith('/') ? deps : `${deps}/`);
const { _electron } = req('playwright');
const sharp = req('sharp');
const http = await import('node:http');

fs.mkdirSync(out, { recursive: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'forma-motion-'));

// Local pages with distinct titles, so no scenario depends on the network.
const server = http.createServer((q, r) => {
  // /slow/<name>?kb=N&ms=M : a download that trickles N KB over about M ms
  const slow = /^\/slow\/([^?]+)\?kb=(\d+)&ms=(\d+)/.exec(q.url);
  if (slow) {
    const kb = Number(slow[2]), ms = Number(slow[3]), step = 40;
    const chunks = Math.max(1, Math.round(ms / step));
    const size = kb * 1024, per = Math.ceil(size / chunks);
    r.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': size, 'content-disposition': `attachment; filename="${slow[1]}"` });
    let sent = 0;
    const t = setInterval(() => {
      const n = Math.min(per, size - sent);
      if (n <= 0 || r.destroyed) { clearInterval(t); r.end(); return; }
      r.write(Buffer.alloc(n, 120));
      sent += n;
    }, step);
    q.on('close', () => clearInterval(t));
    return;
  }
  const n = decodeURIComponent(q.url.slice(1)) || 'page';
  r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  r.end(`<!doctype html><title>${n}</title><body style="font:16px system-ui;padding:40px;background:#fafafa">${n}</body>`);
});
await new Promise((res) => server.listen(0, '127.0.0.1', res));
const base = `http://127.0.0.1:${server.address().port}`;

const electronPath = createRequire(import.meta.url)('electron');
const app = await _electron.launch({
  executablePath: electronPath,
  args: ['.', `--force-device-scale-factor=${scale}`],
  env: { ...process.env, FORMA_USER_DATA: profile, FORMA_DEV_URL: '' },
});
// Every webContents is a "window" to Playwright (chrome surface, overlay, tabs) and which one
// comes first varies: wait for the chrome surface itself.
await app.firstWindow();
let ui = null;
for (let t0 = Date.now(); !ui; ) {
  for (const p of app.windows()) {
    if (p.url().includes("surface=chrome") && (await p.$('.app').catch(() => null))) ui = p;
  }
  if (!ui) {
    if (Date.now() - t0 > 30000) throw new Error('chrome surface not found: ' + app.windows().map((p) => p.url()).join(', '));
    await new Promise((r) => setTimeout(r, 200));
  }
}
for (let i = 0; ; i++) {
  // out/ may be rebuilt by another session while this run starts; a reload recovers.
  try { await ui.waitForSelector('.app:not(.app--loading)', { timeout: 8000 }); break; } catch (e) { if (i > 2) throw e; await ui.reload(); }
}
await app.evaluate(async ({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows()[0];
  w.unmaximize();
  w.setContentSize(1440, 900);
  w.center();
  w.focus();
});
const send = (page, cmd) => page.evaluate((c) => window.forma.send(c), cmd);
const snap = () => ui.evaluate(() => window.forma.hello());
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
await send(ui, { type: 'settings.set', patch: { theme, httpsFirst: false, motion: args.motion ?? 'full' } });
await wait(400);

// In-page frame recorder: geometry and opacity of every tracked element, each frame.
const RECORDER = `(() => {
  if (window.__rec) return;
  window.__rec = {
    start(sel) {
      const frames = [];
      let on = true;
      const t0 = performance.now();
      const tick = (now) => {
        if (!on) return;
        const f = { t: Math.round((now - t0) * 10) / 10, els: {} };
        for (const [name, q] of Object.entries(sel)) {
          document.querySelectorAll(q).forEach((el, i) => {
            const r = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            const id = el.dataset.row || el.dataset.index || el.id || name + i;
            f.els[name + ':' + id] = { y: Math.round(r.top * 100) / 100, x: Math.round(r.left * 100) / 100, h: Math.round(r.height * 100) / 100, w: Math.round(r.width * 100) / 100, o: +cs.opacity, clip: el.style.clipPath || '' };
          });
        }
        frames.push(f);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      this.stop = () => { on = false; return frames; };
    },
  };
})()`;

async function screencast(page, name) {
  const cdp = await page.context().newCDPSession(page);
  const frames = [];
  cdp.on('Page.screencastFrame', async (f) => {
    frames.push({ t: f.metadata.timestamp, data: f.data });
    try { await cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }); } catch {}
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, everyNthFrame: 1 });
  return async (crop) => {
    await cdp.send('Page.stopScreencast');
    await cdp.detach().catch(() => {});
    const dir = path.join(out, name);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const t0 = frames[0]?.t ?? 0;
    const tiles = [];
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      const raw = Buffer.from(f.data, 'base64');
      let img = sharp(raw);
      if (crop) {
        // the overlay view changes size with what it shows: clamp the crop to each frame
        const m = await sharp(raw).metadata();
        const c = { left: Math.min(crop.left, m.width - 1), top: Math.min(crop.top, m.height - 1) };
        img = img.extract({ ...c, width: Math.min(crop.width, m.width - c.left), height: Math.min(crop.height, m.height - c.top) });
      }
      const buf = await img.png().toBuffer();
      const ms = Math.round((f.t - t0) * 1000);
      fs.writeFileSync(path.join(dir, `${String(i).padStart(3, '0')}-${ms}ms.png`), buf);
      tiles.push({ buf, ms });
    }
    if (tiles.length) {
      const meta = await sharp(tiles[0].buf).metadata();
      const cols = Math.min(12, tiles.length);
      const rows = Math.ceil(tiles.length / cols);
      const W = meta.width, H = meta.height, lab = 16;
      const comps = [];
      for (const t of tiles) {
        const m = await sharp(t.buf).metadata();
        if (m.width !== W || m.height !== H) t.buf = await sharp(t.buf).resize(W, H, { fit: 'contain', background: '#808080' }).png().toBuffer();
      }
      tiles.forEach((t, i) => {
        const x = (i % cols) * (W + 4), y = Math.floor(i / cols) * (H + lab + 4);
        comps.push({ input: t.buf, left: x, top: y + lab });
        comps.push({ input: Buffer.from(`<svg width="${W}" height="${lab}"><text x="2" y="12" font-family="monospace" font-size="11" fill="#e33">${i} · ${t.ms}ms</text></svg>`), left: x, top: y });
      });
      await sharp({ create: { width: cols * (W + 4), height: rows * (H + lab + 4), channels: 4, background: '#808080' } })
        .composite(comps).png().toFile(path.join(out, `${name}--sheet.png`));
    }
    return frames.length;
  };
}

/** Record an interaction: frames of geometry plus a screencast; returns an analysis. */
async function record(page, name, sel, act, { ms = 700, crop } = {}) {
  const T = Date.now();
  await page.evaluate(RECORDER);
  const stopCast = await screencast(page, name);
  await page.evaluate((s) => window.__rec.start(s), sel);
  await act();
  await page.waitForTimeout(ms);
  const frames = await page.evaluate(() => window.__rec.stop());
  const n = await stopCast(crop);
  fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify(frames));
  const res = analyse(name, frames, n);
  console.log(`  (${name} took ${Date.now() - T} ms)`);
  return res;
}

function analyse(name, frames, shots) {
  const series = new Map();
  frames.forEach((f, i) => {
    for (const [k, v] of Object.entries(f.els)) {
      if (!series.has(k)) series.set(k, []);
      series.get(k).push({ i, t: f.t, ...v });
    }
  });
  const gaps = frames.slice(1).map((f, i) => f.t - frames[i].t);
  const long = gaps.filter((g) => g > 25).length;
  const lines = [`${name}: ${frames.length} frames over ${Math.round(frames.at(-1)?.t ?? 0)} ms, ${shots} screencast frames, frame gaps > 25 ms: ${long} (max ${Math.round(Math.max(0, ...gaps))} ms)`];
  for (const [k, s] of series) {
    let maxDy = 0, maxDo = 0, moved = false, lastMove = 0;
    for (let i = 1; i < s.length; i++) {
      const dy = Math.abs(s[i].y - s[i - 1].y), dop = Math.abs(s[i].o - s[i - 1].o);
      if (s[i].i !== s[i - 1].i + 1) continue;
      if (dy > 0.05 || dop > 0.002 || s[i].x !== s[i - 1].x) { moved = true; lastMove = s[i].t; }
      maxDy = Math.max(maxDy, dy);
      maxDo = Math.max(maxDo, dop);
    }
    if (!moved) continue;
    const ys = s.map((p) => p.y);
    lines.push(`  ${k.padEnd(34)} y ${ys[0].toFixed(1)} → ${ys.at(-1).toFixed(1)} (min ${Math.min(...ys).toFixed(1)}, max ${Math.max(...ys).toFixed(1)})  max Δy/frame ${maxDy.toFixed(2)}  max Δo/frame ${maxDo.toFixed(3)}  o ${s[0].o.toFixed(2)}→${s.at(-1).o.toFixed(2)}  settled at ${Math.round(lastMove)} ms`);
  }
  console.log(lines.join('\n'));
  fs.appendFileSync(path.join(out, 'report.txt'), lines.join('\n') + '\n');
  return lines;
}

const SIDEBAR = { left: 0, top: 0, width: 272, height: 520 };
const ROWS = { row: '.tabs:not(.tabs--ghost) [data-row]', ind: '.tabs:not(.tabs--ghost) [data-indicator]' };
const want = (k) => !only || only.has(k);
const tabsInSpace = async () => {
  const s = await snap();
  const inSpace = s.tabs.filter((t) => t.spaceId === s.activeSpaceId);
  return [...inSpace.filter((t) => t.pinned), ...inSpace.filter((t) => !t.pinned)];
};
async function scene(name, fn) {
  const t = Date.now();
  try {
    await Promise.race([fn(), new Promise((_, rej) => setTimeout(() => rej(new Error('timed out after 60 s')), 60000))]);
  } catch (e) {
    const line = `!! ${name} failed: ${e.message.split('\n')[0]}`;
    console.log(line);
    fs.appendFileSync(path.join(out, 'report.txt'), line + '\n');
  }
  console.log(`== ${name} ${Date.now() - t} ms`);
}
fs.writeFileSync(path.join(out, 'report.txt'), `motion QA ${new Date().toISOString()} theme=${theme} scale=${scale}\n`);

try {
  for (const n of ['Brief', 'Moodboard', 'Type specimen', 'Grid notes']) {
    await send(ui, { type: 'tab.new', url: `${base}/${encodeURIComponent(n)}` });
    await wait(350);
  }
  await wait(800);

  if (want('open')) await scene('open', async () => {
    await record(ui, 'tab-open', ROWS, () => send(ui, { type: 'tab.new', url: `${base}/${encodeURIComponent('A very long title for a page that keeps going well past the edge')}` }), { crop: SIDEBAR });
  });
  if (want('activate')) await scene('activate', async () => {
    const t = await tabsInSpace();
    await record(ui, 'tab-activate', ROWS, () => send(ui, { type: 'tab.activate', id: t.at(-1).id }), { crop: SIDEBAR });
    await record(ui, 'tab-activate-interrupt', ROWS, async () => {
      await send(ui, { type: 'tab.activate', id: t[0].id });
      await wait(70);
      await send(ui, { type: 'tab.activate', id: t[2].id });
    }, { crop: SIDEBAR });
  });
  if (want('close')) await scene('close', async () => {
    const t = await tabsInSpace();
    await record(ui, 'tab-close', ROWS, () => send(ui, { type: 'tab.close', id: t[1].id }), { crop: SIDEBAR });
    const t2 = await tabsInSpace();
    const s = await snap();
    await record(ui, 'tab-close-active', ROWS, () => send(ui, { type: 'tab.close', id: s.activeTabId }), { crop: SIDEBAR });
    void t2;
  });
  if (want('pin')) await scene('pin', async () => {
    const t = await tabsInSpace();
    await record(ui, 'tab-pin', { ...ROWS, label: '.tabs:not(.tabs--ghost) .group-label' }, () => send(ui, { type: 'tab.pin', id: t[2].id, pinned: true }), { crop: SIDEBAR, ms: 800 });
  });
  if (want('drag')) await scene('drag', async () => {
    const t = await tabsInSpace();
    const rest = t.filter((x) => !x.pinned);
    const box = await ui.locator(`[data-row="${rest[0].id}"] .tab-row`).boundingBox();
    await record(ui, 'tab-drag', ROWS, async () => {
      const x = box.x + 80, y0 = box.y + box.height / 2;
      await ui.mouse.move(x, y0);
      await ui.mouse.down();
      for (let i = 1; i <= 14; i++) { await ui.mouse.move(x, y0 + i * 6); await ui.waitForTimeout(16); }
      for (let i = 1; i <= 5; i++) { await ui.mouse.move(x, y0 + 84 - i * 5); await ui.waitForTimeout(16); }
      for (let i = 1; i <= 6; i++) { await ui.mouse.move(x, y0 + 59 + i * 4); await ui.waitForTimeout(16); }
      await ui.mouse.up();
    }, { crop: SIDEBAR, ms: 900 });
  });
  if (want('space')) await scene('space', async () => {
    await send(ui, { type: 'space.create', name: 'Client' });
    await wait(600);
    await send(ui, { type: 'tab.new', url: `${base}/Client%20brief` });
    await wait(700);
    const s = await snap();
    const [a, b] = s.spaces;
    await record(ui, 'space-back', { ...ROWS, list: '.tabs', ghost: '.tabs--ghost', glyph: '.space svg' }, () => send(ui, { type: 'space.switch', id: a.id }), { crop: { left: 0, top: 0, width: 272, height: 900 } });
    await record(ui, 'space-forward', { ...ROWS, list: '.tabs', ghost: '.tabs--ghost', glyph: '.space svg' }, () => send(ui, { type: 'space.switch', id: b.id }), { crop: { left: 0, top: 0, width: 272, height: 900 } });
    await send(ui, { type: 'space.switch', id: a.id });
    await wait(500);
  });
  if (want('palette')) await scene('palette', async () => {
    const overlay = () => app.windows().find((p) => p.url().includes('surface=overlay'));
    const ov = overlay();
    const PAL = { panel: '.palette', field: '.pal-field', list: '.pal-list', foot: '.pal-foot', hl: '.pal-hl', scrim: '.palette-scrim' };
    await ov.evaluate(RECORDER);
    await record(ov, 'palette-open', PAL, () => send(ui, { type: 'palette.open', mode: 'command' }), { ms: 600 });
    await record(ov, 'palette-move', PAL, async () => {
      for (let i = 0; i < 4; i++) { await ov.keyboard.press('ArrowDown'); await ov.waitForTimeout(45); }
      await ov.waitForTimeout(250);
      await ov.keyboard.press('ArrowUp');
    }, { ms: 500 });
    await record(ov, 'palette-type', PAL, async () => {
      await ov.keyboard.type('bri', { delay: 70 });
      await ov.waitForTimeout(300);
      await ov.keyboard.press('Backspace');
      await ov.keyboard.press('Backspace');
      await ov.keyboard.press('Backspace');
    }, { ms: 600 });
    await record(ov, 'palette-close', PAL, () => ov.keyboard.press('Escape'), { ms: 400 });
    await wait(300);
  });
  if (want('find')) await scene('find', async () => {
    // Ctrl+F reaches main's before-input-event only from a real keyboard: emit what main emits.
    const t = await tabsInSpace();
    if (t[0]) await send(ui, { type: 'tab.activate', id: t[0].id });
    await wait(400);
    const crop = { left: 0, top: 0, width: 272, height: 140 };
    const sel = { find: '.find', addr: '.address', part: '.find > *' };
    await record(ui, 'find-open', sel, () => app.evaluate(({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('forma:event', { type: 'find:open' });
    }), { crop, ms: 450 });
    await record(ui, 'find-type', sel, async () => {
      await ui.focus('.find-input');
      await ui.keyboard.type('zzqx', { delay: 60 });
      await wait(250);
      for (let i = 0; i < 4; i++) await ui.keyboard.press('Backspace');
      await ui.keyboard.type('brief', { delay: 40 });
    }, { crop, ms: 500 });
    await record(ui, 'find-close', sel, () => ui.keyboard.press('Escape'), { crop, ms: 400 });
  });
  if (want('start')) await scene('start', async () => {
    // the start page: close every tab in a fresh space
    await send(ui, { type: 'space.create', name: 'Empty' });
    await wait(500);
    // The arrival plays once per renderer load, so it is recorded across a reload: the geometry
    // recorder is installed as an init script (it starts at document start), the screencast
    // is attached again as soon as the new document commits.
    const sel = { body: '.start > *', mark: '.mark-sweep', rule: '.start-grid', focus: '.start-focus' };
    await ui.addInitScript(`${RECORDER}; addEventListener('DOMContentLoaded', () => window.__rec.start(${JSON.stringify(sel)}));`);
    await ui.reload({ waitUntil: 'commit' });
    const stopCast = await screencast(ui, 'start-arrival');
    await ui.waitForSelector('.start', { timeout: 8000 });
    await wait(1100);
    const frames = await ui.evaluate(() => window.__rec.stop());
    const n = await stopCast();
    fs.writeFileSync(path.join(out, 'start-arrival.json'), JSON.stringify(frames));
    analyse('start-arrival', frames, n);
  });
  if (want('micro')) await scene('micro', async () => {
    // Pointer states are real (CDP mouse events reach :hover and :active).
    const at = async (q) => {
      const b = await ui.locator(q).first().boundingBox();
      return b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : null;
    };
    await ui.mouse.move(700, 450);
    await wait(300);
    const foot = { left: 0, top: 820, width: 272, height: 80 };
    const idle = await at(".space[aria-selected='false']");
    if (idle) {
      await record(ui, 'micro-space-hover', { glyph: '.space svg' }, async () => {
        await ui.mouse.move(idle.x, idle.y, { steps: 2 });
        await wait(350);
        await ui.mouse.move(idle.x + 140, idle.y - 200, { steps: 2 });
      }, { crop: foot, ms: 450 });
    }
    const top = { left: 0, top: 0, width: 272, height: 200 };
    const plus = await at('.tab-row.new-tab');
    if (plus) {
      await record(ui, 'micro-newtab-hover', { plus: '.tab-row.new-tab svg' }, async () => {
        await ui.mouse.move(plus.x, plus.y, { steps: 2 });
        await wait(300);
        await ui.mouse.move(700, 450);
      }, { crop: top, ms: 400 });
    }
    const addr = await at('.address-main');
    if (addr) {
      await record(ui, 'micro-address-press', { addr: '.address' }, async () => {
        await ui.mouse.move(addr.x, addr.y);
        await ui.mouse.down();
        await wait(160);
        await ui.mouse.move(addr.x + 400, addr.y + 300); // leave before release: no palette
        await ui.mouse.up();
      }, { crop: top, ms: 350 });
    }
    await record(ui, 'micro-focus', { addr: '.address' }, async () => {
      // a key first, so programmatic focus counts as keyboard focus (:focus-visible)
      await ui.keyboard.press('Shift');
      await ui.evaluate(() => document.querySelector('.address-main')?.focus());
      await wait(250);
      await ui.evaluate(() => document.querySelector('.tabs .tab-row[tabindex="0"]')?.focus());
    }, { crop: top, ms: 350 });
  });
  if (want('peek')) await scene('peek', async () => {
    await send(ui, { type: 'tab.new', url: `${base}/peek-host` });
    await wait(900);
    const ov = app.windows().find((p) => p.url().includes('surface=overlay'));
    const sel = { scrim: '.peek-scrim', sheet: '.peek-sheet', head: '.peek-head', mark: '.peek-mark' };
    await record(ov, 'peek-open', sel, () => send(ui, { type: 'peek.open', url: `${base}/peeked` }), { ms: 600, crop: { left: 0, top: 0, width: 1160, height: 860 } });
    await record(ov, 'peek-close', sel, () => send(ui, { type: 'peek.close' }), { ms: 400, crop: { left: 0, top: 0, width: 1160, height: 860 } });
  });
  if (want('pages')) await scene('pages', async () => {
    // Internal pages: stills (named by theme and scale) plus recordings of their motion.
    const tag = `${theme}-${scale}x`;
    const still = async (name) => {
      await wait(450);
      await ui.screenshot({ path: path.join(out, `page-${name}-${tag}.png`) });
    };
    for (const t of ['Moodboard references', 'Grid systems — notes', 'Type specimen', 'Colour study']) {
      await send(ui, { type: 'tab.new', url: `${base}/${encodeURIComponent(t)}`, background: true });
      await wait(120);
    }
    await wait(800);
    // Settings: arrival, scrolled with a pinned title, search with marks
    await send(ui, { type: 'tab.new', url: 'forma://settings' });
    await wait(300);
    await record(ui, 'settings-open', { stamp: '.phead-stamp', rule: '.phead-rule', ind: '.nav-ind' }, () => wait(10), { ms: 500 });
    await still('settings');
    await record(ui, 'settings-scroll', { ind: '.nav-ind', title: '.sec-title' }, async () => {
      await ui.mouse.move(900, 500);
      for (let i = 0; i < 10; i++) { await ui.mouse.wheel(0, 160); await wait(40); }
    }, { ms: 600 });
    await still('settings-scrolled');
    await record(ui, 'settings-jump', { ind: '.nav-ind' }, () => ui.locator('.nav-item').nth(2).click(), { ms: 700 });
    await ui.locator('.settings-nav input[type=search]').fill('track');
    await still('settings-search');
    await ui.locator('.settings-nav input[type=search]').fill('zzqx');
    await still('settings-search-empty');
    await ui.locator('.settings-nav input[type=search]').fill('');
    // History: days, search, keyboard, delete + undo
    await send(ui, { type: 'tab.new', url: 'forma://history' });
    await wait(600);
    await still('history');
    await ui.keyboard.press('ArrowDown');
    await ui.keyboard.press('ArrowDown');
    await still('history-focus');
    await record(ui, 'history-delete', { row: '.hitem', bar: '.undo-bar' }, () => ui.keyboard.press('Delete'), { ms: 500 });
    await still('history-undo');
    await ui.keyboard.press('Control+z');
    await wait(200);
    await ui.locator('.hist input[type=search]').fill('grid');
    await still('history-search');
    await ui.locator('.hist input[type=search]').fill('zzqx');
    await still('history-empty-search');
    await ui.locator('.hist input[type=search]').fill('');
    // Downloads: empty, then a live one, then finished
    await send(ui, { type: 'tab.new', url: 'forma://downloads' });
    await wait(500);
    await still('downloads-empty');
    // Files land in the real Downloads folder: every QA file is named forma-qa-*, a long one is
    // cancelled (nothing kept) and a tiny one finishes. Delete forma-qa-* afterwards.
    const openDownloads = async () => {
      const t = (await snap()).tabs.find((x) => x.url === 'forma://downloads');
      if (t) await send(ui, { type: 'tab.activate', id: t.id });
    };
    await send(ui, { type: 'tab.new', url: `${base}/slow/forma-qa-tiny.txt?kb=40&ms=200`, background: true });
    await wait(800);
    await send(ui, { type: 'tab.new', url: `${base}/slow/forma-qa-specimen.zip?kb=40000&ms=60000`, background: true });
    await wait(400);
    await openDownloads();
    await wait(1500);
    await record(ui, 'downloads-live', { pct: '.dl-pct', fill: '.dl-bar-fill' }, () => wait(10), { ms: 1500 });
    await still('downloads-live');
    const live = (await snap()).downloads?.find((x) => x.state === 'progressing');
    if (live) {
      await send(ui, { type: 'download.pause', id: live.id, paused: true });
      await still('downloads-paused');
      await send(ui, { type: 'download.cancel', id: live.id });
      await wait(300);
      await still('downloads-cancelled');
    }
    // Library (empty in a fresh profile) and a connection error panel
    await send(ui, { type: 'tab.new', page: 'library' });
    await wait(600);
    await still('library-empty');
    await send(ui, { type: 'tab.new', url: 'http://127.0.0.1:9/' });
    await wait(1500);
    await still('error-panel');
  });
  if (want('many')) await scene('many', async () => {
    const N = Number(args.many ?? 120);
    for (let i = 0; i < N; i++) await send(ui, { type: 'tab.new', url: `${base}/many-${i}`, background: true });
    await wait(4000);
    await record(ui, 'many-open', { ind: ROWS.ind }, () => send(ui, { type: 'tab.new', url: `${base}/many-new` }), { crop: SIDEBAR, ms: 600 });
    const t = await tabsInSpace();
    await record(ui, 'many-activate', { ind: ROWS.ind }, () => send(ui, { type: 'tab.activate', id: t[5].id }), { crop: SIDEBAR, ms: 500 });
    await record(ui, 'many-scroll', { ind: ROWS.ind }, async () => {
      await ui.mouse.move(120, 400);
      for (let i = 0; i < 20; i++) { await ui.mouse.wheel(0, 120); await ui.waitForTimeout(16); }
    }, { crop: SIDEBAR, ms: 400 });
  });
} finally {
  await app.close();
  server.close();
  fs.rmSync(profile, { recursive: true, force: true });
}
