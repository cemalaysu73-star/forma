// Studio feature: its commands, queries and the state main pushes to the UI.
// Owned by the studio workstream. Every command type is prefixed 'studio.'.
// Pure helpers live beside this file: studio-color.ts (colour math) and studio-inspect.ts.

import { type Check, type Shape, arrayOf, bool, int, num, object, oneOf, opt, str } from '../validate';
import type { InspectResult } from './studio-inspect';

export type StudioTool = 'pick' | 'inspect' | 'capture';
export type CaptureMode = 'visible' | 'region' | 'element' | 'full';
export type ShotFormat = 'png' | 'jpeg' | 'webp';
export type DesignScale = '1x' | '2x' | 'fit';
export type DesignBlend = 'normal' | 'difference';
export type InspectStep = 'self' | 'parent' | 'child' | 'next' | 'prev';

/** A rectangle in the page view's own DIP space (0,0 = the page's top-left corner). */
export interface ViewRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DesignPatch {
  opacity?: number;
  blend?: DesignBlend;
  x?: number;
  y?: number;
  scale?: DesignScale;
  locked?: boolean;
  visible?: boolean;
  follow?: boolean;
}

export type PointerKind = 'move' | 'down' | 'up' | 'wheel';
export type PointerMod = 'shift' | 'control' | 'alt' | 'meta';

export type StudioCommand =
  | { type: 'studio.tool'; tool: StudioTool | null }
  | { type: 'studio.captureMode'; mode: CaptureMode }
  | { type: 'studio.capture'; mode: CaptureMode; rect?: ViewRect }
  | { type: 'studio.shot.close' }
  | { type: 'studio.shot.export'; format: ShotFormat; target: 'save' | 'copy'; data: Uint8Array }
  | { type: 'studio.palette.add'; hex: string }
  | { type: 'studio.palette.remove'; hex: string }
  | { type: 'studio.palette.clear' }
  | { type: 'studio.palette.export'; format: 'css' | 'tokens'; target: 'copy' | 'save' }
  | { type: 'studio.copy'; text: string; label?: string }
  | { type: 'studio.design.load' }
  | { type: 'studio.design.set'; patch: DesignPatch }
  | { type: 'studio.design.remove' }
  | {
      type: 'studio.pointer';
      kind: PointerKind;
      x: number;
      y: number;
      button?: 'left' | 'middle' | 'right';
      clicks?: number;
      dx?: number;
      dy?: number;
      mods?: PointerMod[];
    }
  | { type: 'studio.fit'; region: 'canvas' | 'full' }
  | { type: 'studio.focus' }
  | { type: 'studio.reveal' }
  | { type: 'studio.refresh' };

export type StudioQuery =
  | { type: 'studio.frame' }
  | { type: 'studio.inspect'; x: number; y: number; lock: boolean }
  | { type: 'studio.inspect.step'; dir: InspectStep }
  | { type: 'studio.shot.image' }
  | { type: 'studio.design.image' }
  | { type: 'studio.scroll' };

/** Pixels of the active page, captured once per activation (and after the page scrolls). */
export interface StudioFrame {
  id: number;
  width: number; // device pixels
  height: number;
  /** Device pixels per DIP of the page view. */
  scale: number;
  rgba: Uint8Array;
}

export interface StudioImage {
  id: string;
  dataUrl: string;
  width: number;
  height: number;
}

export type { InspectResult };

// ── validation ────────────────────────────────────────────────────────────────

const TOOLS = ['pick', 'inspect', 'capture'] as const;
const MODES = ['visible', 'region', 'element', 'full'] as const;
const hex: Check = (v) => typeof v === 'string' && /^#[0-9A-F]{6}$/.test(v);
const coord = num(-20_000, 20_000);
const rect = object({ x: coord, y: coord, width: num(1, 20_000), height: num(1, 20_000) });
/** Encoded image bytes from the compose sheet; 80 MB covers a long full-page PNG. */
const MAX_IMAGE = 80 * 1024 * 1024;
const bytes: Check = (v) => v instanceof Uint8Array && v.byteLength > 8 && v.byteLength <= MAX_IMAGE;

