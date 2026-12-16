// QA for Forma Studio: launches the real built app with a throwaway profile, drives every
// Studio tool through its commands and real pointer input on the overlay, and writes
// composite screenshots (chrome + page view + overlay) the way the window really looks.
//   node scripts/qa-studio.mjs --out=.qa/studio [--theme=dark|light] [--scale=1.25]
// Needs Playwright + sharp; resolved from DEPS (default: the current folder).
// The design-overlay file dialog is answered by a stub in main with a generated PNG.

import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const out = path.resolve(args.out ?? '.qa/studio');
const theme = args.theme ?? 'dark';
const scale = args.scale ?? '1';
const [W, H] = (args.size ?? '1440x900').split('x').map(Number);
const url = args.url ?? 'https://en.wikipedia.org/wiki/Bauhaus';
const deps = process.env.DEPS ?? process.cwd() + '/';
const require = createRequire(deps.endsWith('/') ? deps : `${deps}/`);
const { _electron } = require('playwright');
const sharp = require('sharp');

fs.mkdirSync(out, { recursive: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'forma-qa-'));
const downloads = fs.mkdtempSync(path.join(os.tmpdir(), 'forma-qa-dl-'));

// A design mock: a header bar, a title block and a grid of cards, 1280 wide.
const design = path.join(profile, 'mock@1x.png');
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="900">
  <rect width="1280" height="900" fill="#ffffff"/>
  <rect x="0" y="0" width="1280" height="56" fill="#1f2937"/>
  <rect x="32" y="96" width="560" height="44" rx="4" fill="#C5D8B7"/>
  <rect x="32" y="164" width="760" height="14" rx="3" fill="#d4d4d8"/>
  <rect x="32" y="188" width="700" height="14" rx="3" fill="#d4d4d8"/>
  ${[0, 1, 2].map((i) => `<rect x="${32 + i * 300}" y="240" width="280" height="180" rx="8" fill="#e8b4a0"/>`).join('')}
