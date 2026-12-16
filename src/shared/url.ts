// Pure URL logic: what the user typed → where to go, and how a URL is shown.
// No Electron imports here so it is unit-tested in isolation.

import type { InternalPage, SearchEngineId, SecurityState } from './types';

export const SEARCH_ENGINES: Record<SearchEngineId, { name: string; url: string }> = {
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
  google: { name: 'Google', url: 'https://www.google.com/search?q=%s' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q=%s' },
  brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=%s' },
  startpage: { name: 'Startpage', url: 'https://www.startpage.com/do/search?q=%s' },
  ecosia: { name: 'Ecosia', url: 'https://www.ecosia.org/search?q=%s' },
};

export type Resolved =
  | { kind: 'url'; url: string; upgraded: boolean }
  | { kind: 'search'; url: string; query: string }
  | { kind: 'internal'; page: InternalPage };

const INTERNAL: Record<string, InternalPage> = {
  'forma://settings': 'settings',
  'forma://history': 'history',
  'forma://downloads': 'downloads',
  'forma://library': 'library',
};

/** Schemes a user may type into the address field and navigate a tab to. */
const NAVIGABLE = new Set(['http:', 'https:', 'file:', 'about:']);

const LOCAL_HOST = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\]|0\.0\.0\.0|[a-z0-9-]+\.localhost|[a-z0-9-]+\.test|[a-z0-9-]+\.local)(:\d{1,5})?$/i;
const IPV4 = /^(\d{1,3})(\.\d{1,3}){3}(:\d{1,5})?$/;
const DOMAIN = /^([a-z0-9¡-￿](?:[a-z0-9¡-￿-]{0,61}[a-z0-9¡-￿])?\.)+[a-z¡-￿]{2,63}\.?(:\d{1,5})?$/i;

export function searchUrl(engine: SearchEngineId, query: string): string {
  return SEARCH_ENGINES[engine].url.replace('%s', encodeURIComponent(query));
}

export function resolveInput(raw: string, engine: SearchEngineId, httpsFirst = true): Resolved | null {
  const input = raw.trim();
  if (!input) return null;

  const internal = INTERNAL[input.toLowerCase().replace(/\/$/, '')];
  if (internal) return { kind: 'internal', page: internal };

  // Explicit scheme.
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(input)?.[1]?.toLowerCase();
  if (scheme && !/^[^:]+:\d+(\/|$)/.test(input)) {
    try {
      const url = new URL(input);
      if (NAVIGABLE.has(url.protocol)) return { kind: 'url', url: url.href, upgraded: false };
    } catch {
      /* fall through to search */
    }
    // javascript:, data:, chrome: and friends are never navigated from the address field.
    return { kind: 'search', url: searchUrl(engine, input), query: input };
  }

  if (/\s/.test(input)) return { kind: 'search', url: searchUrl(engine, input), query: input };

  const [hostPart = ''] = input.split(/[/?#]/);
  if (LOCAL_HOST.test(hostPart) || IPV4.test(hostPart)) {
    const url = safeUrl(`http://${input}`);
    if (url) return { kind: 'url', url, upgraded: false };
  }
  if (DOMAIN.test(hostPart)) {
    const url = safeUrl(`${httpsFirst ? 'https' : 'http'}://${input}`);
    if (url) return { kind: 'url', url, upgraded: httpsFirst };
  }
  return { kind: 'search', url: searchUrl(engine, input), query: input };
}

function safeUrl(s: string): string | null {
  try {
    return new URL(s).href;
  } catch {
    return null;
  }
}

export function securityOf(url: string): SecurityState {
  if (!url) return 'none';
  if (url.startsWith('forma://')) return 'internal';
  try {
    const u = new URL(url);
    if (u.protocol === 'file:') return 'file';
    if (isLocalHost(u.hostname)) return 'local';
    if (u.protocol === 'https:') return 'secure';
    if (u.protocol === 'http:') return 'insecure';
    return 'none';
  } catch {
    return 'none';
  }
}

export function isLocalHost(hostname: string): boolean {
  return LOCAL_HOST.test(hostname) || hostname === '127.0.0.1';
}

/**
 * How a URL is shown in trusted chrome. The host is always shown in its ASCII
 * (punycode) form so look-alike Unicode domains cannot imitate another site.
 */
export function displayUrl(url: string): { host: string; rest: string } {
  if (!url) return { host: '', rest: '' };
  try {
    const u = new URL(url);
    if (u.protocol === 'file:') return { host: 'File', rest: decodeSafe(u.pathname) };
    if (u.protocol === 'about:') return { host: url, rest: '' };
    const host = u.host.replace(/^www\./, '');
    const rest = `${u.pathname === '/' ? '' : decodeSafe(u.pathname)}${u.search}`;
    return { host, rest };
  } catch {
    return { host: url, rest: '' };
  }
}

function decodeSafe(s: string): string {
  try {
    return decodeURI(s);
  } catch {
    return s;
  }
}

export function originOf(url: string): string {
  try {
    const u = new URL(url);
    return u.origin === 'null' ? u.protocol : u.origin;
  } catch {
    return '';
  }
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** Upgrade failures that justify offering the http:// version once. */
export function isUpgradeFailure(code: number): boolean {
  // ERR_CONNECTION_REFUSED, ERR_CONNECTION_CLOSED, ERR_SSL_PROTOCOL_ERROR,
  // ERR_CONNECTION_RESET, ERR_SSL_VERSION_OR_CIPHER_MISMATCH, ERR_TIMED_OUT
  return [-102, -100, -107, -101, -113, -7].includes(code);
}

export function isCertificateError(code: number): boolean {
  return code <= -200 && code > -300;
}
