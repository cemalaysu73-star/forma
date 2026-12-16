// Thumbnails for the library page. Main sends them as data URLs on request (the UI's CSP
// allows only 'self' and data: images), batched and cached here. Images main could not decode
// (WebP, GIF, AVIF, SVG) are thumbnailed here, in the trusted page, and handed back once.

import { useEffect, useState } from 'react';
import type { LibraryItem } from '../../../shared/features/flow';
import { extractPalette } from '../../../shared/features/flow-palette';
import { query, send } from '../../lib/bridge';

const cache = new Map<string, string | null>();
const waiting = new Map<string, Set<(v: string | null) => void>>();
let queue: string[] = [];
let timer = 0;
const CAP = 500;

const keyOf = (it: Pick<LibraryItem, 'id' | 'w' | 'h' | 'hasThumb'>) => `${it.id}:${it.w}x${it.h}:${it.hasThumb ? 1 : 0}`;

function flush(): void {
  timer = 0;
  const ids = [...new Set(queue.map((k) => k.slice(0, k.indexOf(':'))))];
  const keys = queue;
  queue = [];
  for (let i = 0; i < ids.length; i += 24) {
    const chunk = ids.slice(i, i + 24);
    void query<Record<string, string | null>>({ type: 'flow.library.thumbs', ids: chunk }).then((res) => {
      for (const k of keys) {
        const id = k.slice(0, k.indexOf(':'));
        if (!chunk.includes(id)) continue;
        const v = res?.[id] ?? null;
        cache.set(k, v);
        if (cache.size > CAP) cache.delete(cache.keys().next().value!);
        for (const cb of waiting.get(k) ?? []) cb(v);
        waiting.delete(k);
      }
    });
  }
}

/** The picture for an item: undefined while loading, null when it has none. */
export function useThumb(item: LibraryItem): string | null | undefined {
  const key = keyOf(item);
  const [v, setV] = useState<string | null | undefined>(() => cache.get(key));
  useEffect(() => {
    if (cache.has(key)) {
      setV(cache.get(key));
      return;
    }
    setV(undefined);
    let live = true;
    const cb = (r: string | null) => live && setV(r);
    (waiting.get(key) ?? waiting.set(key, new Set()).get(key)!).add(cb);
    if (!queue.includes(key)) queue.push(key);
    if (!timer) timer = window.setTimeout(flush, 12);
    return () => {
      live = false;
      waiting.get(key)?.delete(cb);
    };
  }, [key]);
  return v;
}

// ── thumbnails made in the page ──

const attempted = new Set<string>();

async function makeThumb(dataUrl: string): Promise<{ thumb: string; w: number; h: number; palette: { hex: string; weight: number }[] } | null> {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const nw = img.naturalWidth || 512;
  const nh = img.naturalHeight || 384;
  const w = Math.min(720, nw);
  const fullH = Math.max(1, Math.round((nh * w) / nw));
  const h = Math.min(fullH, Math.floor(w * 1.7));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, w, fullH);

  const sw = Math.min(96, w);
  const sh = Math.max(1, Math.round((h * sw) / w));
  const s = document.createElement('canvas');
  s.width = sw;
  s.height = sh;
  const sctx = s.getContext('2d', { willReadFrequently: true });
  if (!sctx) return null;
  sctx.drawImage(c, 0, 0, sw, sh);
  const px = sctx.getImageData(0, 0, sw, sh).data;
  let alpha = false;
  for (let i = 3; i < px.length; i += 4) if (px[i]! < 250) alpha = true;
  const palette = extractPalette(px, sw, sh, 6);
  return { thumb: alpha ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.82), w, h, palette };
}

/** Thumbnail image items that main saved without one, one at a time, once each. */
export function useEnsureThumbs(items: readonly LibraryItem[]): void {
  useEffect(() => {
    const todo = items.find((i) => i.kind === 'image' && !i.hasThumb && !attempted.has(i.id));
    if (!todo) return;
    attempted.add(todo.id);
    void (async () => {
      try {
        const res = await query<Record<string, string | null>>({ type: 'flow.library.thumbs', ids: [todo.id] });
        const src = res?.[todo.id];
        if (!src) return;
        const made = await makeThumb(src);
        if (!made || made.thumb.length > 880_000) return;
        void send({ type: 'flow.library.attachThumb', id: todo.id, thumb: made.thumb, w: made.w, h: made.h, palette: made.palette });
      } catch {
        /* a file the page cannot decode keeps its placeholder */
      }
    })();
  }, [items]);
}
