// Guard feature: its commands, queries and the state main pushes to the UI.
// Owned by the guard workstream. Every command type is prefixed 'guard.'.
// Pure data and checks only: this file is imported by both main and the trusted UI.

import {
  type Shape, bool, id, isPlainObject, object, oneOf, opt, str,
} from '../validate';
import type { SecurityState, SitePermission } from '../types';

// ── Preferences (persisted by main in store kv 'guard', changed only by 'guard.set') ──

export type DohMode = 'off' | 'automatic' | 'secure';
export type DohProviderId = 'cloudflare' | 'quad9' | 'mullvad' | 'google';

/** Public DNS-over-HTTPS resolvers offered as an opt-in. Using one sends every hostname you visit to it. */
export const DOH_PROVIDERS: Record<DohProviderId, { name: string; url: string; note: string }> = {
  cloudflare: { name: 'Cloudflare', url: 'https://cloudflare-dns.com/dns-query', note: 'Fast, run by Cloudflare' },
  quad9: { name: 'Quad9', url: 'https://dns.quad9.net/dns-query', note: 'Non-profit, blocks known malicious domains' },
  mullvad: { name: 'Mullvad', url: 'https://dns.mullvad.net/dns-query', note: 'Run by Mullvad VPN, no logging claimed' },
  google: { name: 'Google', url: 'https://dns.google/dns-query', note: 'Run by Google' },
};

export interface ClearOnExit {
  history: boolean;
  siteData: boolean;
  cache: boolean;
}

/** What a per-site exception turns off for that site (and its subdomains). */
export type ExceptionKind = 'trackers' | 'cookies' | 'http' | 'fingerprint';

/**
 * Fingerprinting protection ("farbling"): 'standard' adds tiny per-site, per-session noise to
 * canvas, WebGL and audio readback and reports common values for hardware and screen APIs;
 * 'strict' also replaces canvas and WebGL readback with noise and hides the GPU name.
 */
export type FingerprintLevel = 'off' | 'standard' | 'strict';

export interface GuardPrefs {
  /** Block requests to known trackers and ad networks (network level only). */
  trackerBlocking: boolean;
  /** 'block' drops cookies on third-party requests; 'allow' leaves Chromium's default. */
  thirdPartyCookies: 'block' | 'allow';
  /** Send the Global Privacy Control header (Sec-GPC: 1). */
  gpc: boolean;
  /** Upgrade every http:// page and frame to https:// and fail closed. */
  httpsOnly: boolean;
  /** Remove tracking-only query parameters (utm_*, fbclid, ...) from pages you open. */
  stripTracking: boolean;
  dohMode: DohMode;
  dohProvider: DohProviderId;
  /**
   * Windows only: let Chromium run proxy auto-detection (WPAD). Off by default: a manual proxy
   * and a configuration script set in Windows are still used (main/engine/proxy.ts).
   */
  proxyAutoDetect: boolean;
  clearOnExit: ClearOnExit;
  /** Ask before opening a downloaded program, script or installer. */
  confirmDangerousDownloads: boolean;
  /** Fingerprinting protection level (see FingerprintLevel). */
  fingerprinting: FingerprintLevel;
  /** Present a common language (en-US) to sites instead of the system's language list. */
  commonLanguage: boolean;
  siteExceptions: Record<ExceptionKind, string[]>;
}

export const DEFAULT_GUARD_PREFS: GuardPrefs = {
  trackerBlocking: true,
  thirdPartyCookies: 'block',
  gpc: true,
  httpsOnly: false,
  stripTracking: true,
  dohMode: 'off',
  dohProvider: 'cloudflare',
  proxyAutoDetect: false,
  clearOnExit: { history: false, siteData: false, cache: false },
  confirmDangerousDownloads: true,
  fingerprinting: 'standard',
  commonLanguage: false,
  siteExceptions: { trackers: [], cookies: [], http: [], fingerprint: [] },
};

const MAX_EXCEPTIONS = 500;

/** Host as stored in exceptions: lowercase, no leading "www.", no port, no trailing dot. */
export function normalizeHost(input: string): string {
  return input.trim().toLowerCase().replace(/\.$/, '').replace(/^www\./, '').replace(/:\d+$/, '');
}

const HOST = /^(?:\[[0-9a-f:.]+\]|[a-z0-9¡-￿](?:[a-z0-9¡-￿.-]{0,251}[a-z0-9¡-￿])?)$/;
export const isValidHost = (h: string): boolean => h.length > 0 && h.length <= 253 && HOST.test(h);

/** True if `host` is `entry` or a subdomain of it. */
export function hostCovered(host: string, entries: readonly string[]): boolean {
  const h = normalizeHost(host);
  return entries.some((e) => h === e || h.endsWith(`.${e}`));
}

