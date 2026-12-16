// r5 demo film: launches the real built app with a throwaway profile, opens real sites, and plays
// a 30–40 s walk through the island surfaces while ffmpeg records the window from the screen.
//   node scripts/build.mjs && node scripts/qa-r5-film.mjs --out=.qa/r5-film [--size=1440x900]
// Writes film.mp4, contact.png (a frame every 2.5 s), stills/NN-*.png (composited layers at
// key moments) and steps.log (what ran, what was skipped because its command does not exist).
// Needs Playwright + sharp (DEPS, default: the current folder) and ffmpeg (FFMPEG, default: ffmpeg on PATH).
// The window is kept on top while recording; do not use the desktop during the run.

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const out = path.resolve(args.out ?? '.qa/r5-film');
const [W, H] = (args.size ?? '1440x900').split('x').map(Number);
const deps = process.env.DEPS ?? process.cwd() + '/';
const ffmpeg =
  process.env.FFMPEG ??
  'ffmpeg';
const require = createRequire(deps.endsWith('/') ? deps : `${deps}/`);
const { _electron } = require('playwright');
const sharp = require('sharp');

const SITES = [
  'https://linear.app/',
  'https://vercel.com/',
  'https://stripe.com/',
  'https://www.apple.com/',
  'https://github.com/',
  'https://en.wikipedia.org/wiki/Bauhaus',
];

fs.mkdirSync(path.join(out, 'stills'), { recursive: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'forma-film-'));
const logLines = [];
const log = (s) => {
  console.log(s);
  logLines.push(s);
};

