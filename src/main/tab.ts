// One tab: either a sandboxed WebContentsView holding untrusted web content,
// or an internal page that the trusted UI draws itself (no web content at all).

import { WebContentsView, dialog, type WebContents, type WebPreferences, type Session } from 'electron';
import { randomUUID } from 'node:crypto';
import type { InternalPage, TabError, TabKind, TabSnapshot } from '../shared/types';
import { hostOf, isCertificateError, isUpgradeFailure, securityOf } from '../shared/url';
import type { WindowController } from './window';
import { featuresTabWired } from './features';
import { browser } from './browser';
import { showPageContextMenu } from './menus';

export interface TabInit {
  id?: string;
  spaceId: string;
  kind: TabKind;
  page?: InternalPage | null;
  url?: string;
  title?: string;
  favicon?: string | null;
  pinned?: boolean;
  muted?: boolean;
  /** Saved back/forward entries, restored when a sleeping tab wakes. */
  entries?: HistoryEntryState[];
  entryIndex?: number;
  /** A fixed viewport width on the drafting table. */
  frameWidth?: number | null;
}

/** One back/forward entry. `pageState` (scroll position, form state) is kept in memory only,
 *  for a tab put to sleep in this run; it is never written to the saved session. */
export interface HistoryEntryState {
  url: string;
  title: string;
  pageState?: string;
}

/** WebRTC may use only the default route's public address: no local or VPN-side addresses leak. */
const WEBRTC_POLICY = 'default_public_interface_only' as const;

const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];

export function webPreferences(session: Session): WebPreferences {
  return {
    session,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    // No Node anywhere (sandbox + nodeIntegration off); this only lets the guard's page preload
    // (fingerprinting protection, src/preload/page.ts) run in iframes too, in its isolated world.
    nodeIntegrationInSubFrames: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    webviewTag: false,
    navigateOnDragDrop: false,
    safeDialogs: true,
    spellcheck: true,
    disableDialogs: false,
  };
}

export class Tab {
  readonly id: string;
  spaceId: string;
  kind: TabKind;
  page: InternalPage | null;
  url: string;
  title: string;
  favicon: string | null;
  pinned: boolean;
  muted: boolean;
  audible = false;
  loading = false;
  crashed = false;
  error: TabError | null = null;
  zoom = 1;
  frameWidth: number | null = null;
  readonly openedAt = Date.now();
  lastActiveAt = Date.now();
  view: WebContentsView | null = null;
  private entries: HistoryEntryState[] | undefined;
  private entryIndex: number | undefined;
  private upgradedUrl: string | null = null;
  private closing = false;

  constructor(
    private readonly win: WindowController,
    init: TabInit,
  ) {
    this.id = init.id ?? randomUUID();
    this.spaceId = init.spaceId;
    this.kind = init.kind;
    this.page = init.page ?? null;
    this.url = init.url ?? (init.page ? `forma://${init.page}` : '');
    this.title = init.title ?? '';
    this.favicon = init.favicon ?? (this.url ? browser.store.favicon(hostOf(this.url)) : null);
    this.pinned = init.pinned ?? false;
    this.frameWidth = typeof init.frameWidth === 'number' ? init.frameWidth : null;
    this.muted = init.muted ?? false;
    this.entries = init.entries;
    this.entryIndex = init.entryIndex;
  }

  /** The window this tab belongs to. */
  get window(): WindowController {
    return this.win;
  }

  get webContents(): WebContents | null {
    // After close, Electron 45 leaves `view.webContents` undefined, not just destroyed.
    const wc = this.view?.webContents;
    return wc && !wc.isDestroyed() ? wc : null;
  }

  /** A web tab with no live renderer: restored or discarded, waiting to be shown. */
  get sleeping(): boolean {
    return this.kind === 'web' && !this.view;
  }

