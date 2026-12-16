// r6 motion pass (agent D2): the pure maths behind settings.motionSet = 'r6'.
import { describe, expect, it } from 'vitest';
import { DECELERATION, Spring, appleSpring, projectDistance, rubberBand } from '../src/renderer/lib/spring';
import { ISLAND, R6, islandSprings } from '../src/renderer/island/springs';
import { IslandGeometry } from '../src/renderer/island/geometry';
import { Arrival, LoadLine, Settle, loadTarget, spanInside } from '../src/renderer/island/capsuleMotion';

const run = (step: (dt: number) => boolean, max = 5) => {
  const dt = 1 / 120;
  let t = 0;
  while (t < max && step(dt)) t += dt;
  return t;
};

describe('appleSpring (SwiftUI duration/bounce)', () => {
  it('matches Spring(duration: 0.5, bounce: 0.3)', () => {
    const p = appleSpring(0.5, 0.3);
    expect(p.stiffness).toBeCloseTo(157.91, 1);
    expect(p.damping).toBeCloseTo(17.59, 1);
  });
  it('bounce 0 is critically damped', () => {
    const p = appleSpring(0.4, 0);
    expect(p.damping / (2 * Math.sqrt(p.stiffness))).toBeCloseTo(1, 6);
  });
  it('damping ratio is 1 - bounce', () => {
    const p = appleSpring(0.3, 0.25);
    expect(p.damping / (2 * Math.sqrt(p.stiffness))).toBeCloseTo(0.75, 6);
  });
  it('every r6 spring settles, none overshoots more than its bounce allows', () => {
    for (const [name, p] of Object.entries(R6)) {
      const s = new Spring(0, p, 0.001).to(1);
      let peak = 0;
      const t = run((dt) => {
        const m = s.step(dt);
        peak = Math.max(peak, s.x);
        return m;
      });
      expect(t, name).toBeLessThan(2.5);
      expect(peak, name).toBeLessThan(1.25);
    }
  });
  it('islandSprings picks the set', () => {
    expect(islandSprings(true)).toBe(R6);
    expect(islandSprings(false)).toBe(ISLAND);
  });
});

describe('rubber band and deceleration (UIScrollView)', () => {
  it('rubberBand gives less the farther you pull and never exceeds the dimension', () => {
    expect(rubberBand(0, 100)).toBe(0);
    expect(rubberBand(-5, 100)).toBe(0);
    const a = rubberBand(50, 100);
    const b = rubberBand(100, 100);
    expect(a).toBeGreaterThan(0);
    expect(b - a).toBeLessThan(a); // diminishing
    expect(rubberBand(1e9, 100)).toBeLessThan(100);
    // f(x) = (1 - 1/(x*0.55/d + 1)) * d
    expect(rubberBand(100, 100)).toBeCloseTo((1 - 1 / 1.55) * 100, 6);
  });
  it('projectDistance: v · d / (1 - d) / 1000', () => {
    expect(projectDistance(1000, DECELERATION.normal)).toBeCloseTo(499, 0);
    expect(projectDistance(1000, DECELERATION.fast)).toBeCloseTo(99, 0);
    expect(projectDistance(-10)).toBeCloseTo(-4.99, 2);
  });
});