</svg>`;
await sharp(Buffer.from(svg)).png().toFile(design);

const electronPath = createRequire(import.meta.url)('electron');
const app = await _electron.launch({
  executablePath: electronPath,
  args: ['.', `--force-device-scale-factor=${scale}`, '--enable-features=OverlayScrollbar'],
  env: { ...process.env, FORMA_USER_DATA: profile, FORMA_DEV_URL: '' },
});
await app.firstWindow();
let ui;
for (let i = 0; i < 100 && !ui; i++) {
  ui = app.windows().find((p) => p.url().includes('surface=chrome'));
  if (!ui) await new Promise((r) => setTimeout(r, 100));
}
await ui.waitForSelector('.app:not(.app--loading)');

const main = (fn, arg) => app.evaluate(fn, arg);
await main(async ({ BrowserWindow, dialog, app: eapp }, { W, H, design, downloads }) => {
  const w = BrowserWindow.getAllWindows()[0];
  w.unmaximize();
  w.setContentSize(W, H);
  w.center();
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [design] });
  eapp.setPath('downloads', downloads);
}, { W, H, design, downloads });
await ui.evaluate((t) => window.forma.send({ type: 'settings.set', patch: { theme: t } }), theme);
await ui.waitForTimeout(400);

const errors = [];
let n = 0;
async function shot(name) {
  await ui.waitForTimeout(450);
  const layers = await main(async ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    const png = async (wc) => (await wc.capturePage()).toPNG().toString('base64');
    const [cw, ch] = w.getContentSize();
    const res = [{ x: 0, y: 0, width: cw, height: ch, data: await png(w.webContents) }];
    for (const v of w.contentView.children) {
      if (!v.getVisible() || !v.webContents) continue;
      res.push({ ...v.getBounds(), data: await png(v.webContents) });
    }
    return { size: [cw, ch], res };
  });
  const [cw] = layers.size;
  const base = layers.res[0];
  const dpr = (await sharp(Buffer.from(base.data, 'base64')).metadata()).width / cw;
  const comps = [];
  for (const l of layers.res.slice(1)) {
    const w = Math.round(l.width * dpr);
    const h = Math.round(l.height * dpr);
    if (!w || !h) continue;
    const img = sharp(Buffer.from(l.data, 'base64')).resize(w, h, { fit: 'fill' });
    comps.push({ input: await img.png().toBuffer(), left: Math.round(l.x * dpr), top: Math.round(l.y * dpr) });
  }
  const file = path.join(out, `${String(++n).padStart(2, '0')}-${name}--${theme}--${scale}x.png`);
  await sharp(Buffer.from(base.data, 'base64')).composite(comps).png().toFile(file);
  console.log('shot', file);
}

const send = (cmd) => ui.evaluate((c) => window.forma.send(c), cmd);
const snap = () => ui.evaluate(() => window.forma.hello());
const overlayPage = async () => {
  for (let i = 0; i < 20; i++) {
    const p = (await app.windows()).find((x) => x.url().includes('surface=overlay'));
    if (p) return p;
    await ui.waitForTimeout(100);
  }
  throw new Error('no overlay page');
};
const studio = async () => (await snap()).studio;

try {
  await send({ type: 'tab.new', url });
  await ui.waitForTimeout(4000);
  const ov = await overlayPage();
  ov.on('console', (m) => m.type() === 'error' && errors.push(`overlay: ${m.text()}`));
  ov.on('pageerror', (e) => errors.push(`overlay: ${e.message}`));
  ui.on('pageerror', (e) => errors.push(`chrome: ${e.message}`));

  // 1. Colour picker
  await send({ type: 'studio.tool', tool: 'pick' });
  await ui.waitForTimeout(700);
  const ovBounds = await main(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    return { overlay: w.contentView.children.find((v) => v.webContents?.getURL().includes('surface=overlay'))?.getBounds() };
  });
  console.log('overlay bounds while picking', ovBounds.overlay, 'view', (await studio()).view);
  await ov.mouse.move(300, 240);
  await ov.mouse.move(318, 255, { steps: 4 });
  await shot('pick-loupe');
  await ov.mouse.click(318, 255);
  await ui.waitForTimeout(300);
  for (const k of ['ArrowRight', 'ArrowRight', 'ArrowDown']) await ov.keyboard.press(k);
  await shot('pick-picked');
  await send({ type: 'studio.palette.add', hex: '#1F2937' });
  await send({ type: 'studio.palette.add', hex: '#C5D8B7' });
  await send({ type: 'studio.palette.add', hex: '#E8B4A0' });
  await ov.mouse.move(470, 352, { steps: 3 });
  await shot('pick-palette');
  console.log('palette', (await studio()).palette);
  await send({ type: 'studio.palette.export', format: 'tokens', target: 'save' });
  await send({ type: 'studio.palette.export', format: 'css', target: 'save' });
  await ui.waitForTimeout(400);
  await ov.keyboard.press('Escape');
  await ui.waitForTimeout(400);
  console.log('tool after Esc', (await studio()).tool);

  // 2. Inspector
  await send({ type: 'studio.tool', tool: 'inspect' });
  await ui.waitForTimeout(600);
  await ov.mouse.move(300, 120, { steps: 5 });
  await ui.waitForTimeout(400);
  await shot('inspect-hover');
  await ov.mouse.move(420, 300, { steps: 5 });
  await ov.mouse.click(420, 300);
  await ui.waitForTimeout(500);
  await shot('inspect-locked');
  await ov.keyboard.press('ArrowUp');
  await ui.waitForTimeout(500);
  await shot('inspect-parent');
  await app.evaluate(({ clipboard }) => clipboard.writeText(''));
  await ov.getByRole('button', { name: 'Copy for AI' }).click();
  await ui.waitForTimeout(400);
  const ai = await app.evaluate(({ clipboard }) => clipboard.readText());
  console.log('copy for AI:', ai.length, 'chars;', ai.includes('Selector:') && ai.includes('```html') ? 'has selector + html' : 'MISSING PARTS');
  console.log(ai.slice(0, 600));
  await ov.keyboard.press('Escape');
  await ov.keyboard.press('Escape');
  await ui.waitForTimeout(400);

  // 3. Screenshot studio
  await send({ type: 'studio.tool', tool: 'capture' });
  await ui.waitForTimeout(500);
  await shot('capture-bar');
  await send({ type: 'studio.captureMode', mode: 'region' });
  await ui.waitForTimeout(300);
  await ov.mouse.move(200, 150);
  await ov.mouse.down();
  await ov.mouse.move(620, 420, { steps: 6 });
  await shot('capture-region-drag');
  await ov.mouse.up();
  await ui.waitForTimeout(1500);
  await shot('compose-region');
  await send({ type: 'studio.shot.close' });
  await ui.waitForTimeout(400);
  await send({ type: 'studio.capture', mode: 'full' });
  await ui.waitForTimeout(3500);
  const st = await studio();
  console.log('full shot', st.shot);
  await shot('compose-full');
  // Draw a box and a redaction with the real pointer, then save.
  const stage = await ov.evaluate(() => {
    const c = document.querySelector('.sx-canvas')?.getBoundingClientRect();
    return c ? { x: c.x, y: c.y, w: c.width, h: c.height } : null;
  });
  if (stage) {
    await ov.keyboard.press('b');
    await ov.mouse.move(stage.x + stage.w * 0.15, stage.y + stage.h * 0.05);
    await ov.mouse.down();
    await ov.mouse.move(stage.x + stage.w * 0.6, stage.y + stage.h * 0.12, { steps: 4 });
    await ov.mouse.up();
    await ov.keyboard.press('r');
    await ov.mouse.move(stage.x + stage.w * 0.2, stage.y + stage.h * 0.2);
    await ov.mouse.down();
    await ov.mouse.move(stage.x + stage.w * 0.5, stage.y + stage.h * 0.24, { steps: 4 });
    await ov.mouse.up();
  }
  await shot('compose-marked');
  const save = await ov.$('.sx-btns .btn-primary');
  if (save) await save.click();
  for (let i = 0; i < 60 && !fs.readdirSync(downloads).some((f) => f.endsWith('.png')); i++) await ui.waitForTimeout(250);
  await ui.waitForTimeout(300);
  await shot('compose-saved-toast');
  await send({ type: 'studio.shot.close' });
  await send({ type: 'studio.tool', tool: null });
  await ui.waitForTimeout(400);

  // 4. Design overlay
  await send({ type: 'studio.design.load' });
  await ui.waitForTimeout(1200);
  console.log('design', (await studio()).design);
  await shot('design-normal');
  await send({ type: 'studio.design.set', patch: { blend: 'difference', opacity: 1 } });
  await ui.waitForTimeout(1500);
  await shot('design-difference');
  await send({ type: 'studio.design.set', patch: { locked: true } });
  await ui.waitForTimeout(600);
  await shot('design-locked');
  await send({ type: 'studio.design.remove' });
  await ui.waitForTimeout(500);
  await shot('after-all');

  console.log('downloads', fs.readdirSync(downloads));
  const tokens = fs.readdirSync(downloads).find((f) => f.endsWith('.tokens.json'));
  if (tokens) console.log(fs.readFileSync(path.join(downloads, tokens), 'utf8').slice(0, 400));
  const final = await main(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    const tab = w.contentView.children.find((v) => !v.webContents?.getURL().startsWith('forma-ui:'));
    return { debuggerAttached: tab?.webContents.debugger.isAttached() ?? null };
  });
  console.log('final', final, 'studio', await studio());
} finally {
  console.log(errors.length ? `ERRORS:\n${errors.join('\n')}` : 'no page errors');
  await app.close();
  fs.rmSync(profile, { recursive: true, force: true });
}
