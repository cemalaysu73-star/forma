// One browser window: the trusted chrome UI (the window's own WebContents),
// an overlay surface for the command center, and the active tab's view between them.

import {
  BrowserWindow,
  WebContentsView,
  clipboard,
  nativeTheme,
  screen,
  type BrowserWindowConstructorOptions,
  type Input,
  type Rectangle,
  type Session,
  type WebContents,
  type WebPreferences,
  type Event as ElectronEvent,
} from 'electron';
import path from 'node:path';
import { MIN_FRAME, type Command } from '../shared/commands';
import type { CapsuleStyle, FindState, InternalPage, IslandSurface, PaletteMode, SplitSnapshot, TabThumb, UiEvent, WindowSnapshot } from '../shared/types';

interface Rect { x: number; y: number; width: number; height: number; radius: number }
import { matchShortcut, type ShortcutAction } from '../shared/shortcuts';
import { resolveInput } from '../shared/url';
import { Tab, type TabInit } from './tab';
import { browser } from './browser';
import { mark, note } from './engine/perf';
import { featureSnapshots } from './features';
import { cleanUrl } from '../shared/cleanurl';
import { studioShortcut, studioWantsKeys } from './features/studio';
import { showTabMenu } from './menus';
import { surfaceUrl, isMac } from './env';
import { THUMB_ACTIVE_W, Thumbs } from './thumbs';

export interface SavedWindow {
  bounds?: Rectangle;
  maximized?: boolean;
  activeSpaceId: string;
  activeTabBySpace: Record<string, string>;
  sidebarCollapsed: boolean;
  tabs: (TabInit & { id: string })[];
  split?: SplitSnapshot | null;
}

interface ClosedTab {
  init: TabInit;
  index: number;
  /** When it was closed: Ctrl+Shift+T reopens whichever is newer, this tab or a closed window. */
  at: number;
}

const FRAME = { dark: '#131414', light: '#EEEEE9' };
/** macOS window buttons, centred in the band: 56 px under 'ada', 60 px under the r6 capsule styles. */
export function trafficLights(style: CapsuleStyle): { x: number; y: number } {
  return { x: 16, y: style === 'ada' ? 21 : 23 };
}

/** The band's height in the default look (island.css --island-band); only a first guess, see the constructor. */
const PROVISIONAL_BAND = 56;

export class WindowController {
  readonly window: BrowserWindow;
  readonly overlay: WebContentsView;
  readonly session: Session;
  readonly privateMode: boolean;
  tabs: Tab[] = [];
  activeSpaceId: string;
  private activeTabBySpace = new Map<string, string>();
  private canvas = { x: 0, y: 0, width: 0, height: 0, radius: 0 };
  private attached = new Set<WebContentsView>();
  private split: SplitSnapshot | null = null;
  private panes = new Map<string, Rect>();
  private sidebarCollapsed = false;
  private focusMode = false;
  private htmlFullscreenTab: Tab | null = null;
  private paletteOpen = false;
  /** The island surface the overlay holds (holder `island`), or null. */
  private island: IslandSurface | null = null;
  /** In-memory tab thumbnails for the deck (thumbs.ts). */
  readonly thumbs = new Thumbs();
  private closed: ClosedTab[] = [];
  private find: FindState | null = null;
  private snapshotTimer: NodeJS.Timeout | null = null;

  constructor(opts: { privateMode?: boolean; saved?: SavedWindow; url?: string } = {}) {
    this.privateMode = !!opts.privateMode;
    this.session = this.privateMode ? browser.privateSession() : browser.webSession;
    this.activeSpaceId = opts.saved?.activeSpaceId ?? browser.spaces[0]!.id;
    this.sidebarCollapsed = opts.saved?.sidebarCollapsed ?? false;

    const dark = nativeTheme.shouldUseDarkColors;
    const bounds = opts.saved?.bounds && visibleOnSomeDisplay(opts.saved.bounds) ? opts.saved.bounds : defaultBounds();
    const options: BrowserWindowConstructorOptions = {
      ...bounds,
      minWidth: 640,
      minHeight: 420,
      show: false,
      title: this.privateMode ? 'FORMA — Private' : 'FORMA',
      backgroundColor: dark ? FRAME.dark : FRAME.light,
      titleBarStyle: 'hidden',
      trafficLightPosition: trafficLights(browser.settings.capsuleStyle), // macOS: centred in the band
      icon: path.join(browser.assetsDir, 'icon.png'),
      webPreferences: uiPreferences(browser.uiSession),
    };
    this.window = new BrowserWindow(options);
    this.window.setMenuBarVisibility(false);

    this.overlay = new WebContentsView({ webPreferences: uiPreferences(browser.uiSession) });
    this.overlay.setBackgroundColor('#00000000');
    this.overlay.setVisible(false);
    this.window.contentView.addChildView(this.overlay);

    for (const wc of [this.window.webContents, this.overlay.webContents]) {
      browser.registerUi(wc, this);
      wc.on('before-input-event', (e, input) => this.handleKey(e, input));
    }
    void this.window.webContents.loadURL(surfaceUrl('chrome'));
    void this.overlay.webContents.loadURL(surfaceUrl('overlay'));

    // r6 (motionSet 'r6' only): the window opens with the page area as the ground, shown once the
    // overlay has painted it, and the first page rises into it (kind 'arrive', overlay/Carry.tsx).
    const arrive = browser.settings.motionSet === 'r6';
    let overlayPainted = !arrive;
    let readyToShow = false;
    const show = () => {
      if (this.window.isDestroyed() || this.window.isVisible() || !readyToShow || !overlayPainted) return;
      if (opts.saved?.maximized) this.window.maximize();
      // QA runs (scripts/qa-*.mjs) show the window without taking focus from whoever is at the keyboard.
      if (process.env.FORMA_QA_INACTIVE) this.window.showInactive();
      else this.window.show();
      mark('windowShown');
      if (arrive) this.arriveShown();
      // Pay the overlay's one-time GPU cost now, invisibly (warmOverlay); under r6 after the arrive.
      setTimeout(() => this.warmOverlay(), arrive ? 1800 : 1200);
    };
    if (arrive) {
      this.overlay.webContents.once('did-finish-load', () => {
        if (this.window.isDestroyed() || this.window.isVisible()) return;
        const id = ++this.carrySeq;
        this.arrival = { id, sent: false };
        this.holdOverlay('carry', false);
        this.emit(this.overlay.webContents, { type: 'carry:start', id, kind: 'arrive', dir: 0, image: null });
        this.carryReady.set(id, () => {
          this.carryReady.delete(id);
          mark('arriveGroundPainted');
          overlayPainted = true;
          show();
        });
      });
    }
    this.window.once('ready-to-show', () => {
      readyToShow = true;
      if (!overlayPainted) {
        // Never wait for the overlay more than 500 ms after the window could show.
        setTimeout(() => {
          overlayPainted = true;
          show();
        }, 500);
      }
      show();
    });
    this.window.on('resize', () => this.layoutOverlay());
    this.window.on('maximize', () => this.changed());
    this.window.on('unmaximize', () => this.changed());
    this.window.on('focus', () => {
      browser.lastFocused = this;
      this.changed();
    });
    this.window.on('blur', () => this.changed());
    this.window.on('close', () => browser.windowClosing(this));
    this.window.on('closed', () => {
      this.thumbs.clear();
      for (const tab of this.tabs) tab.dropView();
      this.peek?.dropView();
      this.peek = null;
      browser.windowClosed(this);
    });

    if (opts.saved) {
      for (const t of opts.saved.tabs) this.tabs.push(new Tab(this, t));
      for (const [space, tabId] of Object.entries(opts.saved.activeTabBySpace)) this.activeTabBySpace.set(space, tabId);
      const sp = opts.saved.split;
      if (sp && sp.ids.length >= 2 && sp.ids.every((id) => this.tabs.some((t) => t.id === id && t.kind === 'web'))) {
        this.split = { ids: sp.ids, dir: sp.dir === 'column' ? 'column' : 'row', sizes: sp.ids.map(() => 1 / sp.ids.length) };
      }
    }
    // A provisional page area until the chrome measures the real one (layout.canvas, ~0.3 s later):
    // the page under the 56 px band. The first page can then lay out and paint before the window
    // shows instead of after it (r6: first page paint ~0.3 s earlier). The chrome's report replaces it.
    {
      const [width = 0, height = 0] = this.window.getContentSize();
      this.canvas = { x: 0, y: PROVISIONAL_BAND, width, height: Math.max(0, height - PROVISIONAL_BAND), radius: 0 };
    }
    // A restored window shows its active page (and split panes) at once; the other tabs stay asleep
    // until shown. Before r6 nothing woke it: the page area stayed empty until a tab was clicked.
    if (opts.saved && !opts.url) {
      const active = this.activeTab;
      if (active?.kind === 'web' && active.sleeping) active.ensureView();
      if (this.split) for (const id of this.split.ids) this.tabs.find((t) => t.id === id && t.sleeping)?.ensureView();
    }
    if (opts.url) this.openTab({ url: opts.url });
    this.layoutOverlay();
    this.sync();
  }

