import { describe, expect, it } from 'vitest';
import type { EnvRule } from '../src/shared/features/flow';
import { cleanRules, envFor, matchesPattern, normalizePattern, parsePattern, patternProblem } from '../src/shared/features/flow-env';

const rule = (pattern: string, env: EnvRule['env'], id = pattern): EnvRule => ({ id, pattern, env });
const env = (url: string, rules: EnvRule[] = []) => envFor(url, rules)?.env ?? null;

describe('default rules', () => {
  it('label loopback and reserved development names as local', () => {
    for (const url of [
      'http://localhost:3000/', 'http://localhost', 'https://localhost:8443/a?b=1', 'http://127.0.0.1:5173',
      'http://[::1]:8080/', 'http://app.localhost:3000', 'https://shop.test/', 'http://a.b.test', 'http://printer.local/',
    ]) expect([url, env(url)]).toEqual([url, 'local']);
  });

  it('leave ordinary sites unlabelled', () => {
    for (const url of ['https://example.com/', 'https://localhost.example.com/', 'https://notlocalhost/', 'https://latest.dev/', 'https://test.com/', 'http://192.168.1.20:3000/']) {
      expect([url, env(url)]).toEqual([url, null]);
    }
  });

  it('ignore anything that is not http(s)', () => {
    for (const url of ['file:///C:/a.html', 'forma://settings', 'about:blank', 'data:text/html,hi', 'not a url', '']) {
      expect(env(url, [rule('*', 'production')])).toBeNull();
    }
  });

  it('report whether the rule that matched is a built-in', () => {
    expect(envFor('http://localhost:1', [])?.builtin).toBe(true);
    expect(envFor('http://x.com', [rule('x.com', 'staging')])?.builtin).toBe(false);
  });
});

describe('user rules', () => {
  it('match hosts exactly and with wildcards', () => {
    const rules = [rule('staging.acme.com', 'staging'), rule('*.acme.dev', 'development'), rule('acme.com', 'production')];
    expect(env('https://staging.acme.com/x', rules)).toBe('staging');
    expect(env('https://pr-42.acme.dev/', rules)).toBe('development');
    expect(env('https://a.b.acme.dev/', rules)).toBe('development');
    expect(env('https://acme.dev/', rules)).toBeNull(); // *.acme.dev is subdomains only
    expect(env('https://acme.com/', rules)).toBe('production');
    expect(env('https://www.acme.com/', rules)).toBeNull();
    expect(env('https://evilacme.com/', rules)).toBeNull();
  });

  it('are case-insensitive', () => {
    expect(env('https://STAGING.Acme.com/', [rule('Staging.ACME.com', 'staging')])).toBe('staging');
  });

  it('match by scheme', () => {
    const r = [rule('https://acme.com', 'production')];
    expect(env('https://acme.com/', r)).toBe('production');
    expect(env('http://acme.com/', r)).toBeNull();
  });

  it('match by port, including default ports', () => {
    const r = [rule('localhost:8080', 'staging'), rule('acme.com:443', 'production'), rule('acme.com:8443', 'development')];
    expect(env('http://localhost:8080/', r)).toBe('staging');
    expect(env('http://localhost:3000/', r)).toBe('local'); // falls through to the built-in
    expect(env('https://acme.com/', r)).toBe('production');
    expect(env('https://acme.com:8443/', r)).toBe('development');
    expect(env('http://acme.com/', r)).toBeNull();
  });

  it('match a path prefix at a segment boundary', () => {
    const r = [rule('acme.com/admin', 'production'), rule('acme.com/blog*', 'staging')];
    expect(env('https://acme.com/admin', r)).toBe('production');
    expect(env('https://acme.com/admin/users?x=1', r)).toBe('production');
    expect(env('https://acme.com/administrator', r)).toBeNull();
    expect(env('https://acme.com/blogger', r)).toBe('staging');
    expect(env('https://acme.com/', r)).toBeNull();
  });

  it('take precedence over the defaults and between each other in order', () => {
    expect(env('http://localhost:3000/', [rule('localhost', 'development')])).toBe('development');
    const r = [rule('*.acme.com', 'staging', 'a'), rule('app.acme.com', 'production', 'b')];
    expect(env('https://app.acme.com/', r)).toBe('staging'); // first match wins
  });

  it('allow a catch-all', () => {
    expect(env('https://anything.org/', [rule('https://*', 'production')])).toBe('production');
    expect(env('http://anything.org/', [rule('https://*', 'production')])).toBeNull();
  });
});

describe('parsePattern', () => {
  it('reads the parts', () => {
    expect(parsePattern('https://*.acme.com:8443/admin')).toEqual({ scheme: 'https', host: '*.acme.com', port: '8443', path: '/admin' });
    expect(parsePattern('localhost')).toEqual({ scheme: null, host: 'localhost', port: null, path: null });
    expect(parsePattern('[::1]:3000')).toEqual({ scheme: null, host: '[::1]', port: '3000', path: null });
    expect(parsePattern('acme.com:*')?.port).toBeNull();
    expect(parsePattern('acme.com/')?.path).toBeNull();
  });

  it('rejects what is not a pattern', () => {
    for (const bad of ['', '  ', 'a b', 'ftp://x.com', 'acme.com?x=1', 'acme.com#top', 'acme..com', '.acme.com', 'acme.com:99999', 'x'.repeat(130), '://x', '[::1', 'ac me.com']) {
      expect([bad, parsePattern(bad)]).toEqual([bad, null]);
    }
  });

  it('normalises for storage', () => {
    expect(normalizePattern('  HTTPS://Staging.Acme.com/ ')).toBe('https://staging.acme.com');
    expect(normalizePattern('nope nope')).toBeNull();
  });

  it('explains problems in words', () => {
    expect(patternProblem('')).toMatch(/host/);
    expect(patternProblem('a b')).toMatch(/Spaces/);
    expect(patternProblem('a.com?x')).toMatch(/query/);
    expect(patternProblem('ftp://a')).toMatch(/Use a host/);
    expect(patternProblem('*.acme.com')).toBeNull();
  });
});

describe('cleanRules', () => {
  it('drops invalid and duplicate-id rules, normalises, and caps', () => {
    const out = cleanRules([
      rule('OK.com', 'staging', '1'), rule('bad pattern', 'staging', '2'), rule('dup.com', 'staging', '1'), rule('b.com', 'local', '3'),
    ]);
    expect(out.map((r) => r.pattern)).toEqual(['ok.com', 'b.com']);
    expect(cleanRules(Array.from({ length: 100 }, (_, i) => rule(`h${i}.com`, 'local', String(i))), 10)).toHaveLength(10);
  });

  it('matchesPattern ignores an unparseable pattern instead of throwing', () => {
    expect(matchesPattern('a b', new URL('http://a/'))).toBe(false);
  });
});
