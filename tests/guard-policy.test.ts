import { describe, expect, it } from 'vitest';
import { DEFAULT_GUARD_PREFS, type GuardPrefs } from '../src/shared/features/guard';
import {
  cookieAppliesTo, cookieDecision, httpsUpgrade, isPrivateHost, isThirdParty, siteOf, trackerBlockingApplies, withException,
} from '../src/main/features/guard/policy';
import { fingerprintHex } from '../src/main/features/guard/cert';

const prefs = (over: Partial<GuardPrefs> = {}, ex: Partial<GuardPrefs['siteExceptions']> = {}): GuardPrefs => ({
  ...structuredClone(DEFAULT_GUARD_PREFS),
  ...over,
  siteExceptions: { trackers: [], cookies: [], http: [], fingerprint: [], ...ex },
});

describe('siteOf (registrable domain, public-suffix aware)', () => {
  it.each([
    ['https://www.example.com/a', 'example.com'],
    ['https://a.b.example.com', 'example.com'],
    ['https://news.bbc.co.uk', 'bbc.co.uk'],
    ['https://a.example.co.uk', 'example.co.uk'],
    ['https://alice.github.io', 'alice.github.io'], // private suffix: separate sites
    ['https://bob.github.io', 'bob.github.io'],
    ['https://x.blogspot.com', 'x.blogspot.com'],
    ['https://example.com.au', 'example.com.au'],
    ['http://localhost:3000', 'localhost'],
    ['http://127.0.0.1:8080', '127.0.0.1'],
    ['https://münchen.de', 'xn--mnchen-3ya.de'],
    ['https://EXAMPLE.COM', 'example.com'],
  ])('%s -> %s', (url, site) => {
    expect(siteOf(url)).toBe(site);
  });
});

describe('isThirdParty', () => {
  it('compares registrable domains, ignoring scheme, port and subdomain', () => {
    expect(isThirdParty('https://cdn.example.com/x.js', 'https://www.example.com/')).toBe(false);
    expect(isThirdParty('http://example.com:8080/x', 'https://example.com/')).toBe(false);
    expect(isThirdParty('https://tracker.net/p.gif', 'https://example.com/')).toBe(true);
    expect(isThirdParty('https://example.org/', 'https://example.com/')).toBe(true);
  });
  it('treats lookalikes as different sites', () => {
    expect(isThirdParty('https://example.com.evil.net/', 'https://example.com/')).toBe(true);
    expect(isThirdParty('https://notexample.com/', 'https://example.com/')).toBe(true);
    expect(isThirdParty('https://example.com@evil.net/', 'https://example.com/')).toBe(true); // the host is evil.net
  });
  it('separates users of a shared suffix', () => {
    expect(isThirdParty('https://bob.github.io/', 'https://alice.github.io/')).toBe(true);
  });
  it('fails open (first party) when there is no web top-level context', () => {
    expect(isThirdParty('https://a.com/', '')).toBe(false);
    expect(isThirdParty('https://a.com/', 'file:///C:/x.html')).toBe(false);
    expect(isThirdParty('data:text/plain,x', 'https://b.com/')).toBe(false);
  });
});

describe('cookieDecision', () => {
  const top = 'https://example.com/page';
  const base = { topUrl: top, resourceType: 'image' };
  it('strips cookies on third-party subresources and frames by default', () => {
    expect(cookieDecision({ ...base, requestUrl: 'https://ads.tracker.net/p.gif' }, prefs())).toBe('strip');
    expect(cookieDecision({ ...base, resourceType: 'subFrame', requestUrl: 'https://widget.other.com/' }, prefs())).toBe('strip');
    expect(cookieDecision({ ...base, resourceType: 'xhr', requestUrl: 'https://api.other.com/' }, prefs())).toBe('strip');
  });
  it('never strips first-party requests', () => {
    expect(cookieDecision({ ...base, requestUrl: 'https://static.example.com/a.png' }, prefs())).toBe('allow');
    expect(cookieDecision({ ...base, resourceType: 'xhr', requestUrl: 'https://example.com/api' }, prefs())).toBe('allow');
  });
  it('never strips top-level navigations, so logins and redirects keep working', () => {
    expect(cookieDecision({ ...base, resourceType: 'mainFrame', requestUrl: 'https://accounts.other.com/login' }, prefs())).toBe('allow');
  });
  it('honours the global setting and per-site exceptions (keyed by the top-level site)', () => {
    expect(cookieDecision({ ...base, requestUrl: 'https://t.net/' }, prefs({ thirdPartyCookies: 'allow' }))).toBe('allow');
    expect(cookieDecision({ ...base, requestUrl: 'https://t.net/' }, prefs({}, { cookies: ['example.com'] }))).toBe('allow');
    // the exception belongs to the page the user is on, not to the third party
    expect(cookieDecision({ ...base, requestUrl: 'https://t.net/' }, prefs({}, { cookies: ['t.net'] }))).toBe('strip');
    expect(cookieDecision({ ...base, topUrl: 'https://app.example.com/', requestUrl: 'https://t.net/' }, prefs({}, { cookies: ['example.com'] }))).toBe('allow');
    expect(cookieDecision({ ...base, topUrl: 'https://notexample.com/', requestUrl: 'https://t.net/' }, prefs({}, { cookies: ['example.com'] }))).toBe('strip');
  });
});

