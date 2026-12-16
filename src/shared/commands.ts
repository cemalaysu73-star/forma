// The only messages a UI surface may send to the main process.
// Every command is validated here before main acts on it; unknown shapes are dropped.

import { DEFAULT_SETTINGS, type InternalPage, type IslandSurface, type PaletteMode, type Settings } from './types';
import { type Shape, arrayOf, bool, id, int, isPlainObject, matches, num, object, oneOf, opt, str } from './validate';

/** Bounds for a fixed viewport width on the drafting table, in CSS px. */
export const MIN_FRAME = 240;
export const MAX_FRAME = 7680;
import { STUDIO_COMMANDS, STUDIO_QUERIES, type StudioCommand, type StudioQuery } from './features/studio';
import { GUARD_COMMANDS, GUARD_QUERIES, type GuardCommand, type GuardQuery } from './features/guard';
import { FLOW_COMMANDS, FLOW_QUERIES, type FlowCommand, type FlowQuery } from './features/flow';
import { IMPORTER_COMMANDS, IMPORTER_QUERIES, type ImporterCommand, type ImporterQuery } from './features/importer';

export type Command = CoreCommand | StudioCommand | GuardCommand | FlowCommand | ImporterCommand;
export type Query = CoreQuery | StudioQuery | GuardQuery | FlowQuery | ImporterQuery;

type CoreCommand =
  | { type: 'tab.new'; url?: string; background?: boolean; page?: InternalPage }
  | { type: 'tab.close'; id: string }
  | { type: 'tab.activate'; id: string }
  | { type: 'tab.navigate'; id: string; input: string }
  | { type: 'tab.back'; id: string }
  | { type: 'tab.forward'; id: string }
  | { type: 'tab.reload'; id: string; hard?: boolean }
  | { type: 'tab.stop'; id: string }
  | { type: 'tab.pin'; id: string; pinned: boolean }
  | { type: 'tab.mute'; id: string; muted: boolean }
  | { type: 'tab.duplicate'; id: string }
  | { type: 'tab.move'; id: string; toIndex: number }
  | { type: 'tab.menu'; id: string }
  | { type: 'tab.retryHttp'; id: string }
  | { type: 'tab.reopenClosed' }
  | { type: 'tab.print'; id: string }
  /** r6: the overlay painted the carried image (switch) or the ground (arrive). */
  | { type: 'carry.ready'; id: number }
  /** r6: the overlay finished the carry: main releases holder 'carry'. */
  | { type: 'carry.done'; id: number }
  | { type: 'tab.frame'; id: string; width: number | null }
  | { type: 'tabs.closeOthers'; id: string }
  | { type: 'space.switch'; id: string }
  | { type: 'space.create'; name: string }
  | { type: 'space.rename'; id: string; name: string }
  | { type: 'space.delete'; id: string }
  | { type: 'space.isolate'; id: string; on: boolean }
  | { type: 'peek.open'; url: string }
  | { type: 'peek.close' }
  | { type: 'peek.promote' }
  | { type: 'favorite.toggle'; tabId: string }
  | { type: 'favorite.open'; id: string }
  | { type: 'favorite.remove'; id: string }
  | { type: 'layout.canvas'; x: number; y: number; width: number; height: number; radius: number }
  | { type: 'layout.panes'; panes: { id: string; x: number; y: number; width: number; height: number; radius: number }[] }
  | { type: 'split.open'; ids: string[]; dir?: 'row' | 'column' }
  | { type: 'split.close' }
  | { type: 'split.resize'; sizes: number[] }
  | { type: 'split.dir'; dir: 'row' | 'column' }
  | { type: 'split.swap' }
  | { type: 'split.compare'; id: string; widths: number[] }
  | { type: 'split.link'; on: boolean }
  | { type: 'ui.sidebar'; collapsed: boolean }
  | { type: 'ui.focus'; on: boolean }
  | { type: 'window.minimize' }
  | { type: 'window.maximize' }
  | { type: 'window.close' }
  | { type: 'window.new'; privateMode?: boolean }
  | { type: 'palette.open'; mode: PaletteMode; initial?: string }
  | { type: 'palette.close'; refocus: boolean }
  | { type: 'island.open'; surface: IslandSurface }
  | { type: 'island.close'; refocus: boolean }
  | { type: 'settings.set'; patch: Partial<Settings> }
  | { type: 'download.open'; id: string }
  | { type: 'download.show'; id: string }
  | { type: 'download.cancel'; id: string }
  | { type: 'download.pause'; id: string; paused: boolean }
  | { type: 'download.clear' }
  | { type: 'download.retry'; id: string }
  | { type: 'download.remove'; id: string }
  | { type: 'permission.respond'; id: string; allow: boolean; remember: boolean }
  | { type: 'permission.revoke'; origin: string; permission: string }
  | { type: 'history.clear'; since: number }
  | { type: 'history.remove'; url: string }
  | { type: 'data.clear'; what: 'cache' | 'cookies' | 'all-site-data' }
  | { type: 'note.set'; spaceId: string; text: string }
  | { type: 'devtools.toggle' }
  | { type: 'find.query'; query: string; forward: boolean }
  | { type: 'find.stop' }
  | { type: 'copy.url'; markdown: boolean }
  | { type: 'zoom'; delta: 1 | -1 | 0 };

