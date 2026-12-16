// The island's body as a 9-slice of transformed pieces (r5, Ada). Corners only translate, edges
// stretch along their length (so the 1 px machined hairline stays 1 px at any size), the middle
// scales. The soft shadow is the same 9-slice in gradients. Geometry is snapped to device pixels
// (not CSS px: at 1.25 or 1.5 those differ) and pieces overlap by 1 device px, so they always
// abut without a seam. Shape changes are transform-only: nothing re-lays out while the body morphs.
//
// Usage: const body = new IslandBody(container); body.set(x, y, w, h) every frame.
// Colours come from island.css (--island-body, --island-edge, --island-inner, --island-shadow).

export const ISLAND_R = 22; // outer radius; every surface keeps it (--island-r)
const S = 30; // shadow reach
const OY = 10; // shadow offset
const BASE = 64; // device px: the base size stretched pieces scale from

const PROFILE: [number, number][] = [[0, 1], [0.18, 0.72], [0.38, 0.42], [0.6, 0.18], [0.8, 0.05], [1, 0]];

function stops(): string {
  return PROFILE.map(([p, f]) => `rgba(var(--island-shadow), ${f}) ${ISLAND_R + p * S}px`).join(', ');
}

type Piece = HTMLElement;

export class IslandBody {
  readonly el: HTMLDivElement;
  private b: Record<'m' | 'et' | 'eb' | 'el' | 'er' | 'tl' | 'tr' | 'bl' | 'br', Piece>;
  private sh: Record<'m' | 't' | 'b' | 'l' | 'r' | 'tl' | 'tr' | 'bl' | 'br', Piece>;
  private prev = '';
  private dpr = 0;
  private shadowV = -1;
  /** Last geometry written, snapped (CSS px, on device pixels). */
  rect = { x: 0, y: 0, w: 0, h: 0 };

  constructor(parent: HTMLElement, className = '') {
    const el = document.createElement('div');
    el.className = `island-body ${className}`.trim();
    el.setAttribute('aria-hidden', 'true');
    const mk = (c: string, style = '') => {
      const i = document.createElement('i');
      i.className = c;
      if (style) i.style.cssText = style;
      el.appendChild(i);
      return i;
    };
    const R = ISLAND_R;
    const radial = (pos: string) => `radial-gradient(circle at ${pos}, ${stops()})`;
    const linear = (dir: string) => `linear-gradient(${dir}, rgba(var(--island-shadow),1) ${R}px, ${stops()})`;
    this.sh = {
      tl: mk('s', `background:${radial('100% 100%')}`),
      tr: mk('s', `background:${radial('0% 100%')}`),
      bl: mk('s', `background:${radial('100% 0%')}`),
      br: mk('s', `background:${radial('0% 0%')}`),
      t: mk('s', `background:${linear('to top')}`),
      b: mk('s', `background:${linear('to bottom')}`),
      l: mk('s', `background:${linear('to left')}`),
      r: mk('s', `background:${linear('to right')}`),
      m: mk('s', `background:rgb(var(--island-shadow))`),
    };
    this.b = {
      m: mk('b m'), et: mk('b et'), eb: mk('b eb'), el: mk('b el'), er: mk('b er'),
      tl: mk('b c tl'), tr: mk('b c tr'), bl: mk('b c bl'), br: mk('b c br'),
    };
    parent.appendChild(el);
    this.el = el;
  }

