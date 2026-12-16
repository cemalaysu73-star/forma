import { describe, expect, it } from 'vitest';
import { countDuplicates, findDuplicates, idleTabs, tabKey, type TabLike } from '../src/shared/features/flow-tabs';

const tab = (id: string, url: string, o: Partial<TabLike> = {}): TabLike => ({
  id, url, spaceId: 's1', kind: 'web', pinned: false, openedAt: Number(id.replace(/\D/g, '')) || 0, ...o,
});

describe('tabKey', () => {
  it('ignores fragment, trailing slash, case of scheme and host, and default ports', () => {
    const k = tabKey('https://Example.com/docs/');
    expect(k).toBe('https://example.com/docs');
    for (const same of ['https://example.com/docs', 'https://example.com/docs#intro', 'HTTPS://EXAMPLE.COM:443/docs/#x', 'https://example.com/docs//']) {
      expect(tabKey(same)).toBe(k);
    }
  });

  it('keeps the query and any non-default port: those are different pages', () => {
    expect(tabKey('https://a.com/x?id=1')).not.toBe(tabKey('https://a.com/x?id=2'));
    expect(tabKey('http://localhost:3000/')).not.toBe(tabKey('http://localhost:3001/'));
    expect(tabKey('http://a.com/')).not.toBe(tabKey('https://a.com/'));
  });

  it('treats the root path as empty and rejects other schemes', () => {
    expect(tabKey('https://a.com')).toBe(tabKey('https://a.com/'));
    expect(tabKey('forma://settings')).toBeNull();
    expect(tabKey('file:///a.html')).toBeNull();
    expect(tabKey('garbage')).toBeNull();
  });
});

describe('findDuplicates', () => {
  it('keeps the oldest of a group and lists the rest', () => {
    const g = findDuplicates([tab('t1', 'https://a.com/'), tab('t2', 'https://a.com/#x'), tab('t3', 'https://a.com'), tab('t4', 'https://b.com/')], null);
    expect(g).toHaveLength(1);
    expect(g[0]!.keep).toBe('t1');
    expect(g[0]!.close.sort()).toEqual(['t2', 't3']);
  });

  it('prefers the pinned tab, then the active one', () => {
    const pinned = findDuplicates([tab('t1', 'https://a.com/'), tab('t2', 'https://a.com/', { pinned: true })], 't1');
    expect(pinned[0]).toMatchObject({ keep: 't2', close: ['t1'] });
    const active = findDuplicates([tab('t1', 'https://a.com/'), tab('t2', 'https://a.com/')], 't2');
    expect(active[0]).toMatchObject({ keep: 't2', close: ['t1'] });
  });

  it('never closes a pinned tab', () => {
    expect(findDuplicates([tab('t1', 'https://a.com/', { pinned: true }), tab('t2', 'https://a.com/', { pinned: true })], null)).toEqual([]);
    const g = findDuplicates([tab('t1', 'https://a.com/', { pinned: true }), tab('t2', 'https://a.com/', { pinned: true }), tab('t3', 'https://a.com/')], null);
    expect(g[0]!.close).toEqual(['t3']);
  });

  it('does not cross spaces or count internal pages', () => {
    expect(findDuplicates([tab('t1', 'https://a.com/'), tab('t2', 'https://a.com/', { spaceId: 's2' })], null)).toEqual([]);
    expect(findDuplicates([tab('t1', 'forma://settings', { kind: 'internal' }), tab('t2', 'forma://settings', { kind: 'internal' })], null)).toEqual([]);
  });

  it('counts what would be closed', () => {
    expect(countDuplicates([tab('t1', 'https://a.com/'), tab('t2', 'https://a.com/'), tab('t3', 'https://b.com/'), tab('t4', 'https://b.com/'), tab('t5', 'https://b.com/')], null)).toBe(3);
    expect(countDuplicates([], null)).toBe(0);
  });
});

describe('idleTabs', () => {
  const DAY = 86_400_000;
  const now = 100 * DAY;
  const t = (id: string, ageDays: number, o: Partial<{ pinned: boolean; audible: boolean; kind: 'web' | 'internal' }> = {}) => ({
    id, kind: 'web' as const, pinned: false, audible: false, lastUsed: now - ageDays * DAY, ...o,
  });

  it('selects tabs unused for longer than the cutoff', () => {
    expect(idleTabs([t('a', 0.5), t('b', 2), t('c', 9)], 1, now, new Set())).toEqual(['b', 'c']);
    expect(idleTabs([t('a', 0.5), t('b', 2), t('c', 9)], 7, now, new Set())).toEqual(['c']);
    expect(idleTabs([t('a', 29), t('b', 31)], 30, now, new Set())).toEqual(['b']);
  });

  it('spares pinned, audible, active and internal tabs', () => {
    const tabs = [t('p', 50, { pinned: true }), t('s', 50, { audible: true }), t('x', 50), t('i', 50, { kind: 'internal' }), t('k', 50)];
    expect(idleTabs(tabs, 7, now, new Set(['x']))).toEqual(['k']);
  });
});
