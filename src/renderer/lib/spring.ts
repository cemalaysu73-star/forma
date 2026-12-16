// Spring physics for FORMA's interface motion. Pure maths, no DOM: tested in
// tests/motion.test.ts and shared by the JS driver (motion.ts) and the CSS
// tokens (tokens.css carries `linear()` easings generated from these presets).
//
// A spring is a damped harmonic oscillator: m·x'' = −k·(x − target) − c·x'.
// It is solved in closed form, so any frame length gives the exact state and a
// retarget keeps position *and* velocity: a reversed gesture never jumps.

export interface SpringParams {
  /** Stiffness k (N/m with m = 1): how hard it pulls toward the target. */
  stiffness: number;
  /** Damping c: how quickly energy leaves. ζ = c / (2·√(k·m)); ζ = 1 is critical. */
  damping: number;
  mass?: number;
}

/**
 * Presets. Settle times are to within 1 % of the distance travelled (see
 * `settleTime`); every interface preset settles in ≤ 300 ms.
 * - snap:   critically damped, fast. Selection highlights, the active-tab indicator.
 * - glide:  critically damped. Reorder (FLIP), siblings yielding, lateral slides.
 * - settle: underdamped (ζ ≈ 0.66, ~6 % overshoot: about 2 px on a row). Rows arriving and leaving.
 * - sheet:  just under critical (ζ = 0.9). Panels: command center, find, prompts.
 * - lift:   underdamped (ζ = 0.8). A dragged row lifting off the list.
 * - swing:  underdamped (ζ = 0.7, ~4.6 % overshoot). The quadrant turning on its hinge.
 */
export const SPRINGS = {
  snap: { stiffness: 1000, damping: 63.25 },
  glide: { stiffness: 620, damping: 49.8 },
  settle: { stiffness: 560, damping: 31.24 },
  sheet: { stiffness: 700, damping: 47.6 },
  lift: { stiffness: 900, damping: 48 },
  swing: { stiffness: 460, damping: 30 },
} as const satisfies Record<string, SpringParams>;

export type SpringName = keyof typeof SPRINGS;

export function dampingRatio(p: SpringParams): number {
  return p.damping / (2 * Math.sqrt(p.stiffness * (p.mass ?? 1)));
}

/**
 * State of a spring `t` seconds after it had displacement `d0` from its target
 * and velocity `v0`. Returns the new displacement and velocity.
 */
export function solve(p: SpringParams, d0: number, v0: number, t: number): { d: number; v: number } {
  const m = p.mass ?? 1;
  const w0 = Math.sqrt(p.stiffness / m);
  const z = p.damping / (2 * Math.sqrt(p.stiffness * m));
  if (t <= 0) return { d: d0, v: v0 };
  if (Math.abs(z - 1) < 1e-4) {
    // critically damped
    const e = Math.exp(-w0 * t);
    const b = v0 + w0 * d0;
    return { d: (d0 + b * t) * e, v: (b - w0 * (d0 + b * t)) * e };
  }
  if (z < 1) {
    const wd = w0 * Math.sqrt(1 - z * z);
    const e = Math.exp(-z * w0 * t);
    const a = d0;
    const b = (v0 + z * w0 * d0) / wd;
    const c = Math.cos(wd * t);
    const s = Math.sin(wd * t);
    const d = e * (a * c + b * s);
    const v = e * (-z * w0 * (a * c + b * s) + (-a * wd * s + b * wd * c));
    return { d, v };
  }
  // overdamped
  const r = w0 * Math.sqrt(z * z - 1);
  const r1 = -z * w0 + r;
  const r2 = -z * w0 - r;
  const c2 = (v0 - r1 * d0) / (r2 - r1);
  const c1 = d0 - c2;
  const e1 = Math.exp(r1 * t);
  const e2 = Math.exp(r2 * t);
  return { d: c1 * e1 + c2 * e2, v: c1 * r1 * e1 + c2 * r2 * e2 };
}

/**
 * Seconds until a spring released from rest at distance 1 stays within `eps`
 * of its target (and its speed is negligible). Sampled at 1 ms.
 */
export function settleTime(p: SpringParams, eps = 0.01): number {
  let last = 0;
  for (let ms = 1; ms <= 3000; ms++) {
    const { d, v } = solve(p, -1, 0, ms / 1000);
    if (Math.abs(d) > eps || Math.abs(v) > eps * 20) last = ms;
  }
  return last / 1000;
}

/** Peak overshoot past the target, as a fraction of the distance (0 for ζ ≥ 1). */
export function overshoot(p: SpringParams): number {
  const z = dampingRatio(p);
  if (z >= 1) return 0;
  return Math.exp((-z * Math.PI) / Math.sqrt(1 - z * z));
}