  /**
   * Piece sizes in device pixels. Every piece starts and ends on a device pixel at any display
   * scale (1, 1.25, 1.5...): a corner is round(R * dpr) device px, stretched pieces scale from a
   * 64 device-px base (never from 1 px, whose filtered ends left seams), and edges and the middle
   * reach 1 device px under their neighbours, so nothing between them can ever show through.
   */
  private size(d: number): void {
    if (d === this.dpr) return;
    this.dpr = d;
    const Rd = Math.round(ISLAND_R * d);
    const Sd = Math.round(S * d);
    const px = (n: number) => `${n / d}px`;
    const sz = (n: Piece, w: number, h: number) => {
      n.style.width = px(w);
      n.style.height = px(h);
    };
    const { b, sh } = this;
    for (const c of [b.tl, b.tr, b.bl, b.br]) sz(c, Rd, Rd);
    sz(b.et, BASE, Rd); sz(b.eb, BASE, Rd); sz(b.el, Rd, BASE); sz(b.er, Rd, BASE); sz(b.m, BASE, BASE);
    for (const c of [sh.tl, sh.tr, sh.bl, sh.br]) sz(c, Rd + Sd, Rd + Sd);
    sz(sh.t, BASE, Rd + Sd); sz(sh.b, BASE, Rd + Sd); sz(sh.l, Rd + Sd, BASE); sz(sh.r, Rd + Sd, BASE); sz(sh.m, BASE, BASE);
  }

  set(x: number, y: number, w: number, h: number): void {
    const d = window.devicePixelRatio || 1;
    // Snap like Chromium snaps a box: left and right edges each rounded to device pixels.
    const X = Math.round(x * d);
    const Y = Math.round(y * d);
    const Rd = Math.round(ISLAND_R * d);
    const W = Math.max(2 * Rd, Math.round((x + w) * d) - X);
    const H = Math.max(2 * Rd, Math.round((y + h) * d) - Y);
    const key = `${X},${Y},${W},${H},${d}`;
    if (key === this.prev) return;
    this.prev = key;
    this.size(d);
    this.rect = { x: X / d, y: Y / d, w: W / d, h: H / d };
    const Sd = Math.round(S * d);
    const T = (n: Piece, tx: number, ty: number, sx?: number, sy?: number) => {
      n.style.transform = `translate(${tx / d}px,${ty / d}px)` + (sx != null ? ` scale(${sx / BASE},${sy! / BASE})` : '');
    };
    const { b, sh } = this;
    const iw = W - 2 * Rd;
    const ih = H - 2 * Rd;
    // overlap: stretched pieces reach 1 device px under their neighbours (drawn after them)
    T(b.m, X + Rd - 1, Y + Rd - 1, iw + 2, ih + 2);
    T(b.et, X + Rd - 1, Y, iw + 2, BASE); T(b.eb, X + Rd - 1, Y + H - Rd, iw + 2, BASE);
    T(b.el, X, Y + Rd - 1, BASE, ih + 2); T(b.er, X + W - Rd, Y + Rd - 1, BASE, ih + 2);
    T(b.tl, X, Y); T(b.tr, X + W - Rd, Y); T(b.bl, X, Y + H - Rd); T(b.br, X + W - Rd, Y + H - Rd);
    const sy = Y + Math.round(OY * d);
    T(sh.tl, X - Sd, sy - Sd); T(sh.tr, X + W - Rd, sy - Sd); T(sh.bl, X - Sd, sy + H - Rd); T(sh.br, X + W - Rd, sy + H - Rd);
    T(sh.t, X + Rd, sy - Sd, iw, BASE); T(sh.b, X + Rd, sy + H - Rd, iw, BASE);
    T(sh.l, X - Sd, sy + Rd, BASE, ih); T(sh.r, X + W - Rd, sy + Rd, BASE, ih);
    T(sh.m, X + Rd, sy + Rd, iw, ih);
  }

  /**
   * The soft shadow's strength, 0..1 (times --island-shadow-a). Surfaces start at 0 on the
   * chrome capsule, which carries its own resting shadow, and grow theirs as they open.
   */
  shadow(v: number): void {
    const q = Math.round(Math.max(0, Math.min(1, v)) * 200) / 200;
    if (q === this.shadowV) return;
    this.shadowV = q;
    this.el.style.setProperty('--isl-sh', String(q));
  }

  /** Fraction (0..1) of a row [top, top+height] that lies inside the body: reveal by geometry. */
  inside(top: number, height: number): number {
    const { y, h } = this.rect;
    const a = Math.max(top, y);
    const z = Math.min(top + height, y + h);
    return height > 0 ? Math.max(0, Math.min(1, (z - a) / height)) : 0;
  }

  destroy(): void {
    this.el.remove();
  }
}