export const STUDIO_COMMANDS: Record<StudioCommand['type'], Shape> = {
  'studio.tool': { tool: oneOf(...TOOLS, null) },
  'studio.captureMode': { mode: oneOf(...MODES) },
  'studio.capture': { mode: oneOf(...MODES), rect: opt(rect) },
  'studio.shot.close': {},
  'studio.shot.export': { format: oneOf('png', 'jpeg', 'webp'), target: oneOf('save', 'copy'), data: bytes },
  'studio.palette.add': { hex },
  'studio.palette.remove': { hex },
  'studio.palette.clear': {},
  'studio.palette.export': { format: oneOf('css', 'tokens'), target: oneOf('copy', 'save') },
  'studio.copy': { text: str(8000), label: opt(str(48)) },
  'studio.design.load': {},
  'studio.design.set': {
    patch: object({
      opacity: opt(num(0, 1)),
      blend: opt(oneOf('normal', 'difference')),
      x: opt(coord),
      y: opt(coord),
      scale: opt(oneOf('1x', '2x', 'fit')),
      locked: opt(bool),
      visible: opt(bool),
      follow: opt(bool),
    }),
  },
  'studio.design.remove': {},
  'studio.pointer': {
    kind: oneOf('move', 'down', 'up', 'wheel'),
    x: coord,
    y: coord,
    button: opt(oneOf('left', 'middle', 'right')),
    clicks: opt(int(1, 3)),
    dx: opt(num(-10_000, 10_000)),
    dy: opt(num(-10_000, 10_000)),
    mods: opt(arrayOf(oneOf('shift', 'control', 'alt', 'meta'), 4)),
  },
  'studio.fit': { region: oneOf('canvas', 'full') },
  'studio.focus': {},
  'studio.reveal': {},
  'studio.refresh': {},
};

export const STUDIO_QUERIES: Record<StudioQuery['type'], Shape> = {
  'studio.frame': {},
  'studio.inspect': { x: num(-1, 20_000), y: num(-1, 20_000), lock: bool },
  'studio.inspect.step': { dir: oneOf('self', 'parent', 'child', 'next', 'prev') },
  'studio.shot.image': {},
  'studio.design.image': {},
  'studio.scroll': {},
};

// ── state ─────────────────────────────────────────────────────────────────────

export interface StudioView {
  tabId: string;
  /** The page view's rectangle in window DIPs. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Page zoom factor: one CSS px is `zoom` DIPs. */
  zoom: number;
  host: string;
}

export interface StudioDesign {
  id: string;
  name: string;
  width: number; // image pixels
  height: number;
  opacity: number;
  blend: DesignBlend;
  /** Offset in CSS px from the page's top-left corner. */
  x: number;
  y: number;
  scale: DesignScale;
  locked: boolean;
  visible: boolean;
  /** Move with the page as it scrolls. */
  follow: boolean;
}

export interface StudioShot {
  id: string;
  width: number; // device pixels
  height: number;
  /** Device pixels per CSS px, for sizing padding, radius and the frame. */
  scale: number;
  mode: CaptureMode;
  host: string;
  /** The full page was taller than a capture can hold; the top part was kept. */
  truncated: boolean;
}

/** Per-window state for this feature, part of every WindowSnapshot. */
export interface StudioSnapshot {
  tool: StudioTool | null;
  captureMode: CaptureMode;
  /** The live page under the overlay, or null (start page, internal page, error). */
  view: StudioView | null;
  /** Saved colours of the active space, oldest first, '#RRGGBB'. */
  palette: string[];
  design: StudioDesign | null;
  shot: StudioShot | null;
  /** A capture is running. */
  busy: boolean;
}

export const EMPTY_STUDIO: StudioSnapshot = {
  tool: null,
  captureMode: 'visible',
  view: null,
  palette: [],
  design: null,
  shot: null,
  busy: false,
};

/** Events main pushes to a UI surface for this feature; each type is prefixed 'studio:'. */
export type StudioEvent =
  | { type: 'studio:done'; text: string; reveal: boolean }
  | { type: 'studio:error'; text: string }
  | { type: 'studio:frame'; id: number }
  | { type: 'studio:cursor'; cursor: string };

export const PALETTE_MAX = 48;

/** Shortcut actions the studio would like in the registry (see notes/r2-studio.md). */
export const STUDIO_SHORTCUTS = {
  pick: 'studio.pick',
  inspect: 'studio.inspect',
  capture: 'studio.capture',
  overlay: 'studio.overlay',
} as const;
