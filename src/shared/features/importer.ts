// Importer feature: its commands, queries and the state main pushes to the UI.
// Every command type is prefixed 'importer.'.
//
// Import from Chrome (and Edge, Brave, Chromium, which share the format): bookmarks, history
// and the default search engine, read from a profile folder on this computer, only after the
// user presses Import. Passwords, cookies, extensions and open tabs are never read.

import type { SearchEngineId } from '../types';
import { type Shape, bool, str } from '../validate';

export type SourceBrowser = 'chrome' | 'edge' | 'brave' | 'chromium';

/** Limits shared by main (enforced) and the UI copy (stated). */
export const IMPORT_LIMITS = {
  /** History older than this many days is not imported. */
  historyDays: 90,
  /** At most this many history entries (the newest) are imported. */
  historyMax: 20_000,
  /** At most this many bookmarks are imported. */
  bookmarksMax: 5_000,
} as const;

/** A profile found on disk. `id` is `<browser>:<folder>`; the UI sends it back, main re-checks it. */
export interface SourceProfile {
  id: string;
  browser: SourceBrowser;
  browserName: string;
  /** The profile's display name from Local State, or its folder name. */
  name: string;
  /** What exists on disk. Nothing has been read from these files. */
  hasBookmarks: boolean;
  hasHistory: boolean;
  hasPreferences: boolean;
}

export interface ImportDetection {
  profiles: SourceProfile[];
}

export type SearchOutcome =
  | { status: 'set'; engine: SearchEngineId }
  | { status: 'same'; engine: SearchEngineId }
  /** Chrome's default is an engine FORMA does not offer; nothing changed. */
  | { status: 'unmapped'; name: string }
  /** The profile does not record a custom default (it uses the browser's own). */
  | { status: 'none' };

export interface ImportResult {
  /** Set when nothing could be imported at all (bad profile, private window, locked file). */
  error: string | null;
  favorites: { added: number; duplicates: number; capped: boolean } | null;
  history: { added: number; merged: number; capped: boolean } | null;
  searchEngine: SearchOutcome | null;
  /** One line per part that failed or was cut short. */
  notes: string[];
}

export type ImporterCommand =
  | { type: 'importer.run'; profile: string; bookmarks: boolean; history: boolean; searchEngine: boolean }
  /** Open Settings at the import section. */
  | { type: 'importer.open' }
  /** The Settings page scrolled to the section: clear the request. */
  | { type: 'importer.ack' }
  /** Hide the start-page invitation for good. */
  | { type: 'importer.dismiss' };

export type ImporterQuery = { type: 'importer.detect' };

export const IMPORTER_COMMANDS: Record<ImporterCommand['type'], Shape> = {
  'importer.run': { profile: str(96), bookmarks: bool, history: bool, searchEngine: bool },
  'importer.open': {},
  'importer.ack': {},
  'importer.dismiss': {},
};

export const IMPORTER_QUERIES: Record<ImporterQuery['type'], Shape> = {
  'importer.detect': {},
};

/** Part of every WindowSnapshot. */
export interface ImporterSnapshot {
  /** Display name of a browser whose profile folder exists (existence only), else null. */
  found: string | null;
  /** The start-page invitation was dismissed. */
  dismissed: boolean;
  /** Settings should scroll to the import section (set by `importer.open`). */
  focus: boolean;
}

export const EMPTY_IMPORTER: ImporterSnapshot = { found: null, dismissed: false, focus: false };
