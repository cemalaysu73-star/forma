import { describe, expect, it } from 'vitest';
import {
  contrast,
  contrastRatio,
  formatColor,
  formatRatio,
  hslToRgb,
  oklchToRgb,
  paletteToCss,
  paletteToTokens,
  parseHex,
  relativeLuminance,
  rgbToHsl,
  rgbToOklab,
  rgbToOklch,
  slug,
  toHex,
} from '../src/shared/features/studio-color';

const close = (a: number, b: number, eps = 1e-4) => expect(Math.abs(a - b)).toBeLessThan(eps);

describe('hex', () => {
  it('parses 6 and 3 digit forms, with or without #', () => {
    expect(parseHex('#1f2937')).toEqual({ r: 31, g: 41, b: 55 });
    expect(parseHex('fff')).toEqual({ r: 255, g: 255, b: 255 });
    expect(parseHex('#abc')).toEqual({ r: 0xaa, g: 0xbb, b: 0xcc });
  });
  it('rejects anything else', () => {
    for (const bad of ['', '#12', '#12345', '#1234567', 'red', '#ggg000', 'url(x)']) expect(parseHex(bad)).toBeNull();
  });
  it('formats uppercase and clamps', () => {
    expect(toHex({ r: 31, g: 41, b: 55 })).toBe('#1F2937');
    expect(toHex({ r: -4, g: 300, b: 127.6 })).toBe('#00FF80');
  });
});

describe('HSL', () => {
  it('matches known values', () => {
    expect(rgbToHsl({ r: 255, g: 0, b: 0 })).toEqual({ h: 0, s: 100, l: 50 });
    const h = rgbToHsl({ r: 31, g: 41, b: 55 });
    close(h.h, 215, 0.01);
    close(h.s, 27.906976, 1e-3);
    close(h.l, 16.862745, 1e-3);
    expect(rgbToHsl({ r: 128, g: 128, b: 128 }).s).toBe(0);
  });
  it('round-trips every channel extreme', () => {
    for (const c of [{ r: 12, g: 200, b: 90 }, { r: 255, g: 255, b: 0 }, { r: 3, g: 7, b: 250 }]) {
      const back = hslToRgb(rgbToHsl(c));
      close(back.r, c.r, 1e-6);
      close(back.g, c.g, 1e-6);
      close(back.b, c.b, 1e-6);
    }
  });
});

describe('OKLCH (Ottosson 2020)', () => {
  it('matches reference values for sRGB primaries', () => {
    // Reference: CSS Color 4 / colorjs.io conversions.
    const red = rgbToOklch({ r: 255, g: 0, b: 0 });
    close(red.l, 0.627955, 1e-5);
    close(red.c, 0.257683, 1e-5);
    close(red.h, 29.2339, 1e-3);
    const green = rgbToOklch({ r: 0, g: 255, b: 0 });
    close(green.l, 0.86644, 1e-5);
    close(green.c, 0.294827, 1e-5);
    close(green.h, 142.4953, 1e-3);
    const blue = rgbToOklch({ r: 0, g: 0, b: 255 });
    close(blue.l, 0.452014, 1e-5);
    close(blue.c, 0.313214, 1e-5);
    close(blue.h, 264.052, 1e-3);
  });
  it('gives white L=1 and greys no chroma or hue', () => {
    const w = rgbToOklab({ r: 255, g: 255, b: 255 });
    close(w.L, 1, 1e-6);
    const g = rgbToOklch({ r: 128, g: 128, b: 128 });
    expect(g.c).toBe(0);
    expect(g.h).toBe(0);
  });
  it('round-trips through oklchToRgb', () => {
    for (let i = 0; i < 200; i++) {
      const c = { r: (i * 37) % 256, g: (i * 91) % 256, b: (i * 151) % 256 };
      const back = oklchToRgb(rgbToOklch(c));
      close(back.r, c.r, 1e-3);
      close(back.g, c.g, 1e-3);
      close(back.b, c.b, 1e-3);
    }
  });
});

describe('formats', () => {
  const c = { r: 255, g: 0, b: 0 };
  it('writes modern CSS notation', () => {
    expect(formatColor(c, 'hex')).toBe('#FF0000');
    expect(formatColor(c, 'rgb')).toBe('rgb(255 0 0)');
    expect(formatColor(c, 'hsl')).toBe('hsl(0 100% 50%)');
    expect(formatColor(c, 'oklch')).toBe('oklch(62.8% 0.2577 29.23)');
    expect(formatColor({ r: 255, g: 255, b: 255 }, 'oklch')).toBe('oklch(100% 0 0)');
  });
});

describe('WCAG 2.x contrast', () => {
  it('uses the relative luminance formula', () => {
    close(relativeLuminance({ r: 255, g: 255, b: 255 }), 1, 1e-9);
    close(relativeLuminance({ r: 0, g: 0, b: 0 }), 0, 1e-9);
  });
  it('matches known ratios', () => {
    close(contrastRatio({ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 }), 21, 1e-9);
    // #767676 on white is the classic 4.54:1 AA boundary grey.
    close(contrastRatio(parseHex('#767676')!, parseHex('#FFFFFF')!), 4.5422, 1e-3);
    // Order does not matter.
    expect(contrastRatio(parseHex('#123456')!, parseHex('#abcdef')!)).toBe(contrastRatio(parseHex('#abcdef')!, parseHex('#123456')!));
  });
  it('applies thresholds without rounding up', () => {
    const v = contrast(parseHex('#777777')!, parseHex('#FFFFFF')!); // 4.48
    expect(v.ratio).toBeLessThan(4.5);
    expect(v.aaNormal).toBe(false);
    expect(v.aaLarge).toBe(true);
    expect(v.nonText).toBe(true);
    expect(formatRatio(v.ratio)).toBe('4.47');
    expect(formatRatio(4.4999)).toBe('4.49');
    const w = contrast(parseHex('#000000')!, parseHex('#FFFFFF')!);
    expect(w.aaaNormal && w.aaaLarge && w.aaNormal).toBe(true);
  });
  it('agrees with the design system contrast table', () => {
    // docs/DESIGN_SYSTEM.md: --ink on dark --chrome is 16.0, --ink-3 on light --raised 5.3.
    // The table rounds to one decimal.
    expect(contrastRatio(parseHex('#f1f1ee')!, parseHex('#151616')!).toFixed(1)).toBe('16.0');
    expect(contrastRatio(parseHex('#6a6d66')!, parseHex('#ffffff')!).toFixed(1)).toBe('5.3');
  });
});

describe('palette export', () => {
  it('slugs names safely', () => {
    expect(slug('Client Work')).toBe('client-work');
    expect(slug('Çizim Masası')).toBe('cizim-masasi');
    expect(slug('42 things')).toBe('palette-42-things');
    expect(slug('!!!')).toBe('palette');
    expect(slug('a'.repeat(100)).length).toBe(40);
  });
  it('writes CSS custom properties', () => {
    expect(paletteToCss('Personal', ['#1F2937', '#C5D8B7'])).toBe(':root {\n  --personal-1: #1f2937;\n  --personal-2: #c5d8b7;\n}\n');
  });
  it('writes W3C design tokens (DTCG) with structured sRGB values', () => {
    const json = JSON.parse(paletteToTokens('Personal', ['#FF0000', 'nope', '#000000']));
    expect(json.personal.$type).toBe('color');
    expect(json.personal['1'].$value).toEqual({ colorSpace: 'srgb', components: [1, 0, 0], alpha: 1, hex: '#ff0000' });
    expect(json.personal['2'].$value.hex).toBe('#000000');
    expect(json.personal['3']).toBeUndefined();
  });
});
