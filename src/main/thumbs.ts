// Tab thumbnails for the deck (r5): one small JPEG per tab, in memory only.
//
// What: the visible area of a tab's page, scaled to at most 640 px wide, JPEG quality 72, kept as a
// data URL in this process's memory. When: the active tab when the deck opens (fresh), a tab when
// it is switched away from, and the active tab when it finishes loading. Only a page on screen
// can be captured (a detached view gives an empty image), so a tab left before it painted has no
// thumbnail until it is shown again; the deck shows its face (mark + host) meanwhile.
// Never written to disk, never sent anywhere but the window's own trusted UI; dropped when the tab
// closes, cleared with the window (PRIVACY.md, "Tab thumbnails").

import type { WebContents } from 'electron';
import type { TabThumb } from '../shared/types';

export const THUMB_MAX_W = 640;
/** The active tab when the deck opens: its card starts as the full page, so it must stay crisp at 2x. */
export const THUMB_ACTIVE_W = 1280;
export const THUMB_QUALITY = 72;
const CAPTURE_TIMEOUT_MS = 1500;
/** A tab captured this recently is not captured again by a load-finish (deck open always is). */
const MIN_GAP_MS = 400;

interface Entry {
  url: string;
  w: number;
  h: number;
  at: number;
}

/** Whether a captured image has the shape of the view it came from (within 3 %). */
export function shapeMatches(img: { width: number; height: number }, view?: { width: number; height: number }): boolean {
  if (!view || view.width <= 0 || view.height <= 0) return true;
  const a = img.width / img.height;
  const b = view.width / view.height;
  return Math.abs(a - b) / b <= 0.03;
}

export class Thumbs {
  private map = new Map<string, Entry>();
  private pending = new Map<string, Promise<void>>();
  private alive = true;

  /** Capture `wc` for tab `id` now. Resolves when stored (or when it could not be captured). */
  capture(
    id: string,
    wc: WebContents | null,
    opts: { force?: boolean; maxW?: number; expect?: { width: number; height: number } } = {},
  ): Promise<void> {
    const maxW = opts.maxW ?? THUMB_MAX_W;
    if (!this.alive || !wc || wc.isDestroyed() || wc.isCrashed()) return Promise.resolve();
    const prev = this.map.get(id);
    if (!opts.force && prev && Date.now() - prev.at < MIN_GAP_MS) return Promise.resolve();
    const running = this.pending.get(id);
    if (running && !opts.force) return running;
    let job: Promise<void> | undefined;
    const run = async () => {
      try {
        const img = await Promise.race([
          wc.capturePage(),
          new Promise<null>((r) => setTimeout(() => r(null), CAPTURE_TIMEOUT_MS)),
        ]);
        if (!this.alive || !img || img.isEmpty()) return;
        const size = img.getSize();
        if (!size.width || !size.height) return;
        // A frame whose shape is not the view's (a stale surface mid-resize) is not the page: keep the last one.
        if (!shapeMatches(size, opts.expect)) return;
        const t = size.width > maxW ? img.resize({ width: maxW, quality: 'good' }) : img;
        const s = t.getSize();
        const url = `data:image/jpeg;base64,${t.toJPEG(THUMB_QUALITY).toString('base64')}`;
        // Only if the tab still exists (drop() removed the job) and no newer capture replaced this one.
        if (this.pending.get(id) === job) this.map.set(id, { url, w: s.width, h: s.height, at: Date.now() });
      } catch {
        /* hidden, crashed or navigating: keep the last thumbnail */
      } finally {
        if (this.pending.get(id) === job) this.pending.delete(id);
      }
    };
    job = run();
    this.pending.set(id, job);
    return job;
  }

  /** Every stored thumbnail, after any capture still in flight has finished. */
  async list(order: string[]): Promise<TabThumb[]> {
    if (this.pending.size) await Promise.all([...this.pending.values()]);
    const out: TabThumb[] = [];
    for (const id of order) {
      const e = this.map.get(id);
      if (e) out.push({ id, url: e.url, w: e.w, h: e.h });
    }
    return out;
  }

  drop(id: string): void {
    this.map.delete(id);
    this.pending.delete(id);
  }

  clear(): void {
    this.alive = false;
    this.map.clear();
    this.pending.clear();
  }

  /** For tests. */
  get size(): number {
    return this.map.size;
  }
}
