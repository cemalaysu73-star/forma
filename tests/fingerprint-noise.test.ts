import { describe, expect, it } from 'vitest';
import { installFarbling, type FarbleConfig, type FarbleKit } from '../src/preload/farble';

const kit = installFarbling({ kitOnly: true } as FarbleConfig, null) as FarbleKit;
const K1 = 'a'.repeat(64);
const K2 = '0123456789abcdef'.repeat(4);

/** A 240x60 opaque image with some structure, like a fingerprinting canvas. */
function image(w = 240, h = 60): Uint8ClampedArray {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    d[i * 4] = (i * 7) & 255;
    d[i * 4 + 1] = (i * 13) & 255;
    d[i * 4 + 2] = (i >> 3) & 255;
    d[i * 4 + 3] = 255;
  }
  return d;
}
const diff = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let n = 0;
  let max = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { n++; max = Math.max(max, Math.abs(a[i]! - b[i]!)); }
  return { n, max };
};

describe('PRNG', () => {
  it('is deterministic for a key and salt, different for another key', () => {
    const a = kit.seed(K1, 1), b = kit.seed(K1, 1), c = kit.seed(K2, 1);
    const ra = [kit.rand(a), kit.rand(a)], rb = [kit.rand(b), kit.rand(b)], rc = [kit.rand(c), kit.rand(c)];
    expect(ra).toEqual(rb);
    expect(ra).not.toEqual(rc);
    for (const v of [...ra, ...rc]) expect(v >= 0 && v < 1).toBe(true);
  });
});

describe('canvas and WebGL pixel noise', () => {
  it('changes a few pixels by exactly one shade, the same way every time for the same key', () => {
    const real = image();
    const a = image(), b = image();
    const na = kit.farblePixels(a, 240, 60, K1, false, 1);
    kit.farblePixels(b, 240, 60, K1, false, 1);
    expect(a).toEqual(b);
    const d = diff(real, a);
    expect(na).toBeGreaterThanOrEqual(8);
    expect(d.n).toBeGreaterThan(0);
    expect(d.n).toBeLessThanOrEqual(na);
    expect(d.max).toBe(1); // one shade
    expect(d.n / real.length).toBeLessThan(0.002); // a tiny fraction of the image
  });
  it('differs between keys (sites, sessions)', () => {
    const a = image(), b = image();
    kit.farblePixels(a, 240, 60, K1, false, 1);
    kit.farblePixels(b, 240, 60, K2, false, 1);
    expect(diff(a, b).n).toBeGreaterThan(0);
  });
  it('never touches alpha and leaves a fully transparent image alone', () => {
    const t = new Uint8ClampedArray(64 * 64 * 4);
    expect(kit.farblePixels(t, 64, 64, K1, false, 1)).toBe(0);
    expect(t.every((v) => v === 0)).toBe(true);
    const a = image();
    kit.farblePixels(a, 240, 60, K1, false, 1);
    for (let i = 3; i < a.length; i += 4) expect(a[i]).toBe(255);
  });
  it('leaves reads smaller than the threshold exact (colour pickers, GPU picking)', () => {
    const px = new Uint8ClampedArray([10, 20, 30, 255]);
    expect(kit.farblePixels(px, 1, 1, K1, false, 256)).toBe(0);
    expect([...px]).toEqual([10, 20, 30, 255]);
  });
  it('strict replaces the image with key-dependent noise, stable for the same key and size', () => {
    const a = image(), b = image(), c = image();
    kit.farblePixels(a, 240, 60, K1, true, 1);
    kit.farblePixels(b, 240, 60, K1, true, 1);
    kit.farblePixels(c, 240, 60, K2, true, 1);
    expect(a).toEqual(b);
    expect(diff(a, c).n).toBeGreaterThan(1000);
    expect(diff(a, image()).n).toBeGreaterThan(a.length / 2); // nothing of the real image survives
  });
  it('does nothing without a key', () => {
    const a = image();
    expect(kit.farblePixels(a, 240, 60, '', false, 1)).toBe(0);
    expect(a).toEqual(image());
  });
});

describe('audio noise', () => {
  const signal = () => Float32Array.from({ length: 44100 }, (_, i) => Math.sin(i / 7) * 0.5);
  it('is around -80 dB, deterministic per key, and keeps silence silent', () => {
    const a = signal(), b = signal(), c = signal(), real = signal();
    a[100] = 0;
    real[100] = 0;
    kit.farbleAudio(a, K1);
    kit.farbleAudio(b, K1);
    kit.farbleAudio(c, K2);
    b[100] = 0;
    expect(Array.from(a)).toEqual(Array.from(b));
    expect(a[100]).toBe(0);
    let maxRel = 0;
    let sumA = 0, sumC = 0, sumR = 0;
    for (let i = 0; i < a.length; i++) {
      if (real[i]) maxRel = Math.max(maxRel, Math.abs(a[i]! / real[i]! - 1));
      if (i >= 4500 && i < 5000) { sumA += Math.abs(a[i]!); sumC += Math.abs(c[i]!); sumR += Math.abs(real[i]!); }
    }
    expect(maxRel).toBeLessThanOrEqual(1.001e-4); // float32 rounding
    expect(maxRel).toBeGreaterThan(0);
    expect(sumA).not.toBe(sumR); // the classic audio fingerprint changes
    expect(sumA).not.toBe(sumC); // and differs between keys
  });
  it('analyser float data moves by at most half a thousandth of a dB; byte data by one step', () => {
    const f = Float32Array.from({ length: 1024 }, (_, i) => -100 + (i % 90));
    const before = Float32Array.from(f);
    f[5] = -Infinity;
    kit.farbleFloatFreq(f, K1);
    expect(f[5]).toBe(-Infinity);
    for (let i = 0; i < f.length; i++) if (i !== 5) expect(Math.abs(f[i]! - before[i]!)).toBeLessThanOrEqual(0.0005 + 1e-6);
    const bytes = Uint8Array.from({ length: 1024 }, (_, i) => i % 256);
    const b0 = Uint8Array.from(bytes);
    kit.farbleBytes(bytes, K1);
    expect(diff(b0, bytes).max).toBeLessThanOrEqual(1);
    expect(bytes[0]).toBe(0); // silent bins stay silent
  });
});

describe('common hardware values', () => {
  it('rounds the core count to 4 or 8', () => {
    expect(kit.hardwareConcurrency(2)).toBe(4);
    expect(kit.hardwareConcurrency(4)).toBe(4);
    expect(kit.hardwareConcurrency(6)).toBe(8);
    expect(kit.hardwareConcurrency(16)).toBe(8);
  });
});

describe('main-world function', () => {
  it('is self-contained: its source refers to no module-level helper', () => {
    const src = installFarbling.toString();
    expect(src).not.toMatch(/\b__name\b|\bimport\(|\brequire\(/);
  });
});
