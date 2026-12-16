// Pictures and text for the library: a thumbnail and palette from a page capture or a
// downloaded image, and the user's text selection. Page scripts run only here, only in an
// isolated world, only because the user issued the save command.

import { nativeImage, type NativeImage, type WebContents } from 'electron';
import { extractPalette, type PaletteColor } from '../../../shared/features/flow-palette';
import { LIMITS } from '../../../shared/features/flow';

export interface Thumb {
  data: Buffer;
  ext: 'jpg' | 'png';
  w: number;
  h: number;
  palette: PaletteColor[];
}

const THUMB_WIDTH = 720;
const MAX_RATIO = 1.7;
/** Isolated world id for Flow's one-shot scripts (distinct from other features'). */
const WORLD = 7301;

/** Resize, crop very tall pictures, encode, and read a palette from a small copy. */
export function thumbnailFrom(img: NativeImage, trimRight = 0): Thumb | null {
  const size = img.getSize();
  if (!size.width || !size.height) return null;
  if (trimRight > 0 && size.width > trimRight * 8) img = img.crop({ x: 0, y: 0, width: size.width - trimRight, height: size.height });
  let t = size.width > THUMB_WIDTH ? img.resize({ width: THUMB_WIDTH, quality: 'best' }) : img;
  const ts = t.getSize();
  const maxH = Math.floor(ts.width * MAX_RATIO);
  if (ts.height > maxH) t = t.crop({ x: 0, y: 0, width: ts.width, height: maxH });

  // Palette from a small copy. nativeImage bitmaps are BGRA on desktop platforms.
  const small = t.resize({ width: Math.min(96, t.getSize().width), quality: 'good' });
  const s = small.getSize();
  const bgra = small.toBitmap();
  const rgba = new Uint8Array(bgra.length);
  let alpha = false;
  for (let i = 0; i + 3 < bgra.length; i += 4) {
    rgba[i] = bgra[i + 2]!;
    rgba[i + 1] = bgra[i + 1]!;
    rgba[i + 2] = bgra[i]!;
    rgba[i + 3] = bgra[i + 3]!;
    if (bgra[i + 3]! < 250) alpha = true;
  }
  const palette = extractPalette(rgba, s.width, s.height, 6);
  const final = t.getSize();
  return alpha
    ? { data: t.toPNG(), ext: 'png', w: final.width, h: final.height, palette }
    : { data: t.toJPEG(82), ext: 'jpg', w: final.width, h: final.height, palette };
}

/** The visible area of a tab. Null when it cannot be captured (hidden, crashed, nothing drawn). */
/** `viewWidth` is the view's width in DIPs; a classic scrollbar (15 DIPs) on the right is cropped off. */
export async function capturePage(wc: WebContents, viewWidth: number): Promise<Thumb | null> {
  if (wc.isDestroyed()) return null;
  try {
    const img = await Promise.race([wc.capturePage(), new Promise<null>((r) => setTimeout(() => r(null), 4000))]);
    if (!img || img.isEmpty()) return null;
    const scale = viewWidth > 0 ? img.getSize().width / viewWidth : 1;
    return thumbnailFrom(img, Math.round(15 * scale));
  } catch {
    return null;
  }
}

/** Decode a PNG or JPEG; null for formats main cannot read (the page decodes those). */
export function thumbnailOfFile(data: Buffer): Thumb | null {
  const img = nativeImage.createFromBuffer(data);
  return img.isEmpty() ? null : thumbnailFrom(img);
}

const SELECTION = `(() => { try { return String(getSelection() || ''); } catch { return ''; } })()`;

/** The selected text of a tab, tidied: trimmed, runs of blank lines collapsed, capped. */
export async function readSelection(wc: WebContents): Promise<string> {
  if (wc.isDestroyed()) return '';
  try {
    const raw = await Promise.race([
      wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code: SELECTION }]) as Promise<unknown>,
      new Promise<string>((r) => setTimeout(() => r(''), 2500)),
    ]);
    return tidy(typeof raw === 'string' ? raw : '');
  } catch {
    return '';
  }
}

export function tidy(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, LIMITS.text);
}

/** True when the page holds text the user typed and has not submitted: sleeping it would lose it. */
const DIRTY = `(() => { try {
  const skip = new Set(['hidden','button','submit','reset','image','file','checkbox','radio','range','color']);
  for (const el of document.querySelectorAll('input, textarea, [contenteditable=""], [contenteditable="true"]')) {
    if (el.tagName === 'INPUT') { if (!skip.has((el.type || 'text').toLowerCase()) && el.value && el.value !== el.defaultValue) return true; }
    else if (el.tagName === 'TEXTAREA') { if (el.value && el.value !== el.defaultValue) return true; }
    else if ((el.textContent || '').trim().length > 0) return true;
  }
  return false;
} catch { return false; } })()`;

export async function hasUnsavedInput(wc: WebContents): Promise<boolean> {
  if (wc.isDestroyed() || wc.isLoading()) return false;
  try {
    const r = await Promise.race([
      wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code: DIRTY }]) as Promise<unknown>,
      new Promise<boolean>((res) => setTimeout(() => res(false), 1200)),
    ]);
    return r === true;
  } catch {
    return false;
  }
}
