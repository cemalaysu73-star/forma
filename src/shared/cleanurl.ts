// Tracking parameters: query keys added to links only to follow you from site to site
// (ad clicks, newsletters, social shares). Removing them never changes what page loads.
// Conservative on purpose: only keys whose sole use is tracking; never generic names
// such as `ref`, `source` or `id`, which sites use for real things.

const EXACT = new Set([
  'fbclid', 'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid', 'msclkid', 'yclid', 'ttclid', 'twclid',
  'igshid', 'igsh', 'li_fat_id', 'epik', 'srsltid', 'mc_cid', 'mc_eid', 'mkt_tok', '_hsenc', '_hsmi',
  '__hssc', '__hstc', '__hsfp', 'hsctatracking', 'oly_anon_id', 'oly_enc_id', 'rb_clickid', 's_cid',
  'vero_conv', 'vero_id', 'wickedid', '_openstat', 'ref_src', 'ref_url', 'si',
]);
// `si` is only removed on these hosts (YouTube and Spotify share-tracking ids).
const SI_HOSTS = /(^|\.)(youtube\.com|youtu\.be|spotify\.com)$/i;

function isTracking(key: string, host: string): boolean {
  const k = key.toLowerCase();
  if (k.startsWith('utm_')) return true;
  if (k === 'si') return SI_HOSTS.test(host);
  if (k === 'ref_src' || k === 'ref_url') return /(^|\.)(twitter\.com|x\.com)$/i.test(host);
  return EXACT.has(k);
}

export interface Cleaned {
  url: string;
  /** Keys removed, in order. Empty when the link was already clean. */
  removed: string[];
}

/** Remove tracking parameters from an http(s) URL. Anything else comes back untouched. */
export function cleanUrl(input: string): Cleaned {
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    return { url: input, removed: [] };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { url: input, removed: [] };
  const removed: string[] = [];
  for (const key of [...new Set(u.searchParams.keys())]) {
    if (isTracking(key, u.hostname)) {
      u.searchParams.delete(key);
      removed.push(key);
    }
  }
  if (!removed.length) return { url: input, removed };
  // An emptied query serializes without its '?'; a '?' inside the fragment is left alone.
  return { url: u.toString(), removed };
}