describe('trackerBlockingApplies', () => {
  it('applies to subresources of web pages only, and respects the switch and exceptions', () => {
    expect(trackerBlockingApplies('https://example.com/', 'script', prefs())).toBe(true);
    expect(trackerBlockingApplies('https://example.com/', 'mainFrame', prefs())).toBe(false);
    expect(trackerBlockingApplies('https://example.com/', 'script', prefs({ trackerBlocking: false }))).toBe(false);
    expect(trackerBlockingApplies('https://example.com/', 'script', prefs({}, { trackers: ['example.com'] }))).toBe(false);
    expect(trackerBlockingApplies('https://shop.example.com/', 'script', prefs({}, { trackers: ['example.com'] }))).toBe(false);
    expect(trackerBlockingApplies('file:///x.html', 'script', prefs())).toBe(false);
    expect(trackerBlockingApplies('', 'script', prefs())).toBe(false);
  });
});

describe('httpsUpgrade (HTTPS-Only)', () => {
  const on = prefs({ httpsOnly: true });
  it('is off unless enabled', () => {
    expect(httpsUpgrade('http://example.com/', 'mainFrame', prefs())).toBeNull();
  });
  it('upgrades http frames to https on the default port and keeps path and query', () => {
    expect(httpsUpgrade('http://example.com/a?b=1#c', 'mainFrame', on)).toBe('https://example.com/a?b=1#c');
    expect(httpsUpgrade('http://example.com:80/', 'subFrame', on)).toBe('https://example.com/');
  });
  it('leaves other resource types, https, and non-default ports alone', () => {
    expect(httpsUpgrade('http://example.com/x.js', 'script', on)).toBeNull();
    expect(httpsUpgrade('https://example.com/', 'mainFrame', on)).toBeNull();
    expect(httpsUpgrade('http://example.com:8080/', 'mainFrame', on)).toBeNull();
    expect(httpsUpgrade('ws://example.com/', 'webSocket', on)).toBeNull();
  });
  it('never upgrades local or private hosts', () => {
    for (const h of ['localhost', 'dev.localhost', '127.0.0.1', '192.168.1.5', '10.0.0.2', '172.16.4.4', 'nas.local', 'printer', '[::1]', 'x.test']) {
      expect(httpsUpgrade(`http://${h}/`, 'mainFrame', on)).toBeNull();
    }
    expect(httpsUpgrade('http://172.32.0.1/', 'mainFrame', on)).not.toBeNull(); // 172.32 is public space
  });
  it('honours per-site exceptions, including subdomains', () => {
    const p = prefs({ httpsOnly: true }, { http: ['legacy.example.com'] });
    expect(httpsUpgrade('http://legacy.example.com/', 'mainFrame', p)).toBeNull();
    expect(httpsUpgrade('http://x.legacy.example.com/', 'mainFrame', p)).toBeNull();
    expect(httpsUpgrade('http://example.com/', 'mainFrame', p)).not.toBeNull();
  });
  it('does not mistake userinfo for the host', () => {
    expect(httpsUpgrade('http://localhost@evil.com/', 'mainFrame', on)).toBe('https://localhost@evil.com/');
  });
});

describe('isPrivateHost', () => {
  it('classifies', () => {
    expect(isPrivateHost('example.com')).toBe(false);
    expect(isPrivateHost('8.8.8.8')).toBe(false);
    expect(isPrivateHost('169.254.1.1')).toBe(true);
    expect(isPrivateHost('')).toBe(true);
  });
});

describe('exceptions and cookie scoping helpers', () => {
  it('withException adds, de-duplicates, normalises and removes', () => {
    let l: string[] = [];
    l = withException(l, 'WWW.Example.com', true);
    l = withException(l, 'example.com', true);
    expect(l).toEqual(['example.com']);
    expect(withException(l, 'example.com', false)).toEqual([]);
  });
  it('cookieAppliesTo matches Domain attributes the way a cookie jar does', () => {
    expect(cookieAppliesTo('.example.com', 'www.example.com')).toBe(true);
    expect(cookieAppliesTo('example.com', 'example.com')).toBe(true);
    expect(cookieAppliesTo('.example.com', 'notexample.com')).toBe(false);
    expect(cookieAppliesTo('www.example.com', 'example.com')).toBe(false);
  });
  it('fingerprintHex turns Electron sha256/base64 into colon hex', () => {
    expect(fingerprintHex('sha256/AAECAw==')).toBe('00:01:02:03');
    expect(fingerprintHex('weird')).toBe('weird');
  });
});