/**
 * A CSS `linear()` easing that traces the spring from rest at 0 to 1, and the
 * duration it needs. Used where CSS owns the animation (enter, exit, hover):
 * the curve is the physics, sampled; CSS cannot carry velocity into a
 * retarget, so anything the user can reverse mid-flight uses `Spring` instead.
 */
export function springEasing(p: SpringParams, eps = 0.005): { easing: string; ms: number } {
  const T = settleTime(p, eps);
  const ms = Math.round(T * 1000);
  const n = Math.max(12, Math.min(40, Math.round(ms / 9)));
  const pts: string[] = [];
  for (let i = 0; i <= n; i++) {
    const x = i === 0 ? 0 : i === n ? 1 : 1 + solve(p, -1, 0, (T * i) / n).d;
    pts.push(String(Math.round(x * 1000) / 1000));
  }
  return { easing: `linear(${pts.join(', ')})`, ms };
}

/**
 * One animated scalar. `to()` retargets and keeps the current velocity;
 * `shift()` moves the frame of reference (FLIP) without touching velocity;
 * `step()` advances exactly by the closed-form solution.
 */
export class Spring {
  x: number;
  v = 0;
  target: number;
  params: SpringParams;
  /** Rest thresholds: displacement and speed (units and units/s). */
  precision: number;

  constructor(x: number, params: SpringParams = SPRINGS.glide, precision = 0.05) {
    this.x = x;
    this.target = x;
    this.params = params;
    this.precision = precision;
  }

  get resting(): boolean {
    return Math.abs(this.x - this.target) < this.precision && Math.abs(this.v) < this.precision * 40;
  }

  to(target: number, params?: SpringParams): this {
    this.target = target;
    if (params) this.params = params;
    return this;
  }

  /** Place without motion. */
  jump(x: number): this {
    this.x = x;
    this.target = x;
    this.v = 0;
    return this;
  }

  /** Move position and target together by `dx` (the layout moved under it). */
  shift(dx: number): this {
    this.x += dx;
    return this;
  }

  /** Advance `dt` seconds. Returns true while still moving. */
  step(dt: number): boolean {
    if (this.resting) {
      this.x = this.target;
      this.v = 0;
      return false;
    }
    const { d, v } = solve(this.params, this.x - this.target, this.v, dt);
    this.x = this.target + d;
    this.v = v;
    if (this.resting) {
      this.x = this.target;
      this.v = 0;
      return false;
    }
    return true;
  }
}

/**
 * Pointer velocity from recent samples (units per second), ignoring samples
 * older than `windowMs`. Used to hand a released drag's speed to its spring.
 */
export function releaseVelocity(samples: { t: number; y: number }[], windowMs = 80): number {
  if (samples.length < 2) return 0;
  const last = samples[samples.length - 1]!;
  let first = last;
  for (let i = samples.length - 2; i >= 0; i--) {
    const s = samples[i]!;
    if (last.t - s.t > windowMs) break;
    first = s;
  }
  const dt = (last.t - first.t) / 1000;
  return dt > 0 ? (last.y - first.y) / dt : 0;
}

// ── r6: Apple's parameterisation, scroll physics ──────────────────────────────────────────
// (notes/r6-motion.md "References": SwiftUI `Spring(duration:bounce:)`, UIScrollView.)

/**
 * A spring from a perceptual duration (seconds, about its settling time) and a bounce (-1..1;
 * 0 = critically damped, 0.15 brisk, 0.3 noticeably bouncy), mass 1. Apple's own conversion
 * (WWDC23 "Animate with springs", corrected as Apple's Spring docs confirm:
 * Spring(duration: 0.5, bounce: 0.3) = stiffness 157.9, damping 17.6): damping ratio = 1 − bounce.
 */
export function appleSpring(duration: number, bounce = 0): SpringParams {
  const stiffness = (2 * Math.PI / duration) ** 2;
  const damping = bounce >= 0 ? (4 * Math.PI * (1 - bounce)) / duration : (4 * Math.PI) / (duration * (1 + bounce));
  return { stiffness, damping };
}

/**
 * UIScrollView's rubber band: how far content moves when dragged `over` px past its end, for a
 * viewport of `dim` px. f(x) = (1 − 1 / (x·c/d + 1))·d, c = 0.55. Never stops dead, never exceeds d.
 */
export function rubberBand(over: number, dim: number, c = 0.55): number {
  if (over <= 0 || dim <= 0) return 0;
  return (1 - 1 / ((over * c) / dim + 1)) * dim;
}

/** UIScrollView's deceleration rates, per millisecond. */
export const DECELERATION = { normal: 0.998, fast: 0.99 } as const;

/** Where a flick released at `v` units/s comes to rest under deceleration `rate` (per ms). */
export function projectDistance(v: number, rate: number = DECELERATION.normal): number {
  return ((v / 1000) * rate) / (1 - rate);
}
