// Flow feature: its commands, queries and the state main pushes to the UI.
// Owned by the flow workstream. Every command type is prefixed 'flow.'.
//
// Flow is the workflow layer: the inspiration library, environment labels, dev
// endpoints, the QR sheet, saved sessions and space transfer, and tab hygiene.

import { type Check, type Shape, arrayOf, id, int, object, oneOf, opt, str } from '../validate';
import type { PaletteColor } from './flow-palette';

// ── environments ──────────────────────────────────────────────────────────────

export const ENV_KINDS = ['local', 'development', 'staging', 'production'] as const;
export type EnvKind = (typeof ENV_KINDS)[number];

export interface EnvRule {
  id: string;
  /** `[scheme://]host[:port][/path]`; `*` is a wildcard. See flow-env.ts. */
  pattern: string;
  env: EnvKind;
}

export interface DevEndpoint {
  id: string;
  name: string;
  url: string;
}

// ── library ───────────────────────────────────────────────────────────────────

export type ItemKind = 'page' | 'text' | 'image';

export interface LibraryItem {
  id: string;
  kind: ItemKind;
  title: string;
  /** Address of the page it came from: attribution is never dropped. */
  url: string;
  site: string;
  favicon: string | null;
  /** The saved selection (kind 'text'), else ''. */
  text: string;
  /** Where an image was fetched from (kind 'image'), else ''. */
  imageUrl: string;
  note: string;
  tags: string[];
  collectionId: string | null;
  palette: PaletteColor[];
  /** Thumbnail size in pixels; 0 until one exists. */
  w: number;
  h: number;
  hasThumb: boolean;
  createdAt: number;
}

export interface Collection {
  id: string;
  name: string;
  createdAt: number;
}

export interface LibraryListing {
  items: LibraryItem[];
  collections: Collection[];
  rev: number;
}

export interface SessionSummary {
  id: string;
  name: string;
  space: string;
  tabs: number;
  /** Up to three distinct hosts, for recognising a session at a glance. */
  hosts: string[];
  createdAt: number;
}

export interface RecentLocal {
  url: string;
  title: string;
  lastVisit: number;
}

export interface QrState {
  tabId: string;
  /** What the code encodes. */
  url: string;
  /** The tab's own address (differs from `url` when a network address was chosen). */
  source: string;
  /** This computer's network addresses substituted for localhost, so a phone can reach it. */
  alts: { label: string; url: string }[];
}

export interface Hygiene {
  duplicates: number;
  idle1d: number;
  idle7d: number;
  idle30d: number;
  /** Background tabs holding a live page. */
  awake: number;
}

export const LIMITS = {
  title: 300,
  note: 2000,
  text: 5000,
  tag: 32,
  tags: 16,
  collection: 40,
  items: 5000,
  collections: 60,
  rules: 48,
  endpoints: 24,
  sessions: 40,
  sessionTabs: 200,
  imageBytes: 15 * 1024 * 1024,
} as const;

// ── commands and queries ──────────────────────────────────────────────────────

export type FlowCommand =
  // library
  | { type: 'flow.library.savePage' }
  | { type: 'flow.library.saveSelection' }
  | { type: 'flow.library.saveImage'; url: string; source?: string; title?: string }
  | {
      type: 'flow.library.update';
      id: string;
      patch: { title?: string; note?: string; tags?: string[]; collectionId?: string | null };
    }
  | { type: 'flow.library.remove'; id: string }
  | { type: 'flow.library.restore'; id: string }
  | { type: 'flow.library.attachThumb'; id: string; thumb: string; w: number; h: number; palette: PaletteColor[] }
  | { type: 'flow.library.export'; collectionId: string | null }
  | { type: 'flow.prefs.set'; layout: 'grid' | 'list' }
  | { type: 'flow.copy'; text: string; label?: string }
  | { type: 'flow.collection.create'; name: string }
  | { type: 'flow.collection.rename'; id: string; name: string }
  | { type: 'flow.collection.remove'; id: string }
  // environments and endpoints
  | { type: 'flow.env.set'; rules: EnvRule[] }
  | { type: 'flow.endpoints.set'; endpoints: DevEndpoint[] }
  // qr
  | { type: 'flow.qr.show'; url?: string }
  | { type: 'flow.qr.hide' }
  | { type: 'flow.qr.copy' }
  // sessions and spaces
  | { type: 'flow.session.save'; name?: string }
  | { type: 'flow.session.restore'; id: string; into: 'current' | 'new' }
  | { type: 'flow.session.rename'; id: string; name: string }
  | { type: 'flow.session.delete'; id: string }
  | { type: 'flow.space.export' }
  | { type: 'flow.space.import' }
  // tab hygiene
  | { type: 'flow.tabs.closeDuplicates' }
  | { type: 'flow.tabs.closeIdle'; days: 1 | 7 | 30 }
  | { type: 'flow.tabs.sleep' };

