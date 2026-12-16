// Screenshots of the active page. Visible area and in-view regions use capturePage; the
// full page (and elements taller than the view) use the DevTools protocol, attached for
// the single capture and detached right after, whatever happens.

import { nativeImage, type NativeImage, type Rectangle, type WebContents } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

/** Longest edge Chromium can rasterise in one capture, in device pixels. */
const MAX_DEVICE_EDGE = 16_000;

export interface Captured {
  image: NativeImage;
  /** Device pixels per CSS px of the result. */
  scale: number;
  truncated: boolean;
}

export async function captureVisible(wc: WebContents, viewWidth: number, zoom: number, rect?: Rectangle): Promise<Captured> {
  const image = await wc.capturePage(rect);
  const size = image.getSize();
  const dipWidth = rect ? rect.width : viewWidth;
  // DIPs → device px is the display scale; one CSS px is `zoom` DIPs.
  return { image, scale: (size.width / Math.max(1, dipWidth)) * zoom, truncated: false };
}

interface LayoutMetrics {
  cssContentSize?: { width: number; height: number };
  contentSize?: { width: number; height: number };
  cssVisualViewport?: { pageX: number; pageY: number; clientWidth: number; clientHeight: number };
}

/**
 * Full page, or a CSS-px rectangle of the document (`clip` relative to the viewport's
 * top-left, as getBoundingClientRect reports it), beyond the viewport if needed.
 */
export async function captureDocument(wc: WebContents, dpr: number, clip?: { x: number; y: number; width: number; height: number }): Promise<Captured> {
  const dbg = wc.debugger;
  if (dbg.isAttached()) throw new Error('Another tool is using this page; try again in a moment.');
  dbg.attach('1.3');
  try {
    const m = (await dbg.sendCommand('Page.getLayoutMetrics')) as LayoutMetrics;
    const vp = m.cssVisualViewport ?? { pageX: 0, pageY: 0, clientWidth: 0, clientHeight: 0 };
    const content = m.cssContentSize ?? m.contentSize ?? { width: vp.clientWidth, height: vp.clientHeight };
    let x = 0;
    let y = 0;
    let width = Math.max(1, Math.ceil(content.width));
    let height = Math.max(1, Math.ceil(content.height));
    if (clip) {
      x = Math.max(0, clip.x + vp.pageX);
      y = Math.max(0, clip.y + vp.pageY);
      width = Math.max(1, Math.min(Math.ceil(clip.width), Math.ceil(content.width - x) || 1));
      height = Math.max(1, Math.ceil(clip.height));
    }
    // Pixels stay at device scale (a blurred capture is useless to a designer); what one
    // capture cannot hold is cut, and the shot says so.
    const maxCss = Math.floor(MAX_DEVICE_EDGE / Math.max(1, dpr));
    let truncated = false;
    if (height > maxCss) {
      height = maxCss;
      truncated = true;
    }
    width = Math.min(width, maxCss);
    const scale = 1;
    const res = (await dbg.sendCommand('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: true,
      fromSurface: true,
      clip: { x, y, width, height, scale },
    })) as { data: string };
    const image = nativeImage.createFromBuffer(Buffer.from(res.data, 'base64'));
    if (image.isEmpty()) throw new Error('The page returned an empty capture.');
    return { image, scale: image.getSize().width / width, truncated };
  } finally {
    try {
      dbg.detach();
    } catch {
      /* already gone with the page */
    }
  }
}

// ── files ───────────────────────────────────────────────────────────────────

const pad = (n: number) => String(n).padStart(2, '0');

/** "FORMA example.com 2026-12-15 at 14.03.22" — readable, sortable, safe on every OS. */
export function shotBaseName(host: string, when = new Date()): string {
  const safeHost = host.replace(/[^a-z0-9.-]+/gi, '').slice(0, 60) || 'page';
  const date = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}`;
  const time = `${pad(when.getHours())}.${pad(when.getMinutes())}.${pad(when.getSeconds())}`;
  return `FORMA ${safeHost} ${date} at ${time}`;
}

/** First free "<base>.<ext>", "<base> (2).<ext>", … in `dir`. */
export function uniquePath(dir: string, base: string, ext: string): string {
  for (let i = 1; i < 1000; i++) {
    const file = path.join(dir, `${base}${i === 1 ? '' : ` (${i})`}.${ext}`);
    if (!fs.existsSync(file)) return file;
  }
  return path.join(dir, `${base} ${Date.now()}.${ext}`);
}

/** Writes without ever replacing an existing file ('wx'), retrying with the next free name. */
export async function writeUnique(dir: string, base: string, ext: string, data: Uint8Array | string): Promise<string> {
  await fs.promises.mkdir(dir, { recursive: true });
  for (let attempt = 0; attempt < 5; attempt++) {
    const file = uniquePath(dir, base, ext);
    try {
      await fs.promises.writeFile(file, data, { flag: 'wx' });
      return file;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
  throw new Error('Could not find a free file name.');
}

const MAGIC: Record<'png' | 'jpeg' | 'webp', (b: Uint8Array) => boolean> = {
  png: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  jpeg: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  webp: (b) =>
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50,
};

/** The bytes really are an image of the claimed format (never trust the label alone). */
export function isImageOf(format: 'png' | 'jpeg' | 'webp', data: Uint8Array): boolean {
  return data.byteLength > 12 && MAGIC[format](data);
}
