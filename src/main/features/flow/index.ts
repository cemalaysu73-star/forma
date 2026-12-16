// Flow feature, main-process side. Owned by the flow workstream.
// The registry in ../index.ts calls these hooks; keep them cheap when the feature is idle.
//
// Rules this file keeps: page scripts run only inside explicit save or sleep commands; nothing is
// collected in the background; private windows save nothing; every outbound request is a fetch the
// user asked for (an image to keep) through the tab's own session.

import { ClipboardItem, app, clipboard, nativeImage, shell, type Session, type WebContents } from 'electron';
import os from 'node:os';
import path from 'node:path';
import {
  EMPTY_FLOW, LIMITS,
  type DevEndpoint, type EnvRule, type FlowCommand, type FlowEvent, type FlowQuery, type FlowSnapshot,
  type LibraryItem, type LibraryListing, type QrState, type RecentLocal, type SessionSummary,
} from '../../../shared/features/flow';
import { cleanRules, envFor } from '../../../shared/features/flow-env';
import { isHex, type PaletteColor } from '../../../shared/features/flow-palette';
import { byteCapacity, encodeQr, qrBitmap } from '../../../shared/features/flow-qr';
import { hostOf } from '../../../shared/url';
import { browser } from '../../browser';
import type { Tab } from '../../tab';
import type { WindowController } from '../../window';
import { capturePage, readSelection, thumbnailOfFile } from './capture';
import { FlowDb } from './db';
import { exportLibrary } from './exporter';
import { closeDuplicates, closeIdle, hygieneStats, sleepBackground } from './hygiene';
import { isLoopbackHost, lanAddresses, withHost } from './lan';
import { fetchImage, imageErrorText } from './net';
import { decodeDataUrl, sniffImage } from './sniff';
import { exportSpace, importSpace, restoreSession, saveSession } from './sessions';
import { vault } from '../guard/vault-electron';
import { setLibrarySealing } from '../guard';

interface FlowSettings {
  rules: EnvRule[];
  endpoints: DevEndpoint[];
  layout: 'grid' | 'list';
}

interface WindowState {
  qr: { tabId: string; source: string; url: string } | null;
}

let db: FlowDb | null = null;
let settings: FlowSettings = { rules: [], endpoints: [], layout: 'grid' };
let sessionsCache: SessionSummary[] | null = null;
let recent: { at: number; rows: RecentLocal[] } | null = null;
const states = new WeakMap<WindowController, WindowState>();
const stateOf = (w: WindowController): WindowState => states.get(w) ?? states.set(w, { qr: null }).get(w)!;

const RECENT_TTL = 5000;
const PURGE_AFTER = 24 * 3600 * 1000;

// ── helpers ──────────────────────────────────────────────────────────────────

function notice(w: WindowController, text: string, tone: FlowEvent['tone'] = 'ok', openLibrary = false): void {
  if (w.window.isDestroyed()) return;
  w.emit(w.window.webContents, { type: 'flow:notice', text, tone, ...(openLibrary ? { openLibrary: true } : {}) });
}

/** The active tab if it is a live web page we may act on. */
function livePage(w: WindowController, verb: string): Tab | null {
  const tab = w.activeTab;
  if (!tab || tab.kind !== 'web' || !/^https?:\/\//i.test(tab.url)) {
    notice(w, `Open a web page first, then ${verb}.`, 'warn');
    return null;
  }
  if (!tab.webContents || tab.crashed || tab.error) {
    notice(w, 'That page is not loaded.', 'warn');
    return null;
  }
  return tab;
}

const closedPrivate = (w: WindowController, what: string): boolean => {
  if (!w.privateMode) return false;
  notice(w, `Private windows keep nothing, so ${what} is not available here.`, 'warn');
  return true;
};

const isDataFavicon = (f: string | null): string | null => (f && f.startsWith('data:image/') ? f : null);

function summary(s: ReturnType<FlowDb['sessions']>[number]): SessionSummary {
  const hosts = [...new Set(s.tabs.map((t) => hostOf(t.url)).filter(Boolean))].slice(0, 3);
  return { id: s.id, name: s.name, space: s.space, tabs: s.tabs.length, hosts, createdAt: s.createdAt };
}

