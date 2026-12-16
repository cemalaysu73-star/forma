// Proxy configuration on Windows without WPAD auto-detection (r6, lightness and hardening).
//
// Measured on the owner's machine (16 Dec 2026): with Electron's default proxy mode ('system')
// the first request of every run waits ~1.1 s while Chromium runs Windows proxy auto-detection
// (WPAD: a DHCP and DNS search for a "wpad" server), which then answers DIRECT. With no proxy
// lookup the first page commits ~0.9 s earlier. WPAD is also a known attack path: anyone on the
// same network who answers the search can route the browser's traffic through their proxy.
//
// So on Windows FORMA reads the user's proxy settings itself and keeps everything except
// auto-detection: a manual proxy (with its bypass list) and a configuration script address
// (PAC URL) are honoured exactly; with neither, connections go direct. Settings > Connection
// can turn auto-detection back on (guard pref `proxyAutoDetect`), which restores 'system'.
// Other platforms keep 'system'. The parser below is pure (tests/engine-proxy.test.ts).

export interface IeProxySettings {
  ProxyEnable?: number;
  ProxyServer?: string;
  ProxyOverride?: string;
  AutoConfigURL?: string;
}

/** The shape Electron's session.setProxy accepts (the subset FORMA uses). */
export type ProxyChoice =
  | { mode: 'system' }
  | { mode: 'direct' }
  | { mode: 'pac_script'; pacScript: string }
  | { mode: 'fixed_servers'; proxyRules: string; proxyBypassRules?: string };

/** Values of `reg query <key>` output, by name (REG_DWORD as numbers, REG_SZ as strings). */
export function parseRegQuery(out: string): IeProxySettings {
  const res: Record<string, string | number> = {};
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s+(\S+)\s+(REG_DWORD|REG_SZ|REG_EXPAND_SZ)\s+(.*)$/.exec(line);
    if (!m) continue;
    const [, name, type, raw] = m as unknown as [string, string, string, string];
    res[name] = type === 'REG_DWORD' ? Number.parseInt(raw.trim(), 16) : raw.trim();
  }
  const s = (v: unknown) => (typeof v === 'string' && v.length ? v : undefined);
  return {
    ProxyEnable: typeof res.ProxyEnable === 'number' ? res.ProxyEnable : undefined,
    ProxyServer: s(res.ProxyServer),
    ProxyOverride: s(res.ProxyOverride),
    AutoConfigURL: s(res.AutoConfigURL),
  };
}

/**
 * What to tell Chromium for these Windows settings when auto-detection is off. Mirrors
 * Chromium's own reading of the same settings (a PAC URL wins over a manual proxy), minus WPAD.
 */
export function proxyFromIe(ie: IeProxySettings): ProxyChoice {
  const pac = ie.AutoConfigURL?.trim();
  if (pac && /^(https?|file):/i.test(pac)) return { mode: 'pac_script', pacScript: pac };
  const server = ie.ProxyServer?.trim();
  if (ie.ProxyEnable === 1 && server) {
    // IE's format ("host:port" or "http=h:p;https=h:p;socks=h:p") is Chromium's proxy-rules format,
    // except that IE writes SOCKS as "socks=" where Chromium wants "socks=socks4://...".
    const proxyRules = server
      .split(';')
      .map((r) => r.trim())
      .filter(Boolean)
      .map((r) => (/^socks=(?!socks)/i.test(r) ? `socks=socks4://${r.slice(6)}` : r))
      .join(';');
    const bypass = ie.ProxyOverride?.split(';').map((r) => r.trim()).filter(Boolean).join(',');
    return bypass ? { mode: 'fixed_servers', proxyRules, proxyBypassRules: bypass } : { mode: 'fixed_servers', proxyRules };
  }
  return { mode: 'direct' };
}

export const IE_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
export const IE_MACHINE_KEY = 'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
export const IE_POLICY_KEY = 'HKLM\\Software\\Policies\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