  // ── derived state ────────────────────────────────────────────────────────
  get activeTab(): Tab | null {
    const id = this.activeTabBySpace.get(this.activeSpaceId);
    return (id && this.tabs.find((t) => t.id === id && t.spaceId === this.activeSpaceId)) || null;
  }

  private spaceTabs(spaceId = this.activeSpaceId): Tab[] {
    // Display order: pinned first, then the rest; both keep array order.
    const inSpace = this.tabs.filter((t) => t.spaceId === spaceId);
    return [...inSpace.filter((t) => t.pinned), ...inSpace.filter((t) => !t.pinned)];
  }

  // ── tab lifecycle ────────────────────────────────────────────────────────
  openTab(opts: { url?: string; page?: InternalPage; background?: boolean; spaceId?: string; upgraded?: boolean }): Tab {
    const spaceId = opts.spaceId ?? this.activeSpaceId;
    const tab = new Tab(this, { spaceId, kind: opts.page ? 'internal' : 'web', page: opts.page ?? null });
    this.insertNew(tab);
    if (opts.page) tab.showInternal(opts.page);
    else if (opts.url) tab.load(opts.url, opts.upgraded);
    if (!opts.background) this.activate(tab);
    this.changed();
    return tab;
  }

  /** Popups (window.open, target=_blank) become tabs that keep their opener. */
  adoptPopup(opener: Tab, options: BrowserWindowConstructorOptions, background: boolean): WebContents {
    const tab = new Tab(this, { spaceId: opener.spaceId, kind: 'web' });
    const prefs = (options.webPreferences ?? {}) as WebPreferences;
    const view = tab.ensureView({
      webContents: (options as { webContents?: WebContents }).webContents as WebContents,
      webPreferences: { ...prefs, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    this.insertNew(tab, opener);
    if (!background) this.activate(tab);
    this.changed();
    return view.webContents;
  }

  private insertNew(tab: Tab, after?: Tab): void {
    // New tabs settle at the top of the unpinned list; children sit right above their opener.
    const at = after ? this.tabs.indexOf(after) : this.tabs.findIndex((t) => t.spaceId === tab.spaceId && !t.pinned);
    this.tabs.splice(at < 0 ? this.tabs.length : at, 0, tab);
  }

  activate(tab: Tab): void {
    const prev = this.activeTab;
    if (prev && prev !== tab) {
      prev.lastActiveAt = Date.now(); // "last used" = when you left it
      // The deck's card for the tab you leave shows it as you left it (in memory only).
      if (prev.kind === 'web' && prev.view && this.attached.has(prev.view)) void this.thumbs.capture(prev.id, prev.webContents, { force: true, expect: prev.view.getBounds() });
    }
    if (tab.spaceId !== this.activeSpaceId) this.activeSpaceId = tab.spaceId;
    this.activeTabBySpace.set(tab.spaceId, tab.id);
    tab.lastActiveAt = Date.now();
    if (tab.kind === 'web' && tab.sleeping) tab.ensureView();
    else if (tab.kind === 'web') tab.refreshTone();
    if (this.split?.ids.includes(tab.id)) {
      for (const id of this.split.ids) {
        const t = this.tabs.find((x) => x.id === id);
        if (t?.sleeping) t.ensureView();
      }
    }
    if (this.find && this.find.tabId !== tab.id) this.stopFind();
    this.changed();
  }

  // ── r6: the carried page on tab switches (notes/r6-motion.md, overlay/Carry.tsx) ──
  // The page is a native view, so the overlay shows an image of the old page exactly where it is,
  // main swaps the native view underneath, and the overlay carries the image away. Never under r5.
  private carrySeq = 0;
  private carryReady = new Map<number, () => void>();
  /** The tab a switch in flight is going to (capture running): the base for the next Ctrl+Tab. */
  carryTo: Tab | null = null;

  /** Activate `next`, carrying the old page away when motionSet is 'r6' (otherwise exactly activate). */
  switchTo(next: Tab): void {
    if (this.carryTo) {
      // A switch while a capture is running: land the first one at once, then take this one.
      const t = this.carryTo;
      this.carryTo = null;
      this.carrySeq++;
      this.activate(t);
    }
    const prev = this.activeTab;
    if (
      browser.settings.motionSet !== 'r6' || !prev || prev === next || this.island === 'deck' || this.split || this.peek ||
      this.htmlFullscreenTab || prev.kind !== 'web' || !prev.view || !this.attached.has(prev.view) || !prev.webContents ||
      !this.window.isVisible() || this.window.isMinimized() || next.spaceId !== prev.spaceId
    ) {
      this.activate(next);
      return;
    }
    const order = this.tabs;
    const dir = Math.sign(order.indexOf(next) - order.indexOf(prev)) as -1 | 0 | 1;
    const id = ++this.carrySeq;
    this.carryTo = next;
    const wc = prev.webContents;
    void (async () => {
      const t0 = performance.now();
      const img = await Promise.race([wc.capturePage(), new Promise<null>((r) => setTimeout(() => r(null), 140))]).catch(() => null);
      const t1 = performance.now();
      if (id !== this.carrySeq || this.window.isDestroyed()) return; // superseded: already landed above
      this.carryTo = null;
      if (!img || img.isEmpty() || this.activeTab !== prev) {
        this.activate(next);
        return;
      }
      const image = `data:image/jpeg;base64,${img.toJPEG(92).toString('base64')}`;
      const t2 = performance.now();
      const size = img.getSize();
      note('carryCaptureMs', Math.round((t1 - t0) * 10) / 10);
      note('carryEncodeMs', Math.round((t2 - t1) * 10) / 10);
      note('carryImagePx', `${size.width}x${size.height}`);
      note('carryImageKB', Math.round(image.length / 1024));
      this.holdOverlay('carry', false); // never takes focus
      this.emit(this.overlay.webContents, { type: 'carry:start', id, kind: 'switch', dir, image });
      await new Promise<void>((r) => {
        this.carryReady.set(id, r);
        setTimeout(r, 180);
      });
      this.carryReady.delete(id);
      note('carryReadyMs', Math.round((performance.now() - t2) * 10) / 10);
      if (this.activeTab === prev) this.activate(next); // the swap, under the painted image
      // The overlay answers carry.done; if it never does (reloaded, crashed), do not keep the hold.
      setTimeout(() => {
        if (id === this.carrySeq && this.overlayHolders.has('carry')) this.releaseOverlay('carry', false);
      }, 1500);
    })();
  }

  removeTab(tab: Tab): void {
    if (tab === this.peek) return this.closePeek(); // the page closed itself (window.close())
    const i = this.tabs.indexOf(tab);
    if (i < 0) return;
    const list = this.spaceTabs(tab.spaceId);
    const pos = list.indexOf(tab);
    if (tab.kind === 'web' && tab.url) {
      const h = tab.historyEntries();
      this.closed.push({
        index: pos,
        at: Date.now(),
        init: {
          spaceId: tab.spaceId, kind: 'web', url: tab.url, title: tab.title, favicon: tab.favicon,
          pinned: tab.pinned, entries: h?.entries, entryIndex: h?.index,
        },
      });
      if (this.closed.length > 25) this.closed.shift();
    }
    this.tabs.splice(i, 1);
    this.thumbs.drop(tab.id);
    this.emulated.delete(tab);
    this.leaveSplit(tab.id);
    browser.permissions.dropForTab(tab.id);
    if (this.find?.tabId === tab.id) this.find = null;
    if (this.htmlFullscreenTab === tab) this.setHtmlFullscreen(tab, false);
    if (this.activeTabBySpace.get(tab.spaceId) === tab.id) {
      const rest = list.filter((t) => t !== tab);
      const next = rest[Math.min(pos, rest.length - 1)];
      if (next) this.activeTabBySpace.set(tab.spaceId, next.id);
      else this.activeTabBySpace.delete(tab.spaceId);
      if (next && tab.spaceId === this.activeSpaceId) this.activate(next);
    }
    this.changed();
  }

  /** Ctrl+Shift+T: the most recently closed tab of this window, or a closed window if that is newer. */
  reopenClosed(): void {
    const lastTabAt = this.closed.at(-1)?.at ?? -1;
    if (!this.privateMode && browser.lastClosedWindowAt() > lastTabAt) {
      browser.reopenClosedWindow();
      return;
    }
    const last = this.closed.pop();
    if (!last) return;
    const spaceId = browser.spaces.some((s) => s.id === last.init.spaceId) ? last.init.spaceId : this.activeSpaceId;
    const tab = new Tab(this, { ...last.init, spaceId });
    const list = this.spaceTabs(spaceId);
    const anchor = list[last.index];
    const at = anchor ? this.tabs.indexOf(anchor) : this.tabs.length;
    this.tabs.splice(at, 0, tab);
    this.activate(tab);
  }

  duplicate(tab: Tab): void {
    if (tab.kind !== 'web') return;
    const h = tab.historyEntries();
    const copy = new Tab(this, {
      spaceId: tab.spaceId, kind: 'web', url: tab.url, title: tab.title, favicon: tab.favicon,
      entries: h?.entries, entryIndex: h?.index, frameWidth: tab.frameWidth,
    });
    this.tabs.splice(this.tabs.indexOf(tab), 0, copy);
    this.activate(copy);
  }

  closeOthers(keep: Tab): void {
    for (const t of this.spaceTabs(keep.spaceId)) if (t !== keep && !t.pinned) t.requestClose();
  }

  setPinned(tab: Tab, pinned: boolean): void {
    tab.pinned = pinned;
    // Move it to the edge of its new group so it lands where the eye expects.
    this.tabs.splice(this.tabs.indexOf(tab), 1);
    const firstUnpinned = this.tabs.findIndex((t) => t.spaceId === tab.spaceId && !t.pinned);
    this.tabs.splice(firstUnpinned < 0 ? this.tabs.length : firstUnpinned, 0, tab);
    this.changed();
  }

  moveTab(tab: Tab, toIndex: number): void {
    const group = this.tabs.filter((t) => t.spaceId === tab.spaceId && t.pinned === tab.pinned);
    const from = group.indexOf(tab);
    if (from < 0) return;
    group.splice(from, 1);
    group.splice(Math.max(0, Math.min(group.length, toIndex)), 0, tab);
    let k = 0;
    this.tabs = this.tabs.map((t) => (t.spaceId === tab.spaceId && t.pinned === tab.pinned ? group[k++]! : t));
    this.changed();
  }

  moveToSpace(tab: Tab, spaceId: string): void {
    this.leaveSplit(tab.id);
    const wasActive = this.activeTab === tab;
    const list = this.spaceTabs(tab.spaceId);
    const pos = list.indexOf(tab);
    tab.spaceId = spaceId;
    browser.rehomeIfNeeded(tab); // an isolated space has its own partition
    tab.pinned = false;
    if (wasActive) {
      const rest = list.filter((t) => t !== tab);
      const next = rest[Math.min(pos, rest.length - 1)];
      if (next) this.activeTabBySpace.set(this.activeSpaceId, next.id);
      else this.activeTabBySpace.delete(this.activeSpaceId);
    }
    if (!this.activeTabBySpace.has(spaceId)) this.activeTabBySpace.set(spaceId, tab.id);
    this.changed();
  }

  switchSpace(spaceId: string): void {
    if (!browser.spaces.some((s) => s.id === spaceId) || spaceId === this.activeSpaceId) return;
    this.activeSpaceId = spaceId;
    const tab = this.activeTab;
    if (tab) this.activate(tab);
    this.changed();
  }

  spaceRemoved(spaceId: string, fallback: string): void {
    for (const t of this.tabs.filter((x) => x.spaceId === spaceId)) {
      t.spaceId = fallback;
      t.pinned = false;
    }
    this.activeTabBySpace.delete(spaceId);
    if (this.activeSpaceId === spaceId) this.switchSpace(fallback);
  }

  navigateActive(input: string, tab = this.activeTab): void {
    const r = resolveInput(input, browser.settings.searchEngine, browser.settings.httpsFirst);
    if (!r) return;
    if (r.kind === 'internal') {
      if (tab) tab.showInternal(r.page);
      else this.openTab({ page: r.page });
      this.changed();
      return;
    }
    if (!tab) {
      this.openTab({ url: r.url, upgraded: r.kind === 'url' && r.upgraded });
      return;
    }
    tab.load(r.url, r.kind === 'url' && r.upgraded);
    this.activate(tab);
  }

  // ── layout ───────────────────────────────────────────────────────────────
  private layoutOverlay(): void {
    const [width = 0, height = 0] = this.window.getContentSize();
    this.overlay.setBounds({ x: 0, y: 0, width, height });
  }

  setCanvas(rect: { x: number; y: number; width: number; height: number; radius: number }): void {
    mark('firstLayoutCanvas');
    this.canvas = rect;
    this.updateViews();
  }

  detachView(view: WebContentsView): void {
    this.attached.delete(view);
    if (!this.window.isDestroyed()) this.window.contentView.removeChildView(view);
  }

  setHtmlFullscreen(tab: Tab, on: boolean): void {
    if (on) {
      this.htmlFullscreenTab = tab;
      this.window.setFullScreen(true);
    } else if (this.htmlFullscreenTab === tab) {
      this.htmlFullscreenTab = null;
      this.window.setFullScreen(false);
    }
    this.changed();
  }

  /**
   * Attach exactly the views that should show: the active tab's at the measured canvas,
   * or every pane of a visible split at its measured rect. Everything else is detached.
   */
  private updateViews(): void {
    if (this.window.isDestroyed()) return;
    const want = new Map<WebContentsView, Rect>();
    const live = (t: Tab | null | undefined): t is Tab => !!t && t.kind === 'web' && !t.crashed && !t.error && !!t.view;
    const fs = this.htmlFullscreenTab;
    const split = fs ? null : this.visibleSplit();
    if (fs && live(fs)) {
      const [width = 0, height = 0] = this.window.getContentSize();
      want.set(fs.view!, { x: 0, y: 0, width, height, radius: 0 });
    } else if (split) {
      const widths = this.split?.widths;
      split.forEach((t) => {
        const r = this.panes.get(t.id);
        if (!live(t) || !r || r.width <= 0 || r.height <= 0) return;
        want.set(t.view!, r);
        const w = widths?.[this.split!.ids.indexOf(t.id)];
        if (w) this.emulate(t, w, r);
      });
    } else {
      const tab = this.activeTab;
      if (live(tab)) want.set(tab.view!, this.canvas);
    }
    for (const v of [...this.attached]) {
      if (want.has(v)) continue;
      this.window.contentView.removeChildView(v);
      this.attached.delete(v);
    }
    for (const [v, r] of want) {
      if (!this.attached.has(v)) {
        this.window.contentView.addChildView(v, 0); // below the overlay, above the chrome
        this.attached.add(v);
      }
      v.setBounds({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });
      v.setBorderRadius(r.radius);
    }
    this.placePeek();
    // Sheets no longer in a set go back to their real viewport.
    const inSet = new Set(split && this.split?.widths ? split : []);
    for (const t of [...this.emulated.keys()]) if (!inSet.has(t) || !t.view) this.unemulate(t);
  }

  // ── sheet sets: one page at several widths, side by side, at one drawing scale ──
  private emulated = new Map<Tab, string>();

  /**
   * Give a pane's page a desktop viewport `width` CSS px wide, drawn scaled into its rect
   * (Electron's device emulation: no debugger, no user-agent change, real layout at that width).
   */
  private emulate(t: Tab, width: number, r: Rect): void {
    const wc = t.webContents;
    if (!wc) return;
    const scale = r.width / width;
    const height = Math.max(1, Math.round(r.height / scale));
    const key = `${wc.id}:${width}x${height}@${scale.toFixed(4)}`;
    if (this.emulated.get(t) === key) return;
    this.emulated.set(t, key);
    this.tapScroll(t);
    wc.enableDeviceEmulation({
      screenPosition: 'desktop',
      screenSize: { width, height },
      viewPosition: { x: 0, y: 0 },
      deviceScaleFactor: 0,
      viewSize: { width, height },
      scale,
    });
  }

  private unemulate(t: Tab): void {
    this.emulated.delete(t);
    const wc = t.webContents;
    if (wc) {
      wc.disableDeviceEmulation();
      const off = this.scrollTaps.get(wc);
      if (off) off();
    }
  }

  // Linked scrolling. Triggered only by the user's own scroll input in a sheet (wheel, touchpad,
  // scroll keys); reads and writes one number — the scroll proportion — in an isolated world.
  // No script runs in the page's world and nothing else is read.
  private scrollTaps = new Map<WebContents, () => void>();
  private scrollTimers: NodeJS.Timeout[] = [];

  private tapScroll(t: Tab): void {
    const wc = t.webContents;
    if (!wc || this.scrollTaps.has(wc)) return;
    const onInput = (_e: unknown, ev: { type: string; keyCode?: string }) => {
      const scrolly =
        ev.type === 'mouseWheel' || ev.type === 'gestureScrollUpdate' ||
        (ev.type === 'keyDown' && /^(Up|Down|PageUp|PageDown|Home|End|Space| )$/.test(ev.keyCode ?? ''));
      if (scrolly) this.syncScroll(t);
    };
    wc.on('input-event', onInput);
    this.scrollTaps.set(wc, () => {
      this.scrollTaps.delete(wc);
      if (!wc.isDestroyed()) wc.off('input-event', onInput);
    });
  }

  private syncScroll(leader: Tab): void {
    const s = this.split;
    if (!s?.widths || !s.linked || !s.ids.includes(leader.id)) return;
    for (const tm of this.scrollTimers) clearTimeout(tm);
    // Smooth scrolling keeps moving after the input: follow it for a moment.
    this.scrollTimers = [16, 120, 260, 520].map((ms) => setTimeout(() => void this.copyScroll(leader), ms));
  }

  private async copyScroll(leader: Tab): Promise<void> {
    const s = this.split;
    const src = leader.webContents;
    if (!s?.widths || !s.linked || !src) return;
    const READ = `(() => { const e = document.scrollingElement || document.documentElement; const m = e.scrollHeight - innerHeight; return m > 0 ? scrollY / m : 0; })()`;
    const raw: unknown = await src.executeJavaScriptInIsolatedWorld(1718, [{ code: READ }]).catch(() => null);
    const r = typeof raw === 'number' && Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : null;
    if (r === null) return;
    for (const id of s.ids) {
      if (id === leader.id) continue;
      const wc = this.tabs.find((x) => x.id === id)?.webContents;
      if (!wc) continue;
      const WRITE = `(() => { const e = document.scrollingElement || document.documentElement; const m = e.scrollHeight - innerHeight; window.scrollTo({ top: Math.round(${r.toFixed(5)} * m), behavior: 'instant' }); })()`;
      void wc.executeJavaScriptInIsolatedWorld(1718, [{ code: WRITE }]).catch(() => undefined);
    }
  }

  /** Lay the page out as a sheet set: copies of `tab` at each width, narrowest first. */
  compareSheets(tab: Tab, widths: number[]): void {
    if (tab.kind !== 'web' || !tab.url) return;
    const ws = [...new Set(widths)].sort((a, b) => a - b).slice(0, 4);
    if (ws.length < 2) return;
    const h = tab.historyEntries();
    const sheets = [tab];
    for (let i = 1; i < ws.length; i++) {
      const copy = new Tab(this, {
        spaceId: tab.spaceId, kind: 'web', url: tab.url, title: tab.title, favicon: tab.favicon,
        entries: h?.entries, entryIndex: h?.index,
      });
      this.tabs.splice(this.tabs.indexOf(sheets[sheets.length - 1]!) + 1, 0, copy);
      sheets.push(copy);
    }
    const total = ws.reduce((a, b) => a + b, 0);
    this.split = { ids: sheets.map((t) => t.id), dir: 'row', sizes: ws.map((w) => w / total), widths: ws, linked: true };
    for (const t of sheets) if (t.sleeping) t.ensureView();
    this.activate(tab);
  }

  // ── peek: a link on a sheet laid over the page ─────────────────────────
  // The peek tab is not in `tabs`: no history row in the index, no session entry, no
  // permissions (its prompts are refused, as for any tab the browser cannot place).
  // Order on screen: page → overlay (scrim and the sheet's frame) → the peek page.
  peek: Tab | null = null;
  private peekGen = 0;
  private peekRise = 0; // px the sheet still has to rise while it arrives
  private peekTimer: NodeJS.Timeout | null = null;

  private peekRect(): Rect {
    const c = this.canvas;
    const head = 40;
    const width = Math.max(320, Math.min(c.width - 72, 1280));
    const height = Math.max(240, c.height - head - 30);
    return { x: c.x + (c.width - width) / 2, y: c.y + head + 6, width, height, radius: 10 };
  }

  private peekSnapshot(): WindowSnapshot['peek'] {
    const p = this.peek;
    if (!p) return null;
    const r = this.peekRect();
    return {
      id: p.id, url: p.url, title: p.title, favicon: p.favicon, loading: p.loading,
      rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) },
    };
  }

  private placePeek(): void {
    const p = this.peek;
    const v = p?.view;
    if (!p || !v || this.window.isDestroyed()) return;
    const r = this.peekRect();
    if (!this.attached.has(v)) {
      this.window.contentView.addChildView(v); // top: above the overlay that draws its frame
      this.attached.add(v);
    }
    v.setBounds({ x: Math.round(r.x), y: Math.round(r.y + this.peekRise), width: Math.round(r.width), height: Math.round(r.height) });
    v.setBorderRadius(r.radius);
  }

  openPeek(url: string): void {
    if (!/^https?:/i.test(url)) return;
    if (this.peek) this.closePeek(false);
    const opener = this.activeTab;
    const tab = new Tab(this, { spaceId: opener?.spaceId ?? this.activeSpaceId, kind: 'web' });
    this.peek = tab;
    this.peekGen++;
    tab.load(url);
    this.holdOverlay('peek', false);
    this.arrivePeek();
    tab.webContents?.focus();
    this.changed();
  }

  /** The sheet rises into place: moved, never resized, so the page does not reflow. */
  private arrivePeek(): void {
    if (this.peekTimer) clearInterval(this.peekTimer);
    const reduce = browser.settings.motion === 'reduced';
    const from = reduce ? 0 : 28;
    const ms = 260;
    const t0 = Date.now();
    this.peekRise = from;
    this.placePeek();
    if (!from) return;
    this.peekTimer = setInterval(() => {
      const t = Math.min(1, (Date.now() - t0) / ms);
      this.peekRise = from * Math.pow(1 - t, 3); // ease-out cubic
      this.placePeek();
      if (t >= 1 && this.peekTimer) {
        clearInterval(this.peekTimer);
        this.peekTimer = null;
      }
    }, 8);
  }

  closePeek(refocus = true): void {
    const p = this.peek;
    if (!p) return;
    if (this.peekTimer) clearInterval(this.peekTimer);
    this.peekTimer = null;
    this.peek = null;
    p.dropView();
    browser.permissions.dropForTab(p.id);
    this.changed();
    // The page goes at once; the overlay stays ~140 ms while the dimmed table fades back.
    const token = ++this.peekGen;
    setTimeout(() => {
      if (token === this.peekGen && !this.peek) this.releaseOverlay('peek', false);
    }, 150);
    if (refocus) this.focusContent();
  }

  /** Keep what you peeked: the sheet becomes a tab right after the one it came from. */
  promotePeek(): void {
    const p = this.peek;
    if (!p) return;
    if (this.peekTimer) clearInterval(this.peekTimer);
    this.peekTimer = null;
    this.peek = null;
    this.releaseOverlay('peek', false);
    if (p.view) this.detachView(p.view);
    this.insertNew(p, this.activeTab ?? undefined);
    this.activate(p);
    this.updateViews();
  }

  /** On screen right now: the active tab, or any pane of the visible split. */
  isOnScreen(tab: Tab): boolean {
    return tab === this.activeTab || (this.visibleSplit()?.includes(tab) ?? false);
  }

  // ── split view ───────────────────────────────────────────────────────────
  /** The split's tabs when the active tab is one of them, else null. */
  private visibleSplit(): Tab[] | null {
    const s = this.split;
    const active = this.activeTab;
    if (!s || !active || !s.ids.includes(active.id)) return null;
    const tabs = s.ids.map((id) => this.tabs.find((t) => t.id === id)).filter((t): t is Tab => !!t);
    return tabs.length >= 2 ? tabs : null;
  }

  openSplit(ids: string[], dir: 'row' | 'column' = this.split?.dir ?? 'row'): void {
    const unique = [...new Set(ids)];
    const tabs = unique.map((id) => this.tabs.find((t) => t.id === id));
    if (tabs.length < 2 || tabs.length > 4) return;
    if (tabs.some((t) => !t || t.kind !== 'web' || t.spaceId !== tabs[0]!.spaceId)) return;
    this.split = { ids: unique, dir, sizes: unique.map(() => 1 / unique.length) };
    for (const t of tabs) if (t!.sleeping) t!.ensureView();
    const active = this.activeTab;
    if (!active || !unique.includes(active.id)) this.activate(tabs[0]!);
    this.changed();
  }

  closeSplit(): void {
    if (!this.split) return;
    this.split = null;
    this.panes.clear();
    this.changed();
  }

  private leaveSplit(tabId: string): void {
    const s = this.split;
    if (!s || !s.ids.includes(tabId)) return;
    const keep = s.ids
      .map((id, i) => ({ id, size: s.sizes[i] ?? 0, width: s.widths?.[i] }))
      .filter((p) => p.id !== tabId);
    this.panes.delete(tabId);
    if (keep.length < 2) this.split = null;
    else {
      const total = keep.reduce((a, p) => a + p.size, 0) || 1;
      this.split = {
        ...s,
        ids: keep.map((p) => p.id),
        sizes: keep.map((p) => p.size / total),
        widths: s.widths ? keep.map((p) => p.width ?? MIN_FRAME) : undefined,
      };
    }
  }

  resizeSplit(sizes: number[]): void {
    const s = this.split;
    if (!s || sizes.length !== s.ids.length) return;
    const total = sizes.reduce((a, b) => a + b, 0);
    if (total <= 0) return;
    this.split = { ...s, sizes: sizes.map((x) => x / total) };
    this.changed();
  }

  /** A click into a pane's page focuses that pane: it becomes the active tab. */
  paneFocused(tab: Tab): void {
    if (this.split?.ids.includes(tab.id) && this.activeTab !== tab && tab.spaceId === this.activeSpaceId) this.activate(tab);
  }

  setPanes(panes: { id: string; x: number; y: number; width: number; height: number; radius: number }[]): void {
    this.panes = new Map(panes.map(({ id, ...r }) => [id, r]));
    this.updateViews();
  }

  // ── overlay: the command center and feature layers ─────────────────────
  // The transparent overlay view sits above the page only while someone holds it.
  private overlayHolders = new Set<string>();

  /** Raise the overlay above the page for `holder` (e.g. 'palette', 'studio'). */
  holdOverlay(holder: string, focus = true): void {
    if (holder !== 'warm' && this.warmCss) this.endWarm(); // a real surface: never at 1 % opacity
    this.overlayHolders.add(holder);
    this.layoutOverlay();
    this.window.contentView.addChildView(this.overlay); // re-adding raises it to the top
    this.overlay.setVisible(true);
    // A peek sheet stays above its own frame; anything else (the command center) covers it.
    if (holder === 'peek' && this.peek?.view && this.attached.has(this.peek.view)) {
      this.window.contentView.addChildView(this.peek.view);
    }
    if (focus) this.overlay.webContents.focus();
    this.sendSnapshot(this.overlay.webContents);
  }

  /**
   * The first time the overlay draws real content in a session, the GPU process does ~750 ms of
   * one-time work and every surface of the window stalls (measured r6: first palette 339-364 ms,
   * first deck 224-303 ms; showing the empty overlay, as r5 did, warmed nothing). So once, shortly
   * after the window appears, the overlay draws the palette and then the deck at 1 % opacity
   * (insertCSS on our own UI, invisible in practice) for ~0.55 s. After it: first palette 30-36 ms,
   * first deck ~97 ms (docs/PERF.md). Any real use of the overlay cancels it at once.
   */
  private warmOverlay(tries = 0): void {
    if (this.window.isDestroyed() || this.warmed) return;
    if (this.overlayHolders.size || this.window.isMinimized() || !this.window.isVisible()) {
      if (tries < 6) setTimeout(() => this.warmOverlay(tries + 1), 700);
      return;
    }
    this.warmed = true;
    const wc = this.overlay.webContents;
    void wc
      .insertCSS('html { opacity: 0.01 !important; }')
      .then((key) => {
        if (this.window.isDestroyed()) return;
        if (this.overlayHolders.size) return void wc.removeInsertedCSS(key).catch(() => undefined);
        this.warmCss = key;
        this.holdOverlay('warm', false);
        this.emit(wc, { type: 'palette:open', mode: 'current', initial: '' });
        const step = (ms: number, fn: () => void) => setTimeout(() => this.warmCss === key && !this.window.isDestroyed() && fn(), ms);
        step(200, () => {
          this.emit(wc, { type: 'palette:close' });
          this.emit(wc, { type: 'island:open', surface: 'deck' });
        });
        step(550, () => this.endWarm());
      })
      .catch(() => undefined);
  }

  private warmed = false;
  private warmCss: string | null = null;

  /** Finish (or cancel) the overlay warm-up: drop its surfaces, its hold and the opacity rule. */
  private endWarm(): void {
    const key = this.warmCss;
    if (!key) return;
    this.warmCss = null;
    const wc = this.overlay.webContents;
    this.emit(wc, { type: 'palette:close' });
    this.emit(wc, { type: 'island:close', released: true });
    this.overlayHolders.delete('warm');
    if (!this.overlayHolders.size) this.overlay.setVisible(false);
    void wc.removeInsertedCSS(key).catch(() => undefined);
  }

  /** Drop `holder`'s claim; the overlay hides once nobody holds it. */
  releaseOverlay(holder: string, refocus: boolean): void {
    if (!this.overlayHolders.delete(holder)) return;
    if (!this.overlayHolders.size) this.overlay.setVisible(false);
    const pv = this.peek?.view;
    if (pv && this.attached.has(pv)) this.window.contentView.addChildView(pv); // back above its frame
    if (refocus) this.focusContent();
  }

  get overlayHeld(): boolean {
    return this.overlayHolders.size > 0;
  }

  openPalette(mode: PaletteMode, initial = ''): void {
    if (this.island) this.closeIsland(false); // one surface at a time: the palette takes over
    this.paletteOpen = true;
    this.holdOverlay('palette');
    this.emit(this.overlay.webContents, { type: 'palette:open', mode, initial });
  }

  closePalette(refocus: boolean): void {
    if (!this.paletteOpen) return;
    this.paletteOpen = false;
    this.releaseOverlay('palette', refocus);
  }

  // ── the island: surfaces the capsule grows into (r5) ──────────────────
  /** Hold the overlay for an island surface; the overlay draws it growing out of the capsule. */
  openIsland(surface: IslandSurface): void {
    if (this.paletteOpen) {
      this.paletteOpen = false;
      this.releaseOverlay('palette', false);
      this.emit(this.overlay.webContents, { type: 'palette:close' });
    }
    if (this.peek) this.closePeek(false);
    const tab = this.activeTab;
    // The deck opens on the current page shrinking into its card: capture it fresh first.
    if (surface === 'deck' && tab?.kind === 'web' && tab.view && this.attached.has(tab.view)) {
      void this.thumbs.capture(tab.id, tab.webContents, { force: true, maxW: THUMB_ACTIVE_W, expect: tab.view.getBounds() });
    }
    this.island = surface;
    this.holdOverlay('island');
    this.emit(this.overlay.webContents, { type: 'island:open', surface });
    this.changed();
  }

  /** Release holder `island` now (the surface already animated back, or is being replaced). */
  closeIsland(refocus: boolean): void {
    if (!this.island) return;
    this.island = null;
    this.releaseOverlay('island', refocus);
    this.emit(this.overlay.webContents, { type: 'island:close', released: true });
    this.changed();
  }

  /** Ask the open surface to animate back to the capsule; it sends `island.close` when done. */
  private requestIslandClose(): void {
    if (this.island) this.emit(this.overlay.webContents, { type: 'island:close', released: false });
  }

  /** The deck's thumbnails, in tab order, after any capture in flight has landed. */
  thumbList(): Promise<TabThumb[]> {
    return this.thumbs.list(this.tabs.map((t) => t.id));
  }

  /** r6 window opening in flight: the arrive carry's id and whether its image went out. */
  private arrival: { id: number; sent: boolean; capturing?: boolean } | null = null;

  /** r6: the window is visible; raise the first page (or lift the ground) within 900 ms. */
  private arriveShown(): void {
    const a = this.arrival;
    if (!a) return;
    const tab = this.activeTab;
    note('arriveTab', tab ? `${tab.kind}${tab.view ? '' : ' no-view'}${tab.loading ? ' loading' : ''}` : 'none');
    if (!tab || tab.kind !== 'web' || !tab.view) return this.sendArrival(null); // start or internal page
    setTimeout(() => this.sendArrival(null), 900); // nothing painted in time: the ground lifts
    // Already loaded (a quick local page): raise it now. A restored page that has not started yet
    // has no URL and is not loading; tabLoaded() raises it when its load ends.
    const wc = tab.webContents;
    if (!tab.loading && wc && wc.getURL() && !wc.isLoading()) void this.captureArrival(tab);
  }

  private async captureArrival(tab: Tab): Promise<void> {
    const a = this.arrival;
    if (!a || a.sent || a.capturing) return;
    a.capturing = true;
    // Right after the window shows, the page's first frame may not be ready: try again until the
    // 900 ms limit (arriveShown) lifts the ground instead.
    for (let i = 0; i < 8 && !a.sent && this.arrival === a; i++) {
      const wc = tab.webContents;
      if (!wc || tab !== this.activeTab) break;
      const img = await Promise.race([wc.capturePage(), new Promise<null>((r) => setTimeout(() => r(null), 250))]).catch(() => null);
      if (img && !img.isEmpty()) {
        note('arriveCaptureTries', i + 1);
        this.sendArrival(`data:image/jpeg;base64,${img.toJPEG(92).toString('base64')}`);
        break;
      }
      await new Promise((r) => setTimeout(r, 60));
    }
    a.capturing = false;
  }

  private sendArrival(image: string | null): void {
    const a = this.arrival;
    if (!a || a.sent || this.window.isDestroyed()) return;
    a.sent = true;
    mark('arriveImageSent');
    note('arriveImage', image ? 'page' : 'none');
    this.emit(this.overlay.webContents, { type: 'carry:image', id: a.id, image });
    // carry.done releases the hold; if the overlay never answers, do not keep it.
    setTimeout(() => {
      if (this.arrival === a) this.arrival = null;
      if (a.id === this.carrySeq && this.overlayHolders.has('carry')) this.releaseOverlay('carry', false);
    }, 2500);
  }

  /** A tab finished loading: if it is on screen, refresh its card (after the paint settles). */
  tabLoaded(tab: Tab): void {
    if (this.arrival && !this.arrival.sent && tab === this.activeTab && this.window.isVisible()) void this.captureArrival(tab);
    if (tab.kind !== 'web') return;
    setTimeout(() => {
      if (this.window.isDestroyed() || tab.loading || !tab.view || !this.tabs.includes(tab)) return;
      // Only a page on screen can be captured: a detached view gives an empty image (measured r6),
      // and attaching it to capture would make the page visible to itself (media could start).
      if (tab === this.activeTab && this.attached.has(tab.view)) {
        void this.thumbs.capture(tab.id, tab.webContents, { expect: tab.view.getBounds() });
      }
    }, 350);
  }

  focusContent(): void {
    const pwc = this.peek?.webContents;
    if (pwc && !this.paletteOpen) {
      pwc.focus();
      return;
    }
    // While a Studio tool is live, its layer keeps the keyboard (Esc, arrows, Enter).
    if (this.overlayHolders.has('studio') && this.overlay.getVisible() && studioWantsKeys(this)) {
      this.overlay.webContents.focus();
      return;
    }
    const tab = this.activeTab;
    const wc = tab?.webContents;
    if (wc && tab?.view && this.attached.has(tab.view)) wc.focus();
    else this.window.webContents.focus();
  }

  // ── find in page ─────────────────────────────────────────────────────────
  findQuery(query: string, forward: boolean): void {
    const tab = this.activeTab;
    const wc = tab?.webContents;
    if (!tab || !wc) return;
    if (!query) {
      wc.stopFindInPage('clearSelection');
      this.find = { tabId: tab.id, query: '', active: 0, matches: 0 };
      this.changed();
      return;
    }
    const findNext = this.find?.tabId === tab.id && this.find.query === query;
    this.find = { tabId: tab.id, query, active: this.find?.active ?? 0, matches: this.find?.matches ?? 0 };
    wc.findInPage(query, { forward, findNext });
  }

  foundInPage(tab: Tab, active: number, matches: number): void {
    if (this.find?.tabId !== tab.id) return;
    this.find = { ...this.find, active, matches };
    this.changed();
  }

  stopFind(): void {
    const tab = this.find && this.tabs.find((t) => t.id === this.find!.tabId);
    tab?.webContents?.stopFindInPage('keepSelection');
    this.find = null;
    this.changed();
  }

  // ── keyboard ─────────────────────────────────────────────────────────────
  handleKey(e: ElectronEvent, input: Input): void {
    if (input.type !== 'keyDown') return;
    const plain = !input.control && !input.meta && !input.alt && !input.shift;
    // Esc closes an open island surface, wherever the keyboard is (the surface animates back).
    if (this.island && input.key === 'Escape' && plain) {
      e.preventDefault();
      if (!input.isAutoRepeat) this.requestIslandClose();
      return;
    }
    if (this.peek && input.key === 'Escape' && !input.control && !input.meta && !input.alt && !input.shift) {
      e.preventDefault();
      return this.closePeek();
    }
    const hit = matchShortcut(input, isMac);
    if (!hit) return;
    const repeatable: ShortcutAction[] = ['tab.next', 'tab.prev', 'zoom.in', 'zoom.out'];
    e.preventDefault();
    if (input.isAutoRepeat && !repeatable.includes(hit.action)) return;
    this.runAction(hit.action, hit.index);
  }

  runAction(action: ShortcutAction, index?: number): void {
    const tab = this.activeTab;
    const wc = tab?.webContents;
    const list = this.spaceTabs();
    switch (action) {
      case 'palette.newTab': return this.openPalette('new-tab');
      case 'palette.current': return this.openPalette(tab ? 'current' : 'new-tab', tab?.kind === 'web' ? tab.url : '');
      case 'palette.command': return this.openPalette('command');
      case 'deck.toggle': return this.island === 'deck' ? this.requestIslandClose() : this.openIsland('deck');
      case 'tab.close': if (tab) tab.requestClose(); return;
      case 'tab.reopen': return this.reopenClosed();
      case 'tab.next':
      case 'tab.prev': {
        if (!list.length) return;
        const base = this.carryTo ?? tab; // r6: a switch still capturing counts as done (always null under r5)
        const i = base ? list.indexOf(base) : -1;
        const d = action === 'tab.next' ? 1 : -1;
        const next = list[(i + d + list.length) % list.length];
        if (next) this.switchTo(next);
        return;
      }
      case 'tab.index': { const t = list[index ?? 0]; if (t) this.switchTo(t); return; }
      case 'tab.last': { const t = list[list.length - 1]; if (t) this.switchTo(t); return; }
      case 'nav.back': if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); return;
      case 'nav.forward': if (wc?.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); return;
      case 'nav.reload': return this.reload(tab, false);
      case 'nav.hardReload': return this.reload(tab, true);
      case 'nav.source': if (tab?.kind === 'web' && /^https?:/i.test(tab.url)) this.openTab({ url: `view-source:${tab.url}` }); return;
      case 'page.print': tab?.print(); return;
      case 'favorite.toggle': if (tab) browser.toggleFavorite(tab); return;
      case 'window.new': browser.createWindow({}); return;
      case 'window.private': browser.createWindow({ privateMode: true }); return;
      // r5: no sidebar. The old toggle hides and shows the band instead (focus mode).
      case 'sidebar.toggle': this.focusMode = !this.focusMode; this.changed(); return;
      case 'devtools': return this.toggleDevtools();
      case 'settings': return this.showPage('settings');
      case 'history': return this.showPage('history');
      case 'downloads': return this.showPage('downloads');
      case 'find':
        if (!wc) return;
        this.window.webContents.focus();
        this.emit(this.window.webContents, { type: 'find:open' });
        return;
      case 'copy.url': return this.copyUrl(false);
      case 'zoom.in': tab?.stepZoom(1); return;
      case 'zoom.out': tab?.stepZoom(-1); return;
      case 'zoom.reset': tab?.stepZoom(0); return;
      case 'fullscreen': this.window.setFullScreen(!this.window.isFullScreen()); return;
      case 'focus.toggle': this.focusMode = !this.focusMode; this.changed(); return;
      case 'library.save': if (!this.privateMode && tab?.kind === 'web') void this.run({ type: 'flow.library.savePage' }); return;
      case 'qr.show': if (tab?.kind === 'web') void this.run({ type: 'flow.qr.show' }); return;
      case 'studio.pick':
      case 'studio.inspect':
      case 'studio.capture':
      case 'studio.overlay':
        return studioShortcut(this, action);
      case 'pane.next':
      case 'pane.prev': {
        const ids = this.split && tab && this.split.ids.includes(tab.id) ? this.split.ids : null;
        if (!ids || !tab) return;
        const i = ids.indexOf(tab.id);
        const next = this.tabs.find((t) => t.id === ids[(i + (action === 'pane.next' ? 1 : ids.length - 1)) % ids.length]);
        if (next) { this.activate(next); next.webContents?.focus(); }
        return;
      }
    }
  }

