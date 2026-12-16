// The one place guard touches a session's network hooks. Electron allows a single listener
// per webRequest event per session, so everything guard does there is composed in these three
// handlers: tracker blocking and HTTPS-Only upgrades (onBeforeRequest), Sec-GPC and third-party
// cookie stripping on the way out (onBeforeSendHeaders), cookie stripping on the way in
// (onHeadersReceived). Any exception inside a handler lets the request through unchanged:
// a bug here must never break browsing.
//
// Chromium's certificate verification is never weakened: the verify proc only records what
// Chromium decided and answers -3 ("use Chromium's own result").
//
// While the tracker engine is still loading at startup (trackers.ts loadAsync), a request that
// needs a tracker verdict waits for it: nothing third-party loads unprotected.
//
// Referer: a request to another site carries at most the referring origin (policy.ts trimReferrer).
//
// User-Agent Client Hints: Electron sends none; FORMA adds the three low-entropy headers stable
// Chrome sends to every secure origin (Sec-CH-UA, -Mobile, -Platform), with Chrome's brand list
// (ua.ts), and rewrites a full-version list if Chromium adds one. With "common language" on, the
// Accept-Language header is en-US for every site not excepted from fingerprinting protection.
//
// Tracking parameters (utm_*, fbclid, ... from src/shared/cleanurl.ts) are removed from top-level
// GET navigations by redirecting to the clean address. A server that puts them back would loop,
// so a clean address is redirected to at most once per tab in a short window.

import type { Session, WebContents } from 'electron';
import type { CertInfo, TabGuard } from '../../../shared/features/guard';
import { EMPTY_TAB_GUARD } from '../../../shared/features/guard';
import type { Tab } from '../../tab';
import { browser } from '../../browser';
import { guardPrefs } from './prefs';
import { cookieDecision, hostnameOf, httpsUpgrade, isThirdParty, siteOf, stripDecision, trackerBlockingApplies, trimReferrer } from './policy';
import type { Trackers } from './trackers';
import { toCertInfo } from './cert';
import { count } from '../../engine/perf';
import { COMMON_ACCEPT_LANGUAGE, secChUa, sendsClientHints, type UaProfile } from './ua';
import { hostCovered } from '../../../shared/features/guard';

const WEB = ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'];
const MAX_CERTS = 400;
const MAX_DOMAINS = 40;

interface TabState {
  trackers: number;
  cookies: number;
  upgraded: boolean;
  httpsFailed: boolean;
  cleaned: number;
  fingerprint: number;
  domains: Map<string, number>;
}

const fresh = (): TabState => ({ trackers: 0, cookies: 0, upgraded: false, httpsFailed: false, cleaned: 0, fingerprint: 0, domains: new Map() });

/** A clean address may be redirected to once per tab in this window; after that the server wins. */
const CLEAN_LOOP_MS = 10_000;

export class Net {
  private state = new Map<string, TabState>(); // by tab id
  private wcToTab = new Map<number, string>();
  private tabs = new Map<string, Tab>();
  private certs = new WeakMap<Session, Map<string, CertInfo>>();
  private upgradedHosts = new Map<string, number>();
  private cleanedRecently = new Map<string, number>(); // `${webContentsId}|${cleanUrl}` -> when
  private repaint: NodeJS.Timeout | null = null;

  constructor(
    private readonly trackers: Trackers,
    private readonly ua: () => UaProfile,
  ) {}

  /** The page preload reported `n` randomised fingerprinting calls in a frame of this contents. */
  addFingerprint(webContentsId: number, n: number): void {
    const s = this.stateFor(webContentsId);
    if (!s) return;
    s.fingerprint = Math.min(s.fingerprint + n, 1_000_000);
    this.soon();
  }

