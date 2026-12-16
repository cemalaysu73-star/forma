// Command center ranking. Pure: no React, no DOM, no bridge — unit tested.
// Input: what the user typed, the window's state, and history rows from main.
// Output: one ordered list of rows, each tagged with its group.

import type {
  Favorite,
  HistoryEntry,
  PaletteMode,
  SearchEngineId,
  SpaceSnapshot,
  TabSnapshot,
  ThemePref,
} from '../../shared/types';
import { fold, frecency, fuzzyMatch } from '../../shared/fuzzy';
import { SEARCH_ENGINES, displayUrl, hostOf, resolveInput } from '../../shared/url';
import type { ShortcutAction } from '../../shared/shortcuts';
import type { Command } from '../../shared/commands';
import type { FeatureCommand } from '../features/types';

export type Group = 'top' | 'tabs' | 'favorites' | 'history' | 'commands' | 'spaces';

export const GROUP_LABEL: Record<Group, string> = {
  top: '',
  tabs: 'Open tabs',
  favorites: 'Favorites',
  history: 'History',
  commands: 'Commands',
  spaces: 'Spaces',
};

export type CommandId =
  | 'new-window' | 'private-window' | 'close-tab' | 'reopen' | 'pin' | 'mute' | 'favorite' | 'duplicate'
  | 'copy-url' | 'copy-md' | 'devtools' | 'settings' | 'history' | 'downloads'
  | 'theme-dark' | 'theme-light' | 'theme-system' | 'zoom-in' | 'zoom-out' | 'zoom-reset' | 'new-space';

export type PaletteAction =
  | { kind: 'navigate'; input: string }
  | { kind: 'switchTab'; id: string }
  | { kind: 'favorite'; id: string }
  | { kind: 'command'; id: CommandId }
  | { kind: 'space'; id: string }
  | { kind: 'send'; command: Command; refocus: boolean };

export interface PaletteItem {
  key: string;
  group: Group;
  title: string;
  subtitle: string;
  /** Character offsets in `title` that matched the query, for a quiet underline. */
  hits: number[];
  /** Site rows show a favicon (or monogram from `url`); command rows an icon name. */
  url?: string;
  favicon?: string | null;
  icon?: string;
  shortcut?: ShortcutAction;
  hint?: string;
  action: PaletteAction;
  score: number;
}

export interface RankContext {
  mode: PaletteMode;
  activeTab: TabSnapshot | null;
  tabs: TabSnapshot[];
  favorites: Favorite[];
  spaces: SpaceSnapshot[];
  activeSpaceId: string;
  history: HistoryEntry[];
  engine: SearchEngineId;
  httpsFirst: boolean;
  theme: ThemePref;
  sidebarCollapsed: boolean;
  closedCount: number;
  /** Rows contributed by features (Studio, Guard, Flow). */
  features?: FeatureCommand[];
  now?: number;
}

interface CommandDef {
  id: CommandId;
  title: (c: RankContext) => string;
  keywords: string;
  icon: string;
  shortcut?: ShortcutAction;
  when?: (c: RankContext) => boolean;
}

const web = (c: RankContext) => c.activeTab?.kind === 'web' && !!c.activeTab.url;

