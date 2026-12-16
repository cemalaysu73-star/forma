// Colour palettes from pixels, computed locally. Quantisation is median cut in OKLab
// (perceptually even, so boxes split where colours really differ), refined with a few
// weighted k-means passes, near-duplicates merged, vivid accents ranked up.
// Pure: no DOM, no Electron. Input is a raw RGBA pixel array.

export interface PaletteColor {
  hex: string; // "#rrggbb"
  /** Share of the sampled pixels, 0 to 1. */
  weight: number;
}

export type Lab = readonly [number, number, number];

// ── sRGB <-> OKLab (Björn Ottosson) ──
const toLinear = (c: number): number => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (v: number): number => {
  const x = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.max(0, v) ** (1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(x * 255)));
};

export function rgbToOklab(r: number, g: number, b: number): Lab {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export function oklabToRgb(L: number, a: number, b: number): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

export const hexOf = (r: number, g: number, b: number): string =>
  `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;

export function parseHex(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export const isHex = (s: unknown): s is string => typeof s === 'string' && /^#[0-9a-f]{6}$/i.test(s);

export function hexToOklab(hex: string): Lab {
  const rgb = parseHex(hex) ?? [0, 0, 0];
  return rgbToOklab(rgb[0], rgb[1], rgb[2]);
}

export function labToHex(lab: Lab): string {
  const [r, g, b] = oklabToRgb(lab[0], lab[1], lab[2]);
  return hexOf(r, g, b);
}

/** Euclidean distance in OKLab. Around 0.02 is the least difference a person notices. */
export function deltaE(a: Lab, b: Lab): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export const chromaOf = (lab: Lab): number => Math.hypot(lab[1], lab[2]);

// ── quantiser ──

interface Entry {
  lab: [number, number, number];
  n: number;
}

interface Box {
  items: Entry[];
  total: number;
}

function boxStats(items: Entry[]): { mean: [number, number, number]; range: [number, number, number]; variance: number; total: number } {
  let total = 0;
  const sum = [0, 0, 0];
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const e of items) {
    total += e.n;
    for (let k = 0; k < 3; k++) {
      sum[k]! += e.lab[k]! * e.n;
      lo[k] = Math.min(lo[k]!, e.lab[k]!);
      hi[k] = Math.max(hi[k]!, e.lab[k]!);
    }
  }
  const mean: [number, number, number] = [sum[0]! / total, sum[1]! / total, sum[2]! / total];
  let variance = 0;
  for (const e of items) variance += e.n * ((e.lab[0] - mean[0]) ** 2 + (e.lab[1] - mean[1]) ** 2 + (e.lab[2] - mean[2]) ** 2);
  return { mean, range: [hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!], variance, total };
}

function medianCut(entries: Entry[], target: number): Box[] {
  const boxes: Box[] = [{ items: entries, total: entries.reduce((a, e) => a + e.n, 0) }];
  while (boxes.length < target) {
    // Split the box with the most spread weighted by how many pixels it holds.
    let pick = -1;
    let best = 0;
    boxes.forEach((b, i) => {
      if (b.items.length < 2) return;
      const v = boxStats(b.items).variance;
      if (v > best) {
        best = v;
        pick = i;
      }
    });
    if (pick < 0 || best < 1e-9) break;
    const box = boxes[pick]!;
    const { range } = boxStats(box.items);
    const axis = range[0] * 0.8 >= range[1] && range[0] * 0.8 >= range[2] ? 0 : range[1] >= range[2] ? 1 : 2;
    const sorted = [...box.items].sort((p, q) => p.lab[axis]! - q.lab[axis]!);
    let acc = 0;
    let cut = 0;
    for (; cut < sorted.length - 1; cut++) {
      acc += sorted[cut]!.n;
      if (acc >= box.total / 2) break;
    }
    cut = Math.min(cut, sorted.length - 2); // always leave something on the right
    const left = sorted.slice(0, cut + 1);
    const right = sorted.slice(cut + 1);
    if (!right.length) break;
    boxes.splice(pick, 1,
      { items: left, total: left.reduce((a, e) => a + e.n, 0) },
      { items: right, total: right.reduce((a, e) => a + e.n, 0) },
    );
  }
  return boxes;
}

function refine(entries: Entry[], centers: [number, number, number][], passes: number): { center: [number, number, number]; n: number }[] {
  let cs = centers.map((c) => ({ center: c, n: 0 }));
  for (let p = 0; p < passes; p++) {
    const acc = cs.map(() => ({ s: [0, 0, 0], n: 0 }));
    for (const e of entries) {
      let bi = 0;
      let bd = Infinity;
      cs.forEach((c, i) => {
        const d = (e.lab[0] - c.center[0]) ** 2 + (e.lab[1] - c.center[1]) ** 2 + (e.lab[2] - c.center[2]) ** 2;
        if (d < bd) {
          bd = d;
          bi = i;
        }
      });
      const a = acc[bi]!;
      for (let k = 0; k < 3; k++) a.s[k]! += e.lab[k]! * e.n;
      a.n += e.n;
    }
    cs = cs.map((c, i) => {
      const a = acc[i]!;
      return a.n ? { center: [a.s[0]! / a.n, a.s[1]! / a.n, a.s[2]! / a.n] as [number, number, number], n: a.n } : { center: c.center, n: 0 };
    });
  }
  return cs.filter((c) => c.n > 0);
}

/**
 * The dominant colours of an RGBA image, most prominent first. `count` is at most 8.
 * Transparent pixels are ignored. Returns [] for an empty or fully transparent image.
 */
export function extractPalette(
  rgba: ArrayLike<number>,
  width: number,
  height: number,
  count = 6,
  maxSamples = 24_000,
): PaletteColor[] {
  const pixels = Math.min(width * height, Math.floor(rgba.length / 4));
  if (pixels <= 0) return [];
  const stride = Math.max(1, Math.floor(pixels / maxSamples));

  // 5 bits per channel histogram keeps the entry list small without visible banding.
  const hist = new Map<number, number>();
  let sampled = 0;
  for (let p = 0; p < pixels; p += stride) {
    const o = p * 4;
    if ((rgba[o + 3] ?? 255) < 128) continue;
    const key = ((rgba[o]! >> 3) << 10) | ((rgba[o + 1]! >> 3) << 5) | (rgba[o + 2]! >> 3);
    hist.set(key, (hist.get(key) ?? 0) + 1);
    sampled++;
  }
  if (!sampled) return [];
  const entries: Entry[] = [];
  for (const [key, n] of hist) {
    const r = ((key >> 10) << 3) | 4;
    const g = (((key >> 5) & 31) << 3) | 4;
    const b = ((key & 31) << 3) | 4;
    entries.push({ lab: [...rgbToOklab(r, g, b)] as [number, number, number], n });
  }

  const want = Math.max(1, Math.min(8, count));
  const boxes = medianCut(entries, want + 3);
  const centers = boxes.map((b) => boxStats(b.items).mean);
  const refined = refine(entries, centers, 3);

  // Merge colours nobody can tell apart; the larger one absorbs the smaller.
  refined.sort((a, b) => b.n - a.n);
  const kept: { center: [number, number, number]; n: number }[] = [];
  for (const c of refined) {
    const twin = kept.find((k) => deltaE(k.center, c.center) < 0.06);
    if (twin) {
      const n = twin.n + c.n;
      for (let i = 0; i < 3; i++) twin.center[i] = (twin.center[i]! * twin.n + c.center[i]! * c.n) / n;
      twin.n = n;
    } else kept.push({ center: [...c.center], n: c.n });
  }

  const prominence = (c: { center: [number, number, number]; n: number }) => c.n * (1 + 2.5 * chromaOf(c.center));
  kept.sort((a, b) => prominence(b) - prominence(a));
  return kept.slice(0, want).map((c) => ({ hex: labToHex(c.center), weight: Math.round((c.n / sampled) * 1000) / 1000 }));
}

// ── colour families, for filtering ──

export const COLOR_FAMILIES = ['black', 'gray', 'white', 'red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink'] as const;
export type ColorFamily = (typeof COLOR_FAMILIES)[number];

export const FAMILY_LABEL: Record<ColorFamily, string> = {
  black: 'Black', gray: 'Gray', white: 'White', red: 'Red', orange: 'Orange', yellow: 'Yellow',
  green: 'Green', cyan: 'Cyan', blue: 'Blue', purple: 'Purple', pink: 'Pink',
};

export function familyOf(hex: string): ColorFamily {
  const [L, a, b] = hexToOklab(hex);
  const C = Math.hypot(a, b);
  if (C < 0.035 || L > 0.96 || L < 0.12) return L < 0.33 ? 'black' : L > 0.86 ? 'white' : 'gray';
  const h = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
  // OKLCH hue angles: red sits near 29, orange near 60, yellow near 100, green near 140.
  if (h >= 340 || h < 8) return L > 0.66 ? 'pink' : 'red';
  if (h < 42) return 'red';
  if (h < 80) return 'orange';
  if (h < 125) return 'yellow';
  if (h < 175) return 'green';
  if (h < 225) return 'cyan';
  if (h < 285) return 'blue';
  if (h < 318) return 'purple';
  return 'pink';
}

/** The families an item shows: colours that cover at least `min` of it. */
export function familiesOf(palette: readonly PaletteColor[], min = 0.05): Set<ColorFamily> {
  const out = new Set<ColorFamily>();
  for (const c of palette) if (c.weight >= min) out.add(familyOf(c.hex));
  if (!out.size && palette[0]) out.add(familyOf(palette[0].hex));
  return out;
}

/** Weighted mean of colours in OKLab: the swatch that stands for a family in the library. */
export function averageColor(colors: readonly PaletteColor[]): string | null {
  let total = 0;
  const s = [0, 0, 0];
  for (const c of colors) {
    const lab = hexToOklab(c.hex);
    total += c.weight;
    for (let k = 0; k < 3; k++) s[k]! += lab[k]! * c.weight;
  }
  return total > 0 ? labToHex([s[0]! / total, s[1]! / total, s[2]! / total]) : null;
}
