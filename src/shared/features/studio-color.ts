// Studio colour math: pure functions, no DOM, no Electron. Unit-tested in tests/studio-color.test.ts.
// sRGB transfer function per IEC 61966-2-1, Oklab per Björn Ottosson (2020), contrast per WCAG 2.x.

export interface Rgb {
  r: number; // 0..255
  g: number;
  b: number;
}

export interface Hsl {
  h: number; // 0..360
  s: number; // 0..100
  l: number; // 0..100
}

export interface Oklch {
  l: number; // 0..1
  c: number; // 0..~0.4
  h: number; // 0..360
}

const HEX = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i;

export function isHex(v: string): boolean {
  return HEX.test(v);
}

export function parseHex(v: string): Rgb | null {
  const m = HEX.exec(v.trim());
  if (!m) return null;
  let h = m[1]!;
  if (h.length === 3) h = h.replace(/./g, (c) => c + c);
  const n = Number.parseInt(h, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

const clamp8 = (x: number) => Math.max(0, Math.min(255, Math.round(x)));

export function toHex({ r, g, b }: Rgb): string {
  return `#${[r, g, b].map((x) => clamp8(x).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

export function rgbToHsl({ r, g, b }: Rgb): Hsl {
  const R = r / 255;
  const G = g / 255;
  const B = b / 255;
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const d = max - min;
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (d !== 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === R) h = ((G - B) / d) % 6;
    else if (max === G) h = (B - R) / d + 2;
    else h = (R - G) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: s * 100, l: l * 100 };
}

export function hslToRgb({ h, s, l }: Hsl): Rgb {
  const S = s / 100;
  const L = l / 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = S * Math.min(L, 1 - L);
  const f = (n: number) => L - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return { r: f(0) * 255, g: f(8) * 255, b: f(4) * 255 };
}

/** sRGB 0..1 → linear light. */
export function toLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Linear light → sRGB 0..1. */
export function fromLinear(c: number): number {
  return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
}

export function rgbToOklab({ r, g, b }: Rgb): { L: number; a: number; b: number } {
  const R = toLinear(r / 255);
  const G = toLinear(g / 255);
  const B = toLinear(b / 255);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

export function rgbToOklch(rgb: Rgb): Oklch {
  const { L, a, b } = rgbToOklab(rgb);
  const c = Math.hypot(a, b);
  let h = (Math.atan2(b, a) * 180) / Math.PI;
  if (h < 0) h += 360;
  // Achromatic colours have no meaningful hue; report 0 rather than float noise.
  return { l: L, c: c < 1e-4 ? 0 : c, h: c < 1e-4 ? 0 : h };
}

/** OKLCH → sRGB 0..255, unclamped (out-of-gamut values fall outside 0..255). */
export function oklchToRgb({ l: L, c, h }: Oklch): Rgb {
  const hr = (h * Math.PI) / 180;
  const a = c * Math.cos(hr);
  const b = c * Math.sin(hr);
  const l_ = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const R = 4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_;
  const G = -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_;
  const B = -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_;
  return { r: fromLinear(R) * 255, g: fromLinear(G) * 255, b: fromLinear(B) * 255 };
}

// ── formatting (what the user copies) ────────────────────────────────────────

const trim = (n: number, digits: number) => {
  const s = n.toFixed(digits);
  return s.includes('.') ? s.replace(/\.?0+$/, '') : s;
};

export type ColorFormat = 'hex' | 'rgb' | 'hsl' | 'oklch';
export const COLOR_FORMATS: ColorFormat[] = ['hex', 'rgb', 'hsl', 'oklch'];

export function formatColor(rgb: Rgb, f: ColorFormat): string {
  switch (f) {
    case 'hex':
      return toHex(rgb);
    case 'rgb':
      return `rgb(${clamp8(rgb.r)} ${clamp8(rgb.g)} ${clamp8(rgb.b)})`;
    case 'hsl': {
      const { h, s, l } = rgbToHsl(rgb);
      return `hsl(${trim(h, 1)} ${trim(s, 1)}% ${trim(l, 1)}%)`;
    }
    case 'oklch': {
      const { l, c, h } = rgbToOklch(rgb);
      return `oklch(${trim(l * 100, 2)}% ${trim(c, 4)} ${trim(h, 2)})`;
    }
  }
}

// ── WCAG 2.x contrast ────────────────────────────────────────────────────────

export function relativeLuminance({ r, g, b }: Rgb): number {
  return 0.2126 * toLinear(r / 255) + 0.7152 * toLinear(g / 255) + 0.0722 * toLinear(b / 255);
}

export function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

export interface ContrastVerdict {
  ratio: number;
  /** WCAG 2.x 1.4.3 / 1.4.6 / 1.4.11. Thresholds are compared without rounding up. */
  aaNormal: boolean; // 4.5
  aaLarge: boolean; // 3
  aaaNormal: boolean; // 7
  aaaLarge: boolean; // 4.5
  nonText: boolean; // 3
}

export function contrast(a: Rgb, b: Rgb): ContrastVerdict {
  const ratio = contrastRatio(a, b);
  return {
    ratio,
    aaNormal: ratio >= 4.5,
    aaLarge: ratio >= 3,
    aaaNormal: ratio >= 7,
    aaaLarge: ratio >= 4.5,
    nonText: ratio >= 3,
  };
}

/** "4.53" — truncated, never rounded up past a threshold (4.499 shows 4.49, not 4.50). */
export function formatRatio(ratio: number): string {
  return (Math.floor(ratio * 100) / 100).toFixed(2);
}

// ── palette export ───────────────────────────────────────────────────────────

/** A CSS custom-property / token-safe slug: "Client Work" → "client-work". */
export function slug(name: string, fallback = 'palette'): string {
  const s = name
    .replace(/ı/g, 'i') // Turkish dotless i has no decomposition
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return /^[a-z]/.test(s) ? s : s ? `${fallback}-${s}` : fallback;
}

export function paletteToCss(name: string, hexes: string[]): string {
  const prefix = slug(name);
  const lines = hexes
    .map(parseHex)
    .filter((x): x is Rgb => !!x)
    .map((rgb, i) => `  --${prefix}-${i + 1}: ${toHex(rgb).toLowerCase()};`);
  return `:root {\n${lines.join('\n')}\n}\n`;
}

/**
 * W3C Design Tokens Community Group format (2025.10): a group named after the palette,
 * each token `$type: color` with the structured sRGB value plus its hex fallback.
 */
export function paletteToTokens(name: string, hexes: string[]): string {
  const group: Record<string, unknown> = { $type: 'color' };
  hexes
    .map(parseHex)
    .filter((x): x is Rgb => !!x)
    .forEach((rgb, i) => {
      group[String(i + 1)] = {
        $value: {
          colorSpace: 'srgb',
          components: [rgb.r, rgb.g, rgb.b].map((x) => Number((x / 255).toFixed(4))),
          alpha: 1,
          hex: toHex(rgb).toLowerCase(),
        },
      };
    });
  return `${JSON.stringify({ [slug(name)]: group }, null, 2)}\n`;
}