  private reload(tab: Tab | null, hard: boolean): void {
    if (!tab || tab.kind !== 'web') return;
    if (tab.error || tab.crashed || !tab.webContents) {
      tab.load(tab.error?.url ?? tab.url);
      this.activate(tab);
      return;
    }
    if (hard) tab.webContents.reloadIgnoringCache();
    else tab.webContents.reload();
  }

  showPage(page: InternalPage): void {
    const existing = this.tabs.find((t) => t.kind === 'internal' && t.page === page && t.spaceId === this.activeSpaceId);
    if (existing) this.activate(existing);
    else this.openTab({ page });
  }

  toggleDevtools(): void {
    const wc = this.activeTab?.webContents;
    if (!wc) return;
    if (wc.isDevToolsOpened()) wc.closeDevTools();
    else wc.openDevTools({ mode: 'detach' });
  }

  copyUrl(markdown: boolean): void {
    const tab = this.activeTab;
    if (!tab?.url || tab.kind !== 'web') return;
    const title = (tab.title || tab.url).replace(/[[\]]/g, '\\$&');
    // Copies leave tracking parameters behind (utm_*, fbclid…): what you share is the page, not the ad trail.
    const { url, removed } = cleanUrl(tab.url);
    clipboard.writeText(markdown ? `[${title}](${url})` : url);
    this.emit(this.window.webContents, { type: 'copied', what: markdown ? 'markdown' : 'url', cleaned: removed.length || undefined });
  }

