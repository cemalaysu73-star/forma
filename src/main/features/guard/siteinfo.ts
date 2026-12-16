// Answers for the site-info panel and the "Clear for this site" action. Everything is read
// from state main already holds; nothing is fetched.

import type { Session } from 'electron';
import type { SiteInfoData } from '../../../shared/features/guard';
import { hostCovered, normalizeHost } from '../../../shared/features/guard';
import { originOf, securityOf } from '../../../shared/url';
import { browser } from '../../browser';
import type { Tab } from '../../tab';
import type { Net } from './net';
import { guardPrefs } from './prefs';
import { cookieAppliesTo, hostnameOf, isPrivateHost } from './policy';
import { levelFor } from './fingerprint';

async function cookiesFor(ses: Session, host: string) {
  const all = await ses.cookies.get({});
  return all.filter((c) => cookieAppliesTo(c.domain ?? '', host));
}

export async function siteInfo(tab: Tab, net: Net): Promise<SiteInfoData> {
  const url = tab.url;
  const host = hostnameOf(url);
  const ses = tab.webContents?.session ?? browser.webSession;
  const security = securityOf(url);
  const prefs = guardPrefs();
  const web = /^https?:/.test(url);
  const origin = web ? originOf(url) : '';
  const cookies = web && host ? await cookiesFor(ses, host) : [];
  const excT = web && hostCovered(host, prefs.siteExceptions.trackers);
  const excC = web && hostCovered(host, prefs.siteExceptions.cookies);
  const excH = web && hostCovered(normalizeHost(host), prefs.siteExceptions.http);
  const excF = web && hostCovered(host, prefs.siteExceptions.fingerprint);
  return {
    url,
    host,
    security,
    cert: url.startsWith('https:') && host ? net.certFor(ses, host) : null,
    cookieCount: cookies.length,
    permissions: origin ? browser.store.permissions().filter((p) => p.origin === origin) : [],
    trackerProtection: { on: prefs.trackerBlocking && !excT, excepted: excT, globallyOn: prefs.trackerBlocking },
    fingerprinting: { level: web ? levelFor(prefs, host) : prefs.fingerprinting, excepted: excF, globalLevel: prefs.fingerprinting },
    thirdPartyCookies: { blocked: prefs.thirdPartyCookies === 'block' && !excC, excepted: excC, globallyBlocking: prefs.thirdPartyCookies === 'block' },
    httpsOnly: { on: prefs.httpsOnly && !excH && !isPrivateHost(host), excepted: excH },
  };
}

/** Remove this site's cookies and its origin's stored data (local storage, IndexedDB, cache). */
export async function clearSite(tab: Tab): Promise<void> {
  const url = tab.url;
  if (!/^https?:/.test(url)) return;
  const host = hostnameOf(url);
  const ses = tab.webContents?.session ?? browser.webSession;
  for (const c of await cookiesFor(ses, host)) {
    const d = (c.domain ?? '').replace(/^\./, '');
    try {
      await ses.cookies.remove(`${c.secure ? 'https' : 'http'}://${d}${c.path ?? '/'}`, c.name);
    } catch {
      /* already gone */
    }
  }
  await ses.clearStorageData({ origin: originOf(url) });
}