describe('IslandGeometry heightDelay (r6: width leads)', () => {
  const home = { x: 540, y: 6, w: 360, h: 44 };
  it('holds the height for the delay from rest, then grows', () => {
    const g = new IslandGeometry(home, R6);
    g.open({ w: 680, h: 420 }, 0.05);
    for (let i = 0; i < 5; i++) g.step(1 / 120);
    expect(g.rect.h).toBeCloseTo(44, 3);
    expect(g.rect.w).toBeGreaterThan(360);
    run((dt) => g.step(dt));
    expect(g.rect.h).toBeCloseTo(420, 0);
    expect(g.phase).toBe('open');
  });
  it('a retarget while open never waits', () => {
    const g = new IslandGeometry(home, R6);
    g.open({ w: 680, h: 420 }, 0.05);
    run((dt) => g.step(dt));
    g.open({ w: 680, h: 300 }, 0.05);
    g.step(1 / 60);
    expect(g.rect.h).toBeLessThan(420);
  });
  it('closes home and snaps exactly', () => {
    const g = new IslandGeometry(home, R6);
    g.open({ w: 680, h: 420 }, 0.05);
    run((dt) => g.step(dt));
    g.close();
    const t = run((dt) => g.step(dt));
    expect(g.phase).toBe('closed');
    expect(g.rect).toEqual(home);
    expect(t).toBeLessThan(0.6);
  });
  it('r5 (no delay) is unchanged: height moves on the first step', () => {
    const g = new IslandGeometry(home);
    g.open({ w: 680, h: 420 });
    g.step(1 / 60);
    expect(g.rect.h).toBeGreaterThan(44);
  });
});

describe('capsule life (capsuleMotion)', () => {
  it('loadTarget rises and never reaches the end', () => {
    expect(loadTarget(0)).toBe(0);
    expect(loadTarget(0.5)).toBeGreaterThan(loadTarget(0.2));
    expect(loadTarget(100)).toBeLessThan(1);
  });
  it('LoadLine: accelerates, holds, fills, sweeps off and goes idle', () => {
    const l = new LoadLine();
    l.start();
    const xs: number[] = [];
    for (let i = 0; i < 120; i++) {
      l.step(1 / 120);
      xs.push(l.x);
    }
    // accelerating out of rest: the second 50 ms covers more than the first
    expect(xs[11]! - xs[5]!).toBeGreaterThan(xs[5]! - xs[0]!);
    expect(l.x).toBeLessThan(0.95);
    expect(l.loading).toBe(true);
    expect(l.finish()).toBe(true);
    let sawFull = false;
    let sawSweep = false;
    const t = run((dt) => {
      const m = l.step(dt);
      if (l.fill >= 0.999) sawFull = true;
      if (l.tail > 0) sawSweep = true;
      return m;
    });
    expect(sawFull && sawSweep).toBe(true);
    expect(l.busy).toBe(false);
    expect(t).toBeLessThan(1);
  });
  it('LoadLine reduced: no travel, fades', () => {
    const l = new LoadLine();
    l.start();
    l.step(0.5, true);
    expect(l.x).toBeCloseTo(loadTarget(0.5), 6);
    l.finish();
    run((dt) => l.step(dt, true));
    expect(l.busy).toBe(false);
  });
  it('finish without a load does nothing', () => {
    expect(new LoadLine().finish()).toBe(false);
  });
  it('Settle breathes once and comes back to exactly 1', () => {
    const s = new Settle();
    s.kick();
    let peak = 1;
    run((dt) => {
      const m = s.step(dt);
      peak = Math.max(peak, s.scale);
      return m;
    });
    expect(peak).toBeGreaterThan(1.003);
    expect(peak).toBeLessThan(1.02);
    expect(s.scale).toBeCloseTo(1, 4);
  });
  it('Arrival draws from the seed and resolves the row in a stagger', () => {
    const a = new Arrival();
    a.start();
    expect(a.width(400)).toBeCloseTo(Arrival.SEED, 3);
    for (let i = 0; i < 30; i++) a.step(1 / 120, 8); // 250 ms
    expect(a.item(0)).toBeGreaterThan(a.item(4));
    const t = run((dt) => a.step(dt, 8));
    expect(a.active).toBe(false);
    expect(a.width(400)).toBe(400);
    expect(t + 0.25).toBeLessThan(0.95);
  });
  it('spanInside', () => {
    expect(spanInside(0, 10, 0, 100)).toBe(1);
    expect(spanInside(95, 10, 0, 100)).toBeCloseTo(0.5, 6);
    expect(spanInside(200, 10, 0, 100)).toBe(0);
  });
});
