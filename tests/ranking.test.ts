import { describe, expect, it } from 'vitest';
import { rank, type RankContext } from '../src/renderer/overlay/ranking';
import type { TabSnapshot } from '../src/shared/types';

function tab(id: string, title: string, url: string, spaceId = 's1'): TabSnapshot {
  return {
    id, spaceId, kind: 'web', page: null, url, title, favicon: null, pinned: false, loading: false,
    canGoBack: false, canGoForward: false, audible: false, muted: false, sleeping: false, crashed: false,
    error: null, security: 'secure', zoom: 1, frameWidth: null, openedAt: 0, tone: null,
  };
}

function ctx(over: Partial<RankContext> = {}): RankContext {
  return {
    mode: 'new-tab', activeTab: null, tabs: [], favorites: [], spaces: [{ id: 's1', name: 'Studio', tint: 0 }],
    activeSpaceId: 's1', history: [], engine: 'duckduckgo', httpsFirst: true, theme: 'system',
    sidebarCollapsed: false, closedCount: 0, now: 1_700_000_000_000, ...over,
  };
}

describe('command center ranking', () => {
  it('puts the go row first for a typed address', () => {
    const items = rank('example.com/docs', ctx({ tabs: [tab('a', 'Example docs', 'https://example.com/')] }));
    expect(items[0]?.key).toBe('go');
    expect(items[0]?.title).toBe('Open example.com/docs');
    expect(items[0]?.action).toEqual({ kind: 'navigate', input: 'example.com/docs' });
  });

  it('puts an open tab first when a typed word names it', () => {
    const items = rank('fig', ctx({ tabs: [tab('f', 'Figma – Homepage v3', 'https://www.figma.com/file/x')] }));
    expect(items[0]?.action).toEqual({ kind: 'switchTab', id: 'f' });
    expect(items[1]?.key).toBe('go');
    expect(items[1]?.title).toContain('Search DuckDuckGo for “fig”');
  });

  it('keeps the search first when nothing matches strongly', () => {
    const items = rank('typography scale', ctx({ tabs: [tab('f', 'Figma', 'https://figma.com')] }));
    expect(items[0]?.key).toBe('go');
  });

  it('folds Turkish letters', () => {
    const items = rank('istanbul', ctx({ tabs: [tab('t', 'İstanbul ofisi — plan', 'https://ornek.com.tr/plan')] }));
    const hit = items.find((i) => i.action.kind === 'switchTab');
    expect(hit).toBeTruthy();
    expect(items[0]).toBe(hit);
  });

  it('lists commands first on an empty query in command mode', () => {
    const items = rank('', ctx({ mode: 'command', tabs: [tab('a', 'A', 'https://a.com')] }));
    expect(items.length).toBeGreaterThan(3);
    expect(items[0]?.group).toBe('commands');
    expect(items.slice(0, 5).every((i) => i.group === 'commands')).toBe(true);
  });

  it('drops history rows already open as tabs', () => {
    const items = rank('', ctx({
      tabs: [tab('a', 'A', 'https://a.com/')],
      history: [
        { url: 'https://a.com', title: 'A', host: 'a.com', visitCount: 3, lastVisit: 1 },
        { url: 'https://b.com/', title: 'B', host: 'b.com', visitCount: 1, lastVisit: 1 },
      ],
    }));
    const urls = items.filter((i) => i.group === 'history').map((i) => i.url);
    expect(urls).toEqual(['https://b.com/']);
  });

  it('never offers the active tab as a switch target', () => {
    const t = tab('a', 'Figma', 'https://figma.com');
    const items = rank('figma', ctx({ tabs: [t], activeTab: t }));
    expect(items.some((i) => i.action.kind === 'switchTab')).toBe(false);
  });
});