/** Queries return data instead of mutating state. */
type CoreQuery =
  | { type: 'history.search'; q: string; limit: number }
  | { type: 'history.recent'; limit: number }
  | { type: 'permissions.list' }
  | { type: 'tabs.thumbs' };

// ── Validation ────────────────────────────────────────────────────────────────


const PAGES = ['settings', 'history', 'downloads', 'library'] as const;
const MODES = ['new-tab', 'current', 'command'] as const;

const CORE_COMMANDS: Record<CoreCommand['type'], Shape> = {
  'tab.new': { url: opt(str()), background: opt(bool), page: opt(oneOf(...PAGES)) },
  'tab.close': { id },
  'tab.activate': { id },
  'tab.navigate': { id, input: str(8192) },
  'tab.back': { id },
  'tab.forward': { id },
  'tab.reload': { id, hard: opt(bool) },
  'tab.stop': { id },
  'tab.pin': { id, pinned: bool },
  'tab.mute': { id, muted: bool },
  'tab.duplicate': { id },
  'tab.move': { id, toIndex: num(0, 10_000) },
  'tab.menu': { id },
  'tab.retryHttp': { id },
  'tab.reopenClosed': {},
  'tab.print': { id },
  'carry.ready': { id: int(0, 2 ** 31) },
  'carry.done': { id: int(0, 2 ** 31) },
  'tab.frame': { id, width: (v) => v === null || int(MIN_FRAME, MAX_FRAME)(v) },
  'tabs.closeOthers': { id },
  'space.switch': { id },
  'space.create': { name: str(48) },
  'space.rename': { id, name: str(48) },
  'space.delete': { id },
  'space.isolate': { id, on: bool },
  'peek.open': { url: str(2048) },
  'peek.close': {},
  'peek.promote': {},
  'favorite.toggle': { tabId: id },
  'favorite.open': { id },
  'favorite.remove': { id },
  'layout.canvas': {
    x: num(0, 20_000), y: num(0, 20_000), width: num(0, 20_000), height: num(0, 20_000), radius: num(0, 32),
  },
  'layout.panes': {
    panes: arrayOf(object({
      id, x: num(0, 20_000), y: num(0, 20_000), width: num(0, 20_000), height: num(0, 20_000), radius: num(0, 32),
    }), 4),
  },
  'split.open': { ids: (v) => arrayOf(id, 4)(v) && (v as unknown[]).length >= 2, dir: opt(oneOf('row', 'column')) },
  'split.close': {},
  'split.resize': { sizes: (v) => arrayOf(num(0.01, 100), 4)(v) && (v as unknown[]).length >= 2 },
  'split.dir': { dir: oneOf('row', 'column') },
  'split.swap': {},
  'split.link': { on: bool },
  'split.compare': { id, widths: (v) => arrayOf(int(MIN_FRAME, MAX_FRAME), 4)(v) && (v as unknown[]).length >= 2 },
  'ui.sidebar': { collapsed: bool },
  'ui.focus': { on: bool },
  'window.minimize': {},
  'window.maximize': {},
  'window.close': {},
  'window.new': { privateMode: opt(bool) },
  'palette.open': { mode: oneOf(...MODES), initial: opt(str(8192)) },
  'palette.close': { refocus: bool },
  'island.open': { surface: oneOf('deck', 'shield') },
  'island.close': { refocus: bool },
  'settings.set': { patch: validSettingsPatch },
  'download.open': { id },
  'download.show': { id },
  'download.cancel': { id },
  'download.pause': { id, paused: bool },
  'download.clear': {},
  'download.retry': { id },
  'download.remove': { id },
  'permission.respond': { id, allow: bool, remember: bool },
  'permission.revoke': { origin: str(512), permission: str(64) },
  'history.clear': { since: num(0, Number.MAX_SAFE_INTEGER) },
  'history.remove': { url: str(8192) },
  'data.clear': { what: oneOf('cache', 'cookies', 'all-site-data') },
  'note.set': { spaceId: id, text: str(500) },
  'devtools.toggle': {},
  'find.query': { query: str(512), forward: bool },
  'find.stop': {},
  'copy.url': { markdown: bool },
  zoom: { delta: oneOf(1, -1, 0) },
};

