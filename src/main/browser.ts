// The application core: sessions, persistent data, windows and the routing of
// commands from trusted UI. Exported as one instance (`browser`).

import { app, nativeTheme, session, type Session, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Command, Query } from '../shared/commands';
import { DEFAULT_SETTINGS, type Favorite, type Settings, type SpaceSnapshot } from '../shared/types';
import { Store } from './store';
import { Downloads } from './downloads';
import { Permissions } from './permissions';
import type { Tab } from './tab';
import { WindowController, type SavedWindow } from './window';
import { UI_ORIGIN, devUrl, outDir } from './env';
import { featureQuery, featureRun, featuresInit, featuresSession } from './features';
import { hasUnsavedInput } from './features/flow/capture';
import { openVault } from './features/guard/vault-electron';
import { chromeUserAgent } from './features/guard/ua';
import { mark, note, timed, timedAsync } from './engine/perf';
import { WEB_PARTITION, spacePartition } from './engine/partition';

/** History and favicon writes are coalesced for this long (and flushed on quit). */
const WRITE_BEHIND_MS = 1000;

const DEFAULT_SPACES: SpaceSnapshot[] = [{ id: 'personal', name: 'Personal', tint: 0 }];

class Browser {
  store!: Store;
  settings: Settings = DEFAULT_SETTINGS;
  spaces: SpaceSnapshot[] = DEFAULT_SPACES;
  favorites: Favorite[] = [];
  notes: Record<string, string> = {};
  readonly downloads = new Downloads();
  readonly permissions = new Permissions();
  windows = new Set<WindowController>();
  lastFocused: WindowController | null = null;
  webSession!: Session;
  uiSession!: Session;
  versions = { app: '', electron: '', chrome: '', node: '', platform: '' };
  readonly preloadDir = path.join(outDir, 'preload');
  readonly assetsDir = path.join(outDir, '..', 'assets');

  private ui = new Map<number, WindowController>();
  private privateCount = 0;
  private saveTimer: NodeJS.Timeout | null = null;
  private frozen = false;
  /** Isolated spaces' own persistent sessions, created on first use. */
  private spaceSessions = new Map<string, Session>();
  private markReady!: () => void;
  /** Resolves once init() finished and the first windows exist. */
  readonly ready = new Promise<void>((r) => (this.markReady = r));

  /**
   * Startup, in the order the first paint needs it: the vault (async safeStorage) before the
   * store, settings, the UI session, the web session. History is decrypted later
   * (`afterFirstWindow`), and the tracker engine loads asynchronously with requests held until
   * it is ready (guard/net.ts).
   */
  async init(): Promise<void> {
    const sealing = await timedAsync('vault', () => openVault());
    note('vaultOrigin', sealing.origin);
    this.store = timed('store', () =>
      new Store(path.join(app.getPath('userData'), 'forma.db'), sealing, { lazyHistory: true, writeBehindMs: WRITE_BEHIND_MS }),
    );
    this.settings = { ...DEFAULT_SETTINGS, ...this.store.get<Partial<Settings>>('settings', {}) };
    this.spaces = this.store.get('spaces', DEFAULT_SPACES);
    if (!this.spaces.length) this.spaces = DEFAULT_SPACES;
    this.favorites = this.store.get('favorites', []);
    this.notes = this.store.get('notes', {});
    this.versions = {
      app: app.getVersion(),
      electron: process.versions.electron ?? '',
      chrome: process.versions.chrome ?? '',
      node: process.versions.node ?? '',
      platform: `${process.platform} ${process.arch}`,
    };
    nativeTheme.themeSource = this.settings.theme;
    nativeTheme.on('updated', () => this.changedAll());

    this.uiSession = session.fromPartition('forma-ui');
    this.uiSession.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
    this.uiSession.setPermissionCheckHandler(() => false);
    this.uiSession.setDevicePermissionHandler(() => false);
    this.uiSession.setDisplayMediaRequestHandler((_req, cb) => cb(null as never));
    // The trusted UI never talks to the network (CSP connect-src 'none' says the same); in
    // development only the Vite origin is allowed.
    this.uiSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (d, cb) => {
      cb({ cancel: !(devUrl && d.url.startsWith(`${UI_ORIGIN}/`)) && !(devUrl && d.url.startsWith(UI_ORIGIN.replace(/^http/, 'ws'))) });
    });

