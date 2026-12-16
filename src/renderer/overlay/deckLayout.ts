// The deck's pure maths (r5, Ada docked at the top): the fan of numbered cards for a continuous
// focus, the gap between space groups, the culling, and the momentum scrub (rubber band at the
// ends, release projection). No DOM: tested in tests/deck.test.ts.

import { clamp, lerp, smooth } from '../island/geometry';

export interface FanParams {
  /** Card count. */
  n: number;
  /** Continuous focus (0..n-1, may overshoot while rubber-banding). */
  f: number;
  /** First card index of every space group after the first. */
  groupStarts: number[];
  /** The page rect the cards are scaled copies of (window px). */
  page: { x: number; y: number; w: number; h: number };
  /** Scales: focused and normal. */
  sf: number;
  sn: number;
  /** Visible strip of each neighbour (px) and the extra gap between spaces (px). */
  step: number;
  gap: number;
  /** Vertical centre of the cards (window px). */
  cy: number;
  /** Viewport width and side margin. */
  vw: number;
  margin: number;
}

export interface CardPose {
  /** Top-left in window px (the card is the page rect scaled about its top-left). */
  x: number;
  y: number;
  s: number;
  /** Signed distance from the focus, in cards. */
  d: number;
}

export function fan(p: FanParams): CardPose[] {
  const { n, f, page, sf, sn, step, gap } = p;
  const wf = page.w * sf;
  const wn = page.w * sn;
  const out: { cx: number; s: number; d: number }[] = [];
  for (let i = 0; i < n; i++) {
    const d = i - f;
    const ad = Math.abs(d);
    const sg = Math.sign(d);
    const near = Math.min(ad, 1);
    let cx = sg * (near * (wf / 2 + step - wn / 2) + Math.max(ad - 1, 0) * step);
    for (const b of p.groupStarts) cx += gap * (smooth(i - b + 1) - smooth(f - b + 1));
    out.push({ cx, s: lerp(sf, sn, smooth(near)), d });
  }
  // Few cards: centre the whole fan. Many: keep the focus centred, but never leave an empty side.
  let mn = Infinity;
  let mx = -Infinity;
  for (const o of out) {
    const w = page.w * o.s;
    mn = Math.min(mn, o.cx - w / 2);
    mx = Math.max(mx, o.cx + w / 2);
  }
  let shift: number;
  const inner = p.vw - 2 * p.margin;
  if (mx - mn <= inner) shift = p.vw / 2 - (mn + mx) / 2;
  else {
    const fi = clamp(f, 0, Math.max(0, n - 1));
    const i0 = Math.floor(fi);
    const i1 = Math.min(n - 1, i0 + 1);
    const focusCx = lerp(out[i0]?.cx ?? 0, out[i1]?.cx ?? 0, fi - i0);
    shift = clamp(p.vw / 2 - focusCx, p.vw - p.margin - mx, p.margin - mn);
  }
  return out.map((o) => ({ x: o.cx + shift - (page.w * o.s) / 2, y: p.cy - (page.h * o.s) / 2, s: o.s, d: o.d }));
}

/** True when a card at this pose is (partly) inside the viewport, with a margin. */
export function onScreen(pose: CardPose, pageW: number, vw: number, pad = 40): boolean {
  return pose.x + pageW * pose.s > -pad && pose.x < vw + pad;
}

/** Resistance past the ends of the deck: keeps moving, never stops dead (in cards). */
export function rubber(over: number): number {
  return ((1 - 1 / (over * 0.55 + 1)) / 0.55) * 0.6;
}

/** Focus for a drag `dx` px from where it started at `f0`, with rubber banding past the ends. */
export function dragFocus(f0: number, dx: number, step: number, n: number): number {
  const f = f0 - dx / step;
  const max = Math.max(0, n - 1);
  if (f < 0) return -rubber(-f);
  if (f > max) return max + rubber(f - max);
  return f;
}

/** Where a released flick settles: the nearest card to where its velocity would carry it. */
export function projectFocus(f: number, v: number, n: number): number {
  return clamp(Math.round(f + clamp(v, -30, 30) * 0.16), 0, Math.max(0, n - 1));
}

/** Layout constants for a page rect: card scales, step and the cards' vertical centre. */
export function deckMetrics(page: { x: number; y: number; w: number; h: number }) {
  // Above the cards: the space labels (34 px). Below: the caption (64 px).
  const room = page.h - 34 - 64 - 56;
  const sf = clamp(Math.min(0.56, room / page.h, 860 / page.w), 0.3, 0.56);
  const sn = sf * (0.5 / 0.56);
  const cy = page.y + 34 + 28 + (page.h * sf) / 2 + Math.max(0, (room - page.h * sf) / 2);
  return { sf, sn, step: 52, gap: 44, cy, margin: 24 };
}
