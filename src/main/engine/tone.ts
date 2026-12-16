// The page's top colour for the capsule (r6, `TabSnapshot.tone`): the per-channel median of the
// page's top pixel rows, from a tiny capture (a 2 px strip). Memory only, never stored or sent.

/** `#rrggbb` from a BGRA bitmap (NativeImage.toBitmap() on Windows and Linux), or null if empty. */
export function medianTone(bgra: Uint8Array, pixels = Math.floor(bgra.length / 4)): string | null {
  const n = Math.min(pixels, Math.floor(bgra.length / 4));
  if (n <= 0) return null;
  const r: number[] = [];
  const g: number[] = [];
  const b: number[] = [];
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (bgra[o + 3] === 0) continue; // transparent: nothing painted there yet
    b.push(bgra[o]!);
    g.push(bgra[o + 1]!);
    r.push(bgra[o + 2]!);
  }
  if (!r.length) return null;
  const med = (a: number[]) => {
    a.sort((x, y) => x - y);
    return a[Math.floor(a.length / 2)]!;
  };
  return `#${[med(r), med(g), med(b)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/** A theme colour from the page (`<meta name="theme-color">`), only if it is a plain `#rrggbb`-able value. */
export function cleanThemeColor(color: string | null | undefined): string | null {
  if (!color) return null;
  const c = color.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(c)) return c;
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(c);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(c);
  if (rgb && (rgb[4] === undefined || Number(rgb[4]) > 0)) {
    const v = [rgb[1], rgb[2], rgb[3]].map((x) => Math.min(255, Number(x)));
    return `#${v.map((x) => x.toString(16).padStart(2, '0')).join('')}`;
  }
  return null;
}
