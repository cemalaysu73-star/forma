// Tracker and ad blocking at the network layer, on the Ghostery adblocker engine
// (@ghostery/adblocker, MPL-2.0). Used as a library only:
//   - network filters only: no cosmetic filters, scriptlets, preload scripts or HTML filtering,
//     so nothing from a filter list is ever injected into a page;
//   - the engine is called from our own single webRequest handler (net.ts), never through the
//     package's Electron glue, which registers its own handlers (clobbering other features'),
//     injects a preload into every page and judges party by the unreliable Referer header;
//   - rules are bundled at build time (assets/guard/engine.bin). The only runtime fetch is the
//     user-triggered "Update lists" (listed in PRIVACY.md).
//   - the engine is read and deserialised off the startup path (loadAsync). Until it is ready,
//     net.ts holds every request that needs a verdict (whenReady), so no page is ever served
//     unprotected while it loads; first-party requests and main frames never wait.

import { net } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { FiltersEngine, Request, adsAndTrackingLists, type RequestType } from '@ghostery/adblocker';
import type { ListsStatus } from '../../../shared/features/guard';
import { mark, timed, timedAsync } from '../../engine/perf';

/** Keep identical to scripts/guard-lists.mjs: an engine is serialized with its config. */
export const ENGINE_CONFIG = {
  loadNetworkFilters: true,
  loadExceptionFilters: true,
  loadCosmeticFilters: false,
  loadGenericCosmeticsFilters: false,
  loadCSPFilters: false,
  loadPreprocessors: false,
  enableHtmlFiltering: false,
  enableMutationObserver: false,
  guessRequestTypeFromUrl: true,
} as const;

const MIN_RULES = 10_000; // an update that parses to almost nothing is a failed update

export interface Verdict {
  block: boolean;
  /** A harmless stand-in resource (a data: URL) the list prefers over a plain block. */
  redirect?: string;
}

interface Meta {
  builtAt: string;
  rules: number;
}

export class Trackers {
  private engine: FiltersEngine | null = null;
  private status: ListsStatus = { source: 'none', rules: 0, builtAt: 0, updating: false, error: '' };
  private userDir = '';
  private loading: Promise<void> | null = null;
  private loaded = false;

  /** True once the engine (or the knowledge that there is none) is in place. */
  get ready(): boolean {
    return this.loaded;
  }

  /** Resolves when `ready`; requests that need a verdict wait on this. */
  whenReady(): Promise<void> {
    return this.loaded ? Promise.resolve() : (this.loading ?? Promise.resolve());
  }

  /**
   * Start loading without blocking the caller: the file is read asynchronously, and the
   * deserialisation (about 35 ms of CPU) runs once the read completes, after startup's
   * synchronous work. Never rejects.
   */
  loadAsync(bundledDir: string, userDir: string): Promise<void> {
    if (this.loading) return this.loading;
    this.userDir = userDir;
    const read = async (dir: string): Promise<Uint8Array | null> => {
      try {
        return new Uint8Array(await timedAsync('trackersRead', () => fs.promises.readFile(path.join(dir, 'engine.bin'))));
      } catch {
        return null;
      }
    };
    this.loading = (async () => {
      for (const [dir, source] of [[userDir, 'updated'], [bundledDir, 'bundled']] as const) {
        const bytes = await read(dir);
        if (!bytes) continue;
        try {
          this.engine = timed('trackersDeserialize', () => FiltersEngine.deserialize(bytes));
          const meta = readMeta(dir);
          this.status = { ...this.status, source, rules: meta?.rules ?? 0, builtAt: meta ? Date.parse(meta.builtAt) || 0 : 0, error: '' };
          return;
        } catch {
          /* corrupt: try the next one */
        }
      }
      this.engine = null;
      this.status = { ...this.status, source: 'none', rules: 0, builtAt: 0, error: 'Tracker lists are missing from this build.' };
    })().finally(() => {
      this.loaded = true;
      mark('trackersReady');
    });
    return this.loading;
  }

  get lists(): ListsStatus {
    return { ...this.status };
  }


  match(url: string, topUrl: string, type: string, requestId: number, webContentsId: number): Verdict {
    const engine = this.engine;
    if (!engine) return { block: false };
    const request = Request.fromRawDetails({ requestId: String(requestId), tabId: webContentsId, type: type as RequestType, url, sourceUrl: topUrl });
    if (engine.config.guessRequestTypeFromUrl && request.type === 'other') request.guessTypeOfRequest();
    const { match, redirect } = engine.match(request);
    if (redirect) return { block: true, redirect: redirect.dataUrl };
    return { block: match };
  }

  /** Fetch the lists now, rebuild the engine and swap it in. The one outbound call FORMA makes for lists. */
  async update(): Promise<{ ok: boolean; message: string }> {
    if (this.status.updating) return { ok: false, message: 'An update is already running.' };
    this.status = { ...this.status, updating: true, error: '' };
    try {
      const fetchWithTimeout = (url: string) => net.fetch(url, { signal: AbortSignal.timeout(30_000) }) as unknown as Promise<Response>;
      const engine = await FiltersEngine.fromLists(fetchWithTimeout, adsAndTrackingLists, ENGINE_CONFIG);
      const rules = engine.getFilters().networkFilters.length;
      if (rules < MIN_RULES) throw new Error(`The downloaded lists were too small (${rules} rules); keeping the current ones.`);
      const bytes = engine.serialize();
      fs.mkdirSync(this.userDir, { recursive: true });
      const tmp = path.join(this.userDir, 'engine.bin.tmp');
      fs.writeFileSync(tmp, bytes);
      fs.renameSync(tmp, path.join(this.userDir, 'engine.bin'));
      const meta: Meta = { builtAt: new Date().toISOString(), rules };
      fs.writeFileSync(path.join(this.userDir, 'lists.json'), JSON.stringify(meta));
      this.engine = engine;
      this.status = { source: 'updated', rules, builtAt: Date.parse(meta.builtAt), updating: false, error: '' };
      return { ok: true, message: `Updated: ${rules.toLocaleString('en-US')} rules.` };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'The update failed.';
      this.status = { ...this.status, updating: false, error: message };
      return { ok: false, message };
    }
  }
}

function readMeta(dir: string): Meta | null {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'lists.json'), 'utf8')) as Partial<Meta>;
    return typeof m.builtAt === 'string' && typeof m.rules === 'number' ? { builtAt: m.builtAt, rules: m.rules } : null;
  } catch {
    return null;
  }
}
