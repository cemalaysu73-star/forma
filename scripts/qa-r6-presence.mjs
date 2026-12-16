// r6 presence QA (D1): every capsule style on real sites, dark and light, at one scale per run.
// Composites come from webContents.capturePage only (chrome surface + page view + overlay), never
// from the screen. The window is shown without activation and parked off screen, so it never takes
// focus or covers anything; occlusion tracking is off so it keeps painting there.
//   node scripts/build.mjs && node scripts/qa-r6-presence.mjs --out=.qa/r6-presence [--scale=1.25] [--styles=ada,graphite]
//   [--themes=dark,light] [--sites=linear,github] [--states] [--film]
// Writes <out>/<style>/<site>--<theme>--<scale>x.png, 100 % capsule crops (<...>--cap.png),
// state shots (--states) and, with --film, one window-only film per style (ffmpeg gfxcapture on the
// FORMA window's own handle). Needs Playwright + sharp (DEPS) and ffmpeg.

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, ...v] = a.replace(/^--/, '').split('='); return [k, v.length ? v.join('=') : true]; }));
const out = path.resolve(args.out ?? '.qa/r6-presence');
const scale = String(args.scale ?? '1');
const [W, H] = String(args.size ?? '1440x900').split('x').map(Number);
const deps = process.env.DEPS ?? process.cwd() + '/';
const require = createRequire(deps.endsWith('/') ? deps : `${deps}/`);
const { _electron } = require('playwright');
const sharp = require('sharp');

const ALL_SITES = {
  linear: 'https://linear.app/',
  vercel: 'https://vercel.com/',
  wikipedia: 'https://en.wikipedia.org/wiki/Bauhaus',
  github: 'https://github.com/',
  stripe: 'https://stripe.com/',
  apple: 'https://www.apple.com/',
};
const pick = (v, all) => (v ? String(v).split(',') : all);
const STYLES = pick(args.styles, ['ada', 'graphite', 'lit', 'glass']);
const THEMES = pick(args.themes, ['dark', 'light']);
const SITES = pick(args.sites, Object.keys(ALL_SITES));

fs.mkdirSync(out, { recursive: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'forma-r6p-'));
const electronPath = createRequire(import.meta.url)('electron');
const app = await _electron.launch({
  executablePath: electronPath,
  args: ['.', '--enable-features=OverlayScrollbar', '--disable-features=CalculateNativeWinOcclusion', `--force-device-scale-factor=${scale}`],
  env: { ...process.env, FORMA_USER_DATA: profile, FORMA_DEV_URL: '' },
});
const main = (fn, arg) => app.evaluate(fn, arg);
// Never take focus: show() becomes showInactive() before the first window is ready to show.
await main(({ BrowserWindow }) => {
  BrowserWindow.prototype.show = function () { this.showInactive(); };
  BrowserWindow.prototype.focus = function () {};
  BrowserWindow.prototype.moveTop = function () {};
});
await app.firstWindow();
let ui;
for (let i = 0; i < 100 && !ui; i++) {
  ui = app.windows().find((p) => p.url().includes('surface=chrome'));
  if (!ui) await new Promise((r) => setTimeout(r, 100));
}
if (!ui) throw new Error('chrome surface not found');
await ui.waitForSelector('.app:not(.app--loading)');
const errors = [];
ui.on('pageerror', (e) => errors.push(`chrome: ${e.message}`));
ui.on('console', (m) => { if (m.type() === 'error') errors.push(`chrome console: ${m.text()}`); });

