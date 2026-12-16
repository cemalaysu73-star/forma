// Studio feature, main-process side: colour picker frames, the element inspector, the
// screenshot studio and the design overlay. Nothing here runs until the user starts a
// tool; every page read goes through probe.ts in an isolated world.

import { ClipboardItem, app, clipboard, dialog, nativeImage, screen, shell, type MouseInputEvent, type NativeImage, type Session, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  EMPTY_STUDIO,
  PALETTE_MAX,
  type CaptureMode,
  type StudioCommand,
  type StudioDesign,
  type StudioEvent,
  type StudioFrame,
  type StudioImage,
  type StudioQuery,
  type StudioShot,
  type StudioSnapshot,
  type StudioTool,
  type StudioView,
} from '../../../shared/features/studio';
import { paletteToCss, paletteToTokens, slug } from '../../../shared/features/studio-color';
import { sanitizeInspect } from '../../../shared/features/studio-inspect';
import { hostOf } from '../../../shared/url';
import type { Tab } from '../../tab';
import type { WindowController } from '../../window';
import { browser } from '../../browser';
import { runProbe, type ProbeOp } from './probe';
import { captureDocument, captureVisible, isImageOf, shotBaseName, writeUnique } from './capture';

const HOLDER = 'studio';
const MAX_DESIGN_BYTES = 40 * 1024 * 1024;
const CURSORS = new Set([
  'default', 'pointer', 'text', 'crosshair', 'move', 'wait', 'progress', 'help', 'not-allowed', 'grab', 'grabbing',
  'col-resize', 'row-resize', 'ew-resize', 'ns-resize', 'nesw-resize', 'nwse-resize', 'zoom-in', 'zoom-out',
  'vertical-text', 'cell', 'copy', 'alias', 'context-menu', 'no-drop', 'all-scroll', 'none',
]);

interface Frame {
  id: number;
  tabId: string;
  image: NativeImage;
  scale: number;
}

interface WinState {
  tool: StudioTool | null;
  captureMode: CaptureMode;
  frame: Frame | null;
  frameSeq: number;
  shot: { info: StudioShot; image: NativeImage } | null;
  design: (StudioDesign & { dataUrl: string }) | null;
  busy: boolean;
  held: boolean;
  /** The command center has the overlay at full window size right now. */
  paletteUp: boolean;
  tabId: string | null;
  watched: { view: Electron.WebContentsView; fn: () => void } | null;
  lastSaved: string | null;
  releaseTimer: NodeJS.Timeout | null;
}

const wins = new Map<WindowController, WinState>();
const palettes = new Map<string, string[]>();

function state(w: WindowController): WinState {
  let s = wins.get(w);
  if (!s) {
    s = {
      tool: null, captureMode: 'visible', frame: null, frameSeq: 0, shot: null, design: null, busy: false,
      held: false, paletteUp: false, tabId: viewOf(w)?.tabId ?? null, watched: null, lastSaved: null, releaseTimer: null,
    };
    wins.set(w, s);
    const onResize = () => applyFit(w);
    w.window.on('resize', onResize);
    w.window.once('closed', () => {
      unwatch(s!);
      wins.delete(w);
    });
  }
  return s;
}

// ── the page under the overlay ────────────────────────────────────────────────

function liveTab(w: WindowController): Tab | null {
  const tab = w.activeTab;
  if (!tab || tab.kind !== 'web' || tab.error || tab.crashed || !tab.view || !tab.webContents) return null;
  return tab;
}

function viewOf(w: WindowController): StudioView | null {
  const tab = liveTab(w);
  if (!tab?.view || !tab.webContents) return null;
  const b = tab.view.getBounds();
  if (b.width < 1 || b.height < 1) return null;
  return {
    tabId: tab.id, x: b.x, y: b.y, width: b.width, height: b.height,
    zoom: tab.webContents.getZoomFactor() || 1, host: hostOf(tab.url),
  };
}

function unwatch(s: WinState): void {
  if (s.watched) s.watched.view.off('bounds-changed', s.watched.fn);
  s.watched = null;
}

/** Follow the page view's rectangle (sidebar collapse, resize) while the overlay is held. */
function watch(w: WindowController, s: WinState): void {
  const view = liveTab(w)?.view ?? null;
  if (s.watched?.view === view) return;
  unwatch(s);
  if (!view || !s.held) return;
  const fn = () => {
    applyFit(w);
    w.changed();
  };
  view.on('bounds-changed', fn);
  s.watched = { view, fn };
}

