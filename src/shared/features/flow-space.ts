// Space configuration as a file: what "Export space" writes and "Import space" reads.
// Parsing is strict because the file is untrusted input: sizes are capped, addresses must
// be http(s), unknown fields are ignored, and nothing is executed or fetched.

export const SPACE_FORMAT = 'forma-space';
export const SPACE_VERSION = 1;
export const MAX_SPACE_FILE = 256 * 1024;

export interface SpaceLink {
  url: string;
  title: string;
}

export interface SpaceConfig {
  name: string;
  /** Index into the tint scale, 0 to 5. */
  tint: number;
  favorites: SpaceLink[];
  pinned: SpaceLink[];
  note: string;
}

export interface SpaceFile extends SpaceConfig {
  format: typeof SPACE_FORMAT;
  version: typeof SPACE_VERSION;
  exportedAt: string;
}

const CAP = { name: 48, favorites: 12, pinned: 40, note: 500, title: 200, url: 2048 };

export function buildSpaceFile(config: SpaceConfig, now = new Date()): SpaceFile {
  return { format: SPACE_FORMAT, version: SPACE_VERSION, exportedAt: now.toISOString(), ...config };
}

const isWebUrl = (u: string): boolean => {
  try {
    const p = new URL(u).protocol;
    return p === 'http:' || p === 'https:';
  } catch {
    return false;
  }
};

function links(v: unknown, max: number): SpaceLink[] {
  if (!Array.isArray(v)) return [];
  const out: SpaceLink[] = [];
  const seen = new Set<string>();
  for (const x of v) {
    if (typeof x !== 'object' || x === null) continue;
    const { url, title } = x as Record<string, unknown>;
    if (typeof url !== 'string' || url.length > CAP.url || !isWebUrl(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, title: typeof title === 'string' ? title.slice(0, CAP.title) : '' });
    if (out.length >= max) break;
  }
  return out;
}

export type ParsedSpace = { ok: true; space: SpaceConfig } | { ok: false; error: string };

export function parseSpaceFile(text: string): ParsedSpace {
  if (text.length > MAX_SPACE_FILE) return { ok: false, error: 'That file is too large to be a space.' };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'That file is not valid JSON.' };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, error: 'That file is not a FORMA space.' };
  const o = raw as Record<string, unknown>;
  if (o.format !== SPACE_FORMAT) return { ok: false, error: 'That file is not a FORMA space.' };
  if (o.version !== SPACE_VERSION) return { ok: false, error: 'That space was made by a newer version of FORMA.' };
  const name = typeof o.name === 'string' ? o.name.replace(/\s+/g, ' ').trim().slice(0, CAP.name) : '';
  if (!name) return { ok: false, error: 'The space has no name.' };
  const tint = typeof o.tint === 'number' && Number.isInteger(o.tint) && o.tint >= 0 && o.tint <= 5 ? o.tint : 0;
  return {
    ok: true,
    space: {
      name,
      tint,
      favorites: links(o.favorites, CAP.favorites),
      pinned: links(o.pinned, CAP.pinned),
      note: typeof o.note === 'string' ? o.note.slice(0, CAP.note) : '',
    },
  };
}

/** A name not already taken: "Studio", then "Studio (2)", "Studio (3)". */
export function uniqueName(base: string, taken: readonly string[], max = 48): string {
  const lower = new Set(taken.map((t) => t.toLowerCase()));
  if (!lower.has(base.toLowerCase())) return base;
  for (let n = 2; n < 1000; n++) {
    const suffix = ` (${n})`;
    const candidate = `${base.slice(0, max - suffix.length)}${suffix}`;
    if (!lower.has(candidate.toLowerCase())) return candidate;
  }
  return base;
}

/** A file-system-safe slug for an export name. */
export function fileSlug(name: string): string {
  const s = name.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
  return s.slice(0, 40) || 'space';
}

/** "15 Dec, 14:32" for the default name of a saved session. */
export function stamp(now: Date, locale = 'en-GB'): string {
  const d = now.toLocaleDateString(locale, { day: 'numeric', month: 'short' });
  const t = now.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
  return `${d}, ${t}`;
}
