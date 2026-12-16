// Tab hygiene: close duplicates, close tabs nobody has used for a while, sleep background tabs.
// The decisions are pure (shared/features/flow-tabs.ts); this file reads the window's tabs and acts.

import type { Hygiene } from '../../../shared/features/flow';
import { countDuplicates, findDuplicates, idleTabs, type IdleLike, type TabLike } from '../../../shared/features/flow-tabs';
import type { Tab } from '../../tab';
import type { WindowController } from '../../window';
import { hasUnsavedInput } from './capture';

const likeTab = (t: Tab): TabLike => ({ id: t.id, spaceId: t.spaceId, kind: t.kind, url: t.url, pinned: t.pinned, openedAt: t.openedAt });
const likeIdle = (t: Tab): IdleLike => ({
  id: t.id, kind: t.kind, pinned: t.pinned, audible: t.audible, lastUsed: Math.max(t.lastActiveAt, t.openedAt),
});

/** Duplicates are looked for in the space on screen: closing tabs the user cannot see would surprise. */
const inActiveSpace = (w: WindowController): Tab[] => w.tabs.filter((t) => t.spaceId === w.activeSpaceId);

function sleepable(w: WindowController): Tab[] {
  const active = w.activeTab;
  return w.tabs.filter((t) => t.kind === 'web' && !t.sleeping && !t.crashed && !t.audible && t !== active);
}

export function hygieneStats(w: WindowController, now = Date.now()): Hygiene {
  const idle = (days: number) => idleTabs(w.tabs.map(likeIdle), days, now, new Set(w.activeTab ? [w.activeTab.id] : [])).length;
  return {
    duplicates: countDuplicates(inActiveSpace(w).map(likeTab), w.activeTab?.id ?? null),
    idle1d: idle(1),
    idle7d: idle(7),
    idle30d: idle(30),
    awake: sleepable(w).length,
  };
}

/** Close duplicate tabs through the normal close path, so pages can still object (unsaved work). */
export function closeDuplicates(w: WindowController): number {
  const groups = findDuplicates(inActiveSpace(w).map(likeTab), w.activeTab?.id ?? null);
  let n = 0;
  for (const g of groups) {
    for (const id of g.close) {
      w.tabs.find((t) => t.id === id)?.requestClose();
      n++;
    }
  }
  return n;
}

export function closeIdle(w: WindowController, days: number, now = Date.now()): number {
  const ids = idleTabs(w.tabs.map(likeIdle), days, now, new Set(w.activeTab ? [w.activeTab.id] : []));
  for (const id of ids) w.tabs.find((t) => t.id === id)?.requestClose();
  return ids.length;
}

export interface SleepResult {
  slept: number;
  /** Tabs left awake because a form on the page holds text that was not submitted. */
  keptForInput: number;
}

/**
 * Discard the renderer of every background tab. Tabs that play audio, crashed, or hold typed
 * text that was not submitted are left alone. A slept tab keeps its place and its history and
 * loads again the moment it is opened.
 */
export async function sleepBackground(w: WindowController): Promise<SleepResult> {
  const candidates = sleepable(w);
  const dirty = await Promise.all(candidates.map((t) => (t.webContents ? hasUnsavedInput(t.webContents) : Promise.resolve(false))));
  let slept = 0;
  let keptForInput = 0;
  candidates.forEach((tab, i) => {
    if (dirty[i]) {
      keptForInput++;
      return;
    }
    if (tab.sleeping || tab === w.activeTab) return; // changed while we looked
    tab.sleep(); // keeps the back/forward list; ensureView restores it on wake
    tab.loading = false;
    slept++;
  });
  if (slept) w.changed();
  return { slept, keptForInput };
}
