// Library filtering and search over the in-memory index. Pure: the page holds every
// item's light fields, so searching is instant and works offline from any state.

import { fuzzyMatch } from '../fuzzy';
import type { Collection, LibraryItem } from './flow';
import { LIMITS } from './flow';
import { type ColorFamily, familiesOf } from './flow-palette';

export interface Filters {
  q: string;
  /** A collection id, 'none' for items in no collection, or null for everything. */
  collection: string | null;
  tag: string | null;
  family: ColorFamily | null;
}

export const NO_FILTERS: Filters = { q: '', collection: null, tag: null, family: null };

export const isFiltered = (f: Filters): boolean => !!(f.q.trim() || f.collection || f.tag || f.family);

/** Lower-case, one line, no leading #; empty when nothing is left. */
export function normalizeTag(raw: string): string {
  return raw.trim().replace(/^#+/, '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, LIMITS.tag);
}

export function normalizeTags(raw: readonly string[]): string[] {
  const out: string[] = [];
  for (const t of raw) {
    const n = normalizeTag(t);
    if (n && !out.includes(n)) out.push(n);
    if (out.length >= LIMITS.tags) break;
  }
  return out;
}

export function tagCounts(items: readonly LibraryItem[]): { tag: string; count: number }[] {
  const m = new Map<string, number>();
  for (const it of items) for (const t of it.tags) m.set(t, (m.get(t) ?? 0) + 1);
  return [...m.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/** Height over width of an item's visual area. Text items are as tall as their text needs. */
export function itemRatio(it: LibraryItem): number {
  if (it.kind === 'text') return Math.min(1.2, 0.34 + Math.min(it.text.length, 520) / 640);
  return it.w > 0 && it.h > 0 ? it.h / it.w : 0.75;
}

const FIELD_WEIGHT = { title: 1, tags: 0.9, site: 0.8, collection: 0.7, note: 0.6, text: 0.5, url: 0.4 } as const;

function scoreTerm(term: string, it: LibraryItem, collection: string): number {
  if (term.startsWith('#')) {
    const t = term.slice(1);
    if (!t) return 0;
    let best = -Infinity;
    for (const tag of it.tags) best = Math.max(best, fuzzyMatch(t, tag)?.score ?? -Infinity);
    return best;
  }
  const fields: [string, number][] = [
    [it.title, FIELD_WEIGHT.title],
    [it.tags.join(' '), FIELD_WEIGHT.tags],
    [it.site, FIELD_WEIGHT.site],
    [collection, FIELD_WEIGHT.collection],
    [it.note, FIELD_WEIGHT.note],
    [it.text, FIELD_WEIGHT.text],
    [it.url, FIELD_WEIGHT.url],
  ];
  let best = -Infinity;
  for (const [text, w] of fields) {
    if (!text) continue;
    const m = fuzzyMatch(term, text);
    if (m) best = Math.max(best, m.score * w);
  }
  return best;
}

/** Items that pass every filter. With a query: best match first. Otherwise newest first. */
export function filterItems(items: readonly LibraryItem[], f: Filters, collections: readonly Collection[]): LibraryItem[] {
  const names = new Map(collections.map((c) => [c.id, c.name]));
  const terms = f.q.trim().split(/\s+/).filter(Boolean);
  const scored: { it: LibraryItem; s: number }[] = [];
  for (const it of items) {
    if (f.collection === 'none' ? it.collectionId !== null : f.collection && it.collectionId !== f.collection) continue;
    if (f.tag && !it.tags.includes(f.tag)) continue;
    if (f.family && !familiesOf(it.palette).has(f.family)) continue;
    let s = 0;
    let ok = true;
    for (const term of terms) {
      const v = scoreTerm(term, it, it.collectionId ? (names.get(it.collectionId) ?? '') : '');
      if (!Number.isFinite(v)) {
        ok = false;
        break;
      }
      s += v;
    }
    if (ok) scored.push({ it, s });
  }
  scored.sort((a, b) => (terms.length ? b.s - a.s : 0) || b.it.createdAt - a.it.createdAt);
  return scored.map((x) => x.it);
}

/** For each colour family present in the library, how many items show it. */
export function familyCounts(items: readonly LibraryItem[]): Map<ColorFamily, number> {
  const m = new Map<ColorFamily, number>();
  for (const it of items) for (const f of familiesOf(it.palette)) m.set(f, (m.get(f) ?? 0) + 1);
  return m;
}
