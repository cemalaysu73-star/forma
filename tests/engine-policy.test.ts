// Engine workstream: pure network and process policy (referrer trimming, tracking-parameter
// stripping, partition names, command-line switches).
import { describe, expect, it } from 'vitest';
import { stripDecision, trimReferrer } from '../src/main/features/guard/policy';
import { DEFAULT_GUARD_PREFS, type GuardPrefs } from '../src/shared/features/guard';
import { spacePartition, WEB_PARTITION } from '../src/main/engine/partition';
import { FEATURE_SWITCHES, FORBIDDEN_SWITCHES, LAUNCH_ARGS } from '../src/main/engine/switches';
import { FORMA_FUSES } from '../src/main/engine/fuses';

const prefs = (p: Partial<GuardPrefs> = {}): GuardPrefs => ({ ...structuredClone(DEFAULT_GUARD_PREFS), ...p });

describe('trimReferrer', () => {
  it('cuts a cross-site referrer to its origin', () => {
    expect(trimReferrer('https://tracker.example/p.gif', 'https://shop.test/cart?id=42#x')).toBe('https://shop.test/');
  });
  it('leaves same-site referrers alone (subdomains included)', () => {
    expect(trimReferrer('https://cdn.shop.test/a.js', 'https://www.shop.test/cart?id=42')).toBeNull();
  });
  it('leaves an origin-only referrer as it is', () => {
    expect(trimReferrer('https://other.example/', 'https://shop.test/')).toBeNull();
  });
  it('drops an unparsable referrer and ignores empty ones', () => {
    expect(trimReferrer('https://other.example/', 'not a url')).toBe('');
    expect(trimReferrer('https://other.example/', '')).toBeNull();
  });
});

describe('stripDecision', () => {
  const url = 'https://news.example/story?id=7&utm_source=mail&fbclid=abc';
  it('cleans top-level GET navigations', () => {
    const c = stripDecision(url, 'mainFrame', 'GET', prefs());
    expect(c?.url).toBe('https://news.example/story?id=7');
    expect(c?.removed).toEqual(['utm_source', 'fbclid']);
  });
  it('never touches subresources, frames or non-GET requests', () => {
    expect(stripDecision(url, 'subFrame', 'GET', prefs())).toBeNull();
    expect(stripDecision(url, 'xhr', 'GET', prefs())).toBeNull();
    expect(stripDecision(url, 'mainFrame', 'POST', prefs())).toBeNull();
  });
  it('is off when the preference is off or the site is excepted from tracker protection', () => {
    expect(stripDecision(url, 'mainFrame', 'GET', prefs({ stripTracking: false }))).toBeNull();
    expect(stripDecision(url, 'mainFrame', 'GET', prefs({ siteExceptions: { trackers: ['news.example'], cookies: [], http: [], fingerprint: [] } }))).toBeNull();
  });
  it('does nothing to a clean address', () => {
    expect(stripDecision('https://news.example/story?id=7', 'mainFrame', 'GET', prefs())).toBeNull();
  });
});

describe('partitions', () => {
  it('isolated spaces get their own persistent partition, distinct from the shared one', () => {
    const p = spacePartition('8a1f7c2e-1b2c-4d5e-8f90-123456789abc');
    expect(p).toBe('persist:space-8a1f7c2e-1b2c-4d5e-8f90-123456789abc');
    expect(p).not.toBe(WEB_PARTITION);
    expect(p.startsWith('persist:')).toBe(true);
  });
  it('a hostile id cannot escape into another name or path', () => {
    expect(spacePartition('../../web')).toBe('persist:space-______web');
    expect(spacePartition('a:b/c\\d')).toBe('persist:space-a_b_c_d');
  });
});

describe('command-line switches', () => {
  it('enables only reviewed features, and nothing forbidden', () => {
    expect(FEATURE_SWITCHES.enable).toEqual(['OverlayScrollbar']);
    for (const f of FEATURE_SWITCHES.enable) expect(FORBIDDEN_SWITCHES.some((s) => s.toLowerCase().includes(f.toLowerCase()))).toBe(false);
    expect(LAUNCH_ARGS).toEqual(['--enable-features=OverlayScrollbar']);
  });
});

describe('fuses for the packaged build', () => {
  it('turn off every way to run the binary as something else, and turn on cookie encryption and asar integrity', () => {
    expect(FORMA_FUSES).toEqual({
      RunAsNode: false,
      EnableCookieEncryption: true,
      EnableNodeOptionsEnvironmentVariable: false,
      EnableNodeCliInspectArguments: false,
      EnableEmbeddedAsarIntegrityValidation: true,
      OnlyLoadAppFromAsar: true,
      GrantFileProtocolExtraPrivileges: false,
    });
  });
});
