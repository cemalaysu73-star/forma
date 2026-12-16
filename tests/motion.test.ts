import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { SPRINGS, Spring, dampingRatio, overshoot, releaseVelocity, settleTime, solve, springEasing } from '../src/renderer/lib/spring';

const sim = (p: (typeof SPRINGS)[keyof typeof SPRINGS], d0: number, v0: number, ms: number, step = 1) => {
  // reference: semi-implicit Euler at 0.1 ms
  let x = d0;
  let v = v0;
  const h = 0.0001;
  for (let t = 0; t < ms / 1000; t += h * step) {
    const a = -p.stiffness * x - p.damping * v;
    v += a * h * step;
    x += v * h * step;
  }
  return { d: x, v };
};

describe('spring solver', () => {
  it('matches a numeric integration for every preset', () => {
    for (const p of Object.values(SPRINGS)) {
      for (const [d0, v0] of [[-1, 0], [33, 0], [-12, 400], [0, -900]] as const) {
        for (const ms of [16, 50, 120, 300]) {
          const a = solve(p, d0, v0, ms / 1000);
          const b = sim(p, d0, v0, ms);
          const scale = Math.max(1, Math.abs(d0), Math.abs(v0) / 50);
          expect(Math.abs(a.d - b.d) / scale).toBeLessThan(0.01);
        }
      }
    }
  });

  it('is exact across frame lengths: one 48 ms step equals three 16 ms steps', () => {
    const p = SPRINGS.settle;
    const one = solve(p, 40, -200, 0.048);
    let s = { d: 40, v: -200 };
    for (let i = 0; i < 3; i++) s = solve(p, s.d, s.v, 0.016);
    expect(s.d).toBeCloseTo(one.d, 6);
    expect(s.v).toBeCloseTo(one.v, 4);
  });

  it('critically damped presets never overshoot; underdamped ones stay small', () => {
    expect(dampingRatio(SPRINGS.snap)).toBeCloseTo(1, 3);
    expect(dampingRatio(SPRINGS.glide)).toBeCloseTo(1, 3);
    for (const p of [SPRINGS.snap, SPRINGS.glide]) {
      for (let ms = 1; ms < 600; ms++) expect(solve(p, -1, 0, ms / 1000).d).toBeLessThanOrEqual(1e-9);
    }
    // settle: a row's slot (33 px) overshoots by 2–4 px at most — the "settle" the brief asks for
    expect(overshoot(SPRINGS.settle) * 33).toBeGreaterThan(1.5);
    expect(overshoot(SPRINGS.settle) * 33).toBeLessThan(4);
    expect(overshoot(SPRINGS.sheet)).toBeLessThan(0.005);
    expect(overshoot(SPRINGS.swing)).toBeLessThan(0.06);
  });

  it('every interface spring is visually done within 350 ms', () => {
    for (const [name, p] of Object.entries(SPRINGS)) {
      const t = settleTime(p, 0.01);
      expect(t, name).toBeLessThanOrEqual(0.35);
    }
  });
});

describe('Spring', () => {
  it('keeps velocity when retargeted: a reversed gesture never jumps', () => {
    const s = new Spring(0, SPRINGS.glide);
    s.to(100);
    for (let i = 0; i < 6; i++) s.step(1 / 60);
    const x = s.x;
    const v = s.v;
    expect(v).toBeGreaterThan(0);
    s.to(0); // reverse mid-flight
    expect(s.x).toBe(x);
    expect(s.v).toBe(v);
    s.step(1 / 60);
    // continuous: the first frame after the reversal still moves forward a little
    expect(s.x).toBeGreaterThan(x);
    expect(s.x - x).toBeLessThan(v / 60 + 0.5);
  });

  it('shift() moves the frame of reference without touching velocity (FLIP)', () => {
    const s = new Spring(0, SPRINGS.glide);
    s.to(10);
    s.step(1 / 60);
    const v = s.v;
    s.shift(33);
    expect(s.v).toBe(v);
    expect(s.target).toBe(10);
  });

  it('comes to rest exactly on target and reports it', () => {
    const s = new Spring(0, SPRINGS.settle, 0.2).to(33);
    let frames = 0;
    while (s.step(1 / 60)) frames++;
    expect(s.x).toBe(33);
    expect(s.v).toBe(0);
    expect(frames).toBeLessThan(30); // < 500 ms at 60 fps, sub-pixel tail cut
  });

  it('jump() places without motion', () => {
    const s = new Spring(5).to(50);
    s.jump(7);
    expect(s.step(1 / 60)).toBe(false);
    expect(s.x).toBe(7);
  });
});

describe('releaseVelocity', () => {
  it('uses only the last 80 ms of pointer samples', () => {
    const samples = [
      { t: 0, y: 0 },
      { t: 100, y: 0 },
      { t: 150, y: 10 },
      { t: 166, y: 20 },
    ];
    // last 80 ms: 100 → 166 ms, 0 → 20 px = 303 px/s
    expect(releaseVelocity(samples)).toBeCloseTo(303, 0);
    expect(releaseVelocity([{ t: 0, y: 5 }])).toBe(0);
  });
});

describe('CSS spring tokens', () => {
  const css = fs.readFileSync(path.join(__dirname, '../src/renderer/styles/tokens.css'), 'utf8');

  it('tokens.css carries every preset, sampled from the same physics', () => {
    for (const [name, p] of Object.entries(SPRINGS)) {
      const e = springEasing(p);
      expect(css, `--spring-${name} drifted: run node scripts/qa-motion.mjs --tokens`).toContain(`--spring-${name}: ${e.easing};`);
      expect(css).toContain(`--spring-${name}-ms: ${e.ms}ms;`);
    }
  });

  it('linear() easings start at 0, end at 1, and settle presets overshoot only slightly', () => {
    for (const p of Object.values(SPRINGS)) {
      const pts = springEasing(p).easing.slice(7, -1).split(', ').map(Number);
      expect(pts[0]).toBe(0);
      expect(pts.at(-1)).toBe(1);
      expect(Math.max(...pts)).toBeLessThan(1.07); // settle: 6.3 %, about 2 px on a row
      expect(pts.length).toBeLessThanOrEqual(41);
    }
  });

  it('reduced motion zeroes travel and shortens every spring', () => {
    const block = css.slice(css.indexOf("[data-motion='reduced'] {"));
    const body = block.slice(0, block.indexOf('}'));
    expect(body).toContain('--travel: 0');
    for (const name of Object.keys(SPRINGS)) expect(body).toMatch(new RegExp(`--spring-${name}-ms: 1[25]0ms`));
  });

  it('hover and press feedback stay inside the brief (press ≤ 100 ms, hover in ≤ 150, out 200)', () => {
    const ms = (k: string) => Number(new RegExp(`--${k}: (\\d+)ms`).exec(css)?.[1]);
    expect(ms('press')).toBeLessThanOrEqual(100);
    expect(ms('hover-in')).toBeLessThanOrEqual(150);
    expect(ms('hover-out')).toBe(200);
  });
});
