// Guard feature, main-process side. Owned by the guard workstream; add files in this folder.
// The registry in ../index.ts calls these hooks; keep them cheap when the feature is idle.
//
//   vault.ts / seal.ts   encryption at rest        trackers.ts   filter engine
//   net.ts               webRequest + certs        policy.ts     pure network decisions
//   prompts.ts           login, screen capture     siteinfo.ts   the site panel's data
//   dangerous.ts, motw.ts   downloads              exit.ts       clear on exit
//   fingerprint.ts       per-site keys, page preload config (src/preload/page.ts, farble.ts)
//   ua.ts                user agent and client hints   cookiecrypt.ts  cookie-encryption fuse state

import { app, type Session, type WebContents } from 'electron';
import path from 'node:path';
import {
  DOH_PROVIDERS, EMPTY_GUARD, type GuardCommand, type GuardPrefs, type GuardQuery, type GuardSnapshot,
} from '../../../shared/features/guard';
import { browser } from '../../browser';
import type { Tab } from '../../tab';
import type { WindowController } from '../../window';
import { registerExitClearing } from './exit';
import { Net } from './net';
import { withException } from './policy';
import { guardPrefs, loadGuardPrefs, onGuardPrefs, saveGuardPrefs } from './prefs';
import { Prompts } from './prompts';
import { clearSite, siteInfo } from './siteinfo';
import { Trackers } from './trackers';
import { vault } from './vault-electron';
import { Fingerprint } from './fingerprint';
import { uaProfile, type UaProfile } from './ua';
import { cookieEncryptionState, readCookieEncryption } from './cookiecrypt';
import { attachProxy, refreshProxy, setProxyAutoDetect } from './proxy';

let ua: UaProfile | null = null;
/** Stable Chrome's user agent and brands for this engine version (computed once). */
function uaNow(): UaProfile {
  return (ua ??= uaProfile(app.userAgentFallback, process.versions.chrome ?? '', process.platform));
}

const trackers = new Trackers();
const net = new Net(trackers, uaNow);
const prompts = new Prompts();
const fingerprint = new Fingerprint(uaNow, (wcId, n) => net.addFingerprint(wcId, n));
let started = false;
/** Set by the flow feature once the library is open: whether its rows and files are sealed. */
let libraryState: 'sealed' | 'plain' | 'unknown' = 'unknown';
export function setLibrarySealing(sealed: boolean): void {
  libraryState = sealed ? 'sealed' : 'plain';
}

function ensureStarted(): void {
  if (started) return;
  started = true;
  loadGuardPrefs(browser.store);
  // Off the startup path; net.ts holds requests that need a verdict until it is ready.
  void trackers.loadAsync(path.join(browser.assetsDir, 'guard'), path.join(app.getPath('userData'), 'guard'));
  applyResolver(guardPrefs());
  setProxyAutoDetect(guardPrefs().proxyAutoDetect);
  app.on('browser-window-focus', () => refreshProxy());
  onGuardPrefs((next, prev) => {
    if (next.dohMode !== prev.dohMode || next.dohProvider !== prev.dohProvider) applyResolver(next);
    if (next.proxyAutoDetect !== prev.proxyAutoDetect) setProxyAutoDetect(next.proxyAutoDetect);
  });
  prompts.attachApp();
  registerExitClearing();
  uaNow();
  // Off the startup path: find the cookie-encryption fuse in the running Electron binary.
  setTimeout(() => void readCookieEncryption(process.execPath, browser.store).then(() => browser.changedAll()), 3000).unref();
}

/**
 * DNS over HTTPS is opt-in: it sends every hostname you visit to the provider you pick.
 * 'off' is set explicitly so Chromium's own "automatic" upgrade never runs unannounced.
 */
export function applyResolver(prefs: GuardPrefs): void {
  try {
    if (prefs.dohMode === 'off') {
      app.configureHostResolver({ secureDnsMode: 'off' });
    } else {
      app.configureHostResolver({
        secureDnsMode: prefs.dohMode,
        secureDnsServers: [DOH_PROVIDERS[prefs.dohProvider].url],
      });
    }
  } catch {
    /* the resolver is configurable only after 'ready'; init runs after it */
  }
}

