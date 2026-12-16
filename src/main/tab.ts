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
import { count, mark } from './engine/perf';
import { cleanThemeColor, medianTone } from './engine/tone';

/** Set by QA scripts: answer native dialogs without showing them (never set in normal use). */
const QA_NO_DIALOGS = !!process.env.FORMA_QA_NO_DIALOGS;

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

/** Run a page load now, or once FORMA's proxy choice is in force (only the first ~0.2 s of a run). */
function whenNetReady(fn: () => void): void {
  if (browser.netIsReady) fn();
  else void browser.netReady.then(fn);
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
        whenNetReady(() => {
          if (this.view === view && !view.webContents.isDestroyed()) view.webContents.navigationHistory.restore({ entries, index }).catch(() => this.load(this.url));
        });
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
    const view = this.ensureView();
    whenNetReady(() => {
      if (this.view !== view || view.webContents.isDestroyed()) return; // closed or slept meanwhile
      view.webContents.loadURL(url).catch(() => {
        /* failures are reported through did-fail-load */
      });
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
    // Startup timing for qa-perf (the first web page of the run; first call per name wins).
    wc.once('did-navigate', () => mark('firstPageCommit'));
    wc.once('dom-ready', () => mark('firstPageDomReady'));
    wc.once('did-finish-load', () => mark('firstPageLoaded'));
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
        // A tab opened from this one stays when this one closes (Electron closes it by default).
        outlivesOpener: true,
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
    // r6: the page's top colour for the capsule (TabSnapshot.tone). After a load, again once late
    // paint has settled, and after in-page navigations; see sampleTone().
    wc.on('did-finish-load', () => {
      this.sampleTone(wc, 0);
      this.sampleTone(wc, 700);
    });
    wc.on('did-change-theme-color', (_e, color) => {
      this.toneMeta = cleanThemeColor(color);
      changed();
    });
    wc.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      if (this.error && details.url !== this.error.url) this.error = null;
    });
    wc.on('did-navigate', (_e, url) => {
      this.toneMeta = null; // a new document declares its own (did-change-theme-color follows)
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
      this.sampleTone(wc, 300);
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
    // A page stuck in a script: offer to wait or to stop it (Chromium's "Page unresponsive").
    // Asked only while the tab is on screen; the dialog closes by itself if the page recovers.
    wc.on('unresponsive', () => this.askUnresponsive(wc));
    wc.on('responsive', () => {
      this.hangPrompt?.abort();
      this.hangPrompt = null;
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

  private hangPrompt: AbortController | null = null;

  private askUnresponsive(wc: WebContents): void {
    if (this.hangPrompt || wc.isDestroyed() || !this.win.isOnScreen(this)) return;
    count('hangPrompts');
    const ctl = new AbortController();
    this.hangPrompt = ctl;
    // QA runs never put a native dialog on the screen: they answer "Stop page" (qa-daily.mjs).
    const ask = QA_NO_DIALOGS
      ? Promise.resolve({ response: 1 })
      : dialog.showMessageBox(this.win.window, {
          type: 'warning',
          buttons: ['Wait', 'Stop page'],
          defaultId: 0,
          cancelId: 0,
          title: 'Page not responding',
          message: `${hostOf(this.url) || 'This page'} is not responding.`,
          detail: 'You can wait for it, or stop the page. Stopping it ends the page; reload it from the tab afterwards. Other tabs are not affected.',
          noLink: true,
          signal: ctl.signal,
        });
    void ask
      .then(({ response }) => {
        if (this.hangPrompt !== ctl) return; // the page recovered and the dialog was closed
        this.hangPrompt = null;
        // Ending the renderer shows the tab's "stopped working" page with a Reload button.
        if (response === 1 && !wc.isDestroyed()) wc.forcefullyCrashRenderer();
      })
      .catch(() => {
        if (this.hangPrompt === ctl) this.hangPrompt = null;
      });
  }

  /** The system print dialog for this page (Ctrl+P, the page menu, or the page's own window.print()). */
  print(): void {
    const wc = this.webContents;
    if (!wc || this.kind !== 'web' || this.crashed) return;
    count('printRequests');
    if (QA_NO_DIALOGS) return; // QA runs never open the OS print dialog
    wc.print({ silent: false, printBackground: true }, () => {
      /* cancelled or failed: nothing to do, the OS dialog said so */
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

  /** r6: the page's top colour (see TabSnapshot.tone). */
  toneEdge: string | null = null;
  toneMeta: string | null = null;
  private toneAt = 0;
  private toneTimers = new Set<ReturnType<typeof setTimeout>>();

  /**
   * Sample the top 2 px row of the page in `delayMs` (a tiny capture, read as pixels and reduced to
   * one median colour; nothing else is kept). Only while the page is on screen (a detached view
   * captures empty); a tab that loaded in the background is sampled when it is shown.
   */
  sampleTone(wc: WebContents, delayMs: number): void {
    const run = async () => {
      if (wc.isDestroyed() || this.webContents !== wc || this.crashed || this.kind !== 'web') return;
      const view = this.view;
      const width = view?.getBounds().width ?? 0;
      if (!view || width <= 0) return;
      if (!this.win.isOnScreen(this)) return;
      this.toneAt = Date.now();
      const img = await wc.capturePage({ x: 0, y: 0, width, height: 2 }).catch(() => null);
      if (!img || img.isEmpty() || wc.isDestroyed() || this.webContents !== wc) return;
      const size = img.getSize();
      const edge = medianTone(img.toBitmap(), size.width * size.height);
      if (edge && edge !== this.toneEdge) {
        this.toneEdge = edge;
        this.win.changed();
      }
    };
    if (delayMs <= 0) return void run();
    const t = setTimeout(() => {
      this.toneTimers.delete(t);
      void run();
    }, delayMs);
    this.toneTimers.add(t);
  }

  /** The tab became active: re-sample if the colour is older than 2 s (scrolling or late paint). */
  refreshTone(): void {
    const wc = this.webContents;
    if (wc && Date.now() - this.toneAt > 2000) this.sampleTone(wc, 150);
  }

  dropView(): void {
    for (const t of this.toneTimers) clearTimeout(t);
    this.toneTimers.clear();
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
      tone: this.kind === 'web' && !this.sleeping && !this.crashed ? { edge: this.toneEdge, meta: this.toneMeta } : null,
    };
  }
}
