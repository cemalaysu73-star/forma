// What an image file really is, from its first bytes. A response's Content-Type is only a claim.
// Pure: no Electron imports, unit-tested.

export interface ImageKind {
  ext: 'png' | 'jpg' | 'gif' | 'webp' | 'avif' | 'svg';
  mime: string;
}

const MIME: Record<ImageKind['ext'], string> = {
  png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml',
};

export const mimeOfExt = (ext: string): string => MIME[ext as ImageKind['ext']] ?? 'application/octet-stream';

const kind = (ext: ImageKind['ext']): ImageKind => ({ ext, mime: MIME[ext] });
const ascii = (b: Uint8Array, from: number, to: number): string => String.fromCharCode(...b.slice(from, to));

export function sniffImage(b: Uint8Array): ImageKind | null {
  if (b.length < 12) return b.length > 4 && isSvg(b) ? kind('svg') : null;
  if (b[0] === 0x89 && ascii(b, 1, 4) === 'PNG') return kind('png');
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return kind('jpg');
  if (ascii(b, 0, 4) === 'GIF8') return kind('gif');
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return kind('webp');
  if (ascii(b, 4, 8) === 'ftyp' && /^(avif|avis)$/.test(ascii(b, 8, 12))) return kind('avif');
  return isSvg(b) ? kind('svg') : null;
}

function isSvg(b: Uint8Array): boolean {
  const head = new TextDecoder('utf-8', { fatal: false }).decode(b.slice(0, 4096)).replace(/^﻿/, '').trimStart();
  return /^(<\?xml|<!--|<!doctype svg|<svg)/i.test(head) && /<svg[\s>]/i.test(head);
}

/** Parse `data:image/...;base64,....` into bytes, refusing anything over `max` bytes. */
export function decodeDataUrl(url: string, max: number): { data: Buffer; mime: string } | null {
  const m = /^data:([a-z0-9.+/-]+)?(;[^,]*)?,/i.exec(url);
  if (!m) return null;
  const body = url.slice(m[0].length);
  const base64 = /;base64/i.test(m[2] ?? '');
  if (base64 ? body.length > Math.ceil((max * 4) / 3) + 4 : body.length > max * 3) return null;
  try {
    const data = base64 ? Buffer.from(body, 'base64') : Buffer.from(decodeURIComponent(body), 'utf8');
    return data.length <= max ? { data, mime: (m[1] ?? '').toLowerCase() } : null;
  } catch {
    return null;
  }
}