function emit(w: WindowController, e: StudioEvent, surfaces: 'overlay' | 'chrome' | 'both' = 'both'): void {
  if (surfaces !== 'chrome' && wins.get(w)?.held) w.emit(w.overlay.webContents, e);
  if (surfaces !== 'overlay') w.emit(w.window.webContents, e);
}

const fail = (w: WindowController, text: string) => emit(w, { type: 'studio:error', text });
const done = (w: WindowController, text: string, reveal = false) => emit(w, { type: 'studio:done', text, reveal });

// ── the overlay hold ──────────────────────────────────────────────────────────

const needsOverlay = (s: WinState) => !!(s.tool || s.shot || s.design?.visible);

/** While only Studio holds the overlay it covers just the page, so the chrome stays live. */
function applyFit(w: WindowController): void {
  const s = wins.get(w);
  if (!s?.held || s.paletteUp || w.window.isDestroyed()) return;
  const view = liveTab(w)?.view;
  if (view) w.overlay.setBounds(view.getBounds());
}

/** The layer plays its exit before the overlay hides; the last snapshot it gets is the closed one. */
const EXIT_MS = 380; // r5: the inspector folds back into the band (ISLAND.sink, then narrow) before the overlay hides

function syncHold(w: WindowController, focus: boolean): void {
  const s = state(w);
  if (needsOverlay(s)) {
    if (s.releaseTimer) clearTimeout(s.releaseTimer);
    s.releaseTimer = null;
    if (!s.held) {
      s.held = true;
      w.holdOverlay(HOLDER, focus);
      applyFit(w);
    } else if (focus) w.overlay.webContents.focus();
  } else if (s.held && !s.releaseTimer) {
    s.releaseTimer = setTimeout(() => {
      s.releaseTimer = null;
      if (needsOverlay(s) || !s.held || w.window.isDestroyed()) return;
      s.held = false;
      unwatch(s);
      w.releaseOverlay(HOLDER, true);
    }, EXIT_MS);
  }
  watch(w, s);
  w.changed();
}

// ── tools ─────────────────────────────────────────────────────────────────────

function setTool(w: WindowController, tool: StudioTool | null): void {
  const s = state(w);
  if (tool && !viewOf(w)) {
    fail(w, 'Open a web page to use Studio.');
    return;
  }
  const prev = s.tool;
  s.tool = tool;
  if (prev === 'inspect' || prev === 'capture') void releaseSelection(w);
  if (!frameWanted(s)) s.frame = null;
  if (tool !== 'capture') s.shot = null;
  syncHold(w, !!tool);
  if (tool === 'pick') void refreshFrame(w);
}

async function releaseSelection(w: WindowController): Promise<void> {
  const wc = liveTab(w)?.webContents;
  if (wc) await runProbe(wc, 'release');
}

/** Page pixels are read for the picker, and for the difference blend of the design overlay. */
const frameWanted = (s: WinState) => s.tool === 'pick' || !!(s.design?.visible && s.design.blend === 'difference');

async function refreshFrame(w: WindowController): Promise<void> {
  const s = state(w);
  const tab = liveTab(w);
  if (!frameWanted(s) || !tab?.webContents || !tab.view) return;
  const id = ++s.frameSeq;
  try {
    const image = await tab.webContents.capturePage();
    if (!frameWanted(s) || id !== s.frameSeq) return; // a newer capture or exit won
    const size = image.getSize();
    s.frame = { id, tabId: tab.id, image, scale: size.width / Math.max(1, tab.view.getBounds().width) };
    emit(w, { type: 'studio:frame', id }, 'overlay');
  } catch {
    fail(w, 'Could not read the page pixels.');
  }
}

function frameData(w: WindowController): StudioFrame | null {
  const f = wins.get(w)?.frame;
  if (!f || f.image.isEmpty()) return null;
  const { width, height } = f.image.getSize();
  const px = f.image.toBitmap(); // BGRA on every desktop platform Chromium ships
  for (let i = 0; i < px.length; i += 4) {
    const b = px[i]!;
    px[i] = px[i + 2]!;
    px[i + 2] = b;
  }
  return { id: f.id, width, height, scale: f.scale, rgba: new Uint8Array(px.buffer, px.byteOffset, px.byteLength) };
}