/** Persisted data is untrusted input too (a copied or edited profile): coerce field by field. */
export function normalizeGuardPrefs(raw: unknown): GuardPrefs {
  const d = DEFAULT_GUARD_PREFS;
  if (!isPlainObject(raw)) return structuredClone(d);
  const pick = <T,>(v: unknown, ok: (x: unknown) => boolean, fallback: T): T => (ok(v) ? (v as T) : fallback);
  const coe = isPlainObject(raw.clearOnExit) ? raw.clearOnExit : {};
  const exc = isPlainObject(raw.siteExceptions) ? raw.siteExceptions : {};
  const hosts = (v: unknown): string[] =>
    Array.isArray(v)
      ? [...new Set(v.filter((x): x is string => typeof x === 'string').map(normalizeHost).filter(isValidHost))].slice(0, MAX_EXCEPTIONS)
      : [];
  return {
    trackerBlocking: pick(raw.trackerBlocking, bool, d.trackerBlocking),
    thirdPartyCookies: pick(raw.thirdPartyCookies, oneOf('block', 'allow'), d.thirdPartyCookies),
    gpc: pick(raw.gpc, bool, d.gpc),
    httpsOnly: pick(raw.httpsOnly, bool, d.httpsOnly),
    stripTracking: pick(raw.stripTracking, bool, d.stripTracking),
    dohMode: pick(raw.dohMode, oneOf('off', 'automatic', 'secure'), d.dohMode),
    dohProvider: pick(raw.dohProvider, oneOf(...Object.keys(DOH_PROVIDERS)), d.dohProvider),
    proxyAutoDetect: pick(raw.proxyAutoDetect, bool, d.proxyAutoDetect),
    clearOnExit: {
      history: pick(coe.history, bool, false),
      siteData: pick(coe.siteData, bool, false),
      cache: pick(coe.cache, bool, false),
    },
    confirmDangerousDownloads: pick(raw.confirmDangerousDownloads, bool, d.confirmDangerousDownloads),
    fingerprinting: pick(raw.fingerprinting, oneOf('off', 'standard', 'strict'), d.fingerprinting),
    commonLanguage: pick(raw.commonLanguage, bool, d.commonLanguage),
    siteExceptions: { trackers: hosts(exc.trackers), cookies: hosts(exc.cookies), http: hosts(exc.http), fingerprint: hosts(exc.fingerprint) },
  };
}

/** Checks for a 'guard.set' patch: only these keys, each typed. Exceptions change through 'guard.site'. */
const PATCH_CHECKS: Record<string, (v: unknown) => boolean> = {
  trackerBlocking: bool,
  thirdPartyCookies: oneOf('block', 'allow'),
  gpc: bool,
  httpsOnly: bool,
  stripTracking: bool,
  dohMode: oneOf('off', 'automatic', 'secure'),
  dohProvider: oneOf(...Object.keys(DOH_PROVIDERS)),
  proxyAutoDetect: bool,
  clearOnExit: object({ history: bool, siteData: bool, cache: bool }),
  confirmDangerousDownloads: bool,
  fingerprinting: oneOf('off', 'standard', 'strict'),
  commonLanguage: bool,
};

export function validGuardPatch(v: unknown): boolean {
  if (!isPlainObject(v)) return false;
  const entries = Object.entries(v);
  return entries.length > 0 && entries.every(([k, x]) => Object.hasOwn(PATCH_CHECKS, k) && PATCH_CHECKS[k]!(x));
}

const validHostCheck = (v: unknown): boolean => typeof v === 'string' && isValidHost(normalizeHost(v));

// ── Commands and queries ───────────────────────────────────────────────────────────────

export type GuardCommand =
  | { type: 'guard.set'; patch: Partial<Omit<GuardPrefs, 'siteExceptions'>> }
  | { type: 'guard.site'; host: string; what: ExceptionKind; allow: boolean }
  | { type: 'guard.updateLists' }
  | { type: 'guard.clearSite'; tabId: string }
  | { type: 'guard.purgeUnreadable' }
  /** The prompts surface (GuardPrompts) is mounted in this window; without it main never asks. */
  | { type: 'guard.uiReady'; ready: boolean }
  | { type: 'guard.authRespond'; id: string; username?: string; password?: string; cancel?: boolean }
  | { type: 'guard.capturePick'; id: string; sourceId?: string; audio?: boolean; cancel?: boolean };

export type GuardQuery =
  | { type: 'guard.siteInfo'; tabId: string }
  | { type: 'guard.sources'; id: string };

export const GUARD_COMMANDS: Record<GuardCommand['type'], Shape> = {
  'guard.set': { patch: validGuardPatch },
  'guard.site': { host: validHostCheck, what: oneOf('trackers', 'cookies', 'http', 'fingerprint'), allow: bool },
  'guard.updateLists': {},
  'guard.clearSite': { tabId: id },
  'guard.purgeUnreadable': {},
  'guard.uiReady': { ready: bool },
  'guard.authRespond': { id, username: opt(str(256)), password: opt(str(1024)), cancel: opt(bool) },
  'guard.capturePick': { id, sourceId: opt(str(256)), audio: opt(bool), cancel: opt(bool) },
};
export const GUARD_QUERIES: Record<GuardQuery['type'], Shape> = {
  'guard.siteInfo': { tabId: id },
  'guard.sources': { id },
};