export const COMMANDS: CommandDef[] = [
  { id: 'new-window', title: () => 'New window', keywords: 'open', icon: 'window', shortcut: 'window.new' },
  { id: 'private-window', title: () => 'New private window', keywords: 'incognito private', icon: 'private', shortcut: 'window.private' },
  { id: 'close-tab', title: () => 'Close tab', keywords: 'remove', icon: 'close', shortcut: 'tab.close', when: (c) => !!c.activeTab },
  { id: 'reopen', title: () => 'Reopen closed tab', keywords: 'restore undo', icon: 'history', shortcut: 'tab.reopen', when: (c) => c.closedCount > 0 },
  { id: 'pin', title: (c) => (c.activeTab?.pinned ? 'Unpin tab' : 'Pin tab'), keywords: 'keep', icon: 'pin', when: (c) => !!c.activeTab },
  { id: 'mute', title: (c) => (c.activeTab?.muted ? 'Unmute tab' : 'Mute tab'), keywords: 'sound audio silence', icon: 'muted', when: web },
  {
    id: 'favorite',
    title: (c) => (isFavorite(c) ? 'Remove from favorites' : 'Add to favorites'),
    keywords: 'bookmark star save',
    icon: 'favorite',
    shortcut: 'favorite.toggle',
    when: web,
  },
  { id: 'duplicate', title: () => 'Duplicate tab', keywords: 'copy clone', icon: 'plus', when: web },
  { id: 'copy-url', title: () => 'Copy address', keywords: 'url link', icon: 'copy', shortcut: 'copy.url', when: web },
  { id: 'copy-md', title: () => 'Copy as Markdown link', keywords: 'url title markdown', icon: 'code', when: web },
  // (no sidebar row: the sidebar is gone; focus mode is the desk row `desk:focus`, Ctrl+Backslash)
  { id: 'devtools', title: () => 'Developer tools', keywords: 'inspect console devtools', icon: 'code', shortcut: 'devtools', when: web },
  { id: 'settings', title: () => 'Settings', keywords: 'preferences options', icon: 'settings', shortcut: 'settings' },
  { id: 'history', title: () => 'History', keywords: 'visited', icon: 'history', shortcut: 'history' },
  { id: 'downloads', title: () => 'Downloads', keywords: 'files', icon: 'download', shortcut: 'downloads' },
  { id: 'theme-dark', title: () => 'Theme: Dark', keywords: 'appearance night mode', icon: 'theme', when: (c) => c.theme !== 'dark' },
  { id: 'theme-light', title: () => 'Theme: Light', keywords: 'appearance day mode', icon: 'theme', when: (c) => c.theme !== 'light' },
  { id: 'theme-system', title: () => 'Theme: Match system', keywords: 'appearance auto os', icon: 'theme', when: (c) => c.theme !== 'system' },
  { id: 'zoom-in', title: () => 'Zoom in', keywords: 'larger bigger', icon: 'zoomIn', shortcut: 'zoom.in', when: web },
  { id: 'zoom-out', title: () => 'Zoom out', keywords: 'smaller', icon: 'zoomOut', shortcut: 'zoom.out', when: web },
  {
    id: 'zoom-reset',
    title: () => 'Actual size',
    keywords: 'zoom reset 100',
    icon: 'search',
    shortcut: 'zoom.reset',
    when: (c) => web(c) && (c.activeTab?.zoom ?? 1) !== 1,
  },
  { id: 'new-space', title: () => 'New space…', keywords: 'workspace project create', icon: 'spaces' },
];

function isFavorite(c: RankContext): boolean {
  const t = c.activeTab;
  return !!t && c.favorites.some((f) => f.spaceId === t.spaceId && normal(f.url) === normal(t.url));
}

