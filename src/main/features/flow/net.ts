// Fetching an image the user asked to save. Goes through the tab's own session (so cookies
// and the user's network settings apply, exactly as for the page), with a size cap, a
// timeout, a Content-Type check and a check of the file's real signature.

import type { Session } from 'electron';
import { LIMITS } from '../../../shared/features/flow';
import { decodeDataUrl, sniffImage, type ImageKind } from './sniff';

export class ImageError extends Error {
  constructor(readonly reason: 'scheme' | 'http' | 'type' | 'large' | 'timeout' | 'network') {
    super(reason);
  }
}

export const imageErrorText = (e: unknown): string => {
  switch ((e as ImageError)?.reason) {
    case 'scheme': return 'Only web addresses and embedded images can be saved.';
    case 'http': return 'The site would not give up that image.';
    case 'type': return 'That address is not an image FORMA can keep.';
    case 'large': return 'That image is larger than 15 MB.';
    case 'timeout': return 'The image took too long to download.';
    default: return 'The image could not be downloaded.';
  }
};

export interface Fetched {
  data: Buffer;
  kind: ImageKind;
}

export async function fetchImage(ses: Session, url: string, max: number = LIMITS.imageBytes): Promise<Fetched> {
  if (url.startsWith('data:')) {
    const d = decodeDataUrl(url, max);
    if (!d) throw new ImageError('large');
    const kind = sniffImage(d.data);
    if (!kind) throw new ImageError('type');
    return { data: d.data, kind };
  }
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new ImageError('scheme');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new ImageError('scheme');

  let res: Response;
  try {
    res = await ses.fetch(u.href, { credentials: 'include', redirect: 'follow', signal: AbortSignal.timeout(20_000) } as RequestInit);
  } catch (e) {
    throw new ImageError((e as Error)?.name === 'TimeoutError' ? 'timeout' : 'network');
  }
  if (!res.ok) throw new ImageError('http');
  const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (!type.startsWith('image/')) throw new ImageError('type');
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > max) {
    void res.body?.cancel();
    throw new ImageError('large');
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    const reader = res.body!.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        void reader.cancel();
        throw new ImageError('large');
      }
      chunks.push(value);
    }
  } catch (e) {
    if (e instanceof ImageError) throw e;
    throw new ImageError((e as Error)?.name === 'TimeoutError' ? 'timeout' : 'network');
  }
  const data = Buffer.concat(chunks);
  const kind = sniffImage(data);
  if (!kind) throw new ImageError('type');
  return { data, kind };
}