export const guard = {
  /** Once, after browser.init(): sessions and the store exist. */
  init(): void {
    ensureStarted();
  },

  /** Every web session (persistent, and each private window's in-memory one). */
  sessionCreated(ses: Session, _privateSession: boolean): void {
    ensureStarted();
    ses.setUserAgent(uaNow().userAgent);
    net.attach(ses);
    void attachProxy(ses);
    prompts.attachSession(ses);
    fingerprint.attach(ses);
  },

  /** A validated 'guard.*' command from a trusted UI surface of window `w`. */
  run(cmd: GuardCommand, w: WindowController): unknown {
    switch (cmd.type) {
      case 'guard.set':
        saveGuardPrefs({ ...guardPrefs(), ...cmd.patch });
        return browser.changedAll();
      case 'guard.site': {
        const p = guardPrefs();
        const ex = { ...p.siteExceptions, [cmd.what]: withException(p.siteExceptions[cmd.what], cmd.host, cmd.allow) };
        saveGuardPrefs({ ...p, siteExceptions: ex });
        return browser.changedAll();
      }
      case 'guard.updateLists': {
        const run = trackers.update();
        browser.changedAll(); // shows "updating"
        void run.then((r) => {
          for (const win of browser.windows) win.emit(win.window.webContents, { type: 'guard:lists', ok: r.ok, message: r.message });
          browser.changedAll();
        });
        return;
      }
      case 'guard.clearSite': {
        const tab = w.tabs.find((t) => t.id === cmd.tabId);
        return tab ? clearSite(tab) : undefined;
      }
      case 'guard.purgeUnreadable':
        browser.store.purgeUnreadable();
        return browser.changedAll();
      case 'guard.uiReady':
        return prompts.setReady(w, cmd.ready);
      case 'guard.authRespond':
        return prompts.authRespond(w, cmd.id, cmd.username, cmd.password, !!cmd.cancel);
      case 'guard.capturePick':
        return prompts.capturePick(w, cmd.id, cmd.sourceId, !!cmd.audio, !!cmd.cancel);
    }
  },

  /** A validated 'guard.*' query; `w` is the asking window. */
  query(q: GuardQuery, w: WindowController | null): unknown {
    if (!w) return null;
    switch (q.type) {
      case 'guard.siteInfo': {
        const tab = w.tabs.find((t) => t.id === q.tabId);
        return tab && tab.kind === 'web' ? siteInfo(tab, net) : null;
      }
      case 'guard.sources':
        return prompts.sources(w, q.id);
    }
  },

  /** Every time a tab gets live web contents (new, restored or adopted popup). */
  tabWired(tab: Tab, wc: WebContents): void {
    net.tabWired(tab, wc);
    // Without a handler Electron picks the first Bluetooth device found: refuse instead.
    wc.on('select-bluetooth-device', (e, _devices, cb) => {
      e.preventDefault();
      cb('');
    });
    wc.on('did-start-navigation', (d) => {
      if (d.isMainFrame && !d.isSameDocument) prompts.dropForTab(tab.id);
    });
    wc.once('destroyed', () => prompts.dropForTab(tab.id));
  },

  /** Part of every snapshot of `w`. */
  snapshot(w: WindowController): GuardSnapshot {
    if (!started) return EMPTY_GUARD;
    const v = vault();
    const tabs: GuardSnapshot['tabs'] = {};
    for (const t of w.tabs) {
      if (t.kind !== 'web') continue;
      const g = net.guardFor(t.id);
      if (g.trackers || g.cookies || g.upgraded || g.httpsFailed || g.cleaned || g.fingerprint) tabs[t.id] = g;
    }
    return {
      prefs: guardPrefs(),
      vault: { state: v.state, keyStore: v.keyStore, unreadable: browser.store.unreadable, cookieEncryption: cookieEncryptionState(), library: libraryState },
      lists: trackers.lists,
      tabs,
      prompts: prompts.forWindow(w),
    };
  },
};