const park = () => main(({ BrowserWindow }, { W, H }) => {
  for (const w of BrowserWindow.getAllWindows()) {
    w.unmaximize();
    w.setContentSize(W, H);
    w.setPosition(-W - 400, 40); // off every screen: never covers the owner's work
    w.setSkipTaskbar(true);
  }
}, { W, H });
await park();
const wait = (ms) => ui.waitForTimeout(ms);
// Nothing may hang a run: every step races a timeout, logs and moves on.
const within = (ms, p, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout ${ms} ms: ${what}`)), ms))]);
const send = (cmd) => within(15000, ui.evaluate((c) => window.forma.send(c), cmd), cmd.type).catch((e) => console.log('skip', e.message));
const snap = () => ui.evaluate(() => window.forma.hello());

async function composite(page = ui) {
  const radius = 0;
  const title = await page.evaluate(() => document.title);
  // The window to shoot is the one whose chrome is `page` (a marker, not "first visible").
  const mark = `qa-${Math.random().toString(36).slice(2)}`;
  await page.evaluate((m) => { window.__qaMark = m; }, mark);
  const layers = await main(async ({ BrowserWindow }, { radius, mark }) => {
    let w = null;
    for (const x of BrowserWindow.getAllWindows()) {
      const m = await x.webContents.executeJavaScript('window.__qaMark ?? null').catch(() => null);
      if (m === mark) { w = x; break; }
    }
    w ??= BrowserWindow.getAllWindows()[0];
    // capturePage can hang on a view that is mid-navigation (neverssl redirects itself): 4 s each.
    const png = async (wc) => {
      for (let i = 0; i < 3; i++) {
        try {
          const img = await Promise.race([wc.capturePage(), new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), 4000))]);
          return img.toPNG().toString('base64');
        } catch { await new Promise((r) => setTimeout(r, 300)); }
      }
      return null;
    };
    const [cw, ch] = w.getContentSize();
    const res = [{ x: 0, y: 0, width: cw, height: ch, radius: 0, data: await png(w.webContents) }];
    for (const v of w.contentView.children) {
      if (!v.getVisible() || !v.webContents) continue;
      const b = v.getBounds();
      const data = await png(v.webContents);
      if (data) res.push({ ...b, radius, data });
    }
    return { size: [cw, ch], res };
  }, { radius, title, mark });
  const [cw] = layers.size;
  const base = layers.res[0];
  const dpr = (await sharp(Buffer.from(base.data, 'base64')).metadata()).width / cw;
  const comps = [];
  for (const l of layers.res.slice(1)) {
    const w = Math.round(l.width * dpr);
    const h = Math.round(l.height * dpr);
    if (!w || !h) continue;
    comps.push({ input: await sharp(Buffer.from(l.data, 'base64')).resize(w, h, { fit: 'fill' }).png().toBuffer(), left: Math.round(l.x * dpr), top: Math.round(l.y * dpr) });
  }
  return { buf: await sharp(Buffer.from(base.data, 'base64')).composite(comps).png().toBuffer(), dpr };
}

/** A 100 % crop of the band around the capsule (and the studio satellites when out). */
async function capCrop(buf, dpr, page = ui) {
  const r = await page.evaluate(() => {
    const c = document.querySelector('.cap-body')?.getBoundingClientRect() ?? document.querySelector('.cap')?.getBoundingClientRect();
    const band = document.querySelector('.band')?.getBoundingClientRect();
    if (!c) return null;
    return { x: c.left, w: c.width, h: (band?.height ?? 56) + 12 };
  });
  if (!r) return null;
  const meta = await sharp(buf).metadata();
  const left = Math.max(0, Math.round((r.x - 24) * dpr));
  const width = Math.min(meta.width - left, Math.round((r.w + 48) * dpr));
  return sharp(buf).extract({ left, top: 0, width, height: Math.min(meta.height, Math.round(r.h * dpr)) }).png().toBuffer();
}

async function shot(dir, name, { crop = true, page = ui } = {}) {
  await wait(250);
  let got;
  try { got = await within(20000, composite(page), `${dir}/${name}`); } catch (e) { console.log('skip', e.message); return null; }
  const { buf, dpr } = got;
  fs.mkdirSync(path.join(out, dir), { recursive: true });
  const file = path.join(out, dir, `${name}--${scale}x.png`);
  fs.writeFileSync(file, buf);
  if (crop) {
    const c = await capCrop(buf, dpr, page);
    if (c) fs.writeFileSync(file.replace(/\.png$/, '--cap.png'), c);
  }
  console.log('shot', path.relative(out, file));
  return file;
}

/** Contrast of the capsule's inks on its body, read from computed tokens (WCAG 2). */
async function contrastReport(label) {
  const r = await ui.evaluate(() => {
    const cs = getComputedStyle(document.querySelector('.cap-body') ?? document.documentElement);
    const root = getComputedStyle(document.documentElement);
    const probe = document.createElement('i');
    document.body.appendChild(probe);
    const rgb = (v) => {
      probe.style.color = ''; probe.style.color = v;
      const c = getComputedStyle(probe).color;
      const m = c.match(/[\d.]+/g).map(Number);
      return c.startsWith('color(') ? m.slice(0, 3).map((x) => x * 255) : m.slice(0, 3);
    };
    const lum = ([r, g, b]) => [r, g, b].map((c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }).reduce((a, c, i) => a + c * [0.2126, 0.7152, 0.0722][i], 0);
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return +((x + 0.05) / (y + 0.05)).toFixed(2); };
    const body = rgb(cs.backgroundColor);
    const band = rgb(getComputedStyle(document.querySelector('.band')).backgroundColor);
    const res = { body: cs.backgroundColor, band: getComputedStyle(document.querySelector('.band')).backgroundColor, bodyOnBand: ratio(body, band) };
    for (const t of ['--island-ink', '--island-ink-2', '--island-ink-3', '--island-accent']) res[t] = ratio(rgb(root.getPropertyValue(t).trim()), body);
    probe.remove();
    return res;
  });
  const line = `${label}: ${JSON.stringify(r)}`;
  console.log(line);
  fs.appendFileSync(path.join(out, `contrast--${scale}x.log`), line + '\n');
}

let film = null;
async function hwnd() {
  return main(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.isVisible()) ?? BrowserWindow.getAllWindows()[0];
    const b = w.getNativeWindowHandle();
    return b.length >= 8 ? b.readBigUInt64LE(0).toString() : String(b.readUInt32LE(0));
  });
}
function startFilm(file, handle) {
  const ff = spawn(process.env.FFMPEG ?? 'ffmpeg', [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-filter_complex', `gfxcapture=hwnd=${handle}:capture_cursor=0:max_framerate=60,hwdownload,format=bgra,fps=60,format=yuv420p`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-movflags', '+faststart', file,
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  return ff;
}
async function stopFilm(ff) {
  if (!ff) return;
  await new Promise((r) => { ff.on('exit', r); ff.stdin.write('q'); ff.stdin.end(); setTimeout(r, 8000); });
}

try {
  // The start page is what an empty space shows: shoot it before any tab exists.
  if (args.pages) {
    for (const theme of THEMES) {
      await send({ type: 'settings.set', patch: { theme } });
      for (const style of STYLES) {
        await send({ type: 'settings.set', patch: { capsuleStyle: style } });
        await wait(900);
        await shot(`${style}/pages`, `start--${theme}`);
      }
    }
  }
  // Real sites, one tab each, loaded once for the whole run.
  const ids = {};
  for (const s of SITES) {
    await send({ type: 'tab.new', url: ALL_SITES[s] });
    await wait(300);
    ids[s] = (await snap()).activeTabId;
  }
  await wait(6000);
  // Visit each tab once (switching away keeps a thumbnail in main, which lit/glass sample until
  // main sends tab.tone), as a user who has looked at their tabs would have.
  for (const s of SITES) { await send({ type: 'tab.activate', id: ids[s] }); await wait(700); }

  for (const theme of THEMES) {
    await send({ type: 'settings.set', patch: { theme } });
    await wait(900);
    for (const style of STYLES) {
      await send({ type: 'settings.set', patch: { capsuleStyle: style } });
      await wait(300);
      for (const s of SITES) {
        await send({ type: 'tab.activate', id: ids[s] });
        await wait(style === 'lit' || style === 'glass' ? 1500 : 900);
        await shot(style, `${s}--${theme}`);
        await contrastReport(`${style} ${s} ${theme} ${scale}x`);
      }
    }
  }

  if (args.pages) {
    // Internal pages and the start page, every style and theme (full window, no crop).
    const pages = ['settings', 'history', 'downloads', 'library'];
    const pid = {};
    for (const pg of pages) { await send({ type: 'tab.new', page: pg }); await wait(300); pid[pg] = (await snap()).activeTabId; }
    for (const theme of THEMES) {
      await send({ type: 'settings.set', patch: { theme } });
      for (const style of STYLES) {
        await send({ type: 'settings.set', patch: { capsuleStyle: style } });
        for (const pg of pages) {
          await send({ type: 'tab.activate', id: pid[pg] });
          await wait(800);
          await shot(`${style}/pages`, `${pg}--${theme}`, { crop: false });
        }
        if (args.scroll) {
          await send({ type: 'tab.activate', id: pid.settings });
          await wait(500);
          for (const sec of ['appearance', 'privacy', 'about']) {
            await ui.evaluate((id) => document.getElementById(`sec-${id}`)?.scrollIntoView({ block: 'start' }), sec);
            await wait(500);
            await shot(`${style}/pages`, `settings-${sec}--${theme}`, { crop: false });
          }
        }
      }
    }
  }

  if (args.states) {
    const firstWeb = ids[SITES[0]];
    for (const theme of THEMES) {
      await send({ type: 'settings.set', patch: { theme } });
      for (const style of STYLES) {
        await send({ type: 'settings.set', patch: { capsuleStyle: style } });
        await send({ type: 'tab.activate', id: firstWeb });
        await wait(700);
        // hover on the host, then keyboard focus on the back button
        const host = await ui.$('.cap-site');
        if (host) { const b = await host.boundingBox(); await ui.mouse.move(b.x + b.width / 2, b.y + b.height / 2); }
        await shot(`${style}/states`, `hover--${theme}`);
        await ui.mouse.move(5, 300);
        await ui.evaluate(() => document.querySelector('.cap-seg')?.focus());
        await ui.keyboard.press('Shift+Tab');
        await ui.keyboard.press('Tab');
        await shot(`${style}/states`, `focus--${theme}`);
        await ui.evaluate(() => document.activeElement?.blur());
        await send({ type: 'tab.new', url: 'https://www.theverge.com/' });
        await wait(450);
        await shot(`${style}/states`, `loading--${theme}`);
        await wait(3000);
        await send({ type: 'tab.new', url: 'http://neverssl.com/' });
        await wait(7000);
        await shot(`${style}/states`, `insecure--${theme}`);
        await send({ type: 'tab.new', page: 'history' });
        await wait(800);
        await shot(`${style}/states`, `internal--${theme}`);
        await send({ type: 'palette.open', mode: 'command' });
        await wait(800);
        await shot(`${style}/states`, `palette--${theme}`, { crop: false });
        await send({ type: 'palette.close', refocus: false });
        await wait(500);
      }
    }
    // private window, every style
    const before = new Set(app.windows());
    await send({ type: 'window.new', privateMode: true });
    let priv;
    for (let i = 0; !priv && i < 60; i++) {
      await wait(100);
      priv = app.windows().find((p) => !before.has(p) && p.url().includes('surface=chrome'));
    }
    if (priv) {
      await priv.waitForSelector('.app:not(.app--loading)');
      await priv.evaluate(() => { window.__qaPriv = true; });
      await main(async ({ BrowserWindow }, { W, H }) => {
        for (const x of BrowserWindow.getAllWindows()) {
          const isPriv = await x.webContents.executeJavaScript('window.__qaPriv === true').catch(() => false);
          if (!isPriv) { x.hide(); continue; }
          x.unmaximize(); x.setContentSize(W, H); x.setPosition(-W - 400, 40); x.setSkipTaskbar(true);
        }
      }, { W, H });
      await priv.evaluate(() => window.forma.send({ type: 'tab.new', url: 'https://github.com/' }));
      await priv.waitForTimeout(4000);
      for (const theme of THEMES) {
        await priv.evaluate((t) => window.forma.send({ type: 'settings.set', patch: { theme: t } }), theme);
        for (const style of STYLES) {
          await priv.evaluate((c) => window.forma.send({ type: 'settings.set', patch: { capsuleStyle: c } }), style);
          await priv.waitForTimeout(700);
          await shot(`${style}/states`, `private--${theme}`, { page: priv });
        }
      }
    }
  }

  if (args.film) {
    // One short window-only film per style: tab switches across dark and light sites, a load, the palette.
    const handle = await hwnd();
    const theme = THEMES[0];
    await send({ type: 'settings.set', patch: { theme } });
    for (const style of STYLES) {
      await send({ type: 'settings.set', patch: { capsuleStyle: style } });
      await send({ type: 'tab.activate', id: ids[SITES[0]] });
      await wait(800);
      fs.mkdirSync(path.join(out, 'films'), { recursive: true });
      const ff = startFilm(path.join(out, 'films', `${style}--${theme}--${scale}x.mp4`), handle);
      await wait(900);
      for (const s of SITES) {
        await send({ type: 'tab.activate', id: ids[s] });
        await wait(1100);
      }
      await send({ type: 'tab.reload', id: ids[SITES.at(-1)] });
      await wait(1800);
      const host = await ui.$('.cap-site');
      if (host) { const b = await host.boundingBox(); await ui.mouse.move(b.x + 30, b.y + b.height / 2); }
      await wait(600);
      await ui.mouse.move(5, 400);
      await send({ type: 'palette.open', mode: 'command' });
      await wait(1100);
      await send({ type: 'palette.close', refocus: false });
      await wait(900);
      await stopFilm(ff);
      console.log('film', style);
    }
  }
} finally {
  if (errors.length) fs.writeFileSync(path.join(out, `errors--${scale}x.log`), errors.join('\n'));
  await app.close().catch(() => {});
  fs.rmSync(profile, { recursive: true, force: true });
}
