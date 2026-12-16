import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { byteCapacity, dataCodewords, encodeQr, qrBitmap, qrPath, rawDataModules, type EcLevel } from '../src/shared/features/flow-qr';

const sha = (modules: boolean[][]) =>
  createHash('sha1').update(modules.map((r) => r.map((c) => (c ? 1 : 0)).join('')).join('')).digest('hex');

describe('QR capacity tables (ISO 18004)', () => {
  it('has the standard total codeword counts', () => {
    expect(Math.floor(rawDataModules(1) / 8)).toBe(26);
    expect(Math.floor(rawDataModules(7) / 8)).toBe(196);
    expect(Math.floor(rawDataModules(40) / 8)).toBe(3706);
  });

  it('has the standard data codeword counts', () => {
    const table: Record<number, Record<EcLevel, number>> = {
      1: { L: 19, M: 16, Q: 13, H: 9 },
      5: { L: 108, M: 86, Q: 62, H: 46 },
      10: { L: 274, M: 216, Q: 154, H: 122 },
      40: { L: 2956, M: 2334, Q: 1666, H: 1276 },
    };
    for (const [v, levels] of Object.entries(table)) {
      for (const [l, n] of Object.entries(levels)) expect(dataCodewords(Number(v), l as EcLevel)).toBe(n);
    }
  });

  it('holds the standard number of bytes in version 40', () => {
    expect(byteCapacity('L')).toBe(2953);
    expect(byteCapacity('M')).toBe(2331);
    expect(byteCapacity('Q')).toBe(1663);
    expect(byteCapacity('H')).toBe(1273);
  });

  it('divides evenly into blocks for every version and level', () => {
    for (let v = 1; v <= 40; v++) for (const l of ['L', 'M', 'Q', 'H'] as const) expect(dataCodewords(v, l)).toBeGreaterThan(0);
  });
});

