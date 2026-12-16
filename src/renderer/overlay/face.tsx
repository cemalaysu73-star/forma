// Where the capsule's parts sit, read from the chrome's anchor, so a surface's frame 0 draws the
// capsule's row exactly where the chrome draws it. Falls back to Ada's metrics until the chrome
// has published (the overlay asks on first listen).

import { anchorFor, capsuleFor, partsFor } from '../lib/anchor';
import { send } from '../lib/bridge';
import type { Rect } from '../island/geometry';

export const CAPSULE_H = 44;

/** The chrome capsule's rect in window px, or a centred default before the first anchor. */
export function homeRect(windowId: number): Rect {
  const c = capsuleFor(windowId);
  if (c && c.width > 0) return { x: c.x, y: c.y, w: c.width, h: c.height };
  const w = 360;
  return { x: Math.round(window.innerWidth / 2 - w / 2), y: 6, w, h: CAPSULE_H };
}

/** Offsets from the capsule's left edge: the mark's column and the host text's column. */
export function faceOffsets(windowId: number): { mark: number; host: number } {
  const c = capsuleFor(windowId);
  const f = anchorFor(windowId);
  if (c && f && f !== c && f.x > c.x && f.x - c.x < c.width / 2) {
    const host = Math.round(f.x - c.x);
    return { host, mark: Math.max(10, host - 25) };
  }
  return { mark: 20, host: 45 };
}

/** Columns inside a surface (from its content's left edge): the mark and the text. */
export const MARK_COL = 20;
export const TEXT_COL = 45;

/**
 * Where the capsule draws its site mark (16 px) and host text (12.5 px line), in window px: a
 * surface's own mark and host start exactly there and travel to their columns. Falls back to
 * the capsule's left end before the chrome has published its parts.
 */
export function faceStart(windowId: number): { mark: { x: number; y: number }; host: { x: number; y: number } } {
  const p = partsFor(windowId);
  const home = homeRect(windowId);
  const cy = home.y + home.h / 2;
  const mark = p?.mark ? { x: p.mark.x + (p.mark.width - 16) / 2, y: p.mark.y + (p.mark.height - 16) / 2 } : { x: home.x + MARK_COL, y: cy - 8 };
  const host = p?.host ? { x: p.host.x, y: p.host.y + (p.host.height - 12.5) / 2 } : { x: home.x + TEXT_COL, y: cy - 6.5 };
  return { mark, host };
}

/** The page area under the band (window px). */
export function toRect(a: { x: number; y: number; width: number; height: number }): Rect {
  return { x: a.x, y: a.y, w: a.width, h: a.height };
}

const SHIELD = 'M8 2.25 12.75 4v3.6c0 3-2 5.1-4.75 6.15C5.25 12.7 3.25 10.6 3.25 7.6V4L8 2.25Z';

/**
 * The capsule's right end as drawn in the overlay (count, divider, window-control glyphs): it is on
 * screen only while a surface leaves the capsule or returns to it, so it carries no controls.
 * Positioned by the caller at the body's right edge; its contents hang to the left.
 */
export function CapsuleExtras({ className, count, maximized = false }: { className: string; count: number; maximized?: boolean }) {
  return (
    <span className={`cap-extras ${className}`} aria-hidden="true">
      <span className="cap-extras-in">
        <span className={`isl-count cap-x-count${count === 0 ? ' zero' : ''}`}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"><path d={SHIELD} /></svg>
          <b>{count}</b>
        </span>
        <span className="cap-x-div" />
        <span className="cap-x-wc"><svg width="14" height="14" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M4 8h8" /></svg></span>
        <span className="cap-x-wc">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
            {maximized ? <path d="M4.75 6h5.5a.75.75 0 0 1 .75.75v5.5a.75.75 0 0 1-.75.75h-5.5a.75.75 0 0 1-.75-.75v-5.5A.75.75 0 0 1 4.75 6ZM6 4h5.25a.75.75 0 0 1 .75.75V10" /> : <path d="M4.75 4h6.5a.75.75 0 0 1 .75.75v6.5a.75.75 0 0 1-.75.75h-6.5a.75.75 0 0 1-.75-.75v-6.5A.75.75 0 0 1 4.75 4Z" />}
          </svg>
        </span>
        <span className="cap-x-wc"><svg width="14" height="14" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" /></svg></span>
      </span>
    </span>
  );
}

/**
 * The capsule's right end for surfaces that stay open (the deck's rail): the count leaves as the
 * rail unrolls (the caller fades `.cap-x-count`), the window controls stay and work.
 */
export function CapsuleRight({ className, count, maximized = false, live = false }: { className: string; count: number; maximized?: boolean; live?: boolean }) {
  if (!live) return <CapsuleExtras className={className} count={count} maximized={maximized} />;
  return (
    <span className={`cap-extras cap-live ${className}`}>
      <span className="cap-extras-in">
        <span className={`isl-count cap-x-count${count === 0 ? ' zero' : ''}`} aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"><path d={SHIELD} /></svg>
          <b>{count}</b>
        </span>
        <span className="cap-x-div" aria-hidden="true" />
        <button className="cap-x-wc isl-ctl isl-focus" aria-label="Minimize" onClick={() => void send({ type: 'window.minimize' })}>
          <svg width="14" height="14" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M4 8h8" /></svg>
        </button>
        <button className="cap-x-wc isl-ctl isl-focus" aria-label={maximized ? 'Restore' : 'Maximize'} onClick={() => void send({ type: 'window.maximize' })}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
            {maximized ? <path d="M4.75 6h5.5a.75.75 0 0 1 .75.75v5.5a.75.75 0 0 1-.75.75h-5.5a.75.75 0 0 1-.75-.75v-5.5A.75.75 0 0 1 4.75 6ZM6 4h5.25a.75.75 0 0 1 .75.75V10" /> : <path d="M4.75 4h6.5a.75.75 0 0 1 .75.75v6.5a.75.75 0 0 1-.75.75h-6.5a.75.75 0 0 1-.75-.75v-6.5A.75.75 0 0 1 4.75 4Z" />}
          </svg>
        </button>
        <button className="cap-x-wc cap-x-close isl-ctl isl-focus" aria-label="Close window" onClick={() => void send({ type: 'window.close' })}>
          <svg width="14" height="14" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" /></svg>
        </button>
      </span>
    </span>
  );
}