    this.webSession = session.fromPartition(WEB_PARTITION);
    timed('webSession', () => this.configureWebSession(this.webSession, false));
    timed('featuresInit', () => featuresInit());
    this.startSleepTimer();
  }

  /** Called once the first windows exist: the deferred, non-visual part of startup. */
  afterFirstWindow(): void {
    mark('afterFirstWindow');
    this.markReady();
    // Decrypt history in slices without holding up input; visits recorded meanwhile wait in order.
    void this.store.loadHistoryInBackground().then(() => {
      mark('historyLoaded');
      this.store.pruneHistory();
    });
  }

  /** Every session that holds site data on disk: the shared one and each isolated space's. */
  persistentWebSessions(): Session[] {
    return [this.webSession, ...this.spaceSessions.values()].filter(Boolean);
  }

  /**
   * The session for tabs of a space in a normal window: the shared `persist:web`, or for an
   * isolated space its own `persist:space-<id>` (own cookies, storage and cache), configured
   * exactly like persist:web (guard, permissions, downloads, user agent) the first time it is used.
   * Private windows never call this: their tabs use the window's in-memory session.
   */
  sessionForSpace(space: { id: string; isolated?: boolean }): Session {
    if (!space.isolated) return this.webSession;
    let ses = this.spaceSessions.get(space.id);
    if (!ses) {
      ses = session.fromPartition(spacePartition(space.id));
      this.spaceSessions.set(space.id, ses);
      this.configureWebSession(ses, false);
    }
    return ses;
  }

  /** The session a tab's page should live in now (its window's, or its space's). */
  sessionForTab(win: WindowController, spaceId: string): Session {
    if (win.privateMode) return win.session;
    const space = this.spaces.find((s) => s.id === spaceId) ?? { id: spaceId };
    return this.sessionForSpace(space);
  }

  /**
   * After a tab moved to another space, or its space's isolation changed: if its page lives in
   * a different session than it should, put it to sleep (keeping its back/forward list) and wake
   * it in the right one. Call from WindowController.moveToSpace after setting tab.spaceId.
   */
  rehomeIfNeeded(tab: Tab): void {
    tab.rehome(this.sessionForTab(tab.window, tab.spaceId));
  }

  private rehomeAll(): void {
    for (const w of this.windows) {
      if (w.privateMode) continue;
      for (const t of w.tabs) this.rehomeIfNeeded(t);
      if (w.peek) this.rehomeIfNeeded(w.peek);
    }
  }

  private configureWebSession(ses: Session, privateSession: boolean): void {
    ses.setUserAgent(cleanUserAgent(ses.getUserAgent()));
    this.permissions.attach(ses, privateSession);
    this.downloads.attach(ses);
    try {
      ses.setSpellCheckerLanguages(spellLanguages());
    } catch {
      /* the OS spellchecker may not offer this locale */
    }
    featuresSession(ses, privateSession);
  }

  /** Each private window gets its own in-memory session, gone when it closes. */
  privateSession(): Session {
    const ses = session.fromPartition(`forma-private-${++this.privateCount}`, { cache: false });
    this.configureWebSession(ses, true);
    return ses;
  }

  // ── windows ──────────────────────────────────────────────────────────────
  restoreOrCreate(url?: string): void {
    const saved = this.settings.startup === 'restore' ? this.store.get<SavedWindow[]>('session', []) : [];
    if (saved.length) for (const s of saved) this.createWindow({ saved: s });
    else this.createWindow({});
    if (url) this.lastFocused?.openTab({ url });
  }

  createWindow(opts: { privateMode?: boolean; saved?: SavedWindow; url?: string }): WindowController {
    const w = new WindowController(opts);
    this.windows.add(w);
    this.lastFocused = w;
    return w;
  }

  registerUi(wc: WebContents, win: WindowController): void {
    this.ui.set(wc.id, win);
    wc.once('destroyed', () => this.ui.delete(wc.id));
  }

  /** The window behind a trusted UI sender, or null if the sender is anything else. */
  uiWindow(wc: WebContents, frameUrl: string | undefined): WindowController | null {
    const win = this.ui.get(wc.id);
    if (!win || !frameUrl) return null;
    // URL.origin is "null" for custom schemes, so compare the serialized prefix instead.
    return frameUrl.startsWith(`${UI_ORIGIN}/`) ? win : null;
  }

  tabFor(wc: WebContents): { tab: Tab; window: WindowController } | null {
    for (const w of this.windows) {
      const tab = w.tabs.find((t) => t.view?.webContents === wc);
      if (tab) return { tab, window: w };
    }
    return null;
  }

  windowClosing(w: WindowController): void {
    const normal = [...this.windows].filter((x) => !x.privateMode);
    // Closing the last normal window quits: keep it in the saved session.
    if (!w.privateMode && normal.length === 1 && normal[0] === w) {
      this.saveNow();
      this.frozen = true;
    }
  }

  windowClosed(w: WindowController): void {
    this.windows.delete(w);
    if (this.lastFocused === w) this.lastFocused = [...this.windows].at(-1) ?? null;
    if (!w.privateMode) this.sessionChanged();
  }

  changedAll(): void {
    for (const w of this.windows) w.changed();
  }

  // ── session persistence ──────────────────────────────────────────────────
  sessionChanged(): void {
    if (this.frozen || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 1200);
  }

  saveNow(): void {
    if (this.frozen || !this.store) return;
    const windows = [...this.windows].filter((w) => !w.privateMode && !w.window.isDestroyed());
    this.store.set('session', windows.map((w) => w.save()));
  }

  freezeAndSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    this.saveNow();
    this.frozen = true;
    this.store?.flush();
  }

  // ── favorites, spaces, notes ─────────────────────────────────────────────
  toggleFavorite(tab: Tab): void {
    if (tab.kind !== 'web' || !tab.url) return;
    const i = this.favorites.findIndex((f) => f.spaceId === tab.spaceId && f.url === tab.url);
    if (i >= 0) this.favorites.splice(i, 1);
    else {
      if (this.favorites.filter((f) => f.spaceId === tab.spaceId).length >= 12) return;
      this.favorites.push({ id: randomUUID(), spaceId: tab.spaceId, url: tab.url, title: tab.title, favicon: tab.favicon });
    }
    this.store.set('favorites', this.favorites);
    this.changedAll();
  }

  openFavorite(w: WindowController, id: string): void {
    const fav = this.favorites.find((f) => f.id === id);
    if (!fav) return;
    const host = hostKey(fav.url);
    const open = w.tabs.find((t) => t.spaceId === fav.spaceId && t.kind === 'web' && hostKey(t.url) === host);
    if (open) w.activate(open);
    else w.openTab({ url: fav.url, spaceId: fav.spaceId });
  }

  // ── automatic tab sleeping ───────────────────────────────────────────────
  // Background tabs unused for `settings.sleepAfter` minutes give their renderer back.
  // Never: what is on screen, tabs playing sound, with devtools open, loading, or holding
  // typed text that was not submitted (checked in an isolated world, read-only).
  private startSleepTimer(): void {
    setInterval(() => void this.sleepIdleTabs(), 60_000).unref();
  }

  private async sleepIdleTabs(now = Date.now()): Promise<void> {
    const minutes = this.settings.sleepAfter;
    if (!minutes) return;
    const cutoff = now - minutes * 60_000;
    for (const w of this.windows) {
      const candidates = w.tabs.filter(
        (t) =>
          t.kind === 'web' && !t.sleeping && !t.crashed && !t.audible && !t.loading && t.lastActiveAt < cutoff &&
          !w.isOnScreen(t) && !!t.webContents && !t.webContents.isDevToolsOpened(),
      );
      let slept = 0;
      for (const t of candidates) {
        const wc = t.webContents;
        if (!wc || (await hasUnsavedInput(wc).catch(() => true))) continue;
        if (t.sleeping || w.isOnScreen(t)) continue; // changed while we looked
        t.sleep();
        slept++;
      }
      if (slept) w.changed();
    }
  }

  private saveSpaces(): void {
    this.store.set('spaces', this.spaces);
    this.changedAll();
  }

  run(cmd: Command, w: WindowController): unknown {
    switch (cmd.type) {
      case 'space.create': {
        const name = cmd.name.trim().slice(0, 48) || `Space ${this.spaces.length + 1}`;
        const space = { id: randomUUID(), name, tint: this.spaces.length % 6 };
        this.spaces.push(space);
        this.saveSpaces();
        w.switchSpace(space.id);
        return space.id;
      }
      case 'space.rename': {
        const s = this.spaces.find((x) => x.id === cmd.id);
        if (s && cmd.name.trim()) s.name = cmd.name.trim().slice(0, 48);
        return this.saveSpaces();
      }
      case 'space.delete': {
        if (this.spaces.length <= 1) return;
        const i = this.spaces.findIndex((x) => x.id === cmd.id);
        if (i < 0) return;
        const [gone] = this.spaces.splice(i, 1);
        const fallback = this.spaces[Math.max(0, i - 1)]!.id;
        for (const f of this.favorites) if (f.spaceId === cmd.id) f.spaceId = fallback;
        for (const win of this.windows) win.spaceRemoved(cmd.id, fallback);
        this.rehomeAll(); // its tabs now belong to the fallback space's session
        if (gone?.isolated) void this.forgetSpaceSession(cmd.id);
        this.store.set('favorites', this.favorites);
        return this.saveSpaces();
      }
      case 'space.isolate': {
        const s = this.spaces.find((x) => x.id === cmd.id);
        if (!s || !!s.isolated === cmd.on) return;
        if (cmd.on) s.isolated = true;
        else delete s.isolated;
        this.saveSpaces();
        // Keeping the isolated partition's data when isolation is turned off lets the user turn
        // it back on without losing logins; "Clear site data" and clear-on-exit cover it.
        this.rehomeAll();
        return this.changedAll();
      }
      case 'favorite.remove':
        this.favorites = this.favorites.filter((f) => f.id !== cmd.id);
        this.store.set('favorites', this.favorites);
        return this.changedAll();
      case 'settings.set': {
        this.settings = { ...this.settings, ...cmd.patch };
        this.store.set('settings', this.settings);
        if (cmd.patch.theme) nativeTheme.themeSource = cmd.patch.theme;
        return this.changedAll();
      }
      case 'window.new':
        this.createWindow({ privateMode: !!cmd.privateMode });
        return;
      case 'download.open': return this.downloads.open(cmd.id);
      case 'download.show': return this.downloads.show(cmd.id);
      case 'download.cancel': return this.downloads.cancel(cmd.id);
      case 'download.pause': return this.downloads.pause(cmd.id, cmd.paused);
      case 'download.clear': return this.downloads.clear();
      case 'permission.respond': return this.permissions.respond(cmd.id, cmd.allow, cmd.remember);
      case 'permission.revoke': return this.store.revokePermission(cmd.origin, cmd.permission);
      case 'history.clear': return this.store.clearHistory(cmd.since);
      case 'history.remove': return this.store.removeHistory(cmd.url);
      case 'data.clear': return this.clearData(cmd.what);
      case 'note.set':
        this.notes = { ...this.notes, [cmd.spaceId]: cmd.text };
        this.store.set('notes', this.notes);
        return this.changedAll();
      default:
        return featureRun(cmd, w);
    }
  }

  query(q: Query, w: WindowController | null): unknown {
    switch (q.type) {
      case 'history.search': return this.store.search(q.q, q.limit);
      case 'history.recent': return this.store.recent(q.limit);
      case 'permissions.list': return this.store.permissions();
      case 'tabs.thumbs': return w ? w.thumbList() : [];
      default: return featureQuery(q, w);
    }
  }

  /** Clears every persistent web session (the shared one and every isolated space's). */
  private async clearData(what: 'cache' | 'cookies' | 'all-site-data'): Promise<void> {
    for (const ses of this.allSpaceSessionsOnDisk()) {
      if (what === 'cache') await ses.clearCache();
      else if (what === 'cookies') await ses.clearStorageData({ storages: ['cookies'] });
      else {
        await ses.clearCache();
        await ses.clearStorageData();
      }
    }
  }

  /**
   * Persistent sessions including isolated spaces not opened in this run (their data is still on
   * disk). Opening a partition to clear it configures it like any other web session.
   */
  allSpaceSessionsOnDisk(): Session[] {
    for (const s of this.spaces) if (s.isolated) this.sessionForSpace(s);
    return this.persistentWebSessions();
  }

  /** A deleted isolated space: its partition's cookies, storage and cache are removed. */
  private async forgetSpaceSession(spaceId: string): Promise<void> {
    const ses = this.spaceSessions.get(spaceId) ?? session.fromPartition(spacePartition(spaceId));
    this.spaceSessions.delete(spaceId);
    try {
      await ses.clearStorageData();
      await ses.clearCache();
    } catch {
      /* nothing stored */
    }
  }
}


export const browser = new Browser();

function hostKey(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** Present as the stable Chrome of the same version, without app or framework tokens (guard/ua.ts). */
const cleanUserAgent = chromeUserAgent;

function spellLanguages(): string[] {
  const wanted = [app.getLocale(), 'en-US'];
  return [...new Set(wanted)].filter(Boolean).slice(0, 2);
}