  /** Create the renderer on first use. Popups adopt the WebContents Chromium already made. */
  ensureView(adopt?: { webContents: WebContents; webPreferences: WebPreferences }): WebContentsView {
    if (this.view) return this.view;
    const view = adopt
      ? new WebContentsView({ webPreferences: adopt.webPreferences, webContents: adopt.webContents })
      : new WebContentsView({ webPreferences: webPreferences(browser.sessionForTab(this.win, this.spaceId)) });
    view.setBackgroundColor('#FFFFFF');
    this.view = view;
    this.wire(view.webContents, view);
    if (this.muted) view.webContents.setAudioMuted(true);
    if (!adopt) {
      if (this.entries?.length) {
        const entries = this.entries;
        const index = Math.min(this.entryIndex ?? entries.length - 1, entries.length - 1);
        this.entries = undefined;
        view.webContents.navigationHistory.restore({ entries, index }).catch(() => this.load(this.url));
      } else if (this.url) {
        this.load(this.url);
      }
    }
    return view;
  }

  load(url: string, upgraded = false): void {
    this.kind = 'web';
    this.page = null;
    this.error = null;
    this.crashed = false;
    this.upgradedUrl = upgraded ? url : null;
    this.url = url;
    const cached = browser.store.favicon(hostOf(url));
    if (cached) this.favicon = cached;
    const wc = this.ensureView().webContents;
    wc.loadURL(url).catch(() => {
      /* failures are reported through did-fail-load */
    });
    this.win.changed();
  }

  showInternal(page: InternalPage): void {
    this.dropView();
    this.kind = 'internal';
    this.page = page;
    this.url = `forma://${page}`;
    this.title = { settings: 'Settings', history: 'History', downloads: 'Downloads', library: 'Library' }[page];
    this.favicon = null;
    this.error = null;
    this.win.changed();
  }

