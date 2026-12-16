// r6: Windows proxy settings without WPAD auto-detection (src/main/engine/proxy.ts).
import { describe, expect, it } from 'vitest';
import { parseRegQuery, proxyFromIe } from '../src/main/engine/proxy';

const REG = `
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings
    DisableCachingOfSSLPages    REG_DWORD    0x0
    IE5_UA_Backup_Flag    REG_SZ    5.0
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    proxy.corp:8080
    ProxyOverride    REG_SZ    *.corp;<local>
    EnableNegotiate    REG_DWORD    0x1
`;

describe('parseRegQuery', () => {
  it('reads DWORDs as numbers and strings as strings', () => {
    expect(parseRegQuery(REG)).toEqual({ ProxyEnable: 1, ProxyServer: 'proxy.corp:8080', ProxyOverride: '*.corp;<local>', AutoConfigURL: undefined });
  });
  it('survives empty or foreign output', () => {
    expect(parseRegQuery('')).toEqual({ ProxyEnable: undefined, ProxyServer: undefined, ProxyOverride: undefined, AutoConfigURL: undefined });
    expect(parseRegQuery('ERROR: The system was unable to find the specified registry key or value.').ProxyEnable).toBeUndefined();
  });
});

describe('proxyFromIe', () => {
  it('goes direct when nothing is configured (the WPAD search is skipped)', () => {
    expect(proxyFromIe({ ProxyEnable: 0 })).toEqual({ mode: 'direct' });
    expect(proxyFromIe({})).toEqual({ mode: 'direct' });
  });
  it('keeps a manual proxy and its bypass list', () => {
    expect(proxyFromIe(parseRegQuery(REG))).toEqual({ mode: 'fixed_servers', proxyRules: 'proxy.corp:8080', proxyBypassRules: '*.corp,<local>' });
  });
  it('ignores a proxy server that is switched off', () => {
    expect(proxyFromIe({ ProxyEnable: 0, ProxyServer: 'p:1' })).toEqual({ mode: 'direct' });
  });
  it('keeps per-scheme proxies and writes SOCKS the way Chromium wants it', () => {
    expect(proxyFromIe({ ProxyEnable: 1, ProxyServer: 'http=a:1;https=b:2;socks=c:3' })).toEqual({ mode: 'fixed_servers', proxyRules: 'http=a:1;https=b:2;socks=socks4://c:3' });
  });
  it('a configuration script (PAC) address wins over a manual proxy', () => {
    expect(proxyFromIe({ ProxyEnable: 1, ProxyServer: 'p:1', AutoConfigURL: 'http://wpad.corp/proxy.pac' })).toEqual({ mode: 'pac_script', pacScript: 'http://wpad.corp/proxy.pac' });
  });
  it('ignores a PAC value that is not a URL', () => {
    expect(proxyFromIe({ AutoConfigURL: 'javascript:alert(1)' })).toEqual({ mode: 'direct' });
  });
});
