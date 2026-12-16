// The capsule's own life in the r6 motion pass (settings.motionSet = 'r6', notes/r6-motion.md).
// The chrome capsule (chrome/Capsule.tsx, agent D1) owns its DOM and its frame loop; this module
// owns the physics and writes only transform/opacity on the elements it is given, so the capsule
// stays one frame loop and one writer per property.
//
// - Arrival (the window opening): the body draws out from its centre (R6.draw), then the row's
//   items resolve left to right in an 18 ms stagger, each revealed by how much of it the growing
//   body covers (reveal by geometry, sideways). Total ≈ 640 ms; never blocks input.
// - LoadLine: real physics. It accelerates out of rest (a spring chasing a target that eases
//   toward 92 %), holds there while the page works, then finishes: it fills on a stiff spring and
//   sweeps off the right end (accelerating out, decelerating off-track), and fades only once gone.
// - Settle: when a page finishes loading the capsule breathes once (scale 1 → 1.008 → 1, R6.settle).
//
// Pure maths (no DOM) except the `apply*` helpers at the end; LoadLine and Arrival are tested in
// tests/capsule-motion.test.ts. Reduced motion: no travel; the load line shows its progress and
// fades, the arrival only fades in, no settle.

import { Spring, appleSpring } from '../lib/spring';
import { R6 } from './springs';
import { clamp, smooth } from './geometry';

/** Hold target while loading: eases from 0 toward 92 % (τ 1.4 s), never reaching it. */
export function loadTarget(t: number): number {
  if (t <= 0) return 0;
  return 0.92 * (1 - Math.exp(-t / 1.4)) + 0.06 * smooth(t / 0.35);
}

const CHASE = { stiffness: 110, damping: 19 }; // ζ 0.9: leaves rest accelerating, no overshoot
const FILL = appleSpring(0.24, 0);
const SWEEP = appleSpring(0.5, 0); // aimed past the end: the visible part is the accelerating half

export class LoadLine {
  /** 0 empty, 1 full; while sweeping 1..2 (the line leaves through the right end). */
  readonly head = new Spring(0, CHASE, 0.0004);
  private sweep = new Spring(1, SWEEP, 0.001);
  private state: 'idle' | 'loading' | 'finishing' | 'sweeping' = 'idle';
  private t = 0;
  /** Opacity 0..1 (only fades at the start and once swept away). */
  opacity = 0;

  get loading(): boolean {
    return this.state === 'loading';
  }

  get busy(): boolean {
    return this.state !== 'idle';
  }

  /**
   * Position of a full-track bar sliding inside a clipping track: 0 = empty, 1 = full,
   * 2 = swept off the right end. (Equivalent to head = min(x,1), tail = max(0,x-1).)
   */
  get x(): number {
    return this.state === 'sweeping' ? this.sweep.x : this.head.x;
  }

  get tail(): number {
    return clamp(this.x - 1, 0, 1);
  }

  get fill(): number {
    return clamp(this.x, 0, 1);
  }

  start(): void {
    if (this.state === 'loading') return;
    const fresh = this.state === 'idle' || this.state === 'sweeping';
    this.state = 'loading';
    this.t = 0;
    if (fresh) {
      this.head.jump(0);
      this.head.params = CHASE;
      this.sweep.jump(1);
    }
  }

  /** The page finished. Returns true if a fill + sweep follows (false if nothing was showing). */
  finish(): boolean {
    if (this.state !== 'loading') return false;
    this.state = 'finishing';
    this.head.to(1, FILL);
    return true;
  }

  /** A different tab, or the load was abandoned: no sweep, just gone. */
  reset(): void {
    this.state = 'idle';
    this.head.jump(0);
    this.sweep.jump(1);
    this.opacity = 0;
  }

  /** Advance dt seconds. Returns true while anything is visible or moving. */
  step(dt: number, reduce = false): boolean {
    switch (this.state) {
      case 'idle':
        return false;
      case 'loading': {
        this.t += dt;
        const target = loadTarget(this.t);
        if (reduce) this.head.jump(target);
        else {
          this.head.to(target, CHASE);
          this.head.step(dt);
        }
        this.opacity = Math.min(1, this.opacity + dt / (reduce ? 0.15 : 0.09));
        return true;
      }
      case 'finishing': {
        if (reduce) this.head.jump(1);
        else this.head.step(dt);
        this.opacity = Math.min(1, this.opacity + dt / 0.09);
        if (this.head.x >= 0.995) {
          this.head.jump(1);
          this.state = 'sweeping';
          this.sweep.jump(1);
          this.sweep.v = 0;
          this.sweep.to(2.6, SWEEP);
        }
        return true;
      }
      case 'sweeping': {
        if (reduce) {
          // no travel: the full line fades out
          this.opacity = Math.max(0, this.opacity - dt / 0.2);
          if (this.opacity <= 0) this.reset();
          return this.busy;
        }
        this.sweep.step(dt);
        if (this.sweep.x >= 2) {
          this.reset();
          return false;
        }
        return true;
      }
    }
  }
}

/** The capsule's settle when a page finishes: a single breath of scale, 1 → ≈1.008 → 1. */
export class Settle {
  readonly s = new Spring(0, R6.settle, 0.00005);

  kick(): void {
    this.s.v += 0.22;
  }

  get scale(): number {
    return 1 + this.s.x;
  }

  step(dt: number): boolean {
    return this.s.step(dt);
  }
}

/** The window opening: the body draws out from its centre, then the row resolves in a stagger. */
export class Arrival {
  /** 0 → 1: the body's width from a round 44 px seed to its full width. */
  readonly draw = new Spring(0, R6.draw, 0.0005);
  private t = 0;
  private on = false;
  private done = true;
  /** Row stagger (s between neighbours) and when the first row item starts (s). */
  static readonly STAGGER = 0.018;
  static readonly ROW_AT = 0.16;
  static readonly SEED = 44;