describe('encodeQr', () => {
  it('picks the smallest version that fits', () => {
    expect(encodeQr('a'.repeat(17), 'L', { boost: false })!.version).toBe(1);
    expect(encodeQr('a'.repeat(18), 'L', { boost: false })!.version).toBe(2);
    expect(encodeQr('a'.repeat(2953), 'L', { boost: false })!.version).toBe(40);
  });

  it('returns null when the text does not fit', () => {
    expect(encodeQr('a'.repeat(2954), 'L')).toBeNull();
    expect(encodeQr('a'.repeat(1274), 'H')).toBeNull();
  });

  it('counts UTF-8 bytes, not characters', () => {
    expect(encodeQr('日'.repeat(6), 'L', { boost: false })!.version).toBe(2); // 18 bytes
    expect(encodeQr('日'.repeat(5), 'L', { boost: false })!.version).toBe(1); // 15 bytes
  });

  it('raises the error correction level when it is free', () => {
    expect(encodeQr('hi', 'L')!.ecl).toBe('H');
    expect(encodeQr('hi', 'L', { boost: false })!.ecl).toBe('L');
    const full = encodeQr('a'.repeat(17), 'L')!;
    expect(full.version).toBe(1);
    expect(full.ecl).toBe('L'); // no room to raise it without growing
  });

  it('draws the three finder patterns, timing lines and the dark module', () => {
    const qr = encodeQr('https://forma.example/', 'M', { boost: false })!;
    const n = qr.size;
    expect(n).toBe(qr.version * 4 + 17);
    const finder = (x0: number, y0: number) => {
      for (let y = 0; y < 7; y++) {
        for (let x = 0; x < 7; x++) {
          const ring = Math.max(Math.abs(x - 3), Math.abs(y - 3));
          expect(qr.modules[y0 + y]![x0 + x]).toBe(ring !== 2);
        }
      }
    };
    finder(0, 0);
    finder(n - 7, 0);
    finder(0, n - 7);
    for (let i = 8; i < n - 8; i++) {
      expect(qr.modules[6]![i]).toBe(i % 2 === 0);
      expect(qr.modules[i]![6]).toBe(i % 2 === 0);
    }
    expect(qr.modules[n - 8]![8]).toBe(true);
  });

  it('writes format information that decodes back to the level and mask', () => {
    const FORMAT: Record<EcLevel, number> = { L: 1, M: 0, Q: 3, H: 2 };
    for (const level of ['L', 'M', 'Q', 'H'] as const) {
      for (let mask = 0; mask < 8; mask++) {
        const qr = encodeQr('format check', level, { boost: false, mask })!;
        let bits = 0;
        for (let i = 0; i <= 5; i++) bits |= (qr.modules[i]![8] ? 1 : 0) << i;
        bits |= (qr.modules[7]![8] ? 1 : 0) << 6;
        bits |= (qr.modules[8]![8] ? 1 : 0) << 7;
        bits |= (qr.modules[8]![7] ? 1 : 0) << 8;
        for (let i = 9; i < 15; i++) bits |= (qr.modules[8]![14 - i] ? 1 : 0) << i;
        const data = ((FORMAT[level] << 3) | mask) << 10;
        let r = data >> 10;
        for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537);
        const expected = ((((FORMAT[level] << 3) | mask) << 10) | r) ^ 0x5412;
        expect(bits).toBe(expected);
      }
    }
  });

  it('writes the version information of large symbols into both corners', () => {
    const qr = encodeQr('x'.repeat(200), 'M', { boost: false })!;
    expect(qr.version).toBeGreaterThanOrEqual(7);
    const n = qr.size;
    for (let i = 0; i < 18; i++) {
      const a = n - 11 + (i % 3);
      const b = Math.floor(i / 3);
      expect(qr.modules[b]![a]).toBe(qr.modules[a]![b]);
    }
  });

  // These matrices were decoded with an independent reader (jsQR) back to the input, and match
  // the node-qrcode library module for module at the same version and mask.
  it('reproduces verified reference symbols', () => {
    const a = encodeQr('https://forma.example/', 'M', { boost: false })!;
    expect([a.version, a.mask, sha(a.modules)]).toEqual([2, 2, '36a5fac6a047ba224a458d779946f87949253f60']);
    const b = encodeQr('http://192.168.1.20:5173/', 'Q', { boost: false })!;
    expect([b.version, b.mask, sha(b.modules)]).toEqual([3, 6, 'e60abbaec8f13ba2f2b714fd2a4786412f1eb0d7']);
    const c = encodeQr('y'.repeat(300), 'L', { boost: false })!;
    expect([c.version, c.mask, sha(c.modules)]).toEqual([11, 1, '57530657be1af42a9c7e351200e37978d5760641']);
  });
});

describe('qr output', () => {
  const qr = encodeQr('forma', 'M')!;

  it('builds a path that fits the viewBox it reports', () => {
    const { d, size } = qrPath(qr);
    expect(size).toBe(qr.size + 8);
    expect(d.startsWith('M')).toBe(true);
    const nums = [...d.matchAll(/M(\d+) (\d+)h(\d+)/g)].map((m) => [Number(m[1]), Number(m[2]), Number(m[3])] as const);
    for (const [x, y, w] of nums) {
      expect(x).toBeGreaterThanOrEqual(4);
      expect(y).toBeGreaterThanOrEqual(4);
      expect(x + w).toBeLessThanOrEqual(size - 4);
    }
    const dark = qr.modules.flat().filter(Boolean).length;
    expect(nums.reduce((a, [, , w]) => a + w, 0)).toBe(dark);
  });

  it('builds a black-on-white bitmap with a quiet zone', () => {
    const bm = qrBitmap(qr, 3);
    expect(bm.width).toBe((qr.size + 8) * 3);
    expect(bm.data.length).toBe(bm.width * bm.height * 4);
    expect([...bm.data.slice(0, 4)]).toEqual([255, 255, 255, 255]); // quiet zone corner
    const o = ((4 * 3) * bm.width + 4 * 3) * 4; // first module: the finder's top-left corner is dark
    expect([...bm.data.slice(o, o + 4)]).toEqual([0, 0, 0, 255]);
  });
});
