import { describe, expect, it } from 'vitest';
import { IslandGeometry, NARROW_GATE, insideFraction, revealFraction } from '../src/renderer/island/geometry';

const capsule = { x: 540, y: 6, w: 360, h: 44 };

function run(g: IslandGeometry, seconds: number, each?: (t: number) => void) {
  const dt = 1 / 120;
  for (let t = 0; t < seconds; t += dt) {
    g.step(dt);
    each?.(t);
  }
}

describe('island geometry', () => {
  it('starts exactly on the capsule', () => {
    const g = new IslandGeometry(capsule);
    expect(g.rect).toEqual(capsule);
    expect(g.phase).toBe('closed');
  });

  it('opens with the width leading and the height growing downward from the capsule top', () => {
    const g = new IslandGeometry(capsule);
    g.open({ w: 680, h: 420 });
    let wAt = -1;
    let hAt = -1;
    run(g, 1.2, (t) => {
      const r = g.rect;
      expect(r.y).toBeCloseTo(capsule.y, 5); // the top edge never moves
      expect(r.x + r.w / 2).toBeCloseTo(capsule.x + capsule.w / 2, 5); // centred on the capsule
      if (wAt < 0 && Math.abs(r.w - 680) < 3) wAt = t;
      if (hAt < 0 && Math.abs(r.h - 420) < 3) hAt = t;
    });
    expect(wAt).toBeGreaterThan(0);
    expect(hAt).toBeGreaterThan(wAt);
    expect(g.phase).toBe('open');
    expect(g.rect.w).toBeCloseTo(680, 1);
    expect(g.rect.h).toBeCloseTo(420, 1);
  });

  it('closes mirrored: the width waits until the body is within the gate', () => {
    const g = new IslandGeometry(capsule);
    g.open({ w: 680, h: 420 });
    run(g, 1.2);
    g.close();
    let narrowedEarly = false;
    run(g, 1.5, () => {
      const r = g.rect;
      if (r.h - capsule.h > NARROW_GATE + 1 && r.w < 679) narrowedEarly = true;
    });
    expect(narrowedEarly).toBe(false);
    expect(g.phase).toBe('closed');
    expect(g.rect.w).toBeCloseTo(capsule.w, 1);
    expect(g.rect.h).toBeCloseTo(capsule.h, 1);
  });

  it('a reopen during a close retargets without restarting', () => {
    const g = new IslandGeometry(capsule);
    g.open({ w: 680, h: 420 });
    run(g, 1.2);
    g.close();
    run(g, 0.08);
    const h = g.rect.h;
    const v = g.h.v;
    expect(v).toBeLessThan(0);
    g.open({ w: 680, h: 420 });
    expect(g.rect.h).toBe(h); // continues from where it is seen
    expect(g.h.v).toBe(v); // with the velocity it had
    run(g, 1.5);
    expect(g.rect.h).toBeCloseTo(420, 1);
  });

  it('follows a moved capsule while closed', () => {
    const g = new IslandGeometry(capsule);
    g.setHome({ x: 600, y: 6, w: 380, h: 44 });
    expect(g.rect).toEqual({ x: 600, y: 6, w: 380, h: 44 });
  });
});

describe('reveal by geometry', () => {
  it('measures how much of a row the body covers', () => {
    expect(insideFraction(100, 40, 0, 200)).toBe(1);
    expect(insideFraction(180, 40, 0, 200)).toBe(0.5);
    expect(insideFraction(220, 40, 0, 200)).toBe(0);
  });
  it('shows a row once 30 % is inside, fully once wholly inside', () => {
    expect(revealFraction(100, 40, 0, 200)).toBe(1);
    expect(revealFraction(190, 40, 0, 200)).toBe(0); // 7 px of 40 inside the 3 px margin: < 30 %
    const half = revealFraction(177, 40, 0, 200); // half inside
    expect(half).toBeGreaterThan(0);
    expect(half).toBeLessThan(1);
  });
});
