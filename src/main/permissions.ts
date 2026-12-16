// Website permissions. Nothing sensitive is granted silently: camera, microphone,
// location, notifications, clipboard reading and opening other apps all ask the
// user in trusted chrome, and remembered answers live in local SQLite.

import type { Session, WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import type { PermissionKind, PermissionRequest } from '../shared/types';
import { originOf } from '../shared/url';
import { browser } from './browser';

/** Granted without asking: needed for ordinary pages and carry no data out. */
const ALWAYS = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock', 'keyboardLock']);

const ASK = new Set<PermissionKind>([
  'media', 'geolocation', 'notifications', 'clipboard-read', 'midiSysex',
  'idle-detection', 'window-management', 'storage-access', 'openExternal',
]);

/**
 * Screen and window capture: Chromium asks this layer first. The real consent is the source
 * picker in trusted chrome (features/guard/prompts.ts), which refuses when it cannot be shown,
 * so the permission itself passes through to that handler.
 */
const CAPTURE = 'display-capture';

/** Plain Web MIDI lists the names of attached devices (a fingerprint), so it asks like sysex does. */
const ALIASES: Record<string, PermissionKind> = { 'top-level-storage-access': 'storage-access', midi: 'midiSysex' };

interface Pending extends PermissionRequest {
  origin: string;
  privateSession: boolean;
  resolve: (allow: boolean) => void;
}

export class Permissions {
  private queue: Pending[] = [];
  /** Answers given in private windows live only as long as the app runs. */
  private ephemeral = new Map<string, 'allow' | 'block'>();

  attach(session: Session, privateSession: boolean): void {
    session.setPermissionRequestHandler((wc, permission, callback, details) => {
      if (ALWAYS.has(permission) || permission === CAPTURE) return callback(true);
      const kind = (ALIASES[permission] ?? permission) as PermissionKind;
      if (!ASK.has(kind)) return callback(false);
      const origin = originOf(details.requestingUrl || wc.getURL());
      if (!origin || origin === 'null') return callback(false);

      const remembered = this.decision(origin, kind, privateSession);
      if (remembered) return callback(remembered === 'allow');

      const tab = wc ? browser.tabFor(wc) : null;
      if (!tab) return callback(false);
      let detail = '';
      if (kind === 'media') {
        const types = (details as { mediaTypes?: string[] }).mediaTypes ?? [];
        detail = types.includes('video') && types.includes('audio')
          ? 'camera and microphone'
          : types.includes('video') ? 'camera' : 'microphone';
      } else if (kind === 'openExternal') {
        const url = (details as { externalURL?: string }).externalURL ?? '';
        detail = url.split(':')[0] ?? '';
      }
      // One request of a kind per tab at a time; a repeat replaces the older one.
      this.queue = this.queue.filter((p) => {
        if (p.tabId === tab.tab.id && p.permission === kind) {
          p.resolve(false);
          return false;
        }
        return true;
      });
      this.queue.push({
        id: randomUUID(), tabId: tab.tab.id, origin, permission: kind, detail, privateSession,
        resolve: callback,
      });
      tab.window.changed();
    });

    session.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
      if (ALWAYS.has(permission)) return true;
      const kind = (ALIASES[permission] ?? permission) as PermissionKind;
      if (!ASK.has(kind)) return false;
      return this.decision(originOf(requestingOrigin), kind, privateSession) === 'allow';
    });

    // Device APIs (USB, HID, serial, Bluetooth) stay off until there is a real chooser UI.
    session.setDevicePermissionHandler(() => false);
    session.on('select-hid-device', (e, _d, cb) => { e.preventDefault(); cb(''); });
    session.on('select-serial-port', (e, _p, _wc, cb) => { e.preventDefault(); cb(''); });
    session.on('select-usb-device', (e, _d, cb) => { e.preventDefault(); cb(); });
  }

  private decision(origin: string, kind: PermissionKind, privateSession: boolean): 'allow' | 'block' | null {
    if (privateSession) {
      const e = this.ephemeral.get(`${origin}|${kind}`);
      if (e) return e;
      // Blocks carry into private windows; allows do not.
      return browser.store.permission(origin, kind) === 'block' ? 'block' : null;
    }
    return browser.store.permission(origin, kind);
  }

  pending(): PermissionRequest[] {
    return this.queue.map(({ id, tabId, origin, permission, detail }) => ({ id, tabId, origin, permission, detail }));
  }

  respond(id: string, allow: boolean, remember: boolean): void {
    const p = this.queue.find((q) => q.id === id);
    if (!p) return;
    this.queue = this.queue.filter((q) => q !== p);
    if (remember) {
      if (p.privateSession) this.ephemeral.set(`${p.origin}|${p.permission}`, allow ? 'allow' : 'block');
      else browser.store.setPermission(p.origin, p.permission, allow ? 'allow' : 'block');
    }
    p.resolve(allow);
    browser.changedAll();
  }

  /** A tab that closes or leaves the origin takes its open requests with it (denied). */
  dropForTab(tabId: string, newUrl?: string): void {
    const before = this.queue.length;
    this.queue = this.queue.filter((p) => {
      if (p.tabId !== tabId) return true;
      if (newUrl && originOf(newUrl) === p.origin) return true;
      p.resolve(false);
      return false;
    });
    if (this.queue.length !== before) browser.changedAll();
  }
}

export type { WebContents };
