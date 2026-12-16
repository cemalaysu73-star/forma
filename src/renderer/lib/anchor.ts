// Where the island's surfaces come from. The chrome surface publishes, on a BroadcastChannel per
// window, the capsule's rect, the rect of the host/field inside it, and the page area's rect; the
// overlay surface (same origin, same UI session, same window size and position) reads them when a
// surface opens, so the body can start pixel-identical on the capsule and grow out of it.
// Nothing is stored, nothing leaves the UI session. If no rect is known yet, callers fall back.
//
// Message: { type: 'anchor', rect, capsule, page }
//   rect    = the host/field rect inside the capsule (kept for the palette's older code: same as before)
//   capsule = the capsule element's rect (the body's frame 0)
//   page    = the page area under the band (the `.canvas` sent to main as `layout.canvas`)
//   parts   = { mark, host, count?, ctl? }: the capsule's elements marked `data-isl="mark|host|count|ctl"`
//             (site mark, host label, shield count, window controls); absent parts are left out
// All in CSS px relative to the window's content area (the overlay view covers it exactly).

import { useEffect } from 'react';

export interface AnchorRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Rects of the capsule's parts, for drawing frame 0 on top of them (`data-isl` on the chrome). */
export interface AnchorParts {
  mark?: AnchorRect;
  host?: AnchorRect;
  count?: AnchorRect;
  ctl?: AnchorRect;
}

export interface AnchorMessage {
  type: 'anchor';
  rect: AnchorRect;
  capsule: AnchorRect;
  page: AnchorRect;
  parts: AnchorParts;
}

const channel = (windowId: number) => new BroadcastChannel(`forma-anchor-${windowId}`);

const rectOf = (el: Element | null): AnchorRect | null => {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
};

/**
 * Chrome side: keep the overlay told where the capsule, its field and the page are.
 * `find` returns the three elements (any may be null while mounting).
 */
export function useAnchorPublisher(
  windowId: number | undefined,
  find: () => { field: Element | null; capsule: Element | null; page: Element | null },
  deps: unknown[],
): void {
  useEffect(() => {
    if (windowId === undefined) return;
    const ch = channel(windowId);
    let last = '';
    const post = () => {
      const els = find();
      const capsule = rectOf(els.capsule);
      if (!capsule) return;
      const rect = rectOf(els.field) ?? capsule;
      const page = rectOf(els.page) ?? { x: 0, y: capsule.y + capsule.height, width: innerWidth, height: innerHeight };
      const parts: AnchorParts = {};
      for (const name of ['mark', 'host', 'count', 'ctl'] as const) {
        const r = rectOf(els.capsule!.querySelector(`[data-isl="${name}"]`));
        if (r) parts[name] = r;
      }
      const msg: AnchorMessage = { type: 'anchor', rect, capsule, page, parts };
      const key = JSON.stringify(msg);
      if (key === last) return;
      last = key;
      ch.postMessage(msg);
    };
    const ro = new ResizeObserver(post);
    const watch = () => {
      ro.disconnect();
      const els = find();
      for (const el of [els.field, els.capsule, els.page]) if (el) ro.observe(el);
      post();
    };
    watch();
    ch.onmessage = (m) => {
      if (m.data?.type === 'ask') {
        last = '';
        post();
      }
    };
    window.addEventListener('resize', post);
    // The band sliding in or out (focus mode) moves the capsule without resizing it; the capsule's
    // own springs announce when they come to rest ('forma:anchor').
    document.addEventListener('transitionend', post);
    document.addEventListener('forma:anchor', post);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', post);
      document.removeEventListener('transitionend', post);
      document.removeEventListener('forma:anchor', post);
      ch.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowId, ...deps]);
}

/** Overlay side: the latest rects for this window. */
const known = new Map<number, AnchorMessage>();
const listening = new Set<number>();
const subscribers = new Map<number, Set<(m: AnchorMessage) => void>>();

export function listenAnchor(windowId: number): void {
  if (listening.has(windowId)) return;
  listening.add(windowId);
  const ch = channel(windowId);
  ch.onmessage = (m) => {
    const d = m.data as Partial<AnchorMessage> | undefined;
    if (d?.type !== 'anchor' || !d.rect) return;
    const msg: AnchorMessage = { type: 'anchor', rect: d.rect, capsule: d.capsule ?? d.rect, page: d.page ?? d.rect, parts: d.parts ?? {} };
    known.set(windowId, msg);
    for (const f of subscribers.get(windowId) ?? []) f(msg);
  };
  ch.postMessage({ type: 'ask' });
}

/** Overlay side: be told whenever the rects change (the window resized, the band moved). */
export function onAnchor(windowId: number, f: (m: AnchorMessage) => void): () => void {
  listenAnchor(windowId);
  let set = subscribers.get(windowId);
  if (!set) subscribers.set(windowId, (set = new Set()));
  set.add(f);
  return () => set!.delete(f);
}

/** The host/field rect inside the capsule (unchanged meaning, for the palette). */
export function anchorFor(windowId: number): AnchorRect | null {
  return known.get(windowId)?.rect ?? null;
}

/** The capsule's rect: where an island body starts and ends. */
export function capsuleFor(windowId: number): AnchorRect | null {
  return known.get(windowId)?.capsule ?? null;
}

/** The capsule's parts (mark, host, count, ctl), or null before the first message. */
export function partsFor(windowId: number): AnchorParts | null {
  return known.get(windowId)?.parts ?? null;
}

/** The page area under the band. */
export function pageFor(windowId: number): AnchorRect | null {
  return known.get(windowId)?.page ?? null;
}
