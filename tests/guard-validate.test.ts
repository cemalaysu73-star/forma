import { describe, expect, it } from 'vitest';
import { isCommand, isQuery } from '../src/shared/commands';
import {
  DEFAULT_GUARD_PREFS, hostCovered, isValidHost, normalizeGuardPrefs, normalizeHost, validGuardPatch,
} from '../src/shared/features/guard';

describe('guard commands are validated at the IPC boundary', () => {
  it('accepts well-formed commands', () => {
    expect(isCommand({ type: 'guard.set', patch: { trackerBlocking: false } })).toBe(true);
    expect(isCommand({ type: 'guard.set', patch: { clearOnExit: { history: true, siteData: false, cache: false } } })).toBe(true);
    expect(isCommand({ type: 'guard.site', host: 'example.com', what: 'trackers', allow: true })).toBe(true);
    expect(isCommand({ type: 'guard.updateLists' })).toBe(true);
    expect(isCommand({ type: 'guard.authRespond', id: 'abc', username: 'u', password: 'p' })).toBe(true);
    expect(isCommand({ type: 'guard.authRespond', id: 'abc', cancel: true })).toBe(true);
    expect(isCommand({ type: 'guard.capturePick', id: 'abc', sourceId: 'screen:0:0', audio: false })).toBe(true);
    expect(isCommand({ type: 'guard.uiReady', ready: true })).toBe(true);
    expect(isQuery({ type: 'guard.siteInfo', tabId: 't1' })).toBe(true);
  });

  it('rejects unknown keys, wrong types, empty or oversized values', () => {
    expect(isCommand({ type: 'guard.set', patch: {} })).toBe(false);
    expect(isCommand({ type: 'guard.set', patch: { nope: true } })).toBe(false);
    expect(isCommand({ type: 'guard.set', patch: { siteExceptions: { trackers: ['evil.com'], cookies: [], http: [] } } })).toBe(false);
    expect(isCommand({ type: 'guard.set', patch: { dohMode: 'always' } })).toBe(false);
    expect(isCommand({ type: 'guard.set', patch: { dohProvider: 'http://evil.example/dns' } })).toBe(false); // providers are a fixed list
    expect(isCommand({ type: 'guard.set', patch: { trackerBlocking: 'yes' } })).toBe(false);
    expect(isCommand({ type: 'guard.set', patch: { clearOnExit: { history: true } } })).toBe(false);
    expect(isCommand({ type: 'guard.set', patch: { clearOnExit: { history: true, siteData: true, cache: true, extra: 1 } } })).toBe(false);
    expect(isCommand({ type: 'guard.set', patch: { constructor: true } })).toBe(false);
    expect(isCommand({ type: 'guard.site', host: '', what: 'trackers', allow: true })).toBe(false);
    expect(isCommand({ type: 'guard.site', host: 'a b', what: 'trackers', allow: true })).toBe(false);
    expect(isCommand({ type: 'guard.site', host: 'https://example.com/', what: 'trackers', allow: true })).toBe(false);
    expect(isCommand({ type: 'guard.site', host: 'example.com', what: 'everything', allow: true })).toBe(false);
    expect(isCommand({ type: 'guard.authRespond', id: 'abc', password: 'x'.repeat(2000) })).toBe(false);
    expect(isCommand({ type: 'guard.authRespond', id: 'abc', extra: 1 })).toBe(false);
    expect(isCommand({ type: 'guard.capturePick', id: 'abc', sourceId: 5 })).toBe(false);
    expect(isCommand({ type: 'guard.clearSite' })).toBe(false);
    expect(isQuery({ type: 'guard.siteInfo' })).toBe(false);
    expect(isQuery({ type: 'guard.nope' })).toBe(false);
  });

  it('validGuardPatch refuses prototype-ish keys and non-objects', () => {
    expect(validGuardPatch(JSON.parse('{"__proto__": {"gpc": false}}'))).toBe(false);
    expect(validGuardPatch(null)).toBe(false);
    expect(validGuardPatch([])).toBe(false);
  });
});

describe('persisted prefs are coerced, never trusted', () => {
  it('falls back to defaults for junk', () => {
    expect(normalizeGuardPrefs(null)).toEqual(DEFAULT_GUARD_PREFS);
    expect(normalizeGuardPrefs('x')).toEqual(DEFAULT_GUARD_PREFS);
    expect(normalizeGuardPrefs({ trackerBlocking: 'maybe', dohMode: 'x', thirdPartyCookies: 3 })).toEqual(DEFAULT_GUARD_PREFS);
  });
  it('keeps valid fields and cleans exception lists', () => {
    const p = normalizeGuardPrefs({
      gpc: false,
      dohMode: 'secure',
      dohProvider: 'quad9',
      siteExceptions: { trackers: ['WWW.Example.com', 'example.com', 'bad host', 42, 'a.b.c'], cookies: 'nope', http: [] },
    });
    expect(p.gpc).toBe(false);
    expect(p.dohMode).toBe('secure');
    expect(p.dohProvider).toBe('quad9');
    expect(p.siteExceptions.trackers).toEqual(['example.com', 'a.b.c']);
    expect(p.siteExceptions.cookies).toEqual([]);
  });
  it('defaults are the private choice, except what costs a third-party connection', () => {
    expect(DEFAULT_GUARD_PREFS.trackerBlocking).toBe(true);
    expect(DEFAULT_GUARD_PREFS.thirdPartyCookies).toBe('block');
    expect(DEFAULT_GUARD_PREFS.gpc).toBe(true);
    expect(DEFAULT_GUARD_PREFS.dohMode).toBe('off');
  });
});

describe('host helpers', () => {
  it('normalises and validates', () => {
    expect(normalizeHost(' WWW.Example.COM. ')).toBe('example.com');
    expect(normalizeHost('example.com:8443')).toBe('example.com');
    expect(isValidHost('example.com')).toBe(true);
    expect(isValidHost('[::1]')).toBe(true);
    expect(isValidHost('münchen.de')).toBe(true);
    expect(isValidHost('a/b')).toBe(false);
    expect(isValidHost('exa mple.com')).toBe(false);
    expect(isValidHost('x'.repeat(300))).toBe(false);
  });
  it('hostCovered matches the host and its subdomains only', () => {
    expect(hostCovered('example.com', ['example.com'])).toBe(true);
    expect(hostCovered('www.example.com', ['example.com'])).toBe(true);
    expect(hostCovered('a.b.example.com', ['example.com'])).toBe(true);
    expect(hostCovered('notexample.com', ['example.com'])).toBe(false);
    expect(hostCovered('example.com', ['a.example.com'])).toBe(false);
  });
});
