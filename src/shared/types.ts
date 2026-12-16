// Shared contracts between the main process and the trusted UI surfaces.
// Everything here is plain data: snapshots flow main → UI, commands flow UI → main.

import type { StudioEvent, StudioSnapshot } from './features/studio';
import type { GuardEvent, GuardSnapshot } from './features/guard';
import type { FlowEvent, FlowSnapshot } from './features/flow';
import type { ImporterSnapshot } from './features/importer';

/** A tab is either live web content or a trusted internal page drawn by the UI. */
export type TabKind = 'web' | 'internal';
export type InternalPage = 'settings' | 'history' | 'downloads' | 'library';
export type SecurityState = 'secure' | 'insecure' | 'local' | 'file' | 'internal' | 'none';

export interface TabError {
  code: number;
  description: string;
  url: string;
  /** True when the failure was a certificate problem: never offer to proceed. */
  certificate: boolean;
  /** True when an http:// retry is a meaningful offer (HTTPS-first upgrade failed). */
  canRetryHttp: boolean;
}

export interface TabSnapshot {
  id: string;
  spaceId: string;
  kind: TabKind;
  page: InternalPage | null;
  url: string;
  title: string;
  favicon: string | null;
  pinned: boolean;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  audible: boolean;
  muted: boolean;
  sleeping: boolean;
  crashed: boolean;
  error: TabError | null;
  security: SecurityState;
  zoom: number;
  /** Fixed viewport width in CSS px on the drafting table; null fills the table. */
  frameWidth: number | null;
  openedAt: number;
  /**
   * r6: the page's top colour, for the capsule's band and tint (`#rrggbb` each, null when unknown).
   * `edge`: median of the page's top 2 px row (sampled by main); `meta`: the page's theme-color.
   * Null for internal, sleeping and crashed tabs. Memory only.
   */
  tone: { edge: string | null; meta: string | null } | null;
}

export interface PeekSnapshot {
  id: string;
  url: string;
  title: string;
  favicon: string | null;
  loading: boolean;
  /** Where the sheet sits, in window CSS px (the overlay draws its frame around it). */
  rect: { x: number; y: number; width: number; height: number };
}

export interface SpaceSnapshot {
  id: string;
  name: string;
  /** Index into the space tint scale (design tokens), never a raw colour. */
  tint: number;
  /** Own cookie jar, storage and cache (partition `persist:space-<id>`): sites cannot see the other spaces. */
  isolated?: boolean;
}

export interface Favorite {
  id: string;
  spaceId: string;
  url: string;
  title: string;
  favicon: string | null;
}

export interface DownloadSnapshot {
  id: string;
  filename: string;
  url: string;
  path: string;
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted';
  paused: boolean;
  received: number;
  total: number;
  startedAt: number;
  /** Opening this file runs code (judged by its extension; see guard/dangerous.ts), or null. */
  danger: DownloadDanger | null;
  /** Its name hides a program behind a document extension, e.g. `invoice.pdf.exe`. */
  disguised: boolean;
  /** `download.retry` can start it again (cancelled or interrupted, with a web address). */
  canRetry: boolean;
}

export type DownloadDanger = 'program' | 'script' | 'installer' | 'shortcut' | 'macro' | 'package';

export type PermissionKind =
  | 'media'
  | 'geolocation'
  | 'notifications'
  | 'clipboard-read'
  | 'midiSysex'
  | 'idle-detection'
  | 'window-management'
  | 'storage-access'
  | 'openExternal';

export interface PermissionRequest {
  id: string;
  tabId: string;
  origin: string;
  permission: PermissionKind;
  /** Human detail, e.g. "camera and microphone" or the external app URL scheme. */
  detail: string;
}

export interface SitePermission {
  origin: string;
  permission: PermissionKind;
  decision: 'allow' | 'block';
  updated: number;
}

export type ThemePref = 'system' | 'dark' | 'light';
export type SearchEngineId = 'duckduckgo' | 'google' | 'bing' | 'brave' | 'startpage' | 'ecosia';

export interface Settings {
  theme: ThemePref;
  searchEngine: SearchEngineId;
  sidebarSide: 'left' | 'right';
  sidebarWidth: number;
  /** Outer spacing around the content canvas in px. 0 = edge to edge. */
  canvasInset: 0 | 6 | 10;
  density: 'compact' | 'default';
  motion: 'system' | 'full' | 'reduced';
  startup: 'restore' | 'start';
  httpsFirst: boolean;
  showClock: boolean;
  /** Rulers along the drafting table (viewport px and breakpoints). */
  rulers: boolean;
  /** Minutes before an unused background tab sleeps; 0 = never. */
  sleepAfter: 0 | 15 | 30 | 60 | 240;
  /** Round 6 try-out: the capsule's look. 'ada' is the r5 capsule (default until the owner picks). */
  capsuleStyle: CapsuleStyle;
  /** Round 6 try-out: which motion set the UI plays. 'r5' is today's (default until the owner picks). */
  motionSet: MotionSet;
}

