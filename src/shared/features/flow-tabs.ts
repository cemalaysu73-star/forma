// Tab hygiene, as pure functions over plain tab records: which tabs are duplicates,
// and which have gone unused. Main supplies the records and acts on the answers.

export interface TabLike {
  id: string;
  spaceId: string;
  kind: 'web' | 'internal';
  url: string;
  pinned: boolean;
  openedAt: number;
}

/**
 * The identity of a page for duplicate detection: scheme and host lower-cased, default
 * port and fragment dropped, trailing slash dropped. The query stays: it is a different page.
 * Null for anything that is not an http(s) address.
 */
export function tabKey(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, '') : '';
  return `${u.protocol}//${u.host}${path}${u.search}`;
}

export interface DuplicateGroup {
  key: string;
  keep: string;
  close: string[];
}

/**
 * Groups of web tabs in the same space that show the same page. In each group the tab to
 * keep is a pinned one, else the active one, else the one opened first. Pinned tabs are never
 * listed for closing, so a group of only pinned duplicates is left alone.
 */
export function findDuplicates(tabs: readonly TabLike[], activeTabId: string | null): DuplicateGroup[] {
  const groups = new Map<string, TabLike[]>();
  for (const t of tabs) {
    if (t.kind !== 'web') continue;
    const k = tabKey(t.url);
    if (!k) continue;
    const g = `${t.spaceId}\n${k}`;
    (groups.get(g) ?? groups.set(g, []).get(g)!).push(t);
  }
  const out: DuplicateGroup[] = [];
  for (const [g, list] of groups) {
    if (list.length < 2) continue;
    const rank = (t: TabLike) => (t.pinned ? 0 : t.id === activeTabId ? 1 : 2);
    const sorted = [...list].sort((a, b) => rank(a) - rank(b) || a.openedAt - b.openedAt);
    const keep = sorted[0]!;
    const close = sorted.slice(1).filter((t) => !t.pinned).map((t) => t.id);
    if (close.length) out.push({ key: g.slice(g.indexOf('\n') + 1), keep: keep.id, close });
  }
  return out;
}

export const countDuplicates = (tabs: readonly TabLike[], activeTabId: string | null): number =>
  findDuplicates(tabs, activeTabId).reduce((n, g) => n + g.close.length, 0);

export interface IdleLike {
  id: string;
  kind: 'web' | 'internal';
  pinned: boolean;
  audible: boolean;
  /** The later of the last time it was shown and when it was opened. */
  lastUsed: number;
}

const DAY = 86_400_000;

/** Tabs not shown for `days` days, never counting pinned, playing or active ones. */
export function idleTabs(tabs: readonly IdleLike[], days: number, now: number, activeIds: ReadonlySet<string>): string[] {
  const cutoff = now - days * DAY;
  return tabs
    .filter((t) => t.kind === 'web' && !t.pinned && !t.audible && !activeIds.has(t.id) && t.lastUsed < cutoff)
    .map((t) => t.id);
}
