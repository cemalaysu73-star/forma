import { describe, expect, it, vi } from 'vitest';

// fingerprint.ts imports electron and the browser core for its runtime half; the pure half is tested here.
vi.mock('electron', () => ({ ipcMain: { on: () => undefined } }));
vi.mock('../src/main/browser', () => ({ browser: {} }));

import { commonGpu, farbleSite, levelFor, newSessionSecret, siteKey } from '../src/main/features/guard/fingerprint';
import { DEFAULT_GUARD_PREFS, type GuardPrefs } from '../src/shared/features/guard';

const prefs = (over: Partial<GuardPrefs> = {}): GuardPrefs => ({ ...structuredClone(DEFAULT_GUARD_PREFS), ...over });

describe('per-session, per-site keys (HMAC-SHA256)', () => {
  it('is stable for one site within a session', () => {
    const s = newSessionSecret();
    expect(siteKey(s, 'example.com')).toBe(siteKey(s, 'example.com'));
    expect(siteKey(s, 'example.com')).toMatch(/^[0-9a-f]{64}$/);
  });
  it('differs between sites and between sessions', () => {
    const a = newSessionSecret();
    const b = newSessionSecret();
    expect(a.equals(b)).toBe(false);
    expect(siteKey(a, 'example.com')).not.toBe(siteKey(a, 'example.org'));
    expect(siteKey(a, 'example.com')).not.toBe(siteKey(b, 'example.com'));
  });
  it('matches the HMAC construction exactly (no custom primitive)', async () => {
    const { createHmac } = await import('node:crypto');
    const s = Buffer.alloc(32, 7);
    expect(siteKey(s, 'a.test')).toBe(createHmac('sha256', s).update('forma/farble/v1\0a.test').digest('hex'));
  });
});

describe('which site a frame is keyed by', () => {
  it('uses the registrable domain of the top-level origin', () => {
    expect(farbleSite('https://www.news.bbc.co.uk')).toBe('bbc.co.uk');
    expect(farbleSite('https://maps.google.com')).toBe('google.com');
    expect(farbleSite('http://127.0.0.1:8080')).toBe('127.0.0.1');
    expect(farbleSite('http://localhost:3000')).toBe('localhost');
    expect(farbleSite('https://alice.github.io')).toBe('alice.github.io'); // private suffix
  });
  it('gives no site to opaque or non-web origins (they get a one-off random key)', () => {
    expect(farbleSite('null')).toBeNull();
    expect(farbleSite('')).toBeNull();
    expect(farbleSite('chrome-error://chromewebdata')).toBeNull();
    expect(farbleSite('file://')).toBe('file:');
  });
});

describe('protection level for a site', () => {
  it('follows the global level unless the site is excepted (subdomains included)', () => {
    expect(levelFor(prefs(), 'a.example.com')).toBe('standard');
    expect(levelFor(prefs({ fingerprinting: 'strict' }), 'example.com')).toBe('strict');
    const p = prefs({ siteExceptions: { trackers: [], cookies: [], http: [], fingerprint: ['example.com'] } });
    expect(levelFor(p, 'www.example.com')).toBe('off');
    expect(levelFor(p, 'example.org')).toBe('standard');
  });
  it('is standard by default', () => {
    expect(DEFAULT_GUARD_PREFS.fingerprinting).toBe('standard');
  });
});

describe('common GPU', () => {
  it('names a widespread integrated GPU per platform, never the real one', () => {
    for (const p of ['win32', 'darwin', 'linux'] as const) {
      const g = commonGpu(p);
      expect(g.vendor).toMatch(/^Google Inc\./);
      expect(g.renderer).toMatch(/^ANGLE \(/);
    }
  });
});
