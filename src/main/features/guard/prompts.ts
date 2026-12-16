// Prompts that must be asked in trusted chrome, never in the page: HTTP authentication
// (a site or proxy asking for a username and password) and screen or window capture
// (getDisplayMedia). A prompt is only raised when the window's chrome has said it can show
// it ('guard.uiReady'); otherwise the request is refused, which is what Electron does
// anyway without a handler, so nothing ever hangs on an unseen prompt.
//
// Credentials are passed straight to Chromium's network stack on an explicit submit. They are
// never stored, logged, or kept after the callback runs.

import { app, desktopCapturer, webContents, type DesktopCapturerSource, type Session } from 'electron';
import { randomUUID } from 'node:crypto';
import type { CaptureSource, GuardPrompt } from '../../../shared/features/guard';
import { originOf } from '../../../shared/url';
import { browser } from '../../browser';
import type { WindowController } from '../../window';

type LoginCallback = (username?: string, password?: string) => void;
type CaptureCallback = (streams: { video?: DesktopCapturerSource; audio?: 'loopback' } | null) => void;

interface Entry {
  prompt: GuardPrompt;
  window: WindowController;
  login?: LoginCallback;
  capture?: { done: CaptureCallback; sources: DesktopCapturerSource[]; audioRequested: boolean };
}

const MAX_PENDING = 8;

export class Prompts {
  private pending: Entry[] = [];
  private ready = new WeakSet<WindowController>();

  setReady(w: WindowController, ready: boolean): void {
    if (ready) this.ready.add(w);
    else {
      this.ready.delete(w);
      this.cancelWhere((e) => e.window === w);
    }
  }

  isReady(w: WindowController): boolean {
    return this.ready.has(w);
  }

  forWindow(w: WindowController): GuardPrompt[] {
    return this.pending.filter((e) => e.window === w).map((e) => e.prompt);
  }

  /** Called once: HTTP auth for every web session. */
  attachApp(): void {
    app.on('login', (event, wc, details, authInfo, callback) => {
      const owner = wc ? browser.tabFor(wc) : null;
      if (!owner || !this.isReady(owner.window) || this.pending.length >= MAX_PENDING) return; // default: cancel
      event.preventDefault();
      const port = authInfo.port && authInfo.port !== 80 && authInfo.port !== 443 ? `:${authInfo.port}` : '';
      this.push({
        prompt: {
          kind: 'login', id: randomUUID(), tabId: owner.tab.id, host: `${authInfo.host}${port}`,
          realm: authInfo.realm ?? '', scheme: authInfo.scheme ?? '', proxy: authInfo.isProxy,
          secure: details.url.startsWith('https:') && !authInfo.isProxy,
        },
        window: owner.window,
        login: callback,
      });
    });
  }

  /** Per session: screen and window capture. */
  attachSession(ses: Session): void {
    ses.setDisplayMediaRequestHandler(
      (request, callback) => {
        const wc = request.frame ? webContents.fromFrame(request.frame) : null;
        const owner = wc ? browser.tabFor(wc) : null;
        if (!owner || !this.isReady(owner.window) || this.pending.length >= MAX_PENDING) return callback(null);
        desktopCapturer
          .getSources({ types: ['screen', 'window'], thumbnailSize: { width: 256, height: 144 }, fetchWindowIcons: false })
          .then((sources) => {
            if (!sources.length) return callback(null);
            this.push({
              prompt: {
                kind: 'capture', id: randomUUID(), tabId: owner.tab.id, origin: originOf(request.securityOrigin) || request.securityOrigin,
                audio: request.audioRequested && process.platform === 'win32',
              },
              window: owner.window,
              capture: { done: callback as CaptureCallback, sources, audioRequested: request.audioRequested },
            });
          })
          .catch(() => callback(null));
      },
      { useSystemPicker: false },
    );
  }

  private push(e: Entry): void {
    this.pending.push(e);
    e.window.changed();
  }

  private cancelWhere(match: (e: Entry) => boolean): void {
    const gone = this.pending.filter(match);
    if (!gone.length) return;
    this.pending = this.pending.filter((e) => !match(e));
    for (const e of gone) this.finish(e, null);
    for (const w of new Set(gone.map((e) => e.window))) if (!w.window.isDestroyed()) w.changed();
  }

  private finish(e: Entry, answer: { username?: string; password?: string; source?: DesktopCapturerSource; audio?: boolean } | null): void {
    if (e.login) {
      if (answer && answer.username !== undefined) e.login(answer.username, answer.password ?? '');
      else e.login();
    } else if (e.capture) {
      if (answer?.source) e.capture.done({ video: answer.source, ...(answer.audio && e.capture.audioRequested ? { audio: 'loopback' as const } : {}) });
      else e.capture.done(null);
    }
  }

  /** A tab that navigates away or closes takes its prompts with it (cancelled). */
  dropForTab(tabId: string): void {
    this.cancelWhere((e) => e.prompt.tabId === tabId);
  }

  authRespond(w: WindowController, id: string, username: string | undefined, password: string | undefined, cancel: boolean): void {
    const e = this.pending.find((x) => x.prompt.id === id && x.window === w && x.login);
    if (!e) return;
    this.pending = this.pending.filter((x) => x !== e);
    this.finish(e, cancel ? null : { username: username ?? '', password: password ?? '' });
    w.changed();
  }

  capturePick(w: WindowController, id: string, sourceId: string | undefined, audio: boolean, cancel: boolean): void {
    const e = this.pending.find((x) => x.prompt.id === id && x.window === w && x.capture);
    if (!e) return;
    const source = cancel ? undefined : e.capture!.sources.find((s) => s.id === sourceId);
    if (!cancel && !source) return; // an unknown source id changes nothing; the prompt stays
    this.pending = this.pending.filter((x) => x !== e);
    this.finish(e, source ? { source, audio } : null);
    w.changed();
  }

  sources(w: WindowController, id: string): CaptureSource[] {
    const e = this.pending.find((x) => x.prompt.id === id && x.window === w && x.capture);
    return (e?.capture?.sources ?? []).map((s) => ({
      id: s.id,
      name: s.name,
      kind: s.id.startsWith('screen:') ? 'screen' : 'window',
      thumbnail: s.thumbnail.isEmpty() ? '' : s.thumbnail.toDataURL(),
    }));
  }
}
