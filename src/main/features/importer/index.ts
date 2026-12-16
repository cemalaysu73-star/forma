// Importer feature, main-process side: Import from Chrome (and Edge, Brave, Chromium).
//
// Rules this file keeps: nothing is read from a browser profile until the user presses Import
// (`importer.run`); detecting that a profile folder exists is a directory listing; the renderer
// names a profile by id and main resolves it against what it found itself, so no path ever
// comes from the UI; no network; the work is local file parsing of untrusted input (chrome.ts).

import type { Session, WebContents } from 'electron';
import {
  EMPTY_IMPORTER, type ImportDetection, type ImportResult, type ImporterCommand, type ImporterQuery, type ImporterSnapshot,
} from '../../../shared/features/importer';
import { browser } from '../../browser';
import type { Tab } from '../../tab';
import type { WindowController } from '../../window';
import { browserRoots, dedupeKey, detectProfiles, readBookmarks, readHistory, readSearchEngine, resolveProfile, scanProfiles, systemEnv } from './chrome';

const DISMISSED_KEY = 'importer.dismissed';
const FOUND_TTL = 60_000;

/** Windows whose Settings page should scroll to the import section. */
const focus = new WeakSet<WindowController>();
let foundCache: { at: number; name: string | null } | null = null;
let running = false;

/** Name of the first installed browser with an importable profile. Directory listing only. */
function foundBrowser(): string | null {
  const now = Date.now();
  if (foundCache && now - foundCache.at < FOUND_TTL) return foundCache.name;
  let name: string | null = null;
  try {
    for (const root of browserRoots(systemEnv())) {
      if (scanProfiles(root).length) {
        name = root.name;
        break;
      }
    }
  } catch {
    name = null;
  }
  foundCache = { at: now, name };
  return name;
}

const fail = (error: string): ImportResult => ({ error, favorites: null, history: null, searchEngine: null, notes: [] });
const message = (e: unknown): string => (e instanceof Error ? e.message : 'That did not work.');

function runImport(cmd: Extract<ImporterCommand, { type: 'importer.run' }>, w: WindowController): ImportResult {
  if (w.privateMode) return fail('Private windows keep nothing, so nothing can be imported here. Use a normal window.');
  if (!cmd.bookmarks && !cmd.history && !cmd.searchEngine) return fail('Choose something to import.');
  const found = resolveProfile(cmd.profile, systemEnv());
  if (!found) return fail('That profile is no longer there. Reload the list and choose again.');
  const { profile, dir } = found;

  const result: ImportResult = { error: null, favorites: null, history: null, searchEngine: null, notes: [] };
  if (cmd.bookmarks) {
    if (!profile.hasBookmarks) result.notes.push('This profile has no bookmarks file.');
    else {
      try {
        const b = readBookmarks(dir);
        const r = browser.addImportedFavorites(w.activeSpaceId, b.items, dedupeKey);
        result.favorites = { added: r.added, duplicates: r.duplicates + b.duplicates, capped: b.capped };
      } catch (e) {
        result.notes.push(`Bookmarks: ${message(e)}`);
      }
    }
  }
  if (cmd.history) {
    if (!profile.hasHistory) result.notes.push('This profile has no history file.');
    else {
      try {
        const h = readHistory(dir);
        result.history = browser.store.importHistory(h.items);
        result.history.capped = result.history.capped || h.capped;
      } catch (e) {
        result.notes.push(`History: ${message(e)}`);
      }
    }
  }
  if (cmd.searchEngine) {
    if (!profile.hasPreferences) result.notes.push('This profile has no preferences file.');
    else {
      try {
        const o = readSearchEngine(dir, browser.settings.searchEngine);
        if (o.status === 'set') void browser.run({ type: 'settings.set', patch: { searchEngine: o.engine } }, w);
        result.searchEngine = o;
      } catch (e) {
        result.notes.push(`Search engine: ${message(e)}`);
      }
    }
  }
  if (!result.favorites && !result.history && !result.searchEngine) result.error = result.notes.shift() ?? 'Nothing was imported.';
  return result;
}

export const importer = {
  init(): void {},
  sessionCreated(_ses: Session, _privateSession: boolean): void {},
  tabWired(_tab: Tab, _wc: WebContents): void {},

  run(cmd: ImporterCommand, w: WindowController): unknown {
    switch (cmd.type) {
      case 'importer.run': {
        if (running) return fail('An import is already running.');
        running = true;
        try {
          return runImport(cmd, w);
        } catch (e) {
          console.error('importer: failed', e);
          return fail('The import failed. Nothing was changed that you can see; try again.');
        } finally {
          running = false;
        }
      }
      case 'importer.open':
        focus.add(w);
        w.showPage('settings');
        browser.changedAll();
        return;
      case 'importer.ack':
        if (focus.delete(w)) browser.changedAll();
        return;
      case 'importer.dismiss':
        browser.store.set(DISMISSED_KEY, true);
        browser.changedAll();
        return;
    }
  },

  query(q: ImporterQuery, _w: WindowController | null): ImportDetection {
    switch (q.type) {
      case 'importer.detect': {
        try {
          return { profiles: detectProfiles(systemEnv()) };
        } catch {
          return { profiles: [] };
        }
      }
    }
  },

  snapshot(w: WindowController): ImporterSnapshot {
    if (w.privateMode) return EMPTY_IMPORTER;
    const dismissed = browser.store.get<boolean>(DISMISSED_KEY, false) === true;
    // The folder is looked for only while the invitation could show: nothing saved yet, not dismissed.
    const needed = !dismissed && browser.favorites.length === 0;
    return { found: needed ? foundBrowser() : null, dismissed, focus: focus.has(w) };
  },
};

