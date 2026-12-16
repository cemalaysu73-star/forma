// QA capture: launches the real built app with a throwaway profile, drives it, and
// writes composite screenshots (chrome UI + the live page view + the overlay), the
// way the window really looks. Usage:
//   node scripts/qa-shot.mjs --out=.qa/r1 [--theme=dark|light] [--scale=1.25] [--size=1440x900]
// Needs Playwright + sharp; resolved from DEPS (default: the current folder).

import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const out = path.resolve(args.out ?? '.qa/latest');
const theme = args.theme ?? 'dark';
const scale = args.scale ?? '1';
const [W, H] = (args.size ?? '1440x900').split('x').map(Number);
const deps = process.env.DEPS ?? process.cwd() + '/';
const require = createRequire(deps.endsWith('/') ? deps : `${deps}/`);
const { _electron } = require('playwright');
const sharp = require('sharp');

fs.mkdirSync(out, { recursive: true });
// --profile-root: where the throwaway profile goes (default: the system temp folder).
const profile = fs.mkdtempSync(path.join(args['profile-root'] ?? os.tmpdir(), 'forma-qa-'));

const electronPath = createRequire(import.meta.url)('electron');
const app = await _electron.launch({
  executablePath: electronPath,
  args: ['.', '--enable-features=OverlayScrollbar', `--force-device-scale-factor=${scale}`, `--user-data-dir=${profile}`],
  env: { ...process.env, FORMA_USER_DATA: profile, FORMA_DEV_URL: '' },
});
// The chrome surface, not the overlay view (either can be created first).
await app.firstWindow();
let ui = app.windows().find((p) => p.url().includes('surface=chrome'));
for (let i = 0; !ui && i < 100; i++) {
  await new Promise((r) => setTimeout(r, 100));
  ui = app.windows().find((p) => p.url().includes('surface=chrome'));
}
if (!ui) throw new Error('chrome surface not found');
await ui.waitForSelector('.app:not(.app--loading)');

const main = (fn, arg) => app.evaluate(fn, arg);
await main(async ({ BrowserWindow }, { W, H }) => {
  const w = BrowserWindow.getAllWindows()[0];
  w.unmaximize();
  w.setContentSize(W, H);
  w.center();
}, { W, H });
await ui.evaluate((t) => window.forma.send({ type: 'settings.set', patch: { theme: t } }), theme);
await ui.waitForTimeout(400);

async function shot(name) {
  await ui.waitForTimeout(350);
  const radius = await ui.evaluate(() => {
    const c = document.querySelector('.canvas');
    return c ? parseFloat(getComputedStyle(c).borderTopLeftRadius) || 0 : 0;
  });
  const layers = await main(async ({ BrowserWindow }, radius) => {
    const w = BrowserWindow.getAllWindows()[0];
    // A page mid-navigation can refuse one capture (UnknownVizError): try again once, then skip it.
    const png = async (wc) => {
      for (let i = 0; i < 3; i++) {
        try { return (await wc.capturePage()).toPNG().toString('base64'); } catch { await new Promise((r) => setTimeout(r, 300)); }
      }
      return null;
    };
    const [cw, ch] = w.getContentSize();
    const res = [{ x: 0, y: 0, width: cw, height: ch, radius: 0, data: await png(w.webContents) }];
    for (const v of w.contentView.children) {
      if (!v.getVisible() || !v.webContents) continue;
      const b = v.getBounds();
      const isPage = !v.webContents.getURL().startsWith('forma-ui:');
      const data = await png(v.webContents);
      if (data) res.push({ ...b, radius: isPage ? radius : 0, data });
    }
    return { size: [cw, ch], res };
  }, radius);
  const [cw, ch] = layers.size;
  const base = layers.res[0];
  const dpr = (await sharp(Buffer.from(base.data, 'base64')).metadata()).width / cw;
  const comps = [];
  for (const l of layers.res.slice(1)) {
    const w = Math.round(l.width * dpr);
    const h = Math.round(l.height * dpr);
    if (!w || !h) continue;
    let img = sharp(Buffer.from(l.data, 'base64')).resize(w, h, { fit: 'fill' });
    const r = Math.round((l.radius || 0) * dpr);
    if (r) {
      const mask = Buffer.from(`<svg width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="${r}" ry="${r}"/></svg>`);
      img = img.composite([{ input: mask, blend: 'dest-in' }]);
    }
    comps.push({ input: await img.png().toBuffer(), left: Math.round(l.x * dpr), top: Math.round(l.y * dpr) });
  }
  const file = path.join(out, `${name}--${theme}--${scale}x.png`);
  await sharp(Buffer.from(base.data, 'base64')).composite(comps).png().toFile(file);
  console.log('shot', file);
}

