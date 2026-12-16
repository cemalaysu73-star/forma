import { describe, expect, it } from 'vitest';
import { cleanUrl } from '../src/shared/cleanurl';

describe('cleanUrl', () => {
  it('removes utm_* and click ids, keeps real parameters and the fragment', () => {
    const r = cleanUrl('https://shop.example/p?id=42&utm_source=news&utm_medium=email&gclid=abc#reviews');
    expect(r.url).toBe('https://shop.example/p?id=42#reviews');
    expect(r.removed).toEqual(['utm_source', 'utm_medium', 'gclid']);
  });
  it('drops the ? when nothing is left', () => {
    expect(cleanUrl('https://a.example/x?fbclid=1').url).toBe('https://a.example/x');
    expect(cleanUrl('https://a.example/x?fbclid=1#top').url).toBe('https://a.example/x#top');
    expect(cleanUrl('https://a.example/x?fbclid=1#a?b').url).toBe('https://a.example/x#a?b');
  });
  it('returns the input untouched when clean (no re-encoding)', () => {
    const u = 'https://a.example/search?q=a%20b&page=2';
    expect(cleanUrl(u)).toEqual({ url: u, removed: [] });
  });
  it('never removes generic keys', () => {
    const u = 'https://a.example/?ref=main&source=docs&id=1&si=keep';
    expect(cleanUrl(u).removed).toEqual([]);
  });
  it('removes si only on YouTube and Spotify', () => {
    expect(cleanUrl('https://youtu.be/xyz?si=AbC&t=30').url).toBe('https://youtu.be/xyz?t=30');
    expect(cleanUrl('https://open.spotify.com/track/1?si=q').url).toBe('https://open.spotify.com/track/1');
  });
  it('is case-insensitive on keys and handles repeats', () => {
    expect(cleanUrl('https://a.example/?UTM_Source=x&utm_source=y&a=1').url).toBe('https://a.example/?a=1');
  });
  it('leaves non-web and invalid input alone', () => {
    expect(cleanUrl('mailto:a@b.c?utm_source=x').removed).toEqual([]);
    expect(cleanUrl('not a url').url).toBe('not a url');
  });
});
