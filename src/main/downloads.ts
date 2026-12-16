// Downloads go straight to the OS Downloads folder with a non-clobbering name,
// like mainstream browsers. Progress is tracked here and shown in trusted chrome.

import { app, dialog, shell, type DownloadItem, type Session } from 'electron';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DownloadSnapshot } from '../shared/types';
import { browser } from './browser';
import { classifyDownload, dangerReason, looksDoubleExtended, sanitizeFilename } from './features/guard/dangerous';
import { guardPrefs } from './features/guard/prefs';
import { markFromInternet } from './features/guard/motw';

interface Entry {
  id: string;
  item: DownloadItem | null;
  /** The session it came from: a retry downloads again with the same cookies and partition. */
  session: Session;
  snap: DownloadSnapshot;
}

/** QA runs set FORMA_DOWNLOADS_DIR so a test never writes into the real Downloads folder. */
function downloadsDir(): string {
  const qa = process.env.FORMA_DOWNLOADS_DIR;
  if (qa) {
    fs.mkdirSync(qa, { recursive: true });
    return qa;
  }
  return app.getPath('downloads');
}

const retryable = (url: string) => /^https?:/i.test(url);

export class Downloads {
  private entries: Entry[] = [];
  private tick: NodeJS.Timeout | null = null;

  attach(session: Session): void {
    session.on('will-download', (_e, item) => {
      const dir = downloadsDir();
      const file = uniquePath(dir, sanitizeFilename(item.getFilename()));
      item.setSavePath(file);
      const filename = path.basename(file);
      const entry: Entry = {
        id: randomUUID(),
        item,
        session,
        snap: {
          id: '', filename, url: item.getURL(), path: file, state: 'progressing',
          paused: false, received: 0, total: item.getTotalBytes(), startedAt: Date.now(),
          danger: classifyDownload(filename), disguised: looksDoubleExtended(filename), canRetry: false,
        },
      };
      entry.snap.id = entry.id;
      this.entries.unshift(entry);
      this.entries = this.entries.slice(0, 60);

      item.on('updated', (_ev, state) => {
        entry.snap.state = state === 'interrupted' ? 'interrupted' : 'progressing';
        entry.snap.canRetry = state === 'interrupted' && (item.canResume() || retryable(entry.snap.url));
        entry.snap.paused = item.isPaused();
        entry.snap.received = item.getReceivedBytes();
        entry.snap.total = item.getTotalBytes();
        this.soon();
      });
      item.once('done', (_ev, state) => {
        entry.snap.state = state;
        entry.snap.received = item.getReceivedBytes();
        entry.snap.canRetry = state !== 'completed' && retryable(entry.snap.url);
        entry.item = null;
        if (state === 'completed') markFromInternet(file, entry.snap.url);
        if (state === 'completed' && process.platform === 'darwin') app.dock?.downloadFinished(file);
        browser.changedAll();
      });
      browser.changedAll();
    });
  }

  /** Progress events are frequent; repaint chrome at most ~6 times a second. */
  private soon(): void {
    if (this.tick) return;
    this.tick = setTimeout(() => {
      this.tick = null;
      browser.changedAll();
    }, 160);
  }

  list(): DownloadSnapshot[] {
    return this.entries.map((e) => ({ ...e.snap }));
  }

  private get(id: string): Entry | undefined {
    return this.entries.find((e) => e.id === id);
  }

  open(id: string): void {
    const e = this.get(id);
    if (e?.snap.state !== 'completed' || !fs.existsSync(e.snap.path)) return;
    const file = e.snap.path;
    const danger = classifyDownload(e.snap.filename);
    if (!danger || !guardPrefs().confirmDangerousDownloads) return void shell.openPath(file);
    // A native, application-modal dialog: a page cannot draw or answer it.
    const parent = browser.lastFocused?.window;
    const options = {
      type: 'warning' as const,
      buttons: ['Show in folder', 'Open anyway', 'Cancel'],
      defaultId: 0,
      cancelId: 2,
      title: 'Open this file?',
      message: `${e.snap.filename} is ${dangerReason(danger)}.`,
      detail:
        `Downloaded from ${safeHost(e.snap.url)}. Opening it runs code on this computer with your permissions. ` +
        (looksDoubleExtended(e.snap.filename) ? 'Its name ends in two extensions, which is a common disguise. ' : '') +
        'Only open it if you trust the source.',
      noLink: true,
    };
    const ask = parent && !parent.isDestroyed() ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options);
    void ask.then(({ response }) => {
      if (response === 1 && fs.existsSync(file)) void shell.openPath(file);
      else if (response === 0) shell.showItemInFolder(file);
    });
  }

  show(id: string): void {
    const e = this.get(id);
    if (e && fs.existsSync(e.snap.path)) shell.showItemInFolder(e.snap.path);
  }

  cancel(id: string): void {
    this.get(id)?.item?.cancel();
  }

  pause(id: string, paused: boolean): void {
    const item = this.get(id)?.item;
    if (!item) return;
    if (paused) item.pause();
    else if (item.canResume()) item.resume();
    this.soon();
  }

  /**
   * Start a cancelled or interrupted download again: resume it where Chromium can, otherwise
   * download the same address again (in the session it came from) as a new entry.
   */
  retry(id: string): void {
    const e = this.get(id);
    if (!e || e.snap.state === 'completed' || e.snap.state === 'progressing') return;
    if (e.item && e.item.canResume()) {
      e.item.resume();
      this.soon();
      return;
    }
    if (!retryable(e.snap.url)) return;
    this.entries = this.entries.filter((x) => x !== e);
    e.session.downloadURL(e.snap.url);
    browser.changedAll();
  }

  /** Take one finished entry off the list (the file stays where it is). */
  remove(id: string): void {
    const before = this.entries.length;
    this.entries = this.entries.filter((e) => e.id !== id || e.snap.state === 'progressing');
    if (this.entries.length !== before) browser.changedAll();
  }

  clear(): void {
    this.entries = this.entries.filter((e) => e.snap.state === 'progressing');
    browser.changedAll();
  }

  get active(): number {
    return this.entries.filter((e) => e.snap.state === 'progressing').length;
  }
}

function safeHost(url: string): string {
  try {
    return new URL(url).hostname || 'the internet';
  } catch {
    return 'the internet';
  }
}

function uniquePath(dir: string, name: string): string {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let candidate = path.join(dir, name);
  for (let i = 1; fs.existsSync(candidate) && i < 1000; i++) {
    candidate = path.join(dir, `${base} (${i})${ext}`);
  }
  return candidate;
}