function recentLocal(w: WindowController): RecentLocal[] {
  if (w.privateMode) return [];
  const now = Date.now();
  if (!recent || now - recent.at > RECENT_TTL) {
    const seen = new Set<string>();
    const rows: RecentLocal[] = [];
    for (const h of browser.store.recent(300)) {
      if (envFor(h.url, settings.rules)?.env !== 'local') continue;
      let origin: string;
      try {
        origin = new URL(h.url).origin;
      } catch {
        continue;
      }
      if (seen.has(origin)) continue;
      seen.add(origin);
      rows.push({ url: h.url, title: h.title, lastVisit: h.lastVisit });
      if (rows.length >= 6) break;
    }
    recent = { at: now, rows };
  }
  return recent.rows;
}

function qrState(w: WindowController): QrState | null {
  const q = stateOf(w).qr;
  const tab = w.activeTab;
  if (!q || !tab || tab.id !== q.tabId || tab.url !== q.source) return null;
  let alts: QrState['alts'] = [];
  try {
    if (isLoopbackHost(new URL(q.source).hostname)) alts = lanAddresses(os.networkInterfaces()).map((a) => ({ label: a.label, url: withHost(q.source, a.ip) }));
  } catch {
    /* an unparseable source offers no alternatives */
  }
  return { tabId: q.tabId, url: q.url, source: q.source, alts };
}

/** The sheet ends when its tab switches or navigates away: drop the state and the overlay hold. */
function syncQr(w: WindowController): QrState | null {
  const q = qrState(w);
  if (!q && stateOf(w).qr) {
    stateOf(w).qr = null;
    queueMicrotask(() => w.releaseOverlay('flow', false));
  }
  return q;
}

function validEndpoints(list: readonly DevEndpoint[]): DevEndpoint[] {
  const out: DevEndpoint[] = [];
  const seen = new Set<string>();
  for (const e of list) {
    let url: URL;
    try {
      url = new URL(e.url.trim());
    } catch {
      continue;
    }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || seen.has(e.id)) continue;
    const name = e.name.replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!name) continue;
    seen.add(e.id);
    out.push({ id: e.id, name, url: url.href });
    if (out.length >= LIMITS.endpoints) break;
  }
  return out;
}

function cleanPalette(p: readonly PaletteColor[]): PaletteColor[] {
  return p.filter((c) => isHex(c.hex)).slice(0, 8).map((c) => ({ hex: c.hex.toLowerCase(), weight: Math.max(0, Math.min(1, c.weight)) }));
}

const changedAll = (): void => browser.changedAll();

// ── library ──────────────────────────────────────────────────────────────────

async function savePage(w: WindowController): Promise<void> {
  if (!db || closedPrivate(w, 'the Library')) return;
  const tab = livePage(w, 'save it');
  const wc = tab?.webContents;
  if (!tab || !wc) return;
  const url = tab.url;
  const thumb = await capturePage(wc, tab.view?.getBounds().width ?? 0);
  const title = tab.title || hostOf(url);
  const favicon = isDataFavicon(tab.favicon);
  try {
    const existing = db.findPage(url);
    if (existing) {
      db.refreshPage(existing.id, { title, favicon, ...(thumb ? { thumb } : {}), ...(thumb ? { palette: thumb.palette } : {}) });
      notice(w, 'Updated in your Library.', 'ok', true);
    } else {
      db.add({ kind: 'page', title, url, site: hostOf(url), favicon, ...(thumb ? { thumb, palette: thumb.palette } : {}) });
      notice(w, thumb ? 'Saved to your Library.' : 'Saved to your Library without a thumbnail.', 'ok', true);
    }
  } catch (e) {
    notice(w, (e as Error).message === 'full' ? 'The Library is full.' : 'Could not save to the Library.', 'warn');
  }
  changedAll();
}

async function saveSelection(w: WindowController): Promise<void> {
  if (!db || closedPrivate(w, 'the Library')) return;
  const tab = livePage(w, 'select some text');
  const wc = tab?.webContents;
  if (!tab || !wc) return;
  const text = await readSelection(wc);
  if (!text) return notice(w, 'Select some text on the page first.', 'warn');
  try {
    db.add({ kind: 'text', title: tab.title || hostOf(tab.url), url: tab.url, site: hostOf(tab.url), favicon: isDataFavicon(tab.favicon), text });
    notice(w, 'Quote saved to your Library.', 'ok', true);
  } catch (e) {
    notice(w, (e as Error).message === 'full' ? 'The Library is full.' : 'Could not save to the Library.', 'warn');
  }
  changedAll();
}