export type FlowQuery =
  | { type: 'flow.library.list' }
  | { type: 'flow.library.thumbs'; ids: string[] };

const nullable =
  (f: Check): Check =>
  (v) =>
    v === null || f(v);

const rule = object({ id, pattern: str(120), env: oneOf(...ENV_KINDS) });
const endpoint = object({ id, name: str(40), url: str(512) });
const swatch = object({ hex: str(7), weight: (v) => typeof v === 'number' && v >= 0 && v <= 1 });

export const FLOW_COMMANDS: Record<FlowCommand['type'], Shape> = {
  'flow.library.savePage': {},
  'flow.library.saveSelection': {},
  'flow.library.saveImage': { url: str(2048), source: opt(str(2048)), title: opt(str(LIMITS.title)) },
  'flow.library.update': {
    id,
    patch: object({
      title: opt(str(LIMITS.title)),
      note: opt(str(LIMITS.note)),
      tags: opt(arrayOf(str(LIMITS.tag), LIMITS.tags)),
      collectionId: opt(nullable(id)),
    }),
  },
  'flow.library.remove': { id },
  'flow.library.restore': { id },
  'flow.library.attachThumb': {
    id,
    thumb: str(900_000),
    w: int(1, 4096),
    h: int(1, 8192),
    palette: arrayOf(swatch, 8),
  },
  'flow.library.export': { collectionId: nullable(id) },
  'flow.prefs.set': { layout: oneOf('grid', 'list') },
  'flow.copy': { text: str(6000), label: opt(str(40)) },
  'flow.collection.create': { name: str(LIMITS.collection) },
  'flow.collection.rename': { id, name: str(LIMITS.collection) },
  'flow.collection.remove': { id },
  'flow.env.set': { rules: arrayOf(rule, LIMITS.rules) },
  'flow.endpoints.set': { endpoints: arrayOf(endpoint, LIMITS.endpoints) },
  'flow.qr.show': { url: opt(str(2048)) },
  'flow.qr.hide': {},
  'flow.qr.copy': {},
  'flow.session.save': { name: opt(str(60)) },
  'flow.session.restore': { id, into: oneOf('current', 'new') },
  'flow.session.rename': { id, name: str(60) },
  'flow.session.delete': { id },
  'flow.space.export': {},
  'flow.space.import': {},
  'flow.tabs.closeDuplicates': {},
  'flow.tabs.closeIdle': { days: oneOf(1, 7, 30) },
  'flow.tabs.sleep': {},
};

export const FLOW_QUERIES: Record<FlowQuery['type'], Shape> = {
  'flow.library.list': {},
  'flow.library.thumbs': { ids: arrayOf(id, 24) },
};

// ── state ─────────────────────────────────────────────────────────────────────

/** Per-window state for this feature, part of every WindowSnapshot. */
export interface FlowSnapshot {
  /** The user's rules; built-in defaults live in flow-env.ts. */
  envRules: EnvRule[];
  endpoints: DevEndpoint[];
  /** Localhost addresses from history, newest first. Empty in private windows. */
  recentLocal: RecentLocal[];
  sessions: SessionSummary[];
  hygiene: Hygiene;
  /** `rev` changes whenever the library does; the page refetches on it. */
  library: { rev: number; count: number; collections: number };
  qr: QrState | null;
  prefs: { layout: 'grid' | 'list' };
}

export const EMPTY_FLOW: FlowSnapshot = {
  envRules: [],
  endpoints: [],
  recentLocal: [],
  sessions: [],
  hygiene: { duplicates: 0, idle1d: 0, idle7d: 0, idle30d: 0, awake: 0 },
  library: { rev: 0, count: 0, collections: 0 },
  qr: null,
  prefs: { layout: 'grid' },
};

/** Events main pushes to a UI surface for this feature; each type is prefixed 'flow:'. */
export type FlowEvent = {
  type: 'flow:notice';
  text: string;
  tone: 'ok' | 'warn';
  /** Offer to open the Library next to the notice. */
  openLibrary?: boolean;
};

