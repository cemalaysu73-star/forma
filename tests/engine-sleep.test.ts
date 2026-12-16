// r6 lightness: which background tabs sleep (idle time and memory pressure).
import { describe, expect, it } from 'vitest';
import { LOW_MEMORY_FLOOR_KB, MEMORY_SLEEP_PER_CHECK, lowOnMemory, tabsToSleep } from '../src/main/engine/sleep';

const GB = 1024 * 1024;
const now = 10_000_000;
const min = 60_000;
const tab = (id: string, idleMin: number) => ({ id, lastActiveAt: now - idleMin * min });
const plenty = { total: 16 * GB, free: 8 * GB };
const short = { total: 16 * GB, free: 1 * GB };

describe('lowOnMemory', () => {
  it('is false with plenty free or no information', () => {
    expect(lowOnMemory(plenty)).toBe(false);
    expect(lowOnMemory(null)).toBe(false);
    expect(lowOnMemory({ total: 0, free: 0 })).toBe(false);
    expect(lowOnMemory({ total: Number.NaN, free: 1 })).toBe(false);
  });
  it('is true under 10% free on a large machine', () => {
    expect(lowOnMemory({ total: 32 * GB, free: 3 * GB })).toBe(true);
    expect(lowOnMemory({ total: 32 * GB, free: 4 * GB })).toBe(false);
  });
  it('uses the 1 GB floor on small machines, capped at a quarter of memory', () => {
    expect(lowOnMemory({ total: 4 * GB, free: LOW_MEMORY_FLOOR_KB - 1 })).toBe(true);
    expect(lowOnMemory({ total: 2 * GB, free: 0.6 * GB })).toBe(false);
    expect(lowOnMemory({ total: 2 * GB, free: 0.4 * GB })).toBe(true);
  });
});

describe('tabsToSleep', () => {
  it('sleeps tabs idle longer than the setting, oldest first', () => {
    expect(tabsToSleep([tab('a', 10), tab('b', 45), tab('c', 31)], now, 30, plenty)).toEqual(['b', 'c']);
  });
  it('sleeps nothing by time when the setting is 0', () => {
    expect(tabsToSleep([tab('a', 500)], now, 0, plenty)).toEqual([]);
  });
  it('under memory pressure sleeps a few least recently used tabs even before their time', () => {
    const c = [tab('a', 2), tab('b', 9), tab('c', 5), tab('d', 3), tab('e', 4)];
    const out = tabsToSleep(c, now, 30, short);
    expect(out).toHaveLength(MEMORY_SLEEP_PER_CHECK);
    expect(out).toEqual(['b', 'c', 'e']);
  });
  it('under memory pressure also works with idle sleeping off', () => {
    expect(tabsToSleep([tab('a', 20)], now, 0, short)).toEqual(['a']);
  });
  it('never sleeps a tab used in the last minute for memory', () => {
    expect(tabsToSleep([{ id: 'a', lastActiveAt: now - 30_000 }], now, 0, short)).toEqual([]);
  });
  it('adds the memory picks to the idle ones without duplicates', () => {
    const out = tabsToSleep([tab('a', 40), tab('b', 35), tab('c', 3), tab('d', 2), tab('e', 1.5), tab('f', 1.2)], now, 30, short);
    expect(out).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});