  // ── per tab ───────────────────────────────────────────────────────────────
  tabWired(tab: Tab, wc: WebContents): void {
    const id = wc.id;
    this.wcToTab.set(id, tab.id);
    this.tabs.set(tab.id, tab);
    if (!this.state.has(tab.id)) this.state.set(tab.id, fresh());
    wc.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      this.state.set(tab.id, fresh()); // counters describe the page now loading
      this.soon();
    });
    wc.on('did-fail-load', (_e, code, _desc, url, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      const host = hostnameOf(url);
      if (url.startsWith('https:') && this.upgradedHosts.has(host)) {
        const s = this.state.get(tab.id);
        if (s) s.httpsFailed = true;
        this.soon();
      }
    });
    wc.once('destroyed', () => {
      if (this.wcToTab.get(id) === tab.id) this.wcToTab.delete(id);
      this.forget(tab.id);
    });
  }

  forget(tabId: string): void {
    this.state.delete(tabId);
    this.tabs.delete(tabId);
  }

  guardFor(tabId: string): TabGuard {
    const s = this.state.get(tabId);
    if (!s) return EMPTY_TAB_GUARD;
    const domains = [...s.domains].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([domain, count]) => ({ domain, count }));
    return { trackers: s.trackers, cookies: s.cookies, upgraded: s.upgraded, httpsFailed: s.httpsFailed, cleaned: s.cleaned, fingerprint: s.fingerprint, domains };
  }

  /** Counters change often on busy pages; repaint chrome at most ~4 times a second. */
  private soon(): void {
    if (this.repaint) return;
    this.repaint = setTimeout(() => {
      this.repaint = null;
      browser.changedAll();
    }, 250);
  }

  private stateFor(webContentsId: number | undefined): TabState | null {
    const tabId = webContentsId === undefined ? undefined : this.wcToTab.get(webContentsId);
    return tabId ? (this.state.get(tabId) ?? null) : null;
  }

  /** The top-level document URL a request belongs to, or '' when it has none. */
  private topUrl(d: { frame?: { top?: { url: string } | null } | null; webContents?: WebContents }): string {
    try {
      const top = d.frame?.top?.url;
      if (top) return top;
    } catch {
      /* frame already gone */
    }
    try {
      return d.webContents?.getURL() ?? '';
    } catch {
      return '';
    }
  }

  certFor(ses: Session, hostname: string): CertInfo | null {
    return this.certs.get(ses)?.get(hostname.toLowerCase()) ?? null;
  }

  private trackerVerdict(
    d: { url: string; resourceType: string; id: number; webContentsId?: number },
    top: string,
  ): { cancel?: boolean; redirectURL?: string } {
    try {
      const v = this.trackers.match(d.url, top, d.resourceType, d.id, d.webContentsId ?? 0);
      if (!v.block) return {};
      const s = this.stateFor(d.webContentsId);
      if (s) {
        s.trackers += 1;
        const domain = siteOf(d.url);
        if (s.domains.has(domain) || s.domains.size < MAX_DOMAINS) s.domains.set(domain, (s.domains.get(domain) ?? 0) + 1);
        this.soon();
      }
      return v.redirect ? { redirectURL: v.redirect } : { cancel: true };
    } catch {
      return {};
    }
  }

  // ── per session ───────────────────────────────────────────────────────────
  attach(ses: Session): void {
    const wr = ses.webRequest;

    wr.onBeforeRequest({ urls: WEB }, (d, cb) => {
      try {
        const prefs = guardPrefs();
        const upgrade = httpsUpgrade(d.url, d.resourceType, prefs);
        if (upgrade) {
          this.upgradedHosts.set(hostnameOf(d.url), Date.now());
          if (this.upgradedHosts.size > 200) this.upgradedHosts.delete(this.upgradedHosts.keys().next().value as string);
          const s = this.stateFor(d.webContentsId);
          if (s && d.resourceType === 'mainFrame') s.upgraded = true;
          this.soon();
          return cb({ redirectURL: upgrade });
        }
        const clean = stripDecision(d.url, d.resourceType, d.method, prefs);
        if (clean) {
          const key = `${d.webContentsId ?? 0}|${clean.url}`;
          const now = Date.now();
          const last = this.cleanedRecently.get(key);
          if (last === undefined || now - last > CLEAN_LOOP_MS) {
            this.cleanedRecently.set(key, now);
            if (this.cleanedRecently.size > 200) this.cleanedRecently.delete(this.cleanedRecently.keys().next().value as string);
            const s = this.stateFor(d.webContentsId);
            if (s) {
              s.cleaned += clean.removed.length;
              this.soon();
            }
            return cb({ redirectURL: clean.url });
          }
        }
        const top = this.topUrl(d);
        // First-party requests are never blocked: a site's own resources must keep working.
        if (trackerBlockingApplies(top, d.resourceType, prefs) && isThirdParty(d.url, top)) {
          if (!this.trackers.ready) {
            // Startup: hold the request until the engine is in place, then decide.
            count('trackerHeld');
            void this.trackers.whenReady().then(() => cb(this.trackerVerdict(d, top)), () => cb({}));
            return;
          }
          return cb(this.trackerVerdict(d, top));
        }
      } catch {
        /* fall through: allow */
      }
      cb({});
    });

    wr.onBeforeSendHeaders({ urls: WEB }, (d, cb) => {
      try {
        const prefs = guardPrefs();
        let changed = false;
        const headers = d.requestHeaders;
        if (prefs.gpc && headers['Sec-GPC'] !== '1') {
          headers['Sec-GPC'] = '1';
          changed = true;
        }
        if (sendsClientHints(d.url)) {
          const ua = this.ua();
          const names = Object.keys(headers);
          const set = (name: string, value: string) => {
            for (const n of names) if (n !== name && n.toLowerCase() === name.toLowerCase()) delete headers[n];
            headers[name] = value;
          };
          set('Sec-CH-UA', ua.secChUa);
          set('Sec-CH-UA-Mobile', '?0');
          set('Sec-CH-UA-Platform', `"${ua.platform}"`);
          if (names.some((n) => n.toLowerCase() === 'sec-ch-ua-full-version-list')) set('Sec-CH-UA-Full-Version-List', secChUa(ua.fullVersionList));
          if (names.some((n) => n.toLowerCase() === 'sec-ch-ua-full-version')) set('Sec-CH-UA-Full-Version', `"${ua.uaFullVersion}"`);
          changed = true;
        }
        if (prefs.commonLanguage) {
          const top = hostnameOf(d.resourceType === 'mainFrame' ? d.url : this.topUrl(d) || d.url);
          if (!hostCovered(top, prefs.siteExceptions.fingerprint)) {
            for (const n of Object.keys(headers)) if (n.toLowerCase() === 'accept-language') delete headers[n];
            headers['Accept-Language'] = COMMON_ACCEPT_LANGUAGE;
            changed = true;
          }
        }
        // Cross-site requests carry at most the referring origin, never its path or query.
        for (const name of Object.keys(headers)) {
          if (name.toLowerCase() !== 'referer') continue;
          const trimmed = trimReferrer(d.url, headers[name] ?? '');
          if (trimmed === null) continue;
          if (trimmed) headers[name] = trimmed;
          else delete headers[name];
          changed = true;
        }
        if (cookieDecision({ requestUrl: d.url, topUrl: this.topUrl(d), resourceType: d.resourceType }, prefs) === 'strip') {
          for (const name of Object.keys(headers)) {
            if (name.toLowerCase() === 'cookie') {
              delete headers[name];
              changed = true;
              const s = this.stateFor(d.webContentsId);
              if (s) {
                s.cookies += 1;
                this.soon();
              }
            }
          }
        }
        if (changed) return cb({ requestHeaders: headers });
      } catch {
        /* allow */
      }
      cb({});
    });

    wr.onHeadersReceived({ urls: WEB }, (d, cb) => {
      try {
        const prefs = guardPrefs();
        if (d.responseHeaders && cookieDecision({ requestUrl: d.url, topUrl: this.topUrl(d), resourceType: d.resourceType }, prefs) === 'strip') {
          const headers = d.responseHeaders;
          let removed = false;
          for (const name of Object.keys(headers)) {
            if (name.toLowerCase() === 'set-cookie') {
              delete headers[name];
              removed = true;
            }
          }
          if (removed) {
            const s = this.stateFor(d.webContentsId);
            if (s) {
              s.cookies += 1;
              this.soon();
            }
            return cb({ responseHeaders: headers });
          }
        }
      } catch {
        /* allow */
      }
      cb({});
    });

    // Record, never decide. -3 = "use Chromium's own verification result".
    ses.setCertificateVerifyProc((req, cb) => {
      try {
        let map = this.certs.get(ses);
        if (!map) this.certs.set(ses, (map = new Map()));
        map.set(req.hostname.toLowerCase(), toCertInfo(req.certificate, req.verificationResult));
        if (map.size > MAX_CERTS) map.delete(map.keys().next().value as string);
      } catch {
        /* recording is best effort */
      }
      cb(-3);
    });
  }
}
