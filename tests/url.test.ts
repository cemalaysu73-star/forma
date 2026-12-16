import { describe, expect, it } from 'vitest';
import {
  displayUrl,
  hostOf,
  isCertificateError,
  isLocalHost,
  isUpgradeFailure,
  originOf,
  resolveInput,
  searchUrl,
  securityOf,
} from '../src/shared/url';

const resolve = (s: string, httpsFirst = true) => resolveInput(s, 'duckduckgo', httpsFirst);

describe('resolveInput', () => {
  it('returns null for empty input', () => {
    expect(resolve('')).toBeNull();
    expect(resolve('   ')).toBeNull();
  });

  it('upgrades a bare domain to https', () => {
    expect(resolve('example.com')).toEqual({ kind: 'url', url: 'https://example.com/', upgraded: true });
  });

  it('keeps path, query and fragment on a bare domain', () => {
    expect(resolve('example.com/a/b?x=1#top')).toEqual({
      kind: 'url',
      url: 'https://example.com/a/b?x=1#top',
      upgraded: true,
    });
  });

  it('uses http for a bare domain when HTTPS-first is off', () => {
    expect(resolve('example.com', false)).toEqual({ kind: 'url', url: 'http://example.com/', upgraded: false });
  });

  it('keeps an explicit scheme as typed', () => {
    expect(resolve('http://example.com')).toEqual({ kind: 'url', url: 'http://example.com/', upgraded: false });
    expect(resolve('https://example.com/x')).toEqual({ kind: 'url', url: 'https://example.com/x', upgraded: false });
  });

  it('treats localhost:3000 as http, not as a scheme', () => {
    expect(resolve('localhost:3000')).toEqual({ kind: 'url', url: 'http://localhost:3000/', upgraded: false });
    expect(resolve('localhost:3000/app')).toEqual({ kind: 'url', url: 'http://localhost:3000/app', upgraded: false });
  });

  it('treats a private IPv4 with a port as http', () => {
    expect(resolve('192.168.1.10:8080')).toEqual({ kind: 'url', url: 'http://192.168.1.10:8080/', upgraded: false });
  });

  it('treats .test hosts as local http', () => {
    expect(resolve('foo.test')).toEqual({ kind: 'url', url: 'http://foo.test/', upgraded: false });
  });

  it('searches for words with spaces', () => {
    expect(resolve('best coffee in istanbul')).toEqual({
      kind: 'search',
      url: 'https://duckduckgo.com/?q=best%20coffee%20in%20istanbul',
      query: 'best coffee in istanbul',
    });
  });

  it('searches for a single word that is not a host', () => {
    expect(resolve('weather')).toMatchObject({ kind: 'search', query: 'weather' });
  });

  it('never navigates javascript: from the address field', () => {
    const r = resolve('javascript:alert(1)');
    expect(r?.kind).toBe('search');
    expect(r?.kind === 'search' && r.url.startsWith('https://duckduckgo.com/')).toBe(true);
  });

  it('never navigates data: or chrome: from the address field', () => {
    expect(resolve('data:text/html,<h1>x</h1>')?.kind).toBe('search');
    expect(resolve('chrome://settings')?.kind).toBe('search');
    expect(resolve('devtools://devtools/bundled/inspector.html')?.kind).toBe('search');
  });

  it('maps forma:// internal pages', () => {
    expect(resolve('forma://settings')).toEqual({ kind: 'internal', page: 'settings' });
    expect(resolve('forma://history/')).toEqual({ kind: 'internal', page: 'history' });
    expect(resolve('FORMA://Downloads')).toEqual({ kind: 'internal', page: 'downloads' });
  });

  it('does not treat other forma:// pages as navigable', () => {
    expect(resolve('forma://nope')?.kind).toBe('search');
  });

  it('accepts file: URLs', () => {
    expect(resolve('file:///C:/x')).toEqual({ kind: 'url', url: 'file:///C:/x', upgraded: false });
  });

  it('uses the chosen search engine', () => {
    expect(resolveInput('cats', 'brave')).toMatchObject({
      kind: 'search',
      url: 'https://search.brave.com/search?q=cats',
    });
  });
});

describe('searchUrl', () => {
  it('percent-encodes the query', () => {
    expect(searchUrl('duckduckgo', 'a&b=c d')).toBe('https://duckduckgo.com/?q=a%26b%3Dc%20d');
  });
});

describe('securityOf', () => {
  it('classifies URLs', () => {
    expect(securityOf('https://example.com/')).toBe('secure');
    expect(securityOf('http://example.com/')).toBe('insecure');
    expect(securityOf('http://localhost:3000/')).toBe('local');
    expect(securityOf('http://127.0.0.1:8080/')).toBe('local');
    expect(securityOf('http://foo.test/')).toBe('local');
    expect(securityOf('file:///C:/x')).toBe('file');
    expect(securityOf('forma://settings')).toBe('internal');
    expect(securityOf('')).toBe('none');
    expect(securityOf('not a url')).toBe('none');
    expect(securityOf('about:blank')).toBe('none');
  });
});

describe('isLocalHost', () => {
  it('recognises loopback and development names', () => {
    expect(isLocalHost('localhost')).toBe(true);
    expect(isLocalHost('127.0.0.1')).toBe(true);
    expect(isLocalHost('app.localhost')).toBe(true);
    expect(isLocalHost('example.com')).toBe(false);
  });
});

describe('displayUrl', () => {
  it('strips www and hides a lone slash path', () => {
    expect(displayUrl('https://www.example.com/')).toEqual({ host: 'example.com', rest: '' });
  });

  it('keeps path and query', () => {
    expect(displayUrl('https://example.com/docs/page?q=1')).toEqual({ host: 'example.com', rest: '/docs/page?q=1' });
  });

  it('shows Unicode hosts as ASCII punycode', () => {
    const { host } = displayUrl('https://münchen.de/');
    expect(host).toBe('xn--mnchen-3ya.de');
    expect(host).toMatch(/^[\x20-\x7e]+$/);
  });

  it('shows a look-alike host (Cyrillic а) in punycode', () => {
    const { host } = displayUrl('https://аpple.com/');
    expect(host.startsWith('xn--')).toBe(true);
    expect(host).not.toContain('apple.com');
  });

  it('labels file URLs', () => {
    expect(displayUrl('file:///C:/Users/x/a.html')).toEqual({ host: 'File', rest: '/C:/Users/x/a.html' });
  });

  it('returns empty parts for an empty string', () => {
    expect(displayUrl('')).toEqual({ host: '', rest: '' });
  });
});

describe('originOf and hostOf', () => {
  it('extracts origin and host', () => {
    expect(originOf('https://www.example.com/a?b')).toBe('https://www.example.com');
    expect(hostOf('https://www.example.com/a')).toBe('example.com');
    expect(originOf('nonsense')).toBe('');
    expect(hostOf('nonsense')).toBe('');
  });
});

describe('error classification', () => {
  it('flags failures that justify offering http once', () => {
    for (const code of [-102, -100, -107, -101, -113, -7]) expect(isUpgradeFailure(code)).toBe(true);
    for (const code of [-3, -105, -200, -202, 0]) expect(isUpgradeFailure(code)).toBe(false);
  });

  it('flags certificate errors', () => {
    expect(isCertificateError(-200)).toBe(true);
    expect(isCertificateError(-202)).toBe(true);
    expect(isCertificateError(-299)).toBe(true);
    expect(isCertificateError(-199)).toBe(false);
    expect(isCertificateError(-300)).toBe(false);
    expect(isCertificateError(-102)).toBe(false);
  });
});