// ── State pushed to the UI ─────────────────────────────────────────────────────────────

export type VaultState =
  /** Encryption at rest is active. */
  | 'on'
  /** The OS offers no real secret store here: data is stored unencrypted, and the UI says so. */
  | 'unavailable'
  /** A key file existed but this account cannot unwrap it (copied profile, reset password): a new key was made. */
  | 'key-replaced';

export interface VaultStatus {
  state: VaultState;
  /** Human name of the key store, e.g. "Windows DPAPI". Empty when unavailable. */
  keyStore: string;
  /** Stored records that this key cannot open (left untouched until you purge them). */
  unreadable: number;
  /**
   * Chromium's own cookie encryption (Electron's EnableCookieEncryption fuse), read from the
   * running Electron binary: 'on', 'off' (development runs use the stock binary, where it is
   * off), or 'unknown' while it is being read or if it could not be read.
   */
  cookieEncryption: 'on' | 'off' | 'unknown';
  /** Library (library.db rows and its image files) is sealed by the vault. */
  library: 'sealed' | 'plain' | 'unknown';
}

export interface ListsStatus {
  source: 'bundled' | 'updated' | 'none';
  rules: number;
  /** When the lists were built or last updated (ms). 0 when unknown. */
  builtAt: number;
  updating: boolean;
  /** Last update error, shown once. */
  error: string;
}

/** Per-tab protection counters; reset on every top-level navigation. */
export interface TabGuard {
  trackers: number;
  cookies: number;
  /** The page was loaded through an HTTPS-Only upgrade. */
  upgraded: boolean;
  /** HTTPS-Only upgraded this host and the secure load failed. */
  httpsFailed: boolean;
  /** Tracking parameters removed from this page's address (count of keys). */
  cleaned: number;
  /**
   * Fingerprinting API calls on this page whose result was randomised or replaced (canvas,
   * WebGL, audio readback; hardware, screen and GPU queries). A count only: no call data.
   */
  fingerprint: number;
  domains: { domain: string; count: number }[];
}

export type GuardPrompt =
  | { kind: 'login'; id: string; tabId: string; host: string; realm: string; scheme: string; proxy: boolean; secure: boolean }
  | { kind: 'capture'; id: string; tabId: string; origin: string; audio: boolean };

/** Per-window state for this feature, part of every WindowSnapshot. */
export interface GuardSnapshot {
  prefs: GuardPrefs;
  vault: VaultStatus;
  lists: ListsStatus;
  tabs: Record<string, TabGuard>;
  prompts: GuardPrompt[];
}

export const EMPTY_TAB_GUARD: TabGuard = { trackers: 0, cookies: 0, upgraded: false, httpsFailed: false, cleaned: 0, fingerprint: 0, domains: [] };

export const EMPTY_GUARD: GuardSnapshot = {
  prefs: DEFAULT_GUARD_PREFS,
  vault: { state: 'unavailable', keyStore: '', unreadable: 0, cookieEncryption: 'unknown', library: 'unknown' },
  lists: { source: 'none', rules: 0, builtAt: 0, updating: false, error: '' },
  tabs: {},
  prompts: [],
};

export interface CertInfo {
  subject: { commonName: string; organization: string; country: string };
  issuer: { commonName: string; organization: string; country: string };
  /** ms since epoch */
  validFrom: number;
  validTo: number;
  /** SHA-256 of the certificate, uppercase hex pairs separated by colons. */
  fingerprint: string;
  /** Chromium's own verdict for this connection ('net::OK' when the chain verified). */
  verification: string;
}

/** Answer to 'guard.siteInfo'. */
export interface SiteInfoData {
  url: string;
  host: string;
  security: SecurityState;
  /** Null for http, file and internal pages, or when Chromium reused a connection we did not see. */
  cert: CertInfo | null;
  /** Cookies stored for this site (this host and its parent domains). */
  cookieCount: number;
  permissions: SitePermission[];
  /** Effective protection for this site right now. */
  trackerProtection: { on: boolean; excepted: boolean; globallyOn: boolean };
  fingerprinting: { level: FingerprintLevel; excepted: boolean; globalLevel: FingerprintLevel };
  thirdPartyCookies: { blocked: boolean; excepted: boolean; globallyBlocking: boolean };
  httpsOnly: { on: boolean; excepted: boolean };
}

export interface CaptureSource {
  id: string;
  name: string;
  kind: 'screen' | 'window';
  /** data: URL, a small PNG */
  thumbnail: string;
}

/** Events main pushes to a UI surface for this feature; each type is prefixed 'guard:'. */
export type GuardEvent = { type: 'guard:lists'; ok: boolean; message: string };
