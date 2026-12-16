// Engine workstream: guard's network handler while the tracker engine is still loading at
// startup. A request that needs a verdict must wait for the engine, never pass unchecked.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/main/browser', () => ({ browser: { changedAll: () => undefined } }));

import { Net } from '../src/main/features/guard/net';
import type { Trackers, Verdict } from '../src/main/features/guard/trackers';
import { uaProfile } from '../src/main/features/guard/ua';

type Handler = (d: Record<string, unknown>, cb: (r: Record<string, unknown>) => void) => void;

function fakeSession() {
  const handlers: Record<string, Handler> = {};
  const ses = {
    webRequest: {
      onBeforeRequest: (_f: unknown, h: Handler) => (handlers.before = h),
      onBeforeSendHeaders: (_f: unknown, h: Handler) => (handlers.send = h),
      onHeadersReceived: (_f: unknown, h: Handler) => (handlers.received = h),
    },
    setCertificateVerifyProc: () => undefined,
  };
  return { ses, handlers };
}

function slowTrackers() {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let ready = false;
  const t = {
    get ready() {
      return ready;
    },
    whenReady: () => gate,
    match: (url: string): Verdict => ({ block: url.includes('tracker.example') }),
  };
  return {
    trackers: t as unknown as Trackers,
    release: () => {
      ready = true;
      release();
    },
  };
}

const ua = () => uaProfile('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.129 Electron/45.7.0 Safari/537.36', '156.0.8078.129', 'win32');

const call = (h: Handler, d: Record<string, unknown>) =>
  new Promise<Record<string, unknown>>((resolve) => h({ id: 1, webContentsId: 7, method: 'GET', ...d }, resolve));

describe('Net while the tracker engine loads', () => {
  it('holds a third-party request until the engine is ready, then blocks a tracker', async () => {
    const { trackers, release } = slowTrackers();
    const { ses, handlers } = fakeSession();
    new Net(trackers, ua).attach(ses as never);
    let answered: Record<string, unknown> | null = null;
    const pending = call(handlers.before!, {
      url: 'https://tracker.example/pixel.gif',
      resourceType: 'image',
      frame: { top: { url: 'https://site.test/' } },
    }).then((r) => (answered = r));
    await new Promise((r) => setTimeout(r, 30));
    expect(answered).toBeNull(); // still waiting: nothing went out unchecked
    release();
    await pending;
    expect(answered).toEqual({ cancel: true });
  });

  it('never holds the page itself or first-party requests', async () => {
    const { trackers } = slowTrackers();
    const { ses, handlers } = fakeSession();
    new Net(trackers, ua).attach(ses as never);
    expect(await call(handlers.before!, { url: 'https://site.test/', resourceType: 'mainFrame' })).toEqual({});
    expect(
      await call(handlers.before!, { url: 'https://cdn.site.test/app.js', resourceType: 'script', frame: { top: { url: 'https://site.test/' } } }),
    ).toEqual({});
  });

  it('removes tracking parameters from a top-level navigation once, then lets a server that insists through', async () => {
    const { trackers } = slowTrackers();
    const { ses, handlers } = fakeSession();
    new Net(trackers, ua).attach(ses as never);
    const url = 'https://site.test/a?utm_source=x&id=1';
    expect(await call(handlers.before!, { url, resourceType: 'mainFrame' })).toEqual({ redirectURL: 'https://site.test/a?id=1' });
    expect(await call(handlers.before!, { url, resourceType: 'mainFrame' })).toEqual({}); // loop guard
  });

  it('cuts a cross-site Referer to the origin on the way out', async () => {
    const { trackers } = slowTrackers();
    const { ses, handlers } = fakeSession();
    new Net(trackers, ua).attach(ses as never);
    const r = await call(handlers.send!, {
      url: 'https://other.example/x.js',
      resourceType: 'script',
      frame: { top: { url: 'https://site.test/' } },
      requestHeaders: { Referer: 'https://site.test/private/path?q=1' },
    });
    expect((r.requestHeaders as Record<string, string>).Referer).toBe('https://site.test/');
  });
});
