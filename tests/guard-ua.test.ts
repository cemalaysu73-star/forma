import { describe, expect, it } from 'vitest';
import { chromeBrands, chromeUserAgent, secChUa, sendsClientHints, uaProfile } from '../src/main/features/guard/ua';

describe('stable Chrome brands (Chromium GenerateBrandVersionList)', () => {
  it('matches a real Chrome 159 (measured on this machine)', () => {
    expect(chromeBrands('159.0.8154.59')).toEqual([
      { brand: 'Google Chrome', version: '159' }, { brand: 'Not/A)Brand', version: '8' }, { brand: 'Chromium', version: '159' },
    ]);
    expect(chromeBrands('159.0.8154.59', true)).toEqual([
      { brand: 'Google Chrome', version: '159.0.8154.59' }, { brand: 'Not/A)Brand', version: '8.0.0.0' }, { brand: 'Chromium', version: '159.0.8154.59' },
    ]);
    expect(secChUa(chromeBrands('159.0.8154.59'))).toBe('"Google Chrome";v="159", "Not/A)Brand";v="8", "Chromium";v="159"');
  });
  it('uses the same GREASE brand Electron 45 (Chromium 156) reports, plus Google Chrome', () => {
    expect(chromeBrands('156.0.8078.129')).toEqual([
      { brand: 'Not:A-Brand', version: '8' }, { brand: 'Chromium', version: '156' }, { brand: 'Google Chrome', version: '156' },
    ]);
  });
  it('returns nothing for a bad version', () => {
    expect(chromeBrands('')).toEqual([]);
  });
});

describe('user agent string', () => {
  it('drops app and Electron tokens and reduces the version like stable Chrome', () => {
    const electron = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) forma-browser/0.1.0 Chrome/156.0.8078.129 Electron/45.7.0 Safari/537.36';
    expect(chromeUserAgent(electron)).toBe('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36');
    const p = uaProfile(electron, '156.0.8078.129', 'win32');
    expect(p.userAgent).not.toMatch(/electron|forma/i);
    expect(p.platform).toBe('Windows');
    expect(p.secChUa).toBe('"Not:A-Brand";v="8", "Chromium";v="156", "Google Chrome";v="156"');
  });
});

describe('which requests carry client hints (secure origins, as in Chrome)', () => {
  it.each([
    ['https://example.com/', true], ['wss://x.example/', true], ['http://localhost:3000/', true], ['http://127.0.0.1/', true],
    ['http://example.com/', false], ['ftp://x/', false], ['not a url', false],
  ])('%s -> %s', (u, v) => expect(sendsClientHints(u)).toBe(v));
});
