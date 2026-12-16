// FORMA — main process entry: lifecycle, the UI protocol, IPC and global hardening.

import { count, mark, timedAsync } from './engine/perf';
import { app, dialog, ipcMain, Menu, protocol, net, type IpcMainInvokeEvent, type WebContents } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isCommand, isQuery } from '../shared/commands';
import { browser } from './browser';
import { UI_ORIGIN, UI_SCHEME, devUrl, rendererDir } from './env';

mark('mainImported');
app.setName('FORMA');
// Every renderer runs in the OS sandbox, whatever a webPreferences object says.
app.enableSandbox();
// Tests and QA runs use a throwaway profile so they never touch real browsing data.
if (process.env.FORMA_USER_DATA) app.setPath('userData', process.env.FORMA_USER_DATA);

// Chromium features (overlay scrollbars) cannot be set here: Electron 45 builds its feature list
// before this script runs, so app.commandLine.appendSwitch('enable-features') is ignored (measured:
// classic 15 px scrollbars either way). They are passed by the launcher; see engine/switches.ts.

protocol.registerSchemesAsPrivileged([
  { scheme: UI_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } },
]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const url = argv.find((a) => /^https?:\/\//i.test(a));
    void browser.ready.then(() => {
      const w = browser.lastFocused;
      if (w) {
        if (w.window.isMinimized()) w.window.restore();
        w.window.focus();
        if (url) w.openTab({ url });
      } else browser.createWindow({ url });
    });
  });

  app.whenReady().then(async () => {
    mark('appReady');
    // No hidden default menu in production: its accelerators would reload the trusted UI or open
    // DevTools on it. macOS keeps the standard app, edit and window menus (copy and paste need them).
    if (!devUrl) {
      Menu.setApplicationMenu(
        process.platform === 'darwin'
          ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }])
          : null,
      );
    }
    await timedAsync('browserInit', () => browser.init());
    if (!devUrl) serveUi();
    wireIpc();
    const url = process.argv.slice(1).find((a) => /^https?:\/\//i.test(a));
    browser.restoreOrCreate(url);
    mark('windowsCreated');
    browser.afterFirstWindow();
  }).catch((err: unknown) => {
    console.error('FORMA could not start', err);
    dialog.showErrorBox('FORMA could not start', err instanceof Error ? err.message : String(err));
    app.exit(1);
  });
}

/** The trusted UI is served from forma-ui://app, only inside the UI session. */
function serveUi(): void {
  const csp = [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
  browser.uiSession.protocol.handle(UI_SCHEME, async (req) => {
    const { pathname } = new URL(req.url);
    const file = path.normalize(path.join(rendererDir, decodeURIComponent(pathname)));
    if (!file.startsWith(rendererDir + path.sep)) return new Response('Not found', { status: 404 });
    const res = await net.fetch(pathToFileURL(file).toString());
    const headers = new Headers(res.headers);
    headers.set('Content-Security-Policy', csp);
    headers.set('X-Content-Type-Options', 'nosniff');
    return new Response(res.body, { status: res.status, headers });
  });
}

function wireIpc(): void {
  const sender = (e: IpcMainInvokeEvent) => browser.uiWindow(e.sender, e.senderFrame?.url);

  ipcMain.handle('forma:hello', (e) => sender(e)?.snapshot() ?? null);
  ipcMain.handle('forma:cmd', (e, cmd: unknown) => {
    const w = sender(e);
    if (!w || !isCommand(cmd)) return null;
    count(`ipc ${cmd.type}`); // local counters for qa-perf (how chatty the UI is)
    return w.run(cmd) ?? null;
  });
  ipcMain.handle('forma:query', (e, q: unknown) => {
    const w = sender(e);
    if (!w || !isQuery(q)) return null;
    count(`ipc ${q.type}`);
    return browser.query(q, w);
  });
}

// Every WebContents, trusted or not: no <webview>, no surprise windows from UI.
app.on('web-contents-created', (_e, wc) => {
  wc.on('will-attach-webview', (ev) => ev.preventDefault());
  if (browser.uiSession && wc.session === browser.uiSession) lockUi(wc);
});

/**
 * A trusted UI surface stays on forma-ui://app (or the dev server): it opens no windows, never
 * navigates, redirects or loads a frame from anywhere else, and in production its DevTools close
 * as soon as they open.
 */
function lockUi(wc: WebContents): void {
  const ours = (url: string) => url.startsWith(`${UI_ORIGIN}/`);
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (ev) => ev.preventDefault());
  wc.on('will-redirect', (ev) => {
    if (!ours(ev.url)) ev.preventDefault();
  });
  wc.on('will-frame-navigate', (ev) => {
    if (!ours(ev.url)) ev.preventDefault();
  });
  if (!devUrl) wc.on('devtools-opened', () => wc.closeDevTools());
}

// Timing marks for qa-perf: the first window's first paint and the chrome's load.
app.once('browser-window-created', (_e, win) => {
  win.once('ready-to-show', () => mark('firstReadyToShow'));
  win.webContents.once('did-finish-load', () => mark('chromeLoaded'));
});

app.on('before-quit', () => browser.freezeAndSave());
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('activate', () => {
  void browser.ready.then(() => {
    if (browser.windows.size === 0) browser.createWindow({});
  });
});
