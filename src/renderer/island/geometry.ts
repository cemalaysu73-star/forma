// Pure geometry of the island (r5, Ada docked at the top). No DOM: tested in tests/island.test.ts.
//
// IslandGeometry is the spring state of one body: it opens from the capsule's rect, morphs to a
// target (width leads on ISLAND.width, the height grows DOWNWARD on ISLAND.height, the top edge
// stays on the capsule's top), and closes mirrored (it sinks first on ISLAND.sink while the width
// waits; once the height is within 110 px of the capsule it narrows on ISLAND.narrow). Every
// retarget keeps velocity, so an open during a close (or the reverse) never restarts.

import { Spring } from '../lib/spring';
import { ISLAND } from './springs';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** Smoothstep on 0..1 (clamped). */
export const smooth = (t: number) => {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};

/** Raw fraction (0..1) of the row [top, top+height] inside [y, y+h], with an inset margin. */
export function insideFraction(top: number, height: number, y: number, h: number, margin = 0): number {
  if (height <= 0) return 0;
  const a = Math.max(top, y + margin);
  const z = Math.min(top + height, y + h - margin);
  return clamp((z - a) / height, 0, 1);
}

/**
 * Reveal by geometry: how visible a row is, given how much of it the body covers. A row starts to
 * show once 30 % of it is inside and is fully opaque when it is wholly inside (Ada's curve).
 */
export function revealFraction(top: number, height: number, y: number, h: number): number {
  return smooth((insideFraction(top, height, y, h, 3) - 0.3) / 0.7);
}

/** The closing gate: within this many px of the capsule's height, the width may narrow. */
export const NARROW_GATE = 110;
/**
 * A closing body aims a few px inside the capsule: it passes the capsule's outline with speed and
 * vanishes into it (the surface draws nothing inside the capsule's outline), instead of creeping
 * the last pixels on the spring's tail as a ring around the capsule. Closed = inside, snapped home.
 */
export const SINK_INSET = { w: 28, h: 10 };

export type Phase = 'opening' | 'open' | 'closing' | 'closed';

export interface Target {
  w: number;
  h: number;
  /** Centre x; defaults to the capsule's centre. */
  cx?: number;
  /** Top edge; defaults to the capsule's top (the body grows downward). */
  y?: number;
}

export class IslandGeometry {
  readonly cx: Spring;
  readonly y: Spring;
  readonly w: Spring;
  readonly h: Spring;
  phase: Phase = 'closed';
  /** Where the body rests closed: the chrome capsule's rect. */
  home: Rect;
  private gated = false;

  constructor(home: Rect) {
    this.home = { ...home };
    this.cx = new Spring(home.x + home.w / 2, ISLAND.move, 0.02);
    this.y = new Spring(home.y, ISLAND.move, 0.02);
    this.w = new Spring(home.w, ISLAND.width, 0.02);
    this.h = new Spring(home.h, ISLAND.height, 0.02);
  }

  /** Current rect (unsnapped). */
  get rect(): Rect {
    const w = this.w.x;
    return { x: this.cx.x - w / 2, y: this.y.x, w, h: this.h.x };
  }

  /** 0 at the capsule's height, 1 at the target height (can exceed 1 on overshoot). */
  heightProgress(targetH: number): number {
    const d = targetH - this.home.h;
    return d > 0 ? (this.h.x - this.home.h) / d : 1;
  }

  /** The capsule moved (window resize): the closed rect follows; an open body keeps its target. */
  setHome(home: Rect): void {
    this.home = { ...home };
    if (this.phase === 'closed') this.jump(home);
    else if (this.phase === 'closing') this.close();
  }

  /** Open (or retarget while open): width leads, height grows downward. */
  open(t: Target): void {
    this.gated = false;
    this.phase = 'opening';
    this.cx.to(t.cx ?? this.home.x + this.home.w / 2, ISLAND.move);
    this.y.to(t.y ?? this.home.y, ISLAND.move);
    this.w.to(t.w, ISLAND.width);
    this.h.to(t.h, ISLAND.height);
  }

  /** Close, mirrored: the body sinks first; the width waits until it is within the gate. */
  close(): void {
    const home = this.home;
    this.phase = 'closing';
    this.cx.to(home.x + home.w / 2, ISLAND.move);
    this.y.to(home.y, ISLAND.move);
    this.h.to(home.h - SINK_INSET.h, ISLAND.sink);
    if (this.h.x - home.h > NARROW_GATE) {
      this.gated = true;
      // the width holds where it is (keeping any velocity it had, which dies on the sink spring)
      this.w.to(this.w.x, ISLAND.narrow);
    } else {
      this.gated = false;
      this.w.to(home.w - SINK_INSET.w, ISLAND.narrow);
    }
  }

  /** Place without motion. */
  jump(r: Rect): void {
    this.cx.jump(r.x + r.w / 2);
    this.y.jump(r.y);
    this.w.jump(r.w);
    this.h.jump(r.h);
    this.gated = false;
  }

  /** Advance dt seconds. Returns true while anything moves. */
  step(dt: number): boolean {
    if (this.gated && this.h.x - this.home.h <= NARROW_GATE) {
      this.gated = false;
      this.w.to(this.home.w - SINK_INSET.w, ISLAND.narrow);
    }
    const a = this.cx.step(dt);
    const b = this.y.step(dt);
    const c = this.w.step(dt);
    const d = this.h.step(dt);
    if (
      this.phase === 'closing' && !this.gated &&
      this.w.x <= this.home.w && this.h.x <= this.home.h &&
      Math.abs(this.cx.x - (this.home.x + this.home.w / 2)) < 0.5 && Math.abs(this.y.x - this.home.y) < 0.5
    ) {
      this.jump(this.home);
      this.phase = 'closed';
      return false;
    }
    const moving = a || b || c || d || this.gated;
    if (!moving) {
      if (this.phase === 'opening') this.phase = 'open';
      else if (this.phase === 'closing') this.phase = 'closed';
    }
    return moving;
  }
}