/** Same page, ignoring a trailing slash and a fragment. */
export function normal(url: string): string {
  return url.replace(/#.*$/, '').replace(/\/$/, '');
}

const PER_GROUP = 9;
const WEIGHT: Record<Exclude<Group, 'top'>, number> = { tabs: 22, favorites: 26, history: 0, commands: -8, spaces: -4 };

/** A prefix or word-start match of at least two characters: worth jumping the queue. */
export function isStrong(query: string, ...texts: string[]): boolean {
  const q = fold(query.trim());
  if (q.length < 2) return false;
  return texts.some((t) => {
    const f = fold(t);
    return f.startsWith(q) || f.split(/[\s\-_./:|–—·]+/).some((w) => w.startsWith(q));
  });
}

function best(query: string, title: string, ...others: string[]): { score: number; hits: number[] } | null {
  const t = fuzzyMatch(query, title);
  let score = t?.score ?? -Infinity;
  for (const o of others) {
    const m = fuzzyMatch(query, o);
    if (m && m.score > score) score = m.score;
  }
  return Number.isFinite(score) ? { score, hits: t?.hits ?? [] } : null;
}

export function rank(rawQuery: string, c: RankContext): PaletteItem[] {
  const q = rawQuery.trim();
  const now = c.now ?? Date.now();
  const openUrls = new Set(c.tabs.filter((t) => t.kind === 'web').map((t) => normal(t.url)));
  const favUrls = new Set(c.favorites.map((f) => normal(f.url)));
  const spaceName = (id: string) => c.spaces.find((s) => s.id === id)?.name ?? '';

  const groups: Record<Exclude<Group, 'top'>, PaletteItem[]> = {
    tabs: [], favorites: [], history: [], commands: [], spaces: [],
  };

  // ── open tabs (the active one is where you already are) ──
  for (const t of c.tabs) {
    if (t.id === c.activeTab?.id) continue;
    const host = t.kind === 'web' ? hostOf(t.url) : 'FORMA';
    const title = t.title || host || 'Untitled';
    const m = q ? best(q, title, host, t.url) : { score: 0, hits: [] };
    if (!m) continue;
    const other = t.spaceId !== c.activeSpaceId ? spaceName(t.spaceId) : '';
    groups.tabs.push({
      key: `tab:${t.id}`, group: 'tabs', title, subtitle: host, hits: m.hits, url: t.url, favicon: t.favicon,
      hint: other ? `In ${other}` : 'Open', action: { kind: 'switchTab', id: t.id },
      score: m.score + WEIGHT.tabs + (q && isStrong(q, title, host) ? 40 : 0) + (t.spaceId === c.activeSpaceId ? 4 : 0),
    });
  }

  // ── favorites of this space ──
  for (const f of c.favorites) {
    if (f.spaceId !== c.activeSpaceId) continue;
    const host = hostOf(f.url);
    const title = f.title || host;
    const m = q ? best(q, title, host) : { score: 0, hits: [] };
    if (!m) continue;
    groups.favorites.push({
      key: `fav:${f.id}`, group: 'favorites', title, subtitle: host, hits: m.hits, url: f.url, favicon: f.favicon,
      action: { kind: 'favorite', id: f.id }, score: m.score + WEIGHT.favorites + (q && isStrong(q, title, host) ? 40 : 0),
    });
  }

  // ── history, minus what is already open or favorited ──
  c.history.forEach((h, i) => {
    const n = normal(h.url);
    if (openUrls.has(n) || favUrls.has(n)) return;
    const title = h.title || h.host || h.url;
    const m = q ? best(q, title, h.host, h.url) : { score: 0, hits: [] };
    if (!m) return;
    const { host, rest } = displayUrl(h.url);
    groups.history.push({
      key: `hist:${h.url}`, group: 'history', title, subtitle: `${host}${rest}`, hits: m.hits, url: h.url, favicon: null,
      action: { kind: 'navigate', input: h.url },
      // Empty query: keep main's recency order. Typed: match quality plus frecency.
      score: q ? m.score + frecency(h.visitCount, h.lastVisit, now) : 1000 - i,
    });
  });

  // ── commands and spaces ──
  for (const cmd of COMMANDS) {
    if (cmd.when && !cmd.when(c)) continue;
    const title = cmd.title(c);
    const m = q ? best(q, title, cmd.keywords) : { score: 0, hits: [] };
    if (!m) continue;
    groups.commands.push({
      key: `cmd:${cmd.id}`, group: 'commands', title, subtitle: '', hits: m.hits, icon: cmd.icon,
      shortcut: cmd.shortcut, action: { kind: 'command', id: cmd.id },
      score: q ? m.score + WEIGHT.commands + (c.mode === 'command' ? 40 : 0) : -COMMANDS.indexOf(cmd),
    });
  }
  (c.features ?? []).forEach((f, i) => {
    const m = q ? best(q, f.title, f.keywords) : { score: 0, hits: [] };
    if (!m) return;
    groups.commands.push({
      key: `feat:${f.key}`, group: 'commands', title: f.title, subtitle: '', hits: m.hits, icon: f.icon, hint: f.hint,
      action: { kind: 'send', command: f.command, refocus: f.refocus ?? true },
      score: q ? m.score + WEIGHT.commands + (c.mode === 'command' ? 40 : 0) : -COMMANDS.length - i,
    });
  });
  for (const s of c.spaces) {
    if (s.id === c.activeSpaceId) continue;
    const title = `Switch to ${s.name}`;
    const m = q ? best(q, title, s.name) : { score: 0, hits: [] };
    if (!m) continue;
    groups.spaces.push({
      key: `space:${s.id}`, group: 'spaces', title, subtitle: '', hits: m.hits, icon: 'spaces',
      action: { kind: 'space', id: s.id }, score: m.score + WEIGHT.spaces,
    });
  }

  for (const g of Object.values(groups)) g.sort((a, b) => b.score - a.score);

  // ── order of groups ──
  const typed = q.length > 0;
  let order: Exclude<Group, 'top'>[];
  if (c.mode === 'command') order = ['commands', 'spaces', 'tabs', 'favorites', 'history'];
  else if (typed) order = ['tabs', 'favorites', 'history', 'commands', 'spaces'];
  else order = ['favorites', 'history']; // an empty new-tab field: where you might go next

  const limits: Record<Exclude<Group, 'top'>, number> = {
    tabs: PER_GROUP, favorites: PER_GROUP, history: 8,
    commands: c.mode === 'command' ? COMMANDS.length : 4, spaces: PER_GROUP,
  };

  // ── the top: what Enter does ──
  const top: PaletteItem[] = [];
  if (typed) {
    const go = goItem(q, c);
    const resolved = resolveInput(q, c.engine, c.httpsFirst);
    // Typed words that clearly name an open tab or favorite switch to it; a typed address always navigates.
    const candidates = [...groups.tabs, ...groups.favorites]
      .filter((i) => isStrong(q, i.title, i.subtitle))
      .sort((a, b) => b.score - a.score);
    const strong = resolved?.kind === 'search' && c.mode !== 'command' ? candidates[0] : undefined;
    if (strong) {
      groups[strong.group as 'tabs' | 'favorites'] = groups[strong.group as 'tabs' | 'favorites'].filter((i) => i !== strong);
      top.push({ ...strong, group: 'top' });
    }
    if (go) top.push(go);
  }

  const out: PaletteItem[] = [...top];
  for (const g of order) out.push(...groups[g].slice(0, limits[g]));
  return out;
}

function goItem(q: string, c: RankContext): PaletteItem | null {
  const r = resolveInput(q, c.engine, c.httpsFirst);
  if (!r) return null;
  if (r.kind === 'search') {
    return {
      key: 'go', group: 'top', title: `Search ${SEARCH_ENGINES[c.engine].name} for “${q}”`, subtitle: '', hits: [],
      icon: 'search', action: { kind: 'navigate', input: q }, score: 0,
    };
  }
  if (r.kind === 'internal') {
    return {
      key: 'go', group: 'top', title: `Open ${r.page[0]!.toUpperCase()}${r.page.slice(1)}`, subtitle: 'FORMA', hits: [],
      icon: r.page === 'settings' ? 'settings' : r.page === 'history' ? 'history' : 'download',
      action: { kind: 'navigate', input: q }, score: 0,
    };
  }
  const { host, rest } = displayUrl(r.url);
  return {
    key: 'go', group: 'top', title: `Open ${host}${rest}`, subtitle: r.upgraded ? 'HTTPS first' : '', hits: [],
    url: r.url, favicon: null, icon: 'external', action: { kind: 'navigate', input: q }, score: 0,
  };
}

/**
 * Inline completion: the rest of the best match's host (or title) after what was typed, shown as a
 * quiet ghost in the field and accepted with Tab or →. Only from the first row, so Enter and the
 * ghost always agree.
 */
export function inlineCompletion(typed: string, items: PaletteItem[]): string {
  if (!typed || /\s$/.test(typed)) return '';
  const top = items[0];
  if (!top || top.action.kind === 'command' || top.action.kind === 'send' || top.action.kind === 'space') return '';
  const lower = typed.toLowerCase();
  const host = top.url ? hostOf(top.url) : '';
  for (const cand of [host, top.title]) {
    if (cand && cand.length > typed.length && cand.toLowerCase().startsWith(lower)) return cand.slice(typed.length);
  }
  return '';
}
