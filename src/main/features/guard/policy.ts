// Pure decisions for the network layer: who is third party, whether to strip cookies, whether
// to upgrade to https. No Electron imports, so every rule here is unit-tested.
//
// "Site" means registrable domain (eTLD+1) from the Public Suffix List as bundled in
// tldts-experimental, with private suffixes enabled (so alice.github.io and bob.github.io are
// different sites, as are two blogspot.com blogs). IP addresses and single-label hosts such as
// "localhost" are their own site. Same-site is by registrable domain only, not scheme or port.

import { parse } from 'tldts-experimental';
import { hostCovered, normalizeHost, type GuardPrefs } from '../../../shared/features/guard';
import { cleanUrl, type Cleaned } from '../../../shared/cleanurl';

const OPTS = { allowPrivateDomains: true } as const;

/** The registrable domain of a host or URL, or the host itself for IPs and single-label names. */
export function siteOf(hostOrUrl: string): string {
  const host = hostnameOf(hostOrUrl);
  if (!host) return '';
  return parse(host, OPTS).domain || host;
}

/** Lowercase ASCII (punycode) hostname of a URL or bare host; '' if there is none. */
export function hostnameOf(hostOrUrl: string): string {
  try {
    return new URL(hostOrUrl.includes('://') ? hostOrUrl : `http://${hostOrUrl}`).hostname.toLowerCase();
  } catch {
    return (parse(hostOrUrl, OPTS).hostname ?? '').toLowerCase();
  }
}

const isWeb = (url: string): boolean => /^(https?|wss?):\/\//i.test(url);

/**
 * Is `requestUrl` third party relative to the page it is loaded for (`topUrl`, the top-level
 * document)? Unknown context (no top-level web page) is treated as first party: failing open
 * here only means "do not strip", never "break a first-party load".
 */
export function isThirdParty(requestUrl: string, topUrl: string): boolean {
  if (!isWeb(requestUrl) || !isWeb(topUrl)) return false;
  const a = siteOf(requestUrl);
  const b = siteOf(topUrl);
  return !!a && !!b && a !== b;
}

/** Top-level navigations are the site the user chose to visit: never "third party". */
export type ResourceKind = string;

export interface CookieContext {
  requestUrl: string;
  topUrl: string;
  resourceType: ResourceKind;
}

/** 'strip' means: send no Cookie header and accept no Set-Cookie for this request. */
export function cookieDecision(ctx: CookieContext, prefs: GuardPrefs): 'allow' | 'strip' {
  if (prefs.thirdPartyCookies !== 'block') return 'allow';
  if (ctx.resourceType === 'mainFrame') return 'allow';
  if (!isThirdParty(ctx.requestUrl, ctx.topUrl)) return 'allow';
  const topHost = hostnameOf(ctx.topUrl);
  if (hostCovered(topHost, prefs.siteExceptions.cookies)) return 'allow';
  return 'strip';
}

/** Tracker blocking applies to subresources and frames, never to the page the user navigated to. */
export function trackerBlockingApplies(topUrl: string, resourceType: ResourceKind, prefs: GuardPrefs): boolean {
  if (!prefs.trackerBlocking || resourceType === 'mainFrame') return false;
  if (!isWeb(topUrl)) return false;
  return !hostCovered(hostnameOf(topUrl), prefs.siteExceptions.trackers);
}

const PRIVATE_V4 = /^(?:10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|0\.)/;

/** Hosts that never have a public certificate: HTTPS-Only does not apply to them. */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.test') || h.endsWith('.lan')) return true;
  if (PRIVATE_V4.test(h)) return true;
  if (h.includes(':')) return h === '::1' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd'); // IPv6 literal
  return !h.includes('.'); // single-label intranet names
}

/**
 * The https:// URL to redirect to, or null to leave the request alone. Only frames are
 * upgraded (subresources on https pages are already handled by Chromium's mixed-content
 * rules), only the default port (an explicit :8080 is left as written), and never private
 * hosts or hosts the user excepted.
 */
export function httpsUpgrade(url: string, resourceType: ResourceKind, prefs: GuardPrefs): string | null {
  if (!prefs.httpsOnly) return null;
  if (resourceType !== 'mainFrame' && resourceType !== 'subFrame') return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:') return null;
  if (u.port && u.port !== '80') return null;
  if (isPrivateHost(u.hostname)) return null;
  if (hostCovered(normalizeHost(u.hostname), prefs.siteExceptions.http)) return null;
  u.protocol = 'https:';
  u.port = '';
  return u.href;
}

/**
 * The clean address to redirect a request to, or null to leave it alone. Only top-level GET
 * navigations (a frame inside a page is the page's business, and a POST must not be replayed
 * as a GET), only when the preference is on and the target site is not excepted from tracker
 * protection, and only when there is something to remove.
 */
export function stripDecision(url: string, resourceType: ResourceKind, method: string, prefs: GuardPrefs): Cleaned | null {
  if (!prefs.stripTracking || resourceType !== 'mainFrame' || method.toUpperCase() !== 'GET') return null;
  if (hostCovered(hostnameOf(url), prefs.siteExceptions.trackers)) return null;
  const c = cleanUrl(url);
  return c.removed.length && c.url !== url ? c : null;
}

/**
 * The Referer header to send instead, or null to leave it. A request to another site gets at most
 * the referring page's origin ("https://a.example/"), never its path or query, whatever referrer
 * policy the page asked for; that is Chromium's default (strict-origin-when-cross-origin) made a
 * floor. Same-site requests are left alone. An unparsable referrer is dropped.
 */
export function trimReferrer(requestUrl: string, referrer: string): string | null {
  if (!referrer) return null;
  let r: URL;
  try {
    r = new URL(referrer);
  } catch {
    return '';
  }
  if (r.protocol !== 'http:' && r.protocol !== 'https:') return null;
  if (!isThirdParty(requestUrl, referrer)) return null;
  const origin = `${r.origin}/`;
  return referrer === origin ? null : origin;
}

/** Add or remove a host in an exception list (normalised, de-duplicated, bounded). */
export function withException(list: readonly string[], host: string, present: boolean): string[] {
  const h = normalizeHost(host);
  const rest = list.filter((x) => x !== h);
  return present ? [...rest, h].slice(-500) : rest;
}

/** Does a cookie with this Domain attribute get sent to `host`? */
export function cookieAppliesTo(cookieDomain: string, host: string): boolean {
  const d = cookieDomain.replace(/^\./, '').toLowerCase();
  const h = host.toLowerCase();
  return !!d && (h === d || h.endsWith(`.${d}`));
}
