// The page's top colour, turned into what the capsule styles need (r6, D1).
//
// `lit` and `glass` paint the band in the page's own top colour (`--cap-tone`), so the capsule
// floats over the site itself. `glass` also tints its body with that colour (`--cap-glass`): a
// calmer version of it (chroma halved, so a saturated site never turns the capsule neon), moved
// just far enough from mid-grey that every ink in the capsule keeps 4.5:1 on the body. The glass
// body's ink set follows the colour (`data-tone`), not the theme: glass over white is light.
//
// The colour comes from main (`tab.tone`: the page's top row, or its theme-color meta); nothing here
// reads page pixels. The mixing below mirrors the `color-mix(in srgb, ...)` in island.css exactly,
// so the contrast it promises is the contrast the CSS draws.

import { useEffect, useState } from 'react';
import type { WindowSnapshot } from '../../shared/types';

type RGB = [number, number, number];

/** Glass body = tint mixed with white (dark tone) or black (light tone), as in island.css. */
export const GLASS_LIFT = 0.14;
export const GLASS_SINK = 0.07;
/** The quietest text ink of each glass set (island.css `--island-ink-3`), checked at 4.5:1. */
export const GLASS_INK3 = { dark: '#a3a7a5', light: '#575a58' } as const;
const MIN_CONTRAST = 4.6; // a hair over 4.5, so rounding in the compositor never drops below

export function parseColor(c: string | null | undefined): RGB | null {
  if (!c) return null;
  const s = c.trim().toLowerCase();
  let m = /^#([0-9a-f]{3})$/.exec(s);
  if (m) return [...m[1]!].map((h) => parseInt(h + h, 16)) as RGB;
  m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(s);
  if (m) return [0, 2, 4].map((i) => parseInt(m![1]!.slice(i, i + 2), 16)) as RGB;
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(s);
  if (m) return [m[1], m[2], m[3]].map((v) => Math.max(0, Math.min(255, Math.round(Number(v))))) as RGB;
  return null;
}

export const hex = (c: RGB) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

const lin = (v: number) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
export const luminance = ([r, g, b]: RGB) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
export function contrast(a: RGB, b: RGB): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}
/** `color-mix(in srgb, a (1-t), b t)`: interpolation of the encoded channels. */
export const mix = (a: RGB, b: RGB, t: number): RGB => [0, 1, 2].map((i) => a[i]! + (b[i]! - a[i]!) * t) as RGB;
const WHITE: RGB = [255, 255, 255];
const BLACK: RGB = [0, 0, 0];

/** Halve the colour's distance from its own grey: the hue stays, the shout goes. */
function calm(c: RGB, keep = 0.5): RGB {
  const y = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
  return c.map((v) => y + (v - y) * keep) as RGB;
}

export const glassBody = (tint: RGB, mode: 'dark' | 'light'): RGB =>
  mode === 'dark' ? mix(tint, WHITE, GLASS_LIFT) : mix(tint, BLACK, GLASS_SINK);

export interface Tone {
  /** The page's own top colour for the band (raw), or null: the style's fallback ground. */
  band: string | null;
  /** The glass tint (calmed and contrast-safe), or null: the theme's default tint. */
  glass: string | null;
  /** Which ink set the glass body carries. */
  mode: 'dark' | 'light';
}

export function toneFrom(colour: string | null | undefined, theme: 'dark' | 'light'): Tone {
  const raw = parseColor(colour);
  if (!raw) return { band: null, glass: null, mode: theme };
  let tint = calm(raw);
  const ink = (m: 'dark' | 'light') => parseColor(GLASS_INK3[m])!;
  const cd = contrast(ink('dark'), glassBody(tint, 'dark'));
  const cl = contrast(ink('light'), glassBody(tint, 'light'));
  const mode = cd >= cl ? 'dark' : 'light';
  // Mid-greys: walk the tint away from the middle until the quiet ink reads.
  for (let i = 0; i < 25 && contrast(ink(mode), glassBody(tint, mode)) < MIN_CONTRAST; i++) {
    tint = mix(tint, mode === 'dark' ? BLACK : WHITE, 0.08);
  }
  return { band: hex(raw), glass: hex(tint), mode };
}

/** The active tab's top colour: the sampled top row first (it is what meets the band), then the meta. */
export function activeTone(s: WindowSnapshot): string | null {
  const tab = s.tabs.find((t) => t.id === s.activeTabId);
  if (!tab || tab.kind !== 'web' || tab.error || tab.crashed) return null;
  const tone = (tab as { tone?: { edge: string | null; meta: string | null } | null }).tone;
  return tone?.edge ?? tone?.meta ?? null;
}

/**
 * Put the capsule style and the page tone on a surface's root (chrome and overlay alike, from
 * `useAppearance`), so both draw the same body: the overlay's frame 0 lands on the capsule.
 */
export function applyCapsule(root: HTMLElement, s: WindowSnapshot, theme: 'dark' | 'light', colour: string | null = activeTone(s)): void {
  const style = s.settings.capsuleStyle ?? 'graphite';
  root.dataset.capsule = style;
  const t = style === 'lit' || style === 'glass' ? toneFrom(colour, theme) : { band: null, glass: null, mode: theme };
  root.dataset.tone = t.mode;
  if (t.band) root.style.setProperty('--cap-tone', t.band);
  else root.style.removeProperty('--cap-tone');
  if (t.glass) root.style.setProperty('--cap-glass', t.glass);
  else root.style.removeProperty('--cap-glass');
}

