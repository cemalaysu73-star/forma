// Applies FORMA's proxy choice to every web session (engine/proxy.ts explains why WPAD
// auto-detection is off by default on Windows). The Windows settings are read with `reg query`
// (a local registry read, no network). Spawning reg.exe on the startup path delayed the window
// by 50-90 ms in measurements, so a returning start uses the last run's answer and reads again
// ~2 s after the first window; a window regaining focus reads again too (at most once a minute),
// so a proxy changed in Windows Settings applies without a restart.

import { execFile } from 'node:child_process';
import type { Session } from 'electron';
import { IE_KEY, IE_MACHINE_KEY, IE_POLICY_KEY, parseRegQuery, proxyFromIe, type IeProxySettings, type ProxyChoice } from '../../engine/proxy';
import { mark } from '../../engine/perf';

const regQuery = (key: string): Promise<string> =>
  new Promise((resolve) => {
    execFile('reg', ['query', key], { windowsHide: true, timeout: 3000 }, (err, stdout) => resolve(err ? '' : String(stdout)));
  });

async function readIe(): Promise<IeProxySettings | null> {
  if (process.platform !== 'win32') return null;
  // The user's settings and the policy switch are read at once; HKLM only when the policy says so.
  const [policy, user] = await Promise.all([regQuery(IE_POLICY_KEY), regQuery(IE_KEY)]);
  const out = /ProxySettingsPerUser\s+REG_DWORD\s+0x0\b/.test(policy) ? await regQuery(IE_MACHINE_KEY) : user;
  return out ? parseRegQuery(out) : null;
}

// The settings in use. On a returning start they come from the last run (sealed kv
// `guard.proxy`), so pages never wait and no process is launched on the startup path; a fresh
// read runs shortly after the first window and is applied if Windows changed meanwhile. On a
// first run pages wait for the read (at most a second).
interface ProxyStore {
  get<T>(key: string, fallback: T): T;
  set(key: string, value: unknown): void;
}
const STORE_KEY = 'guard.proxy';
let store: ProxyStore | null = null;
let ie: Promise<IeProxySettings | null> = Promise.resolve(null);
let readAt = 0;

/** Browser.init, before any session is attached. */
export function initProxy(kv: ProxyStore): void {
  store = kv;
  if (process.platform !== 'win32') return;
  const cached = kv.get<IeProxySettings | null>(STORE_KEY, null);
  readAt = Date.now(); // focus-driven re-reads wait a minute; startup has its own (below)
  if (cached && typeof cached === 'object') {
    ie = Promise.resolve(cached);
  } else {
    // First run: pages wait for the read, which starts once the first window exists (startup).
    ie = new Promise((resolve) => {
      firstRead = () => {
        readAt = Date.now();
        resolve(readIe().then((v) => {
          mark('proxySettingsRead');
          if (v) kv.set(STORE_KEY, v);
          return v;
        }));
      };
    });
  }
}
let firstRead: (() => void) | null = null;

/** After the first window: the first run's read now, otherwise a check of the cached copy in 2 s. */
export function proxyAfterFirstWindow(): void {
  if (process.platform !== 'win32') return;
  if (firstRead) {
    const f = firstRead;
    firstRead = null;
    f();
  } else {
    setTimeout(() => refreshProxy(true), 2000).unref();
  }
}

const sessions = new Set<Session>();
const applied = new WeakMap<Session, Promise<void>>();
let autoDetect = false;

function choice(settings: IeProxySettings | null): ProxyChoice {
  if (autoDetect || !settings) return { mode: 'system' };
  return proxyFromIe(settings);
}

async function apply(ses: Session, settings?: IeProxySettings | null): Promise<void> {
  try {
    await ses.setProxy(choice(settings === undefined ? await ie : settings));
  } catch {
    /* keep Chromium's current setting */
  }
}

/** Every web session: use FORMA's proxy choice. Resolves once it is in force for `ses`. */
export function attachProxy(ses: Session): Promise<void> {
  sessions.add(ses);
  const p = apply(ses);
  applied.set(ses, p);
  return p;
}

/** Resolves when the proxy choice is in force for `ses` (or after `capMs`, whichever is first). */
export function proxyApplied(ses: Session, capMs = 1000): Promise<void> {
  const p = applied.get(ses) ?? Promise.resolve();
  return Promise.race([p, new Promise<void>((r) => setTimeout(r, capMs).unref())]);
}

export function forgetProxySession(ses: Session): void {
  sessions.delete(ses);
}

/** The Settings toggle (guard pref `proxyAutoDetect`). */
export function setProxyAutoDetect(on: boolean): void {
  if (on === autoDetect) return;
  autoDetect = on;
  for (const s of sessions) void apply(s);
}

/**
 * Read Windows' settings again and apply them if they changed: shortly after startup (the cached
 * copy may be stale), and when a window regains focus (at most once a minute).
 */
export function refreshProxy(force = false): void {
  if (process.platform !== 'win32' || (!force && Date.now() - readAt < 60_000)) return;
  readAt = Date.now();
  const before = ie;
  ie = readIe().then(async (next) => {
    const prev = await before;
    if (next && JSON.stringify(prev) !== JSON.stringify(next)) {
      store?.set(STORE_KEY, next);
      for (const s of sessions) void apply(s, next);
    }
    return next ?? prev;
  });
}

/** For the snapshot and docs: what is in force now. */
export async function proxySummary(): Promise<ProxyChoice['mode']> {
  return choice(await ie).mode;
}
