import { describe, expect, it } from 'vitest';
import { MAX_SPACE_FILE, buildSpaceFile, fileSlug, parseSpaceFile, stamp, uniqueName } from '../src/shared/features/flow-space';

const base = { name: 'Studio', tint: 2, favorites: [{ url: 'https://figma.com/', title: 'Figma' }], pinned: [{ url: 'https://linear.app/', title: 'Linear' }], note: 'Q1 brand work' };

describe('space file', () => {
  it('round-trips', () => {
    const file = buildSpaceFile(base, new Date('2026-12-15T10:00:00Z'));
    expect(file).toMatchObject({ format: 'forma-space', version: 1, exportedAt: '2026-12-15T10:00:00.000Z' });
    const out = parseSpaceFile(JSON.stringify(file));
    expect(out).toEqual({ ok: true, space: base });
  });

  it('rejects things that are not a space', () => {
    for (const text of ['', 'nope', '[]', '"x"', '{}', JSON.stringify({ format: 'other', version: 1, name: 'x' }), 'x'.repeat(MAX_SPACE_FILE + 1)]) {
      expect(parseSpaceFile(text).ok).toBe(false);
    }
    expect(parseSpaceFile(JSON.stringify({ format: 'forma-space', version: 2, name: 'x' }))).toMatchObject({ ok: false, error: expect.stringMatching(/newer/) });
    expect(parseSpaceFile(JSON.stringify({ format: 'forma-space', version: 1, name: '   ' })).ok).toBe(false);
  });

  it('drops unsafe and malformed links, caps counts and lengths', () => {
    const file = {
      format: 'forma-space', version: 1, name: ` ${'n'.repeat(80)} `, tint: 99, note: 'z'.repeat(900), extra: 'ignored',
      favorites: [
        { url: 'javascript:alert(1)', title: 'x' }, { url: 'file:///etc/passwd', title: 'x' }, { url: 'https://ok.com/', title: 't'.repeat(500) },
        { url: 'https://ok.com/', title: 'dup' }, 7, null, { title: 'no url' }, { url: 'https://a.com/' + 'p'.repeat(3000) },
        ...Array.from({ length: 30 }, (_, i) => ({ url: `https://s${i}.com/`, title: '' })),
      ],
      pinned: 'not an array',
    };
    const r = parseSpaceFile(JSON.stringify(file));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.space.name).toHaveLength(48);
    expect(r.space.tint).toBe(0);
    expect(r.space.note).toHaveLength(500);
    expect(r.space.favorites).toHaveLength(12);
    expect(r.space.favorites[0]).toEqual({ url: 'https://ok.com/', title: 't'.repeat(200) });
    expect(r.space.favorites.every((f) => /^https?:/.test(f.url))).toBe(true);
    expect(r.space.pinned).toEqual([]);
  });
});

describe('names', () => {
  it('makes a unique name', () => {
    expect(uniqueName('Studio', ['Personal'])).toBe('Studio');
    expect(uniqueName('Studio', ['studio'])).toBe('Studio (2)');
    expect(uniqueName('Studio', ['Studio', 'Studio (2)'])).toBe('Studio (3)');
    expect(uniqueName('x'.repeat(48), ['x'.repeat(48)])).toHaveLength(48);
  });

  it('makes a safe file slug', () => {
    expect(fileSlug('Client A / Brand "2026"')).toBe('client-a-brand-2026');
    expect(fileSlug('İstanbul Stüdyo')).toBe('istanbul-studyo');
    expect(fileSlug('日本語')).toBe('space');
    expect(fileSlug('../../etc')).toBe('etc');
  });

  it('stamps a session name', () => {
    expect(stamp(new Date(2026, 11, 15, 14, 32))).toMatch(/15 Dec.*14:32/);
  });
});