const send = (cmd) => ui.evaluate((c) => window.forma.send(c), cmd);

/** A 100 % crop of the band around the capsule (zoomed check of edges, seams, alignment). */
async function crop(name, what) {
  const file = path.join(out, `${name}--${theme}--${scale}x.png`);
  const meta = await sharp(file).metadata();
  const dpr = meta.width / W;
  const r = await ui.evaluate(() => {
    const c = document.querySelector('.cap')?.getBoundingClientRect();
    const s = document.querySelector('.cap-sats')?.getBoundingClientRect();
    return c ? { x: Math.min(c.left, s?.left ?? c.left), y: 0, w: c.right - Math.min(c.left, s?.left ?? c.left), h: 64 } : null;
  });
  if (!r) return;
  const left = Math.max(0, Math.round((r.x - 16) * dpr));
  const width = Math.min(meta.width - left, Math.round((r.w + 32) * dpr));
  const dest = path.join(out, `${name}--${what}--${theme}--${scale}x.png`);
  await sharp(file).extract({ left, top: 0, width, height: Math.round(r.h * dpr) }).resize({ width: width * 2, kernel: 'nearest' }).toFile(dest);
  console.log('crop', dest);
}
const scenario = args.scenario ?? 'core';
try {
  await shot('01-start-empty');
  if (scenario === 'core') {
    await send({ type: 'tab.new', url: 'https://example.com' });
    await ui.waitForTimeout(2500);
    await send({ type: 'tab.new', url: 'https://en.wikipedia.org/wiki/Bauhaus' });
    await ui.waitForTimeout(3500);
    // CDP key presses never reach main's before-input-event, so drive the commands directly.
    const snap = await ui.evaluate(() => window.forma.hello());
    if (snap?.activeTabId) await send({ type: 'favorite.toggle', tabId: snap.activeTabId });
    await shot('02-page');
    await send({ type: 'palette.open', mode: 'command' });
    await ui.waitForTimeout(600);
    await shot('03-palette');
    const overlay = (await app.windows()).find((p) => p.url().includes('surface=overlay'));
    if (overlay) {
      await overlay.keyboard.type('wiki');
      await ui.waitForTimeout(400);
      await shot('04-palette-query');
      await overlay.keyboard.press('Escape');
      await overlay.keyboard.press('Escape');
    }
    await ui.waitForTimeout(300);
    await send({ type: 'tab.new', page: 'settings' });
    await shot('05-settings');
    await send({ type: 'tab.new', url: 'https://expired.badssl.com/' });
    await ui.waitForTimeout(3000);
    await shot('06-cert-error');
    await send({ type: 'ui.focus', on: true });
    await ui.waitForTimeout(600);
    await shot('07-focus');
    await send({ type: 'ui.focus', on: false });
  }
  if (scenario === 'shell') {
    // r5: the band and the capsule, its surfaces and states.
    await send({ type: 'tab.new', url: 'https://example.com' });
    await ui.waitForTimeout(2500);
    await send({ type: 'tab.new', url: 'https://en.wikipedia.org/wiki/Bauhaus' });
    await ui.waitForTimeout(3500);
    await shot('20-capsule-page');
    await crop('20-capsule-page', 'cap');
    await send({ type: 'tab.new', url: 'https://www.theverge.com/' });
    await ui.waitForTimeout(500);
    await shot('21-loading');
    await crop('21-loading', 'cap');
    await ui.waitForTimeout(4000);
    await send({ type: 'island.open', surface: 'deck' });
    await ui.waitForTimeout(900);
    const thumbs = await ui.evaluate(() => window.forma.query({ type: 'tabs.thumbs' }));
    console.log('thumbs', thumbs.map((t) => `${t.id.slice(0, 6)} ${t.w}x${t.h} ${Math.round(t.url.length / 1024)}kB`).join(', '));
    await shot('22-deck');
    await send({ type: 'island.close', refocus: true });
    await send({ type: 'island.open', surface: 'shield' });
    await ui.waitForTimeout(900);
    await shot('23-shield');
    await send({ type: 'island.close', refocus: true });
    await send({ type: 'tab.new', page: 'history' });
    await ui.waitForTimeout(600);
    await shot('24-internal');
    await crop('24-internal', 'cap');
    await send({ type: 'tab.new', url: 'http://neverssl.com/' });
    await ui.waitForTimeout(3000);
    await shot('25-insecure');
    await crop('25-insecure', 'cap');
    await send({ type: 'ui.focus', on: true });
    await ui.waitForTimeout(700);
    await shot('26-focus');
    await send({ type: 'ui.focus', on: false });
    await ui.waitForTimeout(700);
    const before = new Set(app.windows());
    await send({ type: 'window.new', privateMode: true });
    let priv;
    for (let i = 0; !priv && i < 50; i++) {
      await ui.waitForTimeout(100);
      priv = app.windows().find((p) => !before.has(p) && p.url().includes('surface=chrome'));
    }
    if (priv) {
      await priv.waitForSelector('.app:not(.app--loading)');
      await main(async ({ BrowserWindow }, { W, H }) => {
        const w = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().at(-1);
        w.unmaximize();
        w.setContentSize(W, H);
      }, { W, H });
      await priv.waitForTimeout(900);
      const file = path.join(out, `27-private--${theme}--${scale}x.png`);
      await priv.screenshot({ path: file }); // the private start page is drawn by the chrome itself
      console.log('shot', file);
    }
  }
  if (scenario === 'desk') {
    await send({ type: 'tab.new', url: 'https://example.com' });
    await ui.waitForTimeout(2500);
    await send({ type: 'tab.new', url: 'https://en.wikipedia.org/wiki/Bauhaus' });
    await ui.waitForTimeout(3500);
    await shot('10-desk-fill');
    let snap = await ui.evaluate(() => window.forma.hello());
    const wiki = snap.activeTabId;
    await send({ type: 'tab.frame', id: wiki, width: 390 });
    await ui.waitForTimeout(900);
    await shot('11-desk-390');
    await send({ type: 'tab.frame', id: wiki, width: 1024 });
    await ui.waitForTimeout(900);
    await shot('12-desk-1024');
    await send({ type: 'tab.frame', id: wiki, width: null });
    snap = await ui.evaluate(() => window.forma.hello());
    const other = snap.tabs.find((t) => t.id !== wiki && t.kind === 'web');
    await send({ type: 'split.open', ids: [wiki, other.id] });
    await ui.waitForTimeout(1500);
    await shot('13-split');
    await send({ type: 'split.dir', dir: 'column' });
    await ui.waitForTimeout(900);
    await shot('14-split-stacked');
    await send({ type: 'split.close' });
    await send({ type: 'settings.set', patch: { theme: theme === 'dark' ? 'light' : 'dark' } });
    await send({ type: 'tab.frame', id: wiki, width: 768 });
    await ui.waitForTimeout(900);
    await shot('15-desk-768-other-theme');
    await send({ type: 'settings.set', patch: { theme } });
    await send({ type: 'tab.frame', id: wiki, width: null });
    await send({ type: 'peek.open', url: 'https://en.wikipedia.org/wiki/Dieter_Rams' });
    await ui.waitForTimeout(3500);
    await shot('16-peek');
    await send({ type: 'peek.promote' });
    await ui.waitForTimeout(900);
    await shot('17-peek-kept');
    await send({ type: 'tab.activate', id: wiki });
    await send({ type: 'split.compare', id: wiki, widths: [390, 768, 1440] });
    await ui.waitForTimeout(4000);
    await shot('18-sheet-set');
  }
} finally {
  await app.close();
  fs.rmSync(profile, { recursive: true, force: true });
}