  start(reduce = false): void {
    this.on = true;
    this.done = false;
    this.t = 0;
    this.draw.jump(0);
    this.draw.to(1, R6.draw);
    if (reduce) this.draw.jump(1);
  }

  get active(): boolean {
    return this.on && !this.done;
  }

  /** The body's width while arriving, given its full width. */
  width(full: number): number {
    if (!this.active) return full;
    const seed = Math.min(Arrival.SEED, full);
    return seed + (full - seed) * this.draw.x;
  }

  /** Whole-capsule opacity (the seed fades in over its first 90 ms). */
  get opacity(): number {
    return this.active ? smooth(this.t / 0.09) : 1;
  }

  /** Item i's stagger progress 0..1 (eased), item 0 is the leftmost. */
  item(i: number): number {
    if (!this.active) return 1;
    return smooth((this.t - Arrival.ROW_AT - i * Arrival.STAGGER) / 0.22);
  }

  /** Seconds until every one of `n` items has resolved. */
  static total(n: number): number {
    return Arrival.ROW_AT + Math.max(0, n - 1) * Arrival.STAGGER + 0.22;
  }

  step(dt: number, items: number): boolean {
    if (!this.active) return false;
    this.t += dt;
    const a = this.draw.step(dt);
    if (!a && this.t >= Arrival.total(items)) {
      this.done = true;
      return false;
    }
    return true;
  }
}

/** Fraction (0..1) of the span [a, a+w] that lies inside [x, x+W]: sideways reveal by geometry. */
export function spanInside(a: number, w: number, x: number, W: number): number {
  if (w <= 0) return 0;
  return clamp((Math.min(a + w, x + W) - Math.max(a, x)) / w, 0, 1);
}

// ── DOM helpers (transform/opacity only) ──────────────────────────────────────────────────

interface ItemBox {
  el: HTMLElement;
  left: number;
  width: number;
  written: string;
}

/**
 * Everything the capsule needs for the r6 pass, in one object the capsule keeps in a ref:
 *   const cm = useRef(new CapsuleMotion()).current;
 *   // in its frame(dt): moving = cm.step(dt, row) || moving; const w = cm.width(fullW); ...
 */
export class CapsuleMotion {
  readonly arrival = new Arrival();
  readonly load = new LoadLine();
  readonly settle = new Settle();
  private items: ItemBox[] = [];
  private rowEl: HTMLElement | null = null;

  /** Start the window-opening sequence (call once when the capsule first mounts in r6). */
  arrive(row: HTMLElement | null, reduce = false): void {
    this.rowEl = row;
    this.items = row
      ? [...row.querySelectorAll<HTMLElement>(':scope > *, :scope > .cap-nav > *')]
          .filter((el) => !el.classList.contains('cap-nav') && el.offsetWidth > 0)
          .map((el) => ({ el, left: 0, width: 0, written: '' }))
      : [];
    this.measure();
    this.arrival.start(reduce);
  }

  /** Item rects relative to the row (layout, read once; transforms excluded). */
  private measure(): void {
    const row = this.rowEl;
    if (!row) return;
    const r0 = row.getBoundingClientRect();
    for (const it of this.items) {
      const r = it.el.getBoundingClientRect();
      it.left = r.left - r0.left;
      it.width = r.width;
    }
    this.items.sort((a, b) => a.left - b.left);
  }

  /** The page started loading / finished / the tab changed. */
  loadStart(): void {
    this.load.start();
  }

  loadEnd(): void {
    if (this.load.finish()) this.settle.kick();
  }

  loadReset(): void {
    this.load.reset();
  }

  /** The body's width this frame (arrival draws it out from its centre). */
  width(full: number): number {
    return this.arrival.width(full);
  }

  /** Advance everything; true while anything moves. */
  step(dt: number, reduce = false): boolean {
    const a = this.arrival.step(dt, this.items.length);
    const b = this.load.step(dt, reduce);
    const c = reduce ? (this.settle.s.jump(0), false) : this.settle.step(dt);
    return a || b || c;
  }

  /**
   * Reveal the row's items by the body's current span (window px) and the stagger. `rowX` is
   * where the row's left edge is drawn this frame (window px). Clears its styles when done.
   */
  applyRow(rowX: number, bodyX: number, bodyW: number): void {
    const active = this.arrival.active;
    this.items.forEach((it, i) => {
      let key = '';
      if (active) {
        const inside = spanInside(rowX + it.left, it.width, bodyX + 10, bodyW - 20);
        const v = Math.min(this.arrival.item(i), smooth(inside));
        key = v >= 0.999 ? '' : `${v.toFixed(3)}`;
        if (key !== it.written) {
          it.el.style.opacity = key ? v.toFixed(3) : '';
          it.el.style.transform = key ? `translate3d(0,${((1 - v) * 5).toFixed(2)}px,0)` : '';
        }
      } else if (it.written) {
        it.el.style.opacity = '';
        it.el.style.transform = '';
      }
      it.written = key;
    });
  }

  /** The capsule stage's breath: individual `scale` property, so it never fights `transform`. */
  applyStage(stage: HTMLElement | null): void {
    if (!stage) return;
    const s = this.settle.scale;
    const o = this.arrival.opacity;
    const sv = Math.abs(s - 1) < 0.0002 ? '' : s.toFixed(5);
    if (stage.style.scale !== sv) stage.style.scale = sv;
    const ov = o >= 0.999 ? '' : o.toFixed(3);
    if (stage.style.opacity !== ov) stage.style.opacity = ov;
  }
}
