// Saved sessions and space transfer. A session is the tabs of one space under a name; restoring
// it opens them asleep (no page loads until you open one), so a twenty-tab session costs nothing
// until you use it.

import { app, dialog, shell } from 'electron';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { LIMITS } from '../../../shared/features/flow';
import { tabKey } from '../../../shared/features/flow-tabs';
import {
  MAX_SPACE_FILE, buildSpaceFile, fileSlug, parseSpaceFile, stamp, uniqueName, type SpaceLink,
} from '../../../shared/features/flow-space';
import { hostOf } from '../../../shared/url';
import { browser } from '../../browser';
import { Tab } from '../../tab';
import type { WindowController } from '../../window';
import type { FlowDb, SavedSession } from './db';

const webUrl = (u: string) => /^https?:\/\//i.test(u);

/** Display order of a space's tabs: pinned first, then the rest. */
function spaceTabs(w: WindowController, spaceId: string): Tab[] {
  const list = w.tabs.filter((t) => t.spaceId === spaceId && t.kind === 'web' && webUrl(t.url));
  return [...list.filter((t) => t.pinned), ...list.filter((t) => !t.pinned)];
}

export function saveSession(db: FlowDb, w: WindowController, name?: string, now = new Date()): SavedSession | null {
  const space = browser.spaces.find((s) => s.id === w.activeSpaceId);
  const tabs = spaceTabs(w, w.activeSpaceId).slice(0, LIMITS.sessionTabs);
  if (!tabs.length) return null;
  const label = name?.replace(/\s+/g, ' ').trim() || `${space?.name ?? 'Tabs'}, ${stamp(now)}`;
  return db.addSession({
    name: label,
    space: space?.name ?? '',
    tabs: tabs.map((t) => ({ url: t.url, title: t.title || hostOf(t.url), pinned: t.pinned })),
  });
}

/** Add tabs to a space without loading them: pinned ones join the pinned group, the rest sit on top of the list. */
export function addSleepingTabs(w: WindowController, spaceId: string, links: { url: string; title: string; pinned: boolean }[]): Tab[] {
  const made = links.filter((l) => webUrl(l.url)).map((l) => new Tab(w, { spaceId, kind: 'web', url: l.url, title: l.title, pinned: l.pinned }));
  const firstUnpinned = () => {
    const i = w.tabs.findIndex((t) => t.spaceId === spaceId && !t.pinned);
    return i < 0 ? w.tabs.length : i;
  };
  w.tabs.splice(firstUnpinned(), 0, ...made.filter((t) => t.pinned));
  w.tabs.splice(firstUnpinned(), 0, ...made.filter((t) => !t.pinned));
  return made;
}

export interface Restored {
  opened: number;
  alreadyOpen: number;
  space: string;
}

export function restoreSession(w: WindowController, s: SavedSession, into: 'current' | 'new'): Restored {
  let spaceId = w.activeSpaceId;
  if (into === 'new') {
    const name = uniqueName(s.name.slice(0, 48), browser.spaces.map((x) => x.name));
    spaceId = browser.run({ type: 'space.create', name }, w) as string;
  }
  const open = new Set(w.tabs.filter((t) => t.spaceId === spaceId && t.kind === 'web').map((t) => tabKey(t.url)));
  const fresh = s.tabs.filter((t) => {
    const k = tabKey(t.url);
    return k && !open.has(k);
  });
  const made = addSleepingTabs(w, spaceId, fresh);
  const first = made.find((t) => !t.pinned) ?? made[0];
  if (first) w.activate(first);
  w.changed();
  return { opened: made.length, alreadyOpen: s.tabs.length - made.length, space: browser.spaces.find((x) => x.id === spaceId)?.name ?? '' };
}

// ── space transfer ──

const dateStamp = (d = new Date()) => d.toISOString().slice(0, 10);

function freshFile(dir: string, base: string, ext: string): string {
  let p = path.join(dir, `${base}${ext}`);
  for (let n = 2; fs.existsSync(p) && n < 1000; n++) p = path.join(dir, `${base} ${n}${ext}`);
  return p;
}

export function exportSpace(w: WindowController, dir = app.getPath('downloads')): { file: string; name: string } | null {
  const space = browser.spaces.find((s) => s.id === w.activeSpaceId);
  if (!space) return null;
  const links = (xs: { url: string; title: string }[]): SpaceLink[] => xs.filter((x) => webUrl(x.url)).map((x) => ({ url: x.url, title: x.title }));
  const body = buildSpaceFile({
    name: space.name,
    tint: space.tint,
    favorites: links(browser.favorites.filter((f) => f.spaceId === space.id)).slice(0, 12),
    pinned: links(w.tabs.filter((t) => t.spaceId === space.id && t.pinned && t.kind === 'web')).slice(0, 40),
    note: browser.notes[space.id] ?? '',
  });
  const file = freshFile(dir, `forma-space-${fileSlug(space.name)}-${dateStamp()}`, '.json');
  fs.writeFileSync(file, JSON.stringify(body, null, 2), 'utf8');
  return { file, name: space.name };
}

export type ImportOutcome = { ok: true; name: string; tabs: number; favorites: number } | { ok: false; error: string } | { ok: false; cancelled: true };

export async function importSpace(w: WindowController): Promise<ImportOutcome> {
  const picked = await dialog.showOpenDialog(w.window, {
    title: 'Import a space',
    properties: ['openFile'],
    filters: [{ name: 'FORMA space', extensions: ['json'] }],
  });
  const file = picked.filePaths[0];
  if (picked.canceled || !file) return { ok: false, cancelled: true };
  let text: string;
  try {
    if (fs.statSync(file).size > MAX_SPACE_FILE) return { ok: false, error: 'That file is too large to be a space.' };
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { ok: false, error: 'That file could not be read.' };
  }
  const parsed = parseSpaceFile(text);
  if (!parsed.ok) return parsed;
  const c = parsed.space;

  const name = uniqueName(c.name, browser.spaces.map((s) => s.name));
  const id = browser.run({ type: 'space.create', name }, w) as string;
  const space = browser.spaces.find((s) => s.id === id);
  if (space) {
    space.tint = c.tint;
    browser.store.set('spaces', browser.spaces);
  }
  for (const f of c.favorites) browser.favorites.push({ id: randomUUID(), spaceId: id, url: f.url, title: f.title, favicon: null });
  browser.store.set('favorites', browser.favorites);
  if (c.note) browser.run({ type: 'note.set', spaceId: id, text: c.note }, w);
  const tabs = addSleepingTabs(w, id, c.pinned.map((p) => ({ ...p, pinned: true })));
  const first = tabs[0];
  if (first) w.activate(first);
  browser.changedAll();
  return { ok: true, name, tabs: tabs.length, favorites: c.favorites.length };
}

export const reveal = (p: string): void => shell.showItemInFolder(p);