// ── Until main sends `tab.tone`: the top row of the tab's in-memory thumbnail ─────────────────
// Main already keeps a thumbnail of the active tab (`tabs.thumbs`, captured ~350 ms after it
// finishes loading, memory only, listed in PRIVACY.md for the deck). Its top row is the page's top
// colour, so lit and glass can tint without any new reading of the page. Used only when the tab
// has no `tone` from main and the style needs one; cached per tab and address.

const sampled = new Map<string, { url: string; colour: string }>();

/** Median colour of a thumbnail's second row (the first can carry JPEG edge ringing). */
export function sampleTopRow(dataUrl: string): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = Math.max(1, Math.min(320, img.naturalWidth));
        const c = document.createElement('canvas');
        c.width = w;
        c.height = 3;
        const g = c.getContext('2d', { willReadFrequently: true });
        if (!g) return resolve(null);
        g.drawImage(img, 0, 0, img.naturalWidth, Math.min(img.naturalHeight, 6), 0, 0, w, 3);
        const d = g.getImageData(0, 1, w, 1).data;
        const ch = [[], [], []] as number[][];
        for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) ch[k]!.push(d[i + k]!);
        const med = ch.map((a) => a.sort((x, y) => x - y)[a.length >> 1] ?? 0) as RGB;
        resolve(hex(med));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

// The chrome samples; the overlay takes the chrome's answer over a per-window BroadcastChannel
// (memory only, same UI session), so a surface's frame 0 is tinted exactly like the capsule.
const isOverlay = typeof location !== 'undefined' && location.search.includes('surface=overlay');
const heard = new Map<number, string | null>();
const channels = new Map<number, BroadcastChannel>();
function toneChannel(windowId: number, onHeard: () => void): BroadcastChannel {
  let ch = channels.get(windowId);
  if (!ch) {
    ch = new BroadcastChannel(`forma-tone-${windowId}`);
    channels.set(windowId, ch);
    if (isOverlay) ch.postMessage({ type: 'ask' });
  }
  ch.onmessage = (m) => {
    const d = m.data as { type?: string; colour?: string | null } | undefined;
    if (isOverlay && d?.type === 'tone') {
      heard.set(windowId, d.colour ?? null);
      onHeard();
    } else if (!isOverlay && d?.type === 'ask') {
      ch!.postMessage({ type: 'tone', colour: heard.get(windowId) ?? null });
    }
  };
  return ch;
}

/** The colour the capsule should take for the active tab: main's tone, else the sampled thumbnail. */
export function useTone(s: WindowSnapshot | null): string | null {
  const [, bump] = useState(0);
  const windowId = s?.windowId;
  useEffect(() => {
    if (windowId === undefined) return;
    toneChannel(windowId, () => bump((n) => n + 1));
  }, [windowId]);
  const own = useOwnTone(s, bump, !isOverlay);
  if (isOverlay) return (s && activeTone(s)) ?? (windowId !== undefined ? heard.get(windowId) ?? null : null);
  // chrome: tell the overlay whenever the answer changes
  if (windowId !== undefined && heard.get(windowId) !== own) {
    heard.set(windowId, own);
    channels.get(windowId)?.postMessage({ type: 'tone', colour: own });
  }
  return own;
}

function useOwnTone(s: WindowSnapshot | null, bump: (f: (n: number) => number) => void, enabled: boolean): string | null {
  const style = s?.settings.capsuleStyle ?? 'graphite';
  const tab = s?.tabs.find((t) => t.id === s.activeTabId);
  const web = tab?.kind === 'web' && !tab.error && !tab.crashed ? tab : null;
  const fromMain = s ? activeTone(s) : null;
  const need = enabled && (style === 'lit' || style === 'glass') && !!web && !fromMain;
  const hit = web ? sampled.get(web.id) : undefined;
  const fresh = !!hit && hit.url === web?.url;
  useEffect(() => {
    if (!need || !web || web.loading || fresh) return;
    let live = true;
    const id = web.id, url = web.url;
    const tryOnce = async () => {
      const thumbs = (await window.forma.query({ type: 'tabs.thumbs' }).catch(() => [])) as { id: string; url: string }[];
      const t = thumbs.find((x) => x.id === id);
      const colour = t ? await sampleTopRow(t.url) : null;
      if (!live || !colour) return false;
      sampled.set(id, { url, colour });
      bump((n) => n + 1);
      return true;
    };
    const t1 = window.setTimeout(() => {
      void tryOnce().then((ok) => {
        if (!ok && live) t2 = window.setTimeout(() => void tryOnce(), 1200);
      });
    }, 550);
    let t2 = 0;
    return () => {
      live = false;
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [need, web?.id, web?.url, web?.loading, fresh]); // eslint-disable-line react-hooks/exhaustive-deps
  for (const id of sampled.keys()) if (s && !s.tabs.some((t) => t.id === id)) sampled.delete(id);
  if (fromMain) return fromMain;
  if (!web) return null;
  // While a new address loads, keep the colour it had (the band does not flash to the ground).
  return hit?.colour ?? null;
}