  private wire(wc: WebContents, wired: WebContentsView): void {
    const changed = () => this.win.changed();
    featuresTabWired(this, wc);
    wc.on('focus', () => this.win.paneFocused(this));

    try {
      wc.setWebRTCIPHandlingPolicy(WEBRTC_POLICY);
    } catch {
      /* not fatal: Chromium's default policy applies */
    }

    wc.setWindowOpenHandler((details) => {
      if (!/^(https?:|about:blank)/.test(details.url)) return { action: 'deny' };
      // Shift+click on a link (a new window with no features string, not a scripted popup) opens Peek.
      if (details.disposition === 'new-window' && details.features === '' && /^https?:/i.test(details.url)) {
        this.win.openPeek(details.url);
        return { action: 'deny' };
      }
      const background = details.disposition === 'background-tab';
      return {
        action: 'allow',
        createWindow: (options) => {
          const child = this.win.adoptPopup(this, options, background);
          return child;
        },
      };
    });

    wc.on('will-navigate', (e) => {
      const target = e.url;
      if (!/^(https?|file|about|data|blob):/i.test(target)) e.preventDefault();
      // A web page may not send the tab to a local file (typed file: addresses use loadURL, not this).
      else if (/^file:/i.test(target) && !/^file:/i.test(wc.getURL())) e.preventDefault();
    });
    wc.on('did-start-loading', () => {
      this.loading = true;
      changed();
    });
    wc.on('did-stop-loading', () => {
      this.loading = false;
      changed();
      this.win.tabLoaded(this);
    });
    wc.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      if (this.error && details.url !== this.error.url) this.error = null;
    });
    wc.on('did-navigate', (_e, url) => {
      const hostChanged = hostOf(url) !== hostOf(this.url);
      this.url = url;
      this.error = null;
      this.crashed = false;
      if (hostChanged) this.favicon = browser.store.favicon(hostOf(url));
      if (!this.win.privateMode) browser.store.recordVisit(url, wc.getTitle());
      browser.permissions.dropForTab(this.id, url);
      changed();
    });
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (!isMainFrame) return;
      this.url = url;
      if (!this.win.privateMode) browser.store.recordVisit(url, wc.getTitle());
      changed();
    });
    wc.on('page-title-updated', (_e, title) => {
      this.title = title;
      if (!this.win.privateMode) browser.store.updateTitle(this.url, title);
      changed();
    });
    wc.on('page-favicon-updated', (_e, favicons) => {
      const first = favicons.find((f) => /^https?:|^data:image\//.test(f));
      if (first) void this.fetchFavicon(first, wc);
    });
    wc.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
      if (!isMainFrame || code === -3) return; // -3: aborted (user stop or a new navigation)
      this.error = {
        code,
        description,
        url,
        certificate: isCertificateError(code),
        canRetryHttp: this.upgradedUrl === url && isUpgradeFailure(code),
      };
      this.url = url;
      this.loading = false;
      changed();
    });
    wc.on('render-process-gone', (_e, details) => {
      if (details.reason === 'clean-exit') return;
      this.crashed = true;
      this.loading = false;
      this.audible = false;
      changed();
    });
    wc.on('audio-state-changed', (e) => {
      this.audible = e.audible;
      changed();
    });
    wc.on('enter-html-full-screen', () => this.win.setHtmlFullscreen(this, true));
    wc.on('leave-html-full-screen', () => this.win.setHtmlFullscreen(this, false));
    wc.on('context-menu', (_e, params) => showPageContextMenu(this.win, this, params));
    wc.on('found-in-page', (_e, result) => this.win.foundInPage(this, result.activeMatchOrdinal, result.matches));
    wc.on('zoom-changed', (_e, direction) => this.stepZoom(direction === 'in' ? 1 : -1));
    wc.on('before-input-event', (e, input) => this.win.handleKey(e, input));
    wc.on('will-prevent-unload', (e) => {
      const choice = dialog.showMessageBoxSync(this.win.window, {
        type: 'question',
        buttons: ['Leave', 'Stay'],
        defaultId: 1,
        cancelId: 1,
        title: 'Leave this page?',
        message: 'This page has changes that may not be saved.',
        detail: hostOf(this.url),
      });
      if (choice === 0) e.preventDefault();
      else this.closing = false;
    });
    wc.on('destroyed', () => {
      // Compare the view, not its webContents: by now that reads as undefined.
      if (this.view !== wired) return; // we dropped it ourselves
      this.view = null;
      this.win.detachView(wired);
      // Either our close finished, or the page closed itself (window.close() in a popup).
      this.win.removeTab(this);
    });
  }

  private async fetchFavicon(url: string, wc: WebContents): Promise<void> {
    const host = hostOf(this.url);
    try {
      let data: string;
      if (url.startsWith('data:image/')) {
        if (url.length > 200_000) return;
        data = url;
      } else {
        const res = await wc.session.fetch(url, { credentials: 'omit', redirect: 'follow' } as RequestInit);
        const type = res.headers.get('content-type') ?? '';
        if (!res.ok || !type.startsWith('image/')) return;
        // Cap while streaming: never read more than 150 kB of a favicon body.
        const declared = Number(res.headers.get('content-length') ?? 0);
        if (declared > 150_000 || !res.body) return;
        const chunks: Uint8Array[] = [];
        let size = 0;
        for await (const c of res.body as unknown as AsyncIterable<Uint8Array>) {
          size += c.byteLength;
          if (size > 150_000) {
            await res.body.cancel().catch(() => undefined);
            return;
          }
          chunks.push(c);
        }
        const buf = Buffer.concat(chunks);
        data = `data:${type.split(';')[0]};base64,${buf.toString('base64')}`;
      }
      if (hostOf(this.url) !== host) return; // navigated away meanwhile
      this.favicon = data;
      if (!this.win.privateMode) browser.store.setFavicon(host, data);
      this.win.changed();
    } catch {
      /* missing favicons fall back to a monogram */
    }
  }

  stepZoom(direction: 1 | -1 | 0): void {
    const wc = this.webContents;
    if (!wc) return;
    if (direction === 0) this.zoom = 1;
    else {
      const i = ZOOM_STEPS.findIndex((z) => z >= this.zoom - 0.001);
      const next = ZOOM_STEPS[Math.max(0, Math.min(ZOOM_STEPS.length - 1, (i < 0 ? 5 : i) + direction))];
      this.zoom = next ?? 1;
    }
    wc.setZoomFactor(this.zoom);
    this.win.changed();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.webContents?.setAudioMuted(muted);
    this.win.changed();
  }

  /** Close via beforeunload so pages with unsaved work can object. */
  requestClose(): void {
    const wc = this.webContents;
    if (!wc || this.crashed) {
      this.dropView();
      this.win.removeTab(this);
      return;
    }
    const view = this.view;
    this.closing = true;
    wc.close({ waitForBeforeUnload: true });
    // A hung renderer never answers beforeunload; do not trap the user.
    setTimeout(() => {
      if (this.closing && this.view === view) {
        this.dropView();
        this.win.removeTab(this);
      }
    }, 3000);
  }

  /**
   * Put the tab to sleep: free its renderer, keep its back/forward list for waking, with each
   * entry's page state (scroll position, form state) so waking puts the page back where it was.
   */
  sleep(keepPageState = true): void {
    const h = this.historyEntries(keepPageState);
    this.dropView();
    if (h) {
      this.entries = h.entries;
      this.entryIndex = h.index;
    }
  }

  /**
   * Move this tab's page into `session` (an isolated space's, or back to the shared one). If its
   * renderer lives in another session, the tab sleeps (back/forward list kept, page state not
   * carried across) and, when it is on screen, wakes at once in the new session. No cookies or
   * storage move with it.
   */
  rehome(session: Session): void {
    if (this.kind !== 'web') return;
    const wc = this.webContents;
    if (!wc || wc.session === session) return;
    const onScreen = this.win.isOnScreen(this) || this.win.peek === this;
    this.sleep(false);
    if (onScreen) this.ensureView();
    this.win.changed();
  }

  dropView(): void {
    const view = this.view;
    if (!view) return;
    this.view = null;
    this.win.detachView(view);
    const wc = view.webContents;
    if (wc && !wc.isDestroyed()) wc.close();
  }

  /** The back/forward list (last 30). `withPageState` only for sleeping in memory, never for saving. */
  historyEntries(withPageState = false): { entries: HistoryEntryState[]; index: number } | null {
    const wc = this.webContents;
    if (!wc) {
      if (!this.entries) return null;
      const entries = withPageState ? this.entries : this.entries.map((e) => ({ url: e.url, title: e.title }));
      return { entries, index: this.entryIndex ?? entries.length - 1 };
    }
    const all = wc.navigationHistory.getAllEntries();
    const index = wc.navigationHistory.getActiveIndex();
    const start = Math.max(0, all.length - 30);
    return {
      entries: all.slice(start).map((e) =>
        withPageState && e.pageState ? { url: e.url, title: e.title, pageState: e.pageState } : { url: e.url, title: e.title },
      ),
      index: Math.max(0, index - start),
    };
  }

  snapshot(): TabSnapshot {
    const wc = this.webContents;
    return {
      id: this.id,
      spaceId: this.spaceId,
      kind: this.kind,
      page: this.page,
      url: this.url,
      title: this.title,
      favicon: this.favicon,
      pinned: this.pinned,
      loading: this.loading,
      canGoBack: wc ? wc.navigationHistory.canGoBack() : (this.entryIndex ?? 0) > 0,
      canGoForward: wc ? wc.navigationHistory.canGoForward() : false,
      audible: this.audible,
      muted: this.muted,
      sleeping: this.sleeping,
      crashed: this.crashed,
      error: this.error,
      security: securityOf(this.url),
      zoom: this.zoom,
      frameWidth: this.frameWidth,
      openedAt: this.openedAt,
    };
  }
}
