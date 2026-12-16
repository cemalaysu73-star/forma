import { describe, expect, it } from 'vitest';
import {
  averageColor, deltaE, extractPalette, familiesOf, familyOf, hexToOklab, labToHex, oklabToRgb, parseHex, rgbToOklab,
} from '../src/shared/features/flow-palette';

/** Build an RGBA image from rows of [r, g, b, a?] fills: [colour, share of pixels]. */
function image(fills: [number[], number][], w = 100, h = 100): Uint8Array {
  const px = new Uint8Array(w * h * 4);
  const total = fills.reduce((a, [, s]) => a + s, 0);
  let p = 0;
  fills.forEach(([c, share], i) => {
    const n = i === fills.length - 1 ? w * h - p : Math.round((share / total) * w * h);
    for (let k = 0; k < n && p < w * h; k++, p++) px.set([c[0]!, c[1]!, c[2]!, c[3] ?? 255], p * 4);
  });
  return px;
}

const near = (hex: string, target: string, tol = 0.04) => deltaE(hexToOklab(hex), hexToOklab(target)) < tol;

describe('OKLab', () => {
  it('maps white to L=1 and black to L=0 with no chroma', () => {
    const w = rgbToOklab(255, 255, 255);
    expect(w[0]).toBeCloseTo(1, 3);
    expect(Math.hypot(w[1], w[2])).toBeLessThan(1e-3);
    expect(rgbToOklab(0, 0, 0)[0]).toBeCloseTo(0, 5);
  });

  it('round-trips sRGB colours', () => {
    for (const hex of ['#c5d8b7', '#ff0000', '#1c1d1d', '#3f5a70', '#fedcba']) {
      expect(labToHex(hexToOklab(hex))).toBe(hex);
    }
    expect(oklabToRgb(0.5, 0, 0)).toEqual([99, 99, 99]);
  });

  it('parses hex strictly', () => {
    expect(parseHex('#FFAA00')).toEqual([255, 170, 0]);
    expect(parseHex('ffaa00')).toEqual([255, 170, 0]);
    expect(parseHex('#fa0')).toBeNull();
    expect(parseHex('nope')).toBeNull();
  });
});

describe('extractPalette', () => {
  it('returns one colour for a flat image', () => {
    const p = extractPalette(image([[[200, 30, 30], 1]]), 100, 100);
    expect(p).toHaveLength(1);
    expect(near(p[0]!.hex, '#c81e1e')).toBe(true);
    expect(p[0]!.weight).toBe(1);
  });

  it('separates two flat colours and reports their shares', () => {
    const p = extractPalette(image([[[20, 40, 200], 3], [[240, 220, 40], 1]]), 100, 100);
    expect(p).toHaveLength(2);
    const blue = p.find((c) => near(c.hex, '#1428c8'))!;
    const yellow = p.find((c) => near(c.hex, '#f0dc28'))!;
    expect(blue.weight).toBeCloseTo(0.75, 1);
    expect(yellow.weight).toBeCloseTo(0.25, 1);
  });

  it('keeps a small vivid accent next to a large neutral ground', () => {
    const p = extractPalette(image([[[245, 245, 240], 70], [[120, 120, 120], 26], [[230, 40, 30], 4]]), 100, 100);
    expect(p.some((c) => near(c.hex, '#e6281e', 0.06))).toBe(true);
    expect(p.some((c) => near(c.hex, '#f5f5f0', 0.05))).toBe(true);
  });

  it('merges shades nobody can tell apart', () => {
    const px = new Uint8Array(40 * 40 * 4);
    for (let i = 0; i < 1600; i++) px.set([100 + (i % 4), 150 + (i % 3), 90, 255], i * 4);
    expect(extractPalette(px, 40, 40)).toHaveLength(1);
  });

  it('never returns more than asked, and orders by prominence', () => {
    const fills: [number[], number][] = [
      [[255, 0, 0], 20], [[0, 255, 0], 18], [[0, 0, 255], 16], [[255, 255, 0], 14], [[255, 0, 255], 12],
      [[0, 255, 255], 10], [[0, 0, 0], 6], [[255, 255, 255], 4],
    ];
    expect(extractPalette(image(fills), 100, 100, 6)).toHaveLength(6);
    expect(extractPalette(image(fills), 100, 100, 3)).toHaveLength(3);
    const w = extractPalette(image(fills), 100, 100, 8);
    expect(w.reduce((a, c) => a + c.weight, 0)).toBeGreaterThan(0.95);
  });

  it('ignores transparent pixels and handles empty input', () => {
    const p = extractPalette(image([[[0, 0, 0, 0], 50], [[10, 200, 90, 255], 50]]), 100, 100);
    expect(p).toHaveLength(1);
    expect(near(p[0]!.hex, '#0ac85a')).toBe(true);
    expect(extractPalette(image([[[1, 2, 3, 0], 1]]), 100, 100)).toEqual([]);
    expect(extractPalette(new Uint8Array(0), 0, 0)).toEqual([]);
  });

  it('is deterministic and fast on a 1080p capture', () => {
    const w = 1920;
    const h = 1080;
    const px = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        px.set([(x * 255) / w, (y * 255) / h, 128 + ((x ^ y) & 31), 255], o);
      }
    }
    const t = performance.now();
    const a = extractPalette(px, w, h);
    expect(performance.now() - t).toBeLessThan(500);
    expect(extractPalette(px, w, h)).toEqual(a);
    expect(a.length).toBeGreaterThan(2);
  });
});

describe('colour families', () => {
  it('names hues', () => {
    const table: Record<string, string> = {
      '#ff0000': 'red', '#ff8800': 'orange', '#ffe600': 'yellow', '#00c000': 'green', '#00e5e5': 'cyan',
      '#0033ff': 'blue', '#8a2be2': 'purple', '#ff4fa8': 'pink', '#000000': 'black', '#101111': 'black',
      '#ffffff': 'white', '#f7f7f4': 'white', '#808080': 'gray', '#9a9a95': 'gray',
    };
    for (const [hex, fam] of Object.entries(table)) expect([hex, familyOf(hex)]).toEqual([hex, fam]);
  });

  it('lists the families an item shows, ignoring crumbs', () => {
    const f = familiesOf([{ hex: '#ffffff', weight: 0.8 }, { hex: '#ff0000', weight: 0.15 }, { hex: '#0000ff', weight: 0.01 }]);
    expect([...f].sort()).toEqual(['red', 'white']);
    expect([...familiesOf([{ hex: '#00ff00', weight: 0.01 }])]).toEqual(['green']);
  });

  it('averages in OKLab, weighted', () => {
    expect(averageColor([])).toBeNull();
    expect(averageColor([{ hex: '#ff0000', weight: 1 }])).toBe('#ff0000');
    const mid = averageColor([{ hex: '#000000', weight: 1 }, { hex: '#ffffff', weight: 1 }])!;
    expect(parseHex(mid)![0]).toBeLessThan(110); // the perceptual midpoint (L 0.5) is darker than the sRGB midpoint 128
    expect(parseHex(mid)![0]).toBeGreaterThan(90);
  });
});