async function inspect(w: WindowController, op: ProbeOp, x = 0, y = 0): Promise<unknown> {
  const s = wins.get(w);
  const wc = liveTab(w)?.webContents;
  // Page reads happen only while the user has the inspector (or element capture) open.
  if (!wc || !s || !(s.tool === 'inspect' || (s.tool === 'capture' && s.captureMode === 'element'))) return null;
  return sanitizeInspect(await runProbe(wc, op, x, y));
}

// ── screenshots ───────────────────────────────────────────────────────────────

async function capture(w: WindowController, mode: CaptureMode, rect?: { x: number; y: number; width: number; height: number }): Promise<void> {
  const s = state(w);
  const tab = liveTab(w);
  const view = viewOf(w);
  if (!tab?.webContents || !view) return fail(w, 'Open a web page to capture it.');
  if (s.busy) return;
  s.busy = true;
  s.captureMode = mode;
  if (s.tool !== 'capture') {
    s.tool = 'capture';
    syncHold(w, true);
  }
  w.changed();
  const wc = tab.webContents;
  const dpr = screen.getDisplayMatching(w.window.getBounds()).scaleFactor || 1;
  try {
    let shot;
    if (mode === 'full') {
      shot = await captureDocument(wc, dpr * view.zoom);
    } else if (rect && (mode === 'region' || mode === 'element')) {
      const r = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
      const inside = r.x >= 0 && r.y >= 0 && r.x + r.width <= view.width && r.y + r.height <= view.height;
      if (inside || mode === 'region') {
        const clipped = clipTo(r, view.width, view.height);
        if (!clipped) throw new Error('That area is outside the page.');
        shot = await captureVisible(wc, view.width, view.zoom, clipped);
      } else {
        // An element that runs past the viewport: capture it from the document.
        const z = view.zoom;
        shot = await captureDocument(wc, dpr * z, { x: rect.x / z, y: rect.y / z, width: rect.width / z, height: rect.height / z });
      }
    } else {
      shot = await captureVisible(wc, view.width, view.zoom);
    }
    const size = shot.image.getSize();
    if (!size.width || !size.height) throw new Error('The capture came back empty.');
    s.shot = {
      image: shot.image,
      info: { id: randomUUID(), width: size.width, height: size.height, scale: shot.scale, mode, host: view.host, truncated: shot.truncated },
    };
  } catch (e) {
    fail(w, e instanceof Error && e.message ? e.message : 'The capture failed.');
  } finally {
    s.busy = false;
    syncHold(w, true);
  }
}

function clipTo(r: { x: number; y: number; width: number; height: number }, W: number, H: number) {
  const x = Math.max(0, r.x);
  const y = Math.max(0, r.y);
  const width = Math.min(W, r.x + r.width) - x;
  const height = Math.min(H, r.y + r.height) - y;
  return width >= 1 && height >= 1 ? { x, y, width, height } : null;
}

async function exportShot(w: WindowController, format: 'png' | 'jpeg' | 'webp', target: 'save' | 'copy', data: Uint8Array): Promise<void> {
  const s = state(w);
  if (!s.shot) return;
  if (!isImageOf(format, data)) return fail(w, 'The image could not be encoded.');
  if (target === 'copy') {
    // Clipboards take PNG; other formats are re-encoded once here.
    const png = format === 'png' ? data : nativeImage.createFromBuffer(Buffer.from(data.buffer, data.byteOffset, data.byteLength)).toPNG();
    if (!png.byteLength) return fail(w, 'The image could not be copied.');
    try {
      await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })]);
    } catch {
      return fail(w, 'The image could not be copied.');
    }
    return done(w, 'Image copied');
  }
  try {
    const ext = format === 'jpeg' ? 'jpg' : format;
    const file = await writeUnique(app.getPath('downloads'), shotBaseName(s.shot.info.host), ext, data);
    s.lastSaved = file;
    done(w, `Saved ${path.basename(file)}`, true);
  } catch {
    fail(w, 'Could not save to the Downloads folder.');
  }
}

// ── palettes, one per space ───────────────────────────────────────────────────

const paletteKey = (spaceId: string) => `studio.palette.${spaceId}`;