// Command names that exist in this build (the shared schemas), so missing steps are skipped, not faked.
const known = new Set();
for (const f of ['src/shared/commands.ts', ...fs.readdirSync('src/shared/features').map((x) => `src/shared/features/${x}`)]) {
  for (const m of fs.readFileSync(f, 'utf8').matchAll(/'([a-z]+\.[a-zA-Z.]+)':\s*\{/g)) known.add(m[1]);
}

const electronPath = createRequire(import.meta.url)('electron');
const app = await _electron.launch({
  executablePath: electronPath,
  // CalculateNativeWinOcclusion off: a covered window keeps painting, so it can be filmed under other windows.
  args: ['.', '--enable-features=OverlayScrollbar', '--disable-features=CalculateNativeWinOcclusion'],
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
const wait = (ms) => ui.waitForTimeout(ms);
const send = (cmd) => ui.evaluate((c) => window.forma.send(c), cmd);
const snap = () => ui.evaluate(() => window.forma.hello());
const errors = [];
ui.on('pageerror', (e) => errors.push(`chrome: ${e.message}`));

const overlay = async () => {
  for (let i = 0; i < 30; i++) {
    const p = app.windows().find((x) => x.url().includes('surface=overlay'));
    if (p) return p;
    await wait(100);
  }
  throw new Error('no overlay page');
};

async function step(name, cmds, fn) {
  const missing = cmds.filter((c) => !known.has(c));
  if (missing.length) {
    log(`SKIP ${name}: no command ${missing.join(', ')}`);
    return;
  }
  const t = Date.now();
  try {
    await fn();
    log(`ok   ${name} (${((Date.now() - t) / 1000).toFixed(1)} s)`);
  } catch (e) {
    log(`FAIL ${name}: ${e.message.split('\n')[0]}`);
  }
}

let n = 0;
async function still(name) {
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
  const base = layers.res[0];
  const dpr = (await sharp(Buffer.from(base.data, 'base64')).metadata()).width / layers.size[0];
  if (!Number.isFinite(dpr) || dpr <= 0) throw new Error(`still: empty window capture ${JSON.stringify(layers.size)} ${layers.res.map((r) => r.data.length).join(',')}`);
  const comps = [];
  for (const l of layers.res.slice(1)) {
    const w = Math.round(l.width * dpr);
    const h = Math.round(l.height * dpr);
    if (!w || !h) continue;
    comps.push({ input: await sharp(Buffer.from(l.data, 'base64')).resize(w, h, { fit: 'fill' }).png().toBuffer(), left: Math.round(l.x * dpr), top: Math.round(l.y * dpr) });
  }
  const file = path.join(out, 'stills', `${String(++n).padStart(2, '0')}-${name}.png`);
  await sharp(Buffer.from(base.data, 'base64')).composite(comps).png().toFile(file);
}

let rec = null;
try {
  // Window: fixed size, on top, dark theme, the sites loaded before the camera rolls.
  const box = await main(({ BrowserWindow, screen }, { W, H }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.unmaximize();
    w.setContentSize(W, H);
    w.center();
    // No always-on-top and no focus: the camera records only this window (Windows Graphics
    // Capture by HWND), so the desktop and other windows are never filmed, even when they cover it.
    const b = w.getContentBounds();
    const fb = w.getBounds();
    const sf = screen.getDisplayMatching(b).scaleFactor;
    return {
      hwnd: w.getNativeWindowHandle().readBigUInt64LE(0).toString(),
      // frame insets (title bar/borders) to crop, in device px; frameless windows give 0
      l: Math.round((b.x - fb.x) * sf), t: Math.round((b.y - fb.y) * sf),
      w: Math.round(b.width * sf), h: Math.round(b.height * sf),
    };
  }, { W, H });
  await send({ type: 'settings.set', patch: { theme: 'dark', motion: 'full', ...(args.capsule ? { capsuleStyle: args.capsule } : {}), ...(args.motion ? { motionSet: args.motion } : {}) } });
  for (const url of SITES) {
    await send({ type: 'tab.new', url });
    await wait(600);
  }
  await wait(5000);
  // Land on the first site.
  const s0 = await snap();
  const first = s0.tabs.find((t) => t.url.includes('linear.app')) ?? s0.tabs[0];
  await send({ type: 'tab.activate', id: first.id });
  await wait(1500);
  const ov = await overlay();
  ov.on('pageerror', (e) => errors.push(`overlay: ${e.stack ?? e.message}`));

  // Camera: the window's content area from the screen, 60 fps.
  const even = (v) => v - (v % 2);
  rec = spawn(ffmpeg, [
    '-y', '-loglevel', 'warning', '-f', 'lavfi',
    '-i', `gfxcapture=hwnd=${box.hwnd}:capture_cursor=0:max_framerate=60,hwdownload,format=bgra,crop=trunc(iw/2)*2:trunc(ih/2)*2,fps=60`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', path.join(out, 'film.mp4'),
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  await wait(900);
  const t0 = Date.now();

  await step('palette: open, type, choose', ['palette.open'], async () => {
    await send({ type: 'palette.open', mode: 'current' });
    await wait(500);
    await ov.keyboard.type('vercel', { delay: 90 });
    await wait(600);
    await still('palette-typed');
    await ov.keyboard.press('Enter');
    await wait(1600);
  });

  await step('deck: open, scrub, choose', ['island.open'], async () => {
    await send({ type: 'island.open', surface: 'deck' });
    await wait(900);
    await still('deck-open');
    for (let i = 0; i < 3; i++) {
      await ov.keyboard.press('ArrowLeft');
      await wait(380);
    }
    await ov.keyboard.press('Enter');
    await wait(1600);
  });

  await step('shield: open, read, close', ['island.open'], async () => {
    await send({ type: 'island.open', surface: 'shield' });
    await wait(1400);
    await still('shield-open');
    await ov.mouse.wheel(0, 360);
    await wait(900);
    await ov.keyboard.press('Escape');
    await wait(1100);
  });

  await step('studio satellites out', ['studio.tool'], async () => {
    const grip = await ui.locator('.sdock-grip').boundingBox();
    if (!grip) throw new Error('no grip in the capsule');
    await ui.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2, { steps: 8 });
    await wait(900);
    await still('satellites-out');
  });

  await step('inspector + Copy for AI', ['studio.tool', 'studio.inspect'], async () => {
    const grip = await ui.locator('.sdock-grip').boundingBox();
    if (grip) await ui.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2, { steps: 4 });
    await wait(700);
    const b = await ui.locator('.sdock-sat').first().boundingBox();
    const hit = b && (await ui.evaluate(([x, y]) => {
      const el = document.elementFromPoint(x, y);
      return el ? `${el.tagName}.${el.className}` : 'none';
    }, [b.x + b.width / 2, b.y + b.height / 2]));
    log(`     inspect satellite at ${b ? `${Math.round(b.x)},${Math.round(b.y)}` : 'none'}, hit ${hit}`);
    if (b) await ui.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    await wait(500);
    if ((await snap()).studio.tool !== 'inspect') {
      log('     satellite click did not start the inspector; using studio.tool');
      await send({ type: 'studio.tool', tool: 'inspect' });
    }
    await wait(700);
    await ov.mouse.move(380, 180, { steps: 10 });
    await wait(500);
    await ov.mouse.move(520, 320, { steps: 10 });
    await wait(400);
    await ov.mouse.click(520, 320);
    await wait(900);
    await still('inspector-locked');
    await main(({ clipboard }) => clipboard.writeText(''));
    await ov.getByRole('button', { name: 'Copy for AI' }).click();
    await wait(500);
    const text = await main(({ clipboard }) => clipboard.readText());
    log(`     copy for AI: ${text.length} chars`);
    await ov.keyboard.press('Escape');
    await ov.keyboard.press('Escape');
    await wait(900);
  });

  await step('sheet set 390 · 768 · 1440', ['split.compare', 'split.close'], async () => {
    const s = await snap();
    await send({ type: 'split.compare', id: s.activeTabId, widths: [390, 768, 1440] });
    await wait(3200);
    await still('sheet-set');
    await send({ type: 'split.close' });
    await wait(1200);
  });

  await step('light theme: shield again', ['settings.set', 'island.open'], async () => {
    await send({ type: 'settings.set', patch: { theme: 'light' } });
    await wait(1200);
    await send({ type: 'island.open', surface: 'shield' });
    await wait(1400);
    await still('shield-light');
    await ov.keyboard.press('Escape');
    await wait(1100);
    await ui.mouse.move(W / 2, 28);
    const grip = await ui.locator('.sdock-grip').boundingBox();
    if (grip) await ui.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2, { steps: 8 });
    await wait(1200);
    await still('satellites-light');
  });

  await wait(600);
  log(`film length ≈ ${((Date.now() - t0) / 1000).toFixed(1)} s`);
} finally {
  if (rec) {
    rec.stdin.write('q');
    if (rec.exitCode === null) await new Promise((r) => { rec.on('close', r); setTimeout(r, 15000); });
  }
  await main(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setAlwaysOnTop(false)).catch(() => {});
  await app.close().catch(() => {});
  fs.rmSync(profile, { recursive: true, force: true });
}

// Contact sheet: one frame every 2.5 s, four across.
const film = path.join(out, 'film.mp4');
if (fs.existsSync(film)) {
  await new Promise((r) => {
    const p = spawn(ffmpeg, ['-y', '-loglevel', 'error', '-i', film, '-vf', 'fps=1/2.5,scale=480:-2,tile=4x4:padding=6:color=0x202020', '-frames:v', '1', path.join(out, 'contact.png')], { stdio: 'inherit' });
    p.on('close', r);
  });
}
if (errors.length) log(`errors:\n  ${errors.join('\n  ')}`);
fs.writeFileSync(path.join(out, 'steps.log'), logLines.join('\n') + '\n');
console.log('wrote', out);