async function saveImage(w: WindowController, cmd: Extract<FlowCommand, { type: 'flow.library.saveImage' }>): Promise<void> {
  if (!db || closedPrivate(w, 'the Library')) return;
  const tab = w.activeTab;
  const onPage = tab?.kind === 'web' && /^https?:\/\//i.test(tab.url);
  const source = cmd.source && /^https?:\/\//i.test(cmd.source) ? cmd.source : onPage ? tab!.url : /^https?:\/\//i.test(cmd.url) ? cmd.url : '';
  if (!source) return notice(w, 'Images embedded in a page can only be saved from that page.', 'warn');
  try {
    const { data, kind } = await fetchImage(w.session, cmd.url);
    const thumb = kind.ext === 'png' || kind.ext === 'jpg' ? thumbnailOfFile(data) : null;
    const name = cmd.title?.trim() || decodeURIComponent(new URL(source === cmd.url ? cmd.url : cmd.url.startsWith('data:') ? source : cmd.url).pathname.split('/').pop() || '') || tab?.title || hostOf(source);
    db.add({
      kind: 'image', title: name, url: source, site: hostOf(source), favicon: onPage && source === tab!.url ? isDataFavicon(tab!.favicon) : null,
      imageUrl: cmd.url.startsWith('data:') ? '' : cmd.url, original: { data, ext: kind.ext },
      ...(thumb ? { thumb, palette: thumb.palette } : {}),
    });
    notice(w, 'Image saved to your Library.', 'ok', true);
  } catch (e) {
    notice(w, (e as Error).message === 'full' ? 'The Library is full.' : imageErrorText(e), 'warn');
  }
  changedAll();
}

function attachThumb(cmd: Extract<FlowCommand, { type: 'flow.library.attachThumb' }>): void {
  if (!db) return;
  const m = /^data:image\/(jpeg|png);base64,/.exec(cmd.thumb);
  if (!m) return;
  const d = decodeDataUrl(cmd.thumb, 600_000);
  if (!d) return;
  const kind = sniffImage(d.data);
  if (!kind || (kind.ext !== 'jpg' && kind.ext !== 'png')) return;
  if (db.setThumb(cmd.id, d.data, kind.ext, cmd.w, cmd.h, cleanPalette(cmd.palette))) changedAll();
}

function listing(): LibraryListing {
  return db ? { items: db.list(), collections: db.collections(), rev: db.rev } : { items: [], collections: [], rev: 0 };
}

function exportAll(w: WindowController, collectionId: string | null): string | null {
  if (!db) return null;
  const r = exportLibrary(db, collectionId, app.getPath('downloads'));
  if (!r) {
    notice(w, 'There is nothing to export yet.', 'warn');
    return null;
  }
  notice(w, `Exported ${r.items} ${r.items === 1 ? 'item' : 'items'} to your Downloads folder.`);
  shell.showItemInFolder(path.join(r.folder, 'library.json'));
  return r.folder;
}

// ── tab hygiene ──────────────────────────────────────────────────────────────

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// ── qr ───────────────────────────────────────────────────────────────────────

function showQr(w: WindowController, url?: string): void {
  const tab = w.activeTab;
  if (!tab || tab.kind !== 'web' || !/^https?:\/\//i.test(tab.url)) return notice(w, 'Open a web page first, then show its QR code.', 'warn');
  const target = url && /^https?:\/\//i.test(url) ? url : tab.url;
  stateOf(w).qr = { tabId: tab.id, source: tab.url, url: target };
  // r5: the chrome is only the band now, so the sheet is drawn in the overlay; hold it (and give
  // it the keyboard, Esc closes) while the sheet is up.
  w.holdOverlay('flow', true);
  w.changed();
}

function hideQr(w: WindowController, refocus: boolean): void {
  stateOf(w).qr = null;
  w.releaseOverlay('flow', refocus);
}

async function copyQr(w: WindowController): Promise<void> {
  const q = qrState(w);
  if (!q) return;
  const code = encodeQr(q.url, 'M');
  if (!code) return notice(w, `That address is too long for a QR code (${byteCapacity('M')} bytes at most).`, 'warn');
  const scale = Math.max(4, Math.ceil(640 / (code.size + 8)));
  const bm = qrBitmap(code, scale);
  const png = nativeImage.createFromBitmap(Buffer.from(bm.data), { width: bm.width, height: bm.height }).toPNG();
  await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })]);
  notice(w, 'QR code copied.');
}