function palette(spaceId: string): string[] {
  let p = palettes.get(spaceId);
  if (!p) {
    const stored = browser.store.get<unknown>(paletteKey(spaceId), []);
    p = Array.isArray(stored) ? stored.filter((x): x is string => typeof x === 'string' && /^#[0-9A-F]{6}$/.test(x)).slice(-PALETTE_MAX) : [];
    palettes.set(spaceId, p);
  }
  return p;
}

function savePalette(spaceId: string, next: string[]): void {
  palettes.set(spaceId, next);
  browser.store.set(paletteKey(spaceId), next);
  browser.changedAll();
}

// Private windows keep their colours in memory only; they go with the window.
const privatePalettes = new WeakMap<WindowController, string[]>();

function paletteOf(w: WindowController): string[] {
  return w.privateMode ? (privatePalettes.get(w) ?? []) : palette(w.activeSpaceId);
}

function savePaletteOf(w: WindowController, next: string[]): void {
  if (!w.privateMode) return savePalette(w.activeSpaceId, next);
  privatePalettes.set(w, next);
  w.changed();
}

async function exportPalette(w: WindowController, format: 'css' | 'tokens', target: 'copy' | 'save'): Promise<void> {
  const hexes = paletteOf(w);
  if (!hexes.length) return fail(w, 'Save a colour to the palette first.');
  const name = browser.spaces.find((x) => x.id === w.activeSpaceId)?.name ?? 'palette';
  const text = format === 'css' ? paletteToCss(name, hexes) : paletteToTokens(name, hexes);
  const what = format === 'css' ? 'CSS variables' : 'Design tokens';
  if (target === 'copy') {
    await clipboard.writeText(text);
    return done(w, `${what} copied`);
  }
  try {
    const file = await writeUnique(app.getPath('downloads'), `${slug(name)}-palette`, format === 'css' ? 'css' : 'tokens.json', text);
    state(w).lastSaved = file;
    done(w, `Saved ${path.basename(file)}`, true);
  } catch {
    fail(w, 'Could not save to the Downloads folder.');
  }
}

// ── design overlay ────────────────────────────────────────────────────────────

async function loadDesign(w: WindowController): Promise<void> {
  const res = await dialog.showOpenDialog(w.window, {
    title: 'Choose a design to overlay',
    buttonLabel: 'Overlay',
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    properties: ['openFile'],
  });
  const file = res.filePaths[0];
  if (res.canceled || !file) return;
  try {
    const stat = await fs.promises.stat(file);
    if (stat.size > MAX_DESIGN_BYTES) return fail(w, 'That image is larger than 40 MB.');
    const buf = await fs.promises.readFile(file);
    const ext = path.extname(file).toLowerCase();
    const type = ext === '.png' ? 'png' : ext === '.webp' ? 'webp' : 'jpeg';
    if (!isImageOf(type, buf)) return fail(w, 'That file is not a PNG, JPEG or WebP image.');
    const img = nativeImage.createFromBuffer(buf);
    const size = img.getSize();
    if (img.isEmpty() || !size.width) return fail(w, 'That image could not be read.');
    const view = viewOf(w);
    const cssWidth = view ? view.width / view.zoom : 1440;
    const retina = /@2x/i.test(file) || size.width >= cssWidth * 1.75;
    const s = state(w);
    s.design = {
      id: randomUUID(),
      name: path.basename(file).slice(0, 80),
      width: size.width,
      height: size.height,
      opacity: 0.5,
      blend: 'normal',
      x: 0,
      y: 0,
      scale: retina ? '2x' : '1x',
      locked: false,
      visible: true,
      follow: true,
      dataUrl: `data:image/${type};base64,${buf.toString('base64')}`,
    };
    syncHold(w, true);
  } catch {
    fail(w, 'That image could not be opened.');
  }
}

function setDesign(w: WindowController, patch: Extract<StudioCommand, { type: 'studio.design.set' }>['patch']): void {
  const s = state(w);
  if (!s.design) return;
  const wasLocked = s.design.locked;
  for (const [k, v] of Object.entries(patch)) if (v !== undefined) (s.design as unknown as Record<string, unknown>)[k] = v;
  if (s.design.visible && !viewOf(w)) s.design.visible = false;
  const lockedNow = s.design.locked && !wasLocked;
  if (frameWanted(s)) void refreshFrame(w);
  else if (!s.tool) s.frame = null;
  syncHold(w, !s.design.locked && !lockedNow && patch.visible === true);
  // Locked: the page takes the keyboard back. Unlocked: the overlay does, for nudging.
  if (lockedNow) liveTab(w)?.webContents?.focus();
  else if (wasLocked && !s.design.locked && s.held) w.overlay.webContents.focus();
}

/** Pointer events the overlay passes through to the page (locked overlay, wheel under a tool). */
function forward(w: WindowController, cmd: Extract<StudioCommand, { type: 'studio.pointer' }>): void {
  const s = wins.get(w);
  const wc = liveTab(w)?.webContents;
  if (!s?.held || !wc) return;
  const passAll = !!(s.design?.visible && s.design.locked && !s.tool && !s.shot);
  const wheelOk = cmd.kind === 'wheel' && !s.shot && !!(s.tool || s.design?.visible);
  if (!passAll && !wheelOk) return;
  const modifiers = (cmd.mods ?? []) as MouseInputEvent['modifiers'];
  const x = Math.round(cmd.x);
  const y = Math.round(cmd.y);
  if (cmd.kind === 'wheel') {
    wc.sendInputEvent({ type: 'mouseWheel', x, y, deltaX: -(cmd.dx ?? 0), deltaY: -(cmd.dy ?? 0), canScroll: true, modifiers });
    return;
  }
  const type = cmd.kind === 'move' ? 'mouseMove' : cmd.kind === 'down' ? 'mouseDown' : 'mouseUp';
  if (type === 'mouseDown') wc.focus();
  wc.sendInputEvent({ type, x, y, button: cmd.button ?? 'left', clickCount: cmd.clicks ?? 1, modifiers });
}

// ── tab changes ───────────────────────────────────────────────────────────────

function tabChanged(w: WindowController, s: WinState): void {
  // Tools act on one page; switching away ends them. The design overlay stays with the window.
  if (s.tool && !s.shot) setTool(w, null);
  if (s.design?.visible && !viewOf(w)) s.design.visible = false;
  syncHold(w, false);
}

// ── the feature ───────────────────────────────────────────────────────────────

export const studio = {
  init(): void {},
  sessionCreated(_ses: Session, _privateSession: boolean): void {},

  run(cmd: StudioCommand, w: WindowController): unknown {
    const s = state(w);
    switch (cmd.type) {
      case 'studio.tool':
        return setTool(w, cmd.tool);
      case 'studio.captureMode':
        s.captureMode = cmd.mode;
        if (cmd.mode !== 'element') void releaseSelection(w);
        // Choosing a mode implies the capture tool.
        if (s.tool !== 'capture') return setTool(w, 'capture');
        return w.changed();
      case 'studio.capture':
        return capture(w, cmd.mode, cmd.rect);
      case 'studio.shot.close':
        s.shot = null;
        return syncHold(w, true);
      case 'studio.shot.export':
        return exportShot(w, cmd.format, cmd.target, cmd.data);
      case 'studio.palette.add': {
        const p = paletteOf(w);
        if (p.includes(cmd.hex)) return done(w, `${cmd.hex} is already saved`);
        savePaletteOf(w, [...p, cmd.hex].slice(-PALETTE_MAX));
        return done(w, `Saved ${cmd.hex}`);
      }
      case 'studio.palette.remove':
        return savePaletteOf(w, paletteOf(w).filter((x) => x !== cmd.hex));
      case 'studio.palette.clear':
        return savePaletteOf(w, []);
      case 'studio.palette.export':
        return exportPalette(w, cmd.format, cmd.target);
      case 'studio.copy':
        return clipboard.writeText(cmd.text).then(() => done(w, cmd.label ? `Copied ${cmd.label}` : 'Copied'));
      case 'studio.design.load':
        return loadDesign(w);
      case 'studio.design.set':
        return setDesign(w, cmd.patch);
      case 'studio.design.remove':
        s.design = null;
        return syncHold(w, false);
      case 'studio.pointer':
        return forward(w, cmd);
      case 'studio.fit':
        s.paletteUp = cmd.region === 'full';
        if (!s.paletteUp) {
          applyFit(w);
          if (s.held && !(s.design?.locked && !s.tool && !s.shot)) w.overlay.webContents.focus();
        }
        return;
      case 'studio.focus':
        if (s.held) w.overlay.webContents.focus();
        return;
      case 'studio.reveal':
        if (s.lastSaved && fs.existsSync(s.lastSaved)) shell.showItemInFolder(s.lastSaved);
        return;
      case 'studio.refresh':
        return refreshFrame(w);
    }
  },

  query(q: StudioQuery, w: WindowController | null): unknown {
    if (!w) return null;
    switch (q.type) {
      case 'studio.frame':
        return frameData(w);
      case 'studio.inspect':
        return inspect(w, q.lock ? 'lock' : 'at', q.x, q.y);
      case 'studio.inspect.step':
        return inspect(w, q.dir);
      case 'studio.shot.image': {
        const shot = wins.get(w)?.shot;
        if (!shot) return null;
        return { id: shot.info.id, dataUrl: shot.image.toDataURL(), width: shot.info.width, height: shot.info.height } satisfies StudioImage;
      }
      case 'studio.design.image': {
        const d = wins.get(w)?.design;
        return d ? ({ id: d.id, dataUrl: d.dataUrl, width: d.width, height: d.height } satisfies StudioImage) : null;
      }
      case 'studio.scroll': {
        const s = wins.get(w);
        const wc = liveTab(w)?.webContents;
        if (!wc || !s?.design?.visible || !s.design.follow) return null;
        return runProbe(wc, 'scroll', 0, 0, 400).then((v) =>
          Array.isArray(v) && v.every((n) => typeof n === 'number' && Number.isFinite(n)) ? { x: v[0], y: v[1] } : null,
        );
      }
    }
  },

  tabWired(tab: Tab, wc: WebContents): void {
    // Mirror the page's cursor onto the overlay while a locked design passes the pointer through.
    wc.on('cursor-changed', (_e, type) => {
      for (const [w, s] of wins) {
        if (!s.held || !s.design?.locked || s.tool || w.activeTab !== tab) continue;
        const cursor = type === 'hand' ? 'pointer' : type === 'ibeam' ? 'text' : type;
        if (CURSORS.has(cursor)) w.emit(w.overlay.webContents, { type: 'studio:cursor', cursor });
      }
    });
    // A navigation invalidates a frozen frame of the old page.
    wc.on('did-navigate', () => {
      for (const [w, s] of wins) if (frameWanted(s) && w.activeTab === tab) void refreshFrame(w);
    });
  },

  snapshot(w: WindowController): StudioSnapshot {
    const s = wins.get(w);
    const view = viewOf(w);
    const p = paletteOf(w);
    if (!s) return { ...EMPTY_STUDIO, view, palette: p };
    const tabId = view?.tabId ?? null;
    if (s.tabId !== tabId) {
      // Only a real switch away from a tab resets the tools; the first sighting does not.
      const prev = s.tabId;
      s.tabId = tabId;
      if (prev !== null) queueMicrotask(() => tabChanged(w, s));
    }
    let design: StudioDesign | null = null;
    if (s.design) {
      const { dataUrl: _omit, ...rest } = s.design;
      design = rest;
    }
    return { tool: s.tool, captureMode: s.captureMode, view, palette: p, design, shot: s.shot?.info ?? null, busy: s.busy };
  },
};

// ── hooks for the core (see notes/r2-studio.md, integration requests) ───────

export type StudioShortcut = 'studio.pick' | 'studio.inspect' | 'studio.capture' | 'studio.overlay';

/** A Studio keyboard shortcut: tools toggle; the overlay loads a design or shows/hides it. */
export function studioShortcut(w: WindowController, action: StudioShortcut): void {
  if (!viewOf(w)) return fail(w, 'Open a web page to use Studio.');
  const s = state(w);
  if (action === 'studio.overlay') {
    if (!s.design) void loadDesign(w);
    else setDesign(w, { visible: !s.design.visible });
    return;
  }
  const tool = action === 'studio.pick' ? 'pick' : action === 'studio.inspect' ? 'inspect' : 'capture';
  setTool(w, s.tool === tool ? null : tool);
}

/** True while a Studio surface needs the keyboard (a tool, the compose sheet, an unlocked design). */
export function studioWantsKeys(w: WindowController): boolean {
  const s = wins.get(w);
  return !!s && s.held && !!(s.tool || s.shot || (s.design?.visible && !s.design.locked));
}
