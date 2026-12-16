import { describe, expect, it } from 'vitest';
import { DEFAULT_LAYOUT, masonry, neighbour, visibleRange } from '../src/shared/features/flow-layout';

const items = (n: number, ratio = 0.75) => Array.from({ length: n }, (_, i) => ({ id: `i${i}`, ratio: i % 3 === 0 ? ratio * 1.6 : ratio }));

describe('masonry', () => {
  it('chooses the column count from the width', () => {
    expect(masonry(items(3), 300).columns).toBe(1);
    expect(masonry(items(3), 600).columns).toBe(2);
    expect(masonry(items(3), 1100).columns).toBe(4);
    expect(masonry(items(3), 4000).columns).toBe(DEFAULT_LAYOUT.maxColumns);
  });

  it('fills the width exactly with gaps between columns', () => {
    const l = masonry(items(20), 1000);
    const last = l.placed.filter((p) => p.column === l.columns - 1)[0]!;
    expect(last.x + last.w).toBeLessThanOrEqual(1000);
    expect(1000 - (last.x + last.w)).toBeLessThan(l.columns); // rounding only
  });

  it('puts each card in the shortest column and never overlaps', () => {
    const l = masonry(items(40), 900);
    for (const a of l.placed) {
      for (const b of l.placed) {
        if (a === b || a.column !== b.column) continue;
        const overlap = a.y < b.y + b.h && b.y < a.y + a.h;
        expect(overlap).toBe(false);
      }
    }
    expect(l.placed.at(-1)!.y + l.placed.at(-1)!.h).toBeLessThanOrEqual(l.height);
  });

  it('balances columns', () => {
    const l = masonry(items(60), 1000);
    const heights = Array.from({ length: l.columns }, (_, c) => Math.max(...l.placed.filter((p) => p.column === c).map((p) => p.y + p.h)));
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(l.colWidth * 2.2);
  });

  it('clamps extreme ratios and survives bad ones', () => {
    const l = masonry([{ id: 'tall', ratio: 20 }, { id: 'flat', ratio: 0.01 }, { id: 'nan', ratio: NaN }, { id: 'zero', ratio: 0 }], 500);
    for (const p of l.placed) {
      expect(p.visual).toBeGreaterThanOrEqual(Math.round(l.colWidth * DEFAULT_LAYOUT.minRatio));
      expect(p.visual).toBeLessThanOrEqual(Math.round(l.colWidth * DEFAULT_LAYOUT.maxRatio));
    }
  });

  it('handles nothing and tiny widths', () => {
    expect(masonry([], 800)).toMatchObject({ height: 0, placed: [] });
    expect(masonry(items(2), 0).columns).toBe(1);
  });
});

describe('visibleRange', () => {
  it('returns only cards near the viewport', () => {
    const l = masonry(items(200), 900);
    const seen = visibleRange(l.placed, 2000, 800, 400);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.length).toBeLessThan(80);
    for (const p of seen) {
      expect(p.y + p.h).toBeGreaterThanOrEqual(1600);
      expect(p.y).toBeLessThanOrEqual(3200);
    }
  });
});

describe('neighbour', () => {
  const l = masonry(items(12, 0.75), 1000); // 4 columns
  const at = (c: number, row: number) => l.placed.filter((p) => p.column === c)[row]!.id;

  it('moves across and down the grid', () => {
    expect(neighbour(l.placed, at(0, 0), 'right')).toBe(at(1, 0));
    expect(neighbour(l.placed, at(1, 0), 'left')).toBe(at(0, 0));
    expect(neighbour(l.placed, at(1, 0), 'down')).toBe(at(1, 1));
    expect(neighbour(l.placed, at(1, 1), 'up')).toBe(at(1, 0));
  });

  it('stops at the edges', () => {
    expect(neighbour(l.placed, at(0, 0), 'left')).toBeNull();
    expect(neighbour(l.placed, at(0, 0), 'up')).toBeNull();
    expect(neighbour(l.placed, at(3, 0), 'right')).toBeNull();
  });

  it('starts at the first card when nothing is focused', () => {
    expect(neighbour(l.placed, 'gone', 'down')).toBe(l.placed[0]!.id);
  });
});
