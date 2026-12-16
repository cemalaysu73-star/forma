// r6: the page's top colour (src/main/engine/tone.ts).
import { describe, expect, it } from 'vitest';
import { cleanThemeColor, medianTone } from '../src/main/engine/tone';

const px = (...rgb: [number, number, number, number?][]) => Uint8Array.from(rgb.flatMap(([r, g, b, a = 255]) => [b, g, r, a]));

describe('medianTone', () => {
  it('takes the per-channel median of a BGRA row', () => {
    expect(medianTone(px([255, 255, 255], [10, 20, 30], [10, 20, 30]))).toBe('#0a141e');
  });
  it('ignores a few odd pixels (a logo touching the edge)', () => {
    const row = Array.from({ length: 20 }, () => [250, 250, 245] as [number, number, number]);
    row[3] = [0, 0, 0];
    row[4] = [255, 0, 0];
    expect(medianTone(px(...row))).toBe('#fafaf5');
  });
  it('skips transparent pixels and answers null when nothing is painted', () => {
    expect(medianTone(px([1, 2, 3, 0], [40, 50, 60]))).toBe('#28323c');
    expect(medianTone(px([1, 2, 3, 0]))).toBeNull();
    expect(medianTone(new Uint8Array(0))).toBeNull();
  });
});

describe('cleanThemeColor', () => {
  it('accepts hex and rgb forms', () => {
    expect(cleanThemeColor('#ABCDEF')).toBe('#abcdef');
    expect(cleanThemeColor('#fff')).toBe('#ffffff');
    expect(cleanThemeColor('rgb(1, 2, 3)')).toBe('#010203');
    expect(cleanThemeColor('rgba(255,0,0,0.5)')).toBe('#ff0000');
  });
  it('rejects anything else', () => {
    expect(cleanThemeColor(null)).toBeNull();
    expect(cleanThemeColor('red')).toBeNull();
    expect(cleanThemeColor('rgba(1,2,3,0)')).toBeNull();
    expect(cleanThemeColor('url(javascript:1)')).toBeNull();
  });
});
