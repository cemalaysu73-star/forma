import { describe, expect, it } from 'vitest';
import { GLASS_INK3, contrast, glassBody, parseColor, toneFrom } from '../src/renderer/chrome/tone';
import { splitHost } from '../src/renderer/island/face';

const ink3 = (m: 'dark' | 'light') => parseColor(GLASS_INK3[m])!;

describe('capsule tone (glass and lit)', () => {
  it('parses the colour forms main can send', () => {
    expect(parseColor('#fff')).toEqual([255, 255, 255]);
    expect(parseColor('#08090A')).toEqual([8, 9, 10]);
    expect(parseColor('#08090aff')).toEqual([8, 9, 10]);
    expect(parseColor('rgb(1, 2, 3)')).toEqual([1, 2, 3]);
    expect(parseColor('nonsense')).toBeNull();
    expect(parseColor(null)).toBeNull();
  });

  it('keeps the band the raw page colour and picks the ink set from the page, not the theme', () => {
    const white = toneFrom('#ffffff', 'dark');
    expect(white.band).toBe('#ffffff');
    expect(white.mode).toBe('light');
    const black = toneFrom('#000000', 'light');
    expect(black.mode).toBe('dark');
  });

  it('falls back to the theme when there is no colour', () => {
    expect(toneFrom(null, 'light')).toEqual({ band: null, glass: null, mode: 'light' });
  });

  it('holds the quietest ink at 4.5:1 or more on the glass body for every page colour', () => {
    // a sweep through greys and saturated hues, including the mid-greys that need the walk
    const samples: string[] = [];
    for (let v = 0; v <= 255; v += 15) samples.push(`rgb(${v}, ${v}, ${v})`);
    for (const c of ['#ff0000', '#00ff00', '#0000ff', '#ffcc00', '#635bff', '#0a2540', '#1e2327', '#f6f8fa', '#7f7f7f', '#808a80']) samples.push(c);
    for (const c of samples) {
      const t = toneFrom(c, 'dark');
      const body = glassBody(parseColor(t.glass)!, t.mode);
      expect(contrast(ink3(t.mode), body), c).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('calms a saturated page colour in the glass tint (no neon capsule)', () => {
    const t = toneFrom('#ff0000', 'dark');
    const [r, g, b] = parseColor(t.glass)!;
    expect(r - Math.max(g, b)).toBeLessThan(160);
  });
});

describe('capsule host label', () => {
  it('draws the registrable domain strong and the subdomain quiet', () => {
    expect(splitHost('en.wikipedia.org')).toEqual({ sub: 'en.', domain: 'wikipedia.org' });
    expect(splitHost('github.com')).toEqual({ sub: '', domain: 'github.com' });
    expect(splitHost('news.bbc.co.uk')).toEqual({ sub: 'news.', domain: 'bbc.co.uk' });
    expect(splitHost('a.b.example.com')).toEqual({ sub: 'a.b.', domain: 'example.com' });
    expect(splitHost('localhost')).toEqual({ sub: '', domain: 'localhost' });
    expect(splitHost('127.0.0.1')).toEqual({ sub: '', domain: '127.0.0.1' });
    expect(splitHost('app.local.test:5173')).toEqual({ sub: 'app.', domain: 'local.test:5173' });
  });
});
