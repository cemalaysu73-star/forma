import { describe, expect, it } from 'vitest';
import { deckMetrics, dragFocus, fan, onScreen, projectFocus, rubber } from '../src/renderer/overlay/deckLayout';

const page = { x: 0, y: 56, w: 1200, h: 684 };
const m = deckMetrics(page);
const base = { page, sf: m.sf, sn: m.sn, step: m.step, gap: m.gap, cy: m.cy, vw: 1200, margin: m.margin };

describe('deck fan', () => {
  it('focuses one card larger than the rest, centred when the fan fits', () => {
    const p = fan({ ...base, n: 3, f: 1, groupStarts: [] });
    expect(p[1]!.s).toBeCloseTo(m.sf);
    expect(p[0]!.s).toBeCloseTo(m.sn);
    const left = p[0]!.x;
    const right = p[2]!.x + page.w * p[2]!.s;
    expect((left + right) / 2).toBeCloseTo(600, 3);
  });

  it('opens a gap between space groups', () => {
    const a = fan({ ...base, n: 6, f: 1, groupStarts: [] });
    const b = fan({ ...base, n: 6, f: 1, groupStarts: [3] });
    const strip = (p: typeof a, i: number) => p[i + 1]!.x - p[i]!.x;
    expect(strip(b, 2) - strip(a, 2)).toBeCloseTo(m.gap, 3);
  });

  it('is continuous in the focus (no jumps while scrubbing)', () => {
    let prev = fan({ ...base, n: 12, f: 0, groupStarts: [5] });
    for (let f = 0.01; f <= 11; f += 0.01) {
      const cur = fan({ ...base, n: 12, f, groupStarts: [5] });
      for (let i = 0; i < 12; i++) expect(Math.abs(cur[i]!.x - prev[i]!.x)).toBeLessThan(12);
      prev = cur;
    }
  });

  it('keeps the focus on screen with many cards, and culls the rest', () => {
    const n = 48;
    const p = fan({ ...base, n, f: 30, groupStarts: [20] });
    const focus = p[30]!;
    expect(onScreen(focus, page.w, 1200)).toBe(true);
    const visible = p.filter((x) => onScreen(x, page.w, 1200)).length;
    expect(visible).toBeLessThan(n);
    expect(visible).toBeGreaterThan(5);
  });
});

describe('momentum scrub', () => {
  it('rubber-bands past the ends without stopping', () => {
    expect(rubber(0)).toBe(0);
    expect(rubber(1)).toBeGreaterThan(rubber(0.5));
    expect(rubber(10)).toBeLessThan(1.1);
    expect(dragFocus(0, 200, 52, 5)).toBeLessThan(0);
    expect(dragFocus(0, 200, 52, 5)).toBeGreaterThan(-1.1);
    expect(dragFocus(2, -52, 52, 5)).toBeCloseTo(3);
  });
  it('projects a flick to the card its velocity carries it to', () => {
    expect(projectFocus(2.2, 0, 10)).toBe(2);
    expect(projectFocus(2.2, 10, 10)).toBe(4);
    expect(projectFocus(2.2, -100, 10)).toBe(0);
    expect(projectFocus(8, 100, 10)).toBe(9);
  });
});