export type CapsuleStyle = 'graphite' | 'lit' | 'glass' | 'ada';
export type MotionSet = 'r5' | 'r6';

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  searchEngine: 'duckduckgo',
  sidebarSide: 'left',
  sidebarWidth: 264,
  canvasInset: 6,
  density: 'default',
  motion: 'system',
  startup: 'restore',
  httpsFirst: true,
  showClock: true,
  rulers: true,
  sleepAfter: 30,
  capsuleStyle: 'graphite',
  motionSet: 'r6',
};

export interface FindState {
  tabId: string;
  query: string;
  active: number;
  matches: number;
}

/** Two to four tabs laid side by side on the drafting table. */
export interface SplitSnapshot {
  ids: string[];
  dir: 'row' | 'column';
  /** Fractions of the table, one per pane, summing to 1. */
  sizes: number[];
  /**
   * A sheet set: the same page at several viewport widths, one per pane, each drawn at
   * scale (pane width / viewport width). Absent for an ordinary split.
   */
  widths?: number[];
  /** Sheet sets only: scrolling one sheet scrolls the others to the same place (by proportion). */
  linked?: boolean;
}

export interface WindowSnapshot {
  windowId: number;
  privateMode: boolean;
  activeSpaceId: string;
  activeTabId: string | null;
  tabs: TabSnapshot[];
  spaces: SpaceSnapshot[];
  favorites: Favorite[];
  downloads: DownloadSnapshot[];
  permissionRequests: PermissionRequest[];
  settings: Settings;
  ui: {
    sidebarCollapsed: boolean;
    /** Focus mode: sidebar and rulers away; the page takes the table. */
    focus: boolean;
    htmlFullscreen: boolean;
    maximized: boolean;
    focused: boolean;
    /** The island surface the overlay holds right now (holder `island`), or null. */
    island: IslandSurface | null;
  };
  find: FindState | null;
  /** A link opened on a sheet over the page (Peek); not a tab until promoted. */
  peek: PeekSnapshot | null;
  split: SplitSnapshot | null;
  closedCount: number;
  notes: Record<string, string>;
  versions: { app: string; electron: string; chrome: string; node: string; platform: string };
  /** Feature state, each owned by its module in src/main/features. */
  studio: StudioSnapshot;
  guard: GuardSnapshot;
  flow: FlowSnapshot;
  importer: ImporterSnapshot;
}

export interface HistoryEntry {
  url: string;
  title: string;
  host: string;
  visitCount: number;
  lastVisit: number;
}

export type PaletteMode = 'new-tab' | 'current' | 'command';

/** Surfaces the capsule grows into over the page (r5, Ada), drawn in the overlay with holder `island`. */
export type IslandSurface = 'deck' | 'shield';

/**
 * Answer to the `tabs.thumbs` query: one in-memory JPEG thumbnail per tab that has one.
 * `url` is a `data:image/jpeg;base64,…` URL (max 640 px wide, quality 72); `w`/`h` its pixel size.
 * Never written to disk, dropped when the tab closes, cleared with the window.
 */
export interface TabThumb {
  id: string;
  url: string;
  w: number;
  h: number;
}

/** Events pushed from main to a UI surface (besides state snapshots). */
export type UiEvent =
  | { type: 'palette:open'; mode: PaletteMode; initial: string }
  | { type: 'palette:close' }
  /** Main held the overlay for an island surface (after `island.open`, or the deck shortcut). */
  | { type: 'island:open'; surface: IslandSurface }
  /**
   * The island should close.
   * `released: false`: Esc was pressed (in any surface: main takes Esc while holder `island` is
   * held) or the deck shortcut was pressed again. The overlay is still held: animate back to the
   * capsule, then send `island.close`.
   * `released: true`: main already released holder `island` (an `island.close` from any surface,
   * or another surface such as the palette took over): the overlay is hidden, drop the surface
   * at once. Ignore either when nothing is open.
   */
  | { type: 'island:close'; released: boolean }
  | { type: 'find:open' }
  /**
   * r6 (motionSet 'r6' only): the active tab is about to change (kind 'switch'; `image` is the old
   * page, device-px JPEG, drawn at the page rect), or a window is opening (kind 'arrive', image null:
   * paint the ground over the page area). Answer `carry.ready` once painted, `carry.done` when finished.
   */
  | { type: 'carry:start'; id: number; kind: 'switch' | 'arrive'; dir: -1 | 0 | 1; image: string | null }
  /** r6 window opening: the active page's first painted frame (null: nothing to raise, lift the ground). */
  | { type: 'carry:image'; id: number; image: string | null }
  | { type: 'copied'; what: 'url' | 'markdown'; /** tracking parameters left out of the copy */ cleaned?: number }
  | { type: 'toast'; text: string }
  | StudioEvent
  | GuardEvent
  | FlowEvent;