const CORE_QUERIES: Record<CoreQuery['type'], Shape> = {
  'history.search': { q: str(512), limit: num(1, 200) },
  'history.recent': { limit: num(1, 200) },
  'permissions.list': {},
  'tabs.thumbs': {},
};

/** One check per setting; used for `settings.set` patches and for settings read back from disk. */
const SETTINGS_CHECKS: { [K in keyof Settings]: (x: unknown) => boolean } = {
  theme: oneOf('system', 'dark', 'light'),
  searchEngine: oneOf('duckduckgo', 'google', 'bing', 'brave', 'startpage', 'ecosia'),
  sidebarSide: oneOf('left', 'right'),
  sidebarWidth: num(200, 420),
  canvasInset: oneOf(0, 6, 10),
  density: oneOf('compact', 'default'),
  motion: oneOf('system', 'full', 'reduced'),
  startup: oneOf('restore', 'start'),
  httpsFirst: bool,
  showClock: bool,
  rulers: bool,
  sleepAfter: oneOf(0, 15, 30, 60, 240),
  capsuleStyle: oneOf('graphite', 'lit', 'glass', 'ada'),
  motionSet: oneOf('r5', 'r6'),
};

function validSettingsPatch(v: unknown): boolean {
  if (!isPlainObject(v)) return false;
  return Object.entries(v).every(([k, x]) => Object.hasOwn(SETTINGS_CHECKS, k) && SETTINGS_CHECKS[k as keyof Settings](x));
}

/**
 * Settings as stored on disk, made safe: unknown keys and invalid values are dropped and
 * fall back to the defaults (an older or hand-edited profile never puts a bad value in a snapshot).
 */
export function sanitizeSettings(stored: unknown): Settings {
  const out: Settings = { ...DEFAULT_SETTINGS };
  if (!isPlainObject(stored)) return out;
  for (const [k, x] of Object.entries(stored)) {
    if (Object.hasOwn(SETTINGS_CHECKS, k) && SETTINGS_CHECKS[k as keyof Settings](x)) {
      (out as unknown as Record<string, unknown>)[k] = x;
    }
  }
  return out;
}

/** Current stored-settings revision; bump it with a new step in `migrateSettings`. */
export const SETTINGS_REV = 1;

/**
 * One-time settings migrations, keyed by the stored `settingsRev`. Rev 1 (r6 pick, 16 Dec 2026):
 * graphite capsule + r6 motion become the defaults, so profiles saved with 'ada' / 'r5' move once.
 * Returns the same object when nothing is to do; a choice made after the migration is never touched.
 */
export function migrateSettings(settings: Settings, rev: number): { settings: Settings; rev: number; changed: boolean } {
  if (rev >= SETTINGS_REV) return { settings, rev, changed: false };
  return { settings: { ...settings, capsuleStyle: 'graphite', motionSet: 'r6' }, rev: SETTINGS_REV, changed: true };
}

// Feature tables are merged in; a feature may never redefine a core type.
const COMMANDS: Record<string, Shape> = { ...STUDIO_COMMANDS, ...GUARD_COMMANDS, ...FLOW_COMMANDS, ...IMPORTER_COMMANDS, ...CORE_COMMANDS };
const QUERIES: Record<string, Shape> = { ...STUDIO_QUERIES, ...GUARD_QUERIES, ...FLOW_QUERIES, ...IMPORTER_QUERIES, ...CORE_QUERIES };

export function isCommand(v: unknown): v is Command {
  return matches(v, COMMANDS);
}

export function isQuery(v: unknown): v is Query {
  return matches(v, QUERIES);
}
