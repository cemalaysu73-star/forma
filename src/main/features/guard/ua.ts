// User agent and User-Agent Client Hints, normalised to the stable Google Chrome that matches
// the engine's Chromium version. Pure, so every string here is unit-tested.
//
// What Electron 45 does on its own (measured, see docs/THREAT_MODEL.md B4-I6):
//   - the UA string carries the full Chromium version ("Chrome/156.0.8078.129"); stable Chrome
//     sends the reduced form "Chrome/156.0.0.0";
//   - navigator.userAgentData.brands lists only "Chromium" and the GREASE brand; Chrome also
//     lists "Google Chrome";
//   - no Sec-CH-UA* request headers are sent at all; Chrome sends Sec-CH-UA, Sec-CH-UA-Mobile and
//     Sec-CH-UA-Platform on every request to a secure origin.
// Each of these sets FORMA apart from the Chrome population. The brand list below follows
// Chromium's own algorithm (components/embedder_support/user_agent_utils.cc,
// GenerateBrandVersionList): the GREASE brand and the order of the three brands are derived
// from the major version. Checked against a real Chrome 159 on this machine (tests pin both).

export interface Brand {
  brand: string;
  version: string;
}

const GREASEY_CHARS = [' ', '(', ':', '-', '.', '/', ')', ';', '=', '?', '_'];
const GREASED_VERSIONS = ['8', '99', '24'];
const ORDERS: readonly (readonly [number, number, number])[] = [
  [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0],
];

/** The three brands stable Chrome reports for `fullVersion` ("156.0.8078.129"). */
export function chromeBrands(fullVersion: string, full = false): Brand[] {
  const major = Number.parseInt(fullVersion, 10);
  if (!Number.isFinite(major) || major <= 0) return [];
  const greaseBrand = `Not${GREASEY_CHARS[major % GREASEY_CHARS.length]}A${GREASEY_CHARS[(major + 1) % GREASEY_CHARS.length]}Brand`;
  const greaseVersion = GREASED_VERSIONS[major % GREASED_VERSIONS.length]!;
  const v = full ? fullVersion : String(major);
  const grease: Brand = { brand: greaseBrand, version: full ? `${greaseVersion}.0.0.0` : greaseVersion };
  const order = ORDERS[major % ORDERS.length]!;
  const out: Brand[] = [];
  out[order[0]] = grease;
  out[order[1]] = { brand: 'Chromium', version: v };
  out[order[2]] = { brand: 'Google Chrome', version: v };
  return out;
}

/** Structured-header list as Chrome sends it: `"Google Chrome";v="159", "Not/A)Brand";v="8", ...` */
export function secChUa(brands: readonly Brand[]): string {
  return brands.map((b) => `"${b.brand.replace(/["\\]/g, '')}";v="${b.version.replace(/["\\]/g, '')}"`).join(', ');
}

/**
 * The UA string a stable Chrome of the same major version sends: no app or framework tokens,
 * and the reduced version "<major>.0.0.0" (Chrome's User-Agent Reduction).
 */
export function chromeUserAgent(ua: string): string {
  return ua
    .replace(/\s(forma-browser|FORMA|Electron)\/\S+/gi, '')
    .replace(/Chrome\/(\d+)\.\d+\.\d+\.\d+/, 'Chrome/$1.0.0.0')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** Platform name as Sec-CH-UA-Platform and userAgentData.platform report it. */
export function chPlatform(platform: NodeJS.Platform): string {
  switch (platform) {
    case 'win32': return 'Windows';
    case 'darwin': return 'macOS';
    case 'linux': return 'Linux';
    default: return 'Unknown';
  }
}

/** The common language list offered as "Common (en-US)". */
export const COMMON_ACCEPT_LANGUAGE = 'en-US,en;q=0.9';
export const COMMON_LANGUAGES = ['en-US', 'en'] as const;

/** Is this URL one Chrome sends client hints to (a potentially trustworthy origin)? */
export function sendsClientHints(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' || u.protocol === 'wss:') return true;
    if (u.protocol !== 'http:' && u.protocol !== 'ws:') return false;
    const h = u.hostname.replace(/^\[|\]$/g, '');
    return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127\./.test(h);
  } catch {
    return false;
  }
}

export interface UaProfile {
  userAgent: string;
  brands: Brand[];
  fullVersionList: Brand[];
  uaFullVersion: string;
  secChUa: string;
  platform: string;
}

export function uaProfile(electronUa: string, chromeFullVersion: string, platform: NodeJS.Platform): UaProfile {
  const brands = chromeBrands(chromeFullVersion);
  return {
    userAgent: chromeUserAgent(electronUa),
    brands,
    fullVersionList: chromeBrands(chromeFullVersion, true),
    uaFullVersion: chromeFullVersion,
    secChUa: secChUa(brands),
    platform: chPlatform(platform),
  };
}