// ── the feature object ───────────────────────────────────────────────────────

export const flow = {
  /** Once, after browser.init(): sessions and the store exist. */
  init(): void {
    try {
      const userData = app.getPath('userData');
      // Rows and image files are sealed with the guard's vault (docs/ENCRYPTION.md).
      db = new FlowDb(path.join(userData, 'library.db'), path.join(userData, 'library'), vault());
      setLibrarySealing(db.sealed);
      const saved = db.getKv<Partial<FlowSettings>>('settings', {});
      settings = {
        rules: cleanRules(saved.rules ?? [], LIMITS.rules),
        endpoints: validEndpoints(saved.endpoints ?? []),
        layout: saved.layout === 'list' ? 'list' : 'grid',
      };
      db.purge(PURGE_AFTER);
    } catch (e) {
      console.error('flow: the library could not be opened', e);
      db = null;
    }
  },

  /** Every web session (persistent, and each private window's in-memory one). */
  sessionCreated(_ses: Session, _privateSession: boolean): void {},

  /** A validated 'flow.*' command from a trusted UI surface of window `w`. */
  run(cmd: FlowCommand, w: WindowController): unknown {
    const guard = (p: Promise<unknown>) =>
      p.catch((e) => {
        console.error(`flow: ${cmd.type} failed`, e);
        notice(w, 'That did not work.', 'warn');
      });
    switch (cmd.type) {
      // library
      case 'flow.library.savePage': return guard(savePage(w));
      case 'flow.library.saveSelection': return guard(saveSelection(w));
      case 'flow.library.saveImage': return guard(saveImage(w, cmd));
      case 'flow.library.update': db?.update(cmd.id, cmd.patch); return changedAll();
      case 'flow.library.remove': db?.remove(cmd.id); return changedAll();
      case 'flow.library.restore': db?.restore(cmd.id); return changedAll();
      case 'flow.library.attachThumb': return attachThumb(cmd);
      case 'flow.library.export': return exportAll(w, cmd.collectionId);
      case 'flow.collection.create': {
        const c = db?.createCollection(cmd.name);
        changedAll();
        return c?.id ?? null;
      }
      case 'flow.collection.rename': db?.renameCollection(cmd.id, cmd.name); return changedAll();
      case 'flow.collection.remove': db?.removeCollection(cmd.id); return changedAll();

      // environments and endpoints
      case 'flow.copy':
        return guard(clipboard.writeText(cmd.text).then(() => notice(w, cmd.label ? `Copied ${cmd.label}.` : 'Copied.')));
      case 'flow.prefs.set':
        settings = { ...settings, layout: cmd.layout };
        db?.setKv('settings', settings);
        return changedAll();
      case 'flow.env.set':
        settings = { ...settings, rules: cleanRules(cmd.rules, LIMITS.rules) };
        db?.setKv('settings', settings);
        recent = null;
        return changedAll();
      case 'flow.endpoints.set':
        settings = { ...settings, endpoints: validEndpoints(cmd.endpoints) };
        db?.setKv('settings', settings);
        return changedAll();

      // qr
      case 'flow.qr.show': return showQr(w, cmd.url);
      case 'flow.qr.hide': hideQr(w, true); return w.changed();
      case 'flow.qr.copy': return guard(copyQr(w));

      // sessions and spaces
      case 'flow.session.save': {
        if (!db || closedPrivate(w, 'saving a session')) return;
        const s = saveSession(db, w, cmd.name);
        sessionsCache = null;
        if (!s) notice(w, 'This space has no web pages to save.', 'warn');
        else notice(w, `Saved session “${s.name}” with ${plural(s.tabs.length, 'tab', 'tabs')}.`);
        return changedAll();
      }
      case 'flow.session.restore': {
        const s = db?.session(cmd.id);
        if (!s || closedPrivate(w, 'restoring a session')) return;
        const r = restoreSession(w, s, cmd.into);
        notice(w, r.opened
          ? `Opened ${plural(r.opened, 'tab', 'tabs')} in ${r.space}${r.alreadyOpen ? `. ${r.alreadyOpen} ${r.alreadyOpen === 1 ? 'was' : 'were'} already open` : ''}.`
          : 'Everything in that session is already open.');
        return;
      }
      case 'flow.session.rename': db?.renameSession(cmd.id, cmd.name); sessionsCache = null; return changedAll();
      case 'flow.session.delete': db?.deleteSession(cmd.id); sessionsCache = null; return changedAll();
      case 'flow.space.export': {
        if (closedPrivate(w, 'exporting a space')) return;
        const r = exportSpace(w);
        if (!r) return notice(w, 'There is no space to export.', 'warn');
        notice(w, `Exported “${r.name}” to your Downloads folder.`);
        shell.showItemInFolder(r.file);
        return r.file;
      }
      case 'flow.space.import':
        if (closedPrivate(w, 'importing a space')) return;
        return guard(
          importSpace(w).then((r) => {
            if ('cancelled' in r) return;
            if (!r.ok) return notice(w, r.error, 'warn');
            notice(w, `Imported “${r.name}” with ${plural(r.favorites, 'favorite', 'favorites')} and ${plural(r.tabs, 'pinned tab', 'pinned tabs')}.`);
          }),
        );

      // tab hygiene
      case 'flow.tabs.closeDuplicates': {
        const n = closeDuplicates(w);
        return notice(w, n ? `Closed ${plural(n, 'duplicate tab', 'duplicate tabs')}.` : 'No duplicate tabs.');
      }
      case 'flow.tabs.closeIdle': {
        const n = closeIdle(w, cmd.days);
        return notice(w, n ? `Closed ${plural(n, 'tab', 'tabs')} not used for ${cmd.days === 1 ? 'a day' : `${cmd.days} days`}.` : 'No tabs to close.');
      }
      case 'flow.tabs.sleep':
        return guard(
          sleepBackground(w).then((r) => {
            const kept = r.keptForInput ? ` ${plural(r.keptForInput, 'tab was', 'tabs were')} kept awake: text typed there is not submitted.` : '';
            notice(w, r.slept ? `Put ${plural(r.slept, 'tab', 'tabs')} to sleep.${kept}` : `No background tabs to sleep.${kept}`);
          }),
        );
    }
    return undefined;
  },

  /** A validated 'flow.*' query; `w` is the asking window. */
  query(q: FlowQuery, _w: WindowController | null): unknown {
    switch (q.type) {
      case 'flow.library.list': return listing();
      case 'flow.library.thumbs': {
        const out: Record<string, string | null> = {};
        for (const id of q.ids) out[id] = db?.pictureDataUrl(id) ?? null;
        return out;
      }
    }
    return undefined;
  },

  /** Every time a tab gets live web contents (new, restored or adopted popup). */
  tabWired(_tab: Tab, wc: WebContents): void {
    // A navigation to a local address refreshes "recent local" sooner than its time to live.
    wc.on('did-navigate', (_e, url) => {
      if (recent && envFor(url, settings.rules)?.env === 'local') recent = null;
    });
  },

  /** Part of every snapshot of `w`. */
  snapshot(w: WindowController): FlowSnapshot {
    if (!db) return { ...EMPTY_FLOW, envRules: settings.rules, endpoints: settings.endpoints, prefs: { layout: settings.layout } };
    sessionsCache ??= db.sessions().map(summary);
    return {
      envRules: settings.rules,
      endpoints: settings.endpoints,
      recentLocal: recentLocal(w),
      sessions: w.privateMode ? [] : sessionsCache,
      hygiene: hygieneStats(w),
      library: { rev: db.rev, count: db.count(), collections: db.collections().length },
      qr: syncQr(w),
      prefs: { layout: settings.layout },
    };
  },
};

export type { LibraryItem };
