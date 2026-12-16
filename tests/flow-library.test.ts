import { describe, expect, it } from 'vitest';
import type { Collection, LibraryItem } from '../src/shared/features/flow';
import { NO_FILTERS, filterItems, isFiltered, itemRatio, normalizeTag, normalizeTags, tagCounts, familyCounts } from '../src/shared/features/flow-library';

let n = 0;
const item = (o: Partial<LibraryItem>): LibraryItem => ({
  id: `i${++n}`, kind: 'page', title: '', url: 'https://example.com/', site: 'example.com', favicon: null, text: '', imageUrl: '',
  note: '', tags: [], collectionId: null, palette: [], w: 720, h: 450, hasThumb: true, createdAt: n * 1000, ...o,
});
const cols: Collection[] = [{ id: 'c1', name: 'Typography', createdAt: 1 }, { id: 'c2', name: 'Client Acme', createdAt: 2 }];

const lib = [
  item({ title: 'Grotesk specimen', site: 'type.example', tags: ['type', 'poster'], collectionId: 'c1', palette: [{ hex: '#ff0000', weight: 0.4 }, { hex: '#ffffff', weight: 0.6 }] }),
  item({ title: 'Brutalist portfolio', site: 'folio.dev', tags: ['portfolio'], note: 'great grid and scroll behaviour', palette: [{ hex: '#101111', weight: 0.9 }] }),
  item({ title: 'Landing for Acme', site: 'acme.com', collectionId: 'c2', tags: ['landing', 'type'], palette: [{ hex: '#0033ff', weight: 0.5 }] }),
  item({ kind: 'text', title: 'Essay', text: 'Whitespace is not empty space; it is structure.', site: 'essays.net' }),
];

describe('filterItems', () => {
  it('returns everything newest first without a query', () => {
    expect(filterItems(lib, NO_FILTERS, cols).map((i) => i.title)).toEqual(['Essay', 'Landing for Acme', 'Brutalist portfolio', 'Grotesk specimen']);
  });

  it('searches titles, sites, notes, text and tags fuzzily', () => {
    const t = (q: string) => filterItems(lib, { ...NO_FILTERS, q }, cols).map((i) => i.title);
    expect(t('grotesk')[0]).toBe('Grotesk specimen');
    expect(t('folio.dev')).toEqual(['Brutalist portfolio']);
    expect(t('scroll behav')).toEqual(['Brutalist portfolio']);
    expect(t('whitespace structure')).toEqual(['Essay']);
    expect(t('acme')).toContain('Landing for Acme');
    expect(t('nothing matches this')).toEqual([]);
  });

  it('matches the collection name', () => {
    expect(filterItems(lib, { ...NO_FILTERS, q: 'typography' }, cols).map((i) => i.title)).toEqual(['Grotesk specimen']);
  });

  it('requires every word to match somewhere', () => {
    expect(filterItems(lib, { ...NO_FILTERS, q: 'brutalist acme' }, cols)).toEqual([]);
    expect(filterItems(lib, { ...NO_FILTERS, q: 'landing acme' }, cols)).toHaveLength(1);
  });

  it('treats #word as a tag search', () => {
    expect(filterItems(lib, { ...NO_FILTERS, q: '#type' }, cols).map((i) => i.title).sort()).toEqual(['Grotesk specimen', 'Landing for Acme']);
    expect(filterItems(lib, { ...NO_FILTERS, q: '#' }, cols)).toHaveLength(4); // a lone # is the start of a tag, not a filter
  });

  it('filters by collection, none, tag and colour family together', () => {
    expect(filterItems(lib, { ...NO_FILTERS, collection: 'c1' }, cols)).toHaveLength(1);
    expect(filterItems(lib, { ...NO_FILTERS, collection: 'none' }, cols).map((i) => i.title).sort()).toEqual(['Brutalist portfolio', 'Essay']);
    expect(filterItems(lib, { ...NO_FILTERS, tag: 'type' }, cols)).toHaveLength(2);
    expect(filterItems(lib, { ...NO_FILTERS, family: 'red' }, cols).map((i) => i.title)).toEqual(['Grotesk specimen']);
    expect(filterItems(lib, { ...NO_FILTERS, tag: 'type', family: 'blue' }, cols).map((i) => i.title)).toEqual(['Landing for Acme']);
  });

  it('knows when anything is filtered', () => {
    expect(isFiltered(NO_FILTERS)).toBe(false);
    expect(isFiltered({ ...NO_FILTERS, q: '  ' })).toBe(false);
    expect(isFiltered({ ...NO_FILTERS, tag: 'x' })).toBe(true);
  });
});

describe('tags', () => {
  it('normalises', () => {
    expect(normalizeTag('  #Hero   Section ')).toBe('hero section');
    expect(normalizeTag('#')).toBe('');
    expect(normalizeTag('x'.repeat(80))).toHaveLength(32);
    expect(normalizeTags(['A', 'a', ' b ', '', '#c'])).toEqual(['a', 'b', 'c']);
    expect(normalizeTags(Array.from({ length: 40 }, (_, i) => `t${i}`))).toHaveLength(16);
  });

  it('counts, most used first', () => {
    expect(tagCounts(lib)).toEqual([
      { tag: 'type', count: 2 }, { tag: 'landing', count: 1 }, { tag: 'poster', count: 1 }, { tag: 'portfolio', count: 1 },
    ].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)));
  });

  it('counts colour families', () => {
    const c = familyCounts(lib);
    expect(c.get('red')).toBe(1);
    expect(c.get('white')).toBe(1);
    expect(c.get('black')).toBe(1);
    expect(c.get('blue')).toBe(1);
  });
});

describe('itemRatio', () => {
  it('follows the thumbnail, with a default before one exists', () => {
    expect(itemRatio(item({ w: 800, h: 400 }))).toBe(0.5);
    expect(itemRatio(item({ w: 0, h: 0 }))).toBe(0.75);
  });
  it('sizes text cards by length', () => {
    const short = itemRatio(item({ kind: 'text', text: 'Hi' }));
    const long = itemRatio(item({ kind: 'text', text: 'x'.repeat(2000) }));
    expect(long).toBeGreaterThan(short);
    expect(long).toBeLessThanOrEqual(1.2);
  });
});