  // ── commands from the trusted UI ────────────────────────────────────────
  run(cmd: Command): unknown {
    const byId = (id: string) => this.tabs.find((t) => t.id === id);
    switch (cmd.type) {
      case 'tab.new':
        if (cmd.page) return void this.showPage(cmd.page);
        if (cmd.url) return void this.navigateActive(cmd.url, null);
        return void this.openPalette('new-tab');
      case 'tab.close': return void byId(cmd.id)?.requestClose();
      case 'tab.activate': { const t = byId(cmd.id); if (t) this.switchTo(t); return; }
      case 'tab.navigate': { const t = byId(cmd.id) ?? null; this.navigateActive(cmd.input, t); return; }
      case 'tab.back': { const wc = byId(cmd.id)?.webContents; if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); return; }
      case 'tab.forward': { const wc = byId(cmd.id)?.webContents; if (wc?.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); return; }
      case 'tab.reload': return void this.reload(byId(cmd.id) ?? null, !!cmd.hard);
      case 'tab.stop': return void byId(cmd.id)?.webContents?.stop();
      case 'tab.pin': { const t = byId(cmd.id); if (t) this.setPinned(t, cmd.pinned); return; }
      case 'tab.mute': return void byId(cmd.id)?.setMuted(cmd.muted);
      case 'tab.duplicate': { const t = byId(cmd.id); if (t) this.duplicate(t); return; }
      case 'tab.move': { const t = byId(cmd.id); if (t) this.moveTab(t, cmd.toIndex); return; }
      case 'tab.menu': { const t = byId(cmd.id); if (t) showTabMenu(this, t); return; }
      case 'tab.retryHttp': {
        const t = byId(cmd.id);
        if (t?.error?.canRetryHttp) t.load(t.error.url.replace(/^https:/, 'http:'));
        return;
      }
      case 'tab.reopenClosed': return this.reopenClosed();
      case 'tab.frame': { const t = byId(cmd.id); if (t) { t.frameWidth = cmd.width; this.changed(); } return; }
      case 'tabs.closeOthers': { const t = byId(cmd.id); if (t) this.closeOthers(t); return; }
      case 'space.switch': return this.switchSpace(cmd.id);
      case 'favorite.toggle': { const t = byId(cmd.tabId); if (t) browser.toggleFavorite(t); return; }
      case 'favorite.open': return browser.openFavorite(this, cmd.id);
      case 'layout.canvas': return this.setCanvas(cmd);
      case 'layout.panes': return this.setPanes(cmd.panes);
      case 'split.open': return this.openSplit(cmd.ids, cmd.dir);
      case 'split.close': return this.closeSplit();
      case 'split.resize': return this.resizeSplit(cmd.sizes);
      case 'split.dir': if (this.split) { this.split = { ...this.split, dir: cmd.dir }; this.changed(); } return;
      case 'split.swap': if (this.split) { this.split = { ...this.split, ids: [...this.split.ids].reverse(), sizes: [...this.split.sizes].reverse(), widths: this.split.widths && [...this.split.widths].reverse() }; this.changed(); } return;
      case 'split.compare': { const t = byId(cmd.id); if (t) this.compareSheets(t, cmd.widths); return; }
      case 'split.link': if (this.split?.widths) { this.split = { ...this.split, linked: cmd.on }; this.changed(); } return;
      // r5: no sidebar. Kept for old callers: collapsing it means hiding the band (focus mode).
      case 'ui.sidebar': this.sidebarCollapsed = cmd.collapsed; this.focusMode = cmd.collapsed; this.changed(); return;
      case 'ui.focus': this.focusMode = cmd.on; this.changed(); return;
      case 'peek.open': return this.openPeek(cmd.url);
      case 'peek.close': return this.closePeek();
      case 'peek.promote': return this.promotePeek();
      case 'window.minimize': return this.window.minimize();
      case 'window.maximize': return this.window.isMaximized() ? this.window.unmaximize() : this.window.maximize();
      case 'window.close': return this.window.close();
      case 'palette.open': return this.openPalette(cmd.mode, cmd.initial ?? '');
      case 'palette.close': return this.closePalette(cmd.refocus);
      case 'island.open': return this.openIsland(cmd.surface);
      case 'island.close': return this.closeIsland(cmd.refocus);
      case 'devtools.toggle': return this.toggleDevtools();
      case 'find.query': return this.findQuery(cmd.query, cmd.forward);
      case 'find.stop': this.stopFind(); this.focusContent(); return;
      case 'copy.url': return this.copyUrl(cmd.markdown);
      case 'zoom': return void this.activeTab?.stepZoom(cmd.delta);
      case 'tab.print': { const t = byId(cmd.id); t?.print(); return; }
      case 'carry.ready': this.carryReady.get(cmd.id)?.(); return;
      case 'carry.done': if (cmd.id >= this.carrySeq) this.releaseOverlay('carry', false); return;
      default: return browser.run(cmd, this);
    }
  }

  // ── snapshots ────────────────────────────────────────────────────────────
  /** Coalesce bursts of changes into one snapshot per frame. */
  changed(): void {
    if (this.snapshotTimer) return;
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = null;
      this.sync();
    }, 8);
  }

  private sync(): void {
    if (this.window.isDestroyed()) return;
    this.updateViews();
    this.sendSnapshot(this.window.webContents);
    if (this.overlayHeld) this.sendSnapshot(this.overlay.webContents);
    browser.sessionChanged();
  }


  private sendSnapshot(wc: WebContents): void {
    if (!wc.isDestroyed() && !wc.isLoading()) wc.send('forma:state', this.snapshot());
  }

  emit(wc: WebContents, event: UiEvent): void {
    if (!wc.isDestroyed()) wc.send('forma:event', event);
  }

  snapshot(): WindowSnapshot {
    const tabIds = new Set(this.tabs.map((t) => t.id));
    return {
      windowId: this.window.id,
      privateMode: this.privateMode,
      activeSpaceId: this.activeSpaceId,
      activeTabId: this.activeTab?.id ?? null,
      tabs: this.tabs.map((t) => t.snapshot()),
      spaces: browser.spaces,
      favorites: browser.favorites,
      downloads: browser.downloads.list(),
      permissionRequests: browser.permissions.pending().filter((r) => tabIds.has(r.tabId)),
      settings: browser.settings,
      ui: {
        sidebarCollapsed: this.sidebarCollapsed,
        focus: this.focusMode,
        htmlFullscreen: !!this.htmlFullscreenTab,
        maximized: this.window.isMaximized(),
        focused: this.window.isFocused(),
        island: this.island,
      },
      find: this.find,
      peek: this.peekSnapshot(),
      split: this.split,
      closedCount: this.closed.length + (this.privateMode ? 0 : browser.closedWindowCount()),
      notes: browser.notes,
      versions: browser.versions,
      ...featureSnapshots(this),
    };
  }

  save(): SavedWindow {
    const tabs = this.tabs.map((t) => {
      const h = t.historyEntries();
      return {
        id: t.id, spaceId: t.spaceId, kind: t.kind, page: t.page, url: t.url, title: t.title,
        pinned: t.pinned, muted: t.muted, entries: h?.entries, entryIndex: h?.index, frameWidth: t.frameWidth,
      };
    });
    return {
      bounds: this.window.isMaximized() || this.window.isFullScreen() ? this.window.getNormalBounds() : this.window.getBounds(),
      maximized: this.window.isMaximized(),
      activeSpaceId: this.activeSpaceId,
      activeTabBySpace: Object.fromEntries(this.activeTabBySpace),
      sidebarCollapsed: this.sidebarCollapsed,
      tabs,
      split: this.split,
    };
  }
}

export function uiPreferences(session: Session): WebPreferences {
  return {
    session,
    preload: path.join(browser.preloadDir, 'ui.cjs'),
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webSecurity: true,
    spellcheck: false,
    navigateOnDragDrop: false,
    backgroundThrottling: false,
  };
}

function defaultBounds(): Rectangle {
  const { workArea } = screen.getPrimaryDisplay();
  const width = Math.min(1440, Math.round(workArea.width * 0.86));
  const height = Math.min(920, Math.round(workArea.height * 0.88));
  return {
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + (workArea.height - height) / 2),
    width,
    height,
  };
}

function visibleOnSomeDisplay(b: Rectangle): boolean {
  return screen.getAllDisplays().some(({ workArea: w }) =>
    b.x < w.x + w.width - 80 && b.x + b.width > w.x + 80 && b.y >= w.y - 20 && b.y < w.y + w.height - 80,
  );
}
