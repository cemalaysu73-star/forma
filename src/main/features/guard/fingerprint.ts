// Fingerprinting protection, main-process side: per-session secrets, per-site keys, the page
// preload's configuration, and the per-tab count of randomised calls.
//
// Keys (all node:crypto, nothing custom):
//   session secret  = randomBytes(32), one per Session object, in memory only. A new launch, each
//                     private window and each isolated space get their own, so values differ
//                     between sessions and between spaces.
//   site key        = HMAC-SHA256(secret, "forma/farble/v1" NUL site), site = registrable domain
//                     (eTLD+1) of the frame's TOP-LEVEL document, as Brave does: a third-party
//                     iframe gets the key of the page it is embedded in, so a tracker embedded on
//                     two sites sees two unrelated sets of values.
// Only the site key for the asking frame's top-level site reaches that renderer; the secret never
// leaves main, so a renderer cannot compute another site's values.

import { createHmac, randomBytes } from 'node:crypto';
import path from 'node:path';
import { ipcMain, type IpcMainEvent, type Session } from 'electron';
import { hostCovered, type FingerprintLevel, type GuardPrefs } from '../../../shared/features/guard';
import type { FarbleConfig } from '../../../preload/farble';
import { browser } from '../../browser';
import { siteOf } from './policy';
import { guardPrefs } from './prefs';
import type { UaProfile } from './ua';

/** The page preload as built by scripts/build.mjs. */
export const PAGE_PRELOAD_ID = 'forma-page';

export function newSessionSecret(): Buffer {
  return randomBytes(32);
}

/** HMAC-SHA256(secret, label NUL site) as 64 hex characters. */
export function siteKey(secret: Buffer, site: string): string {
  return createHmac('sha256', secret).update('forma/farble/v1').update('\0').update(site).digest('hex');
}

/**
 * The site a frame's values are keyed by: the registrable domain of the top-level document's
 * origin. `null` for origins with no site (opaque, about:, error pages): those get a one-off
 * random key instead, so they can never be linked to anything.
 */
export function farbleSite(topOrigin: string): string | null {
  if (!topOrigin || topOrigin === 'null') return null;
  if (topOrigin.startsWith('file://')) return 'file:';
  if (!/^https?:\/\//i.test(topOrigin)) return null;
  const site = siteOf(topOrigin);
  return site || null;
}

/** Effective level for a top-level host: the global level unless the site is excepted. */
export function levelFor(prefs: GuardPrefs, topHost: string): FingerprintLevel {
  if (topHost && hostCovered(topHost, prefs.siteExceptions.fingerprint)) return 'off';
  return prefs.fingerprinting;
}

/** A common GPU for the platform (the most widespread integrated GPU), reported instead of the real one. */
export function commonGpu(platform: NodeJS.Platform): FarbleConfig['gpu'] {
  switch (platform) {
    case 'darwin':
      return { vendor: 'Google Inc. (Apple)', renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)', wgVendor: 'apple', wgArch: 'metal-3' };
    case 'linux':
      return { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6)', wgVendor: 'intel', wgArch: 'gen-9' };
    default:
      return { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11)', wgVendor: 'intel', wgArch: 'gen-9' };
  }
}

const hostOfOrigin = (origin: string): string => {
  try {
    return new URL(origin).hostname.toLowerCase();
  } catch {
    return '';
  }
};

export class Fingerprint {
  private secrets = new WeakMap<Session, Buffer>();
  private registered = new WeakSet<Session>();
  private wired = false;

  constructor(
    private readonly ua: () => UaProfile,
    private readonly onCount: (webContentsId: number, n: number) => void,
  ) {}

  /** Every web session: its own secret, and the page preload in every frame. */
  attach(ses: Session): void {
    this.wire();
    if (!this.secrets.has(ses)) this.secrets.set(ses, newSessionSecret());
    if (this.registered.has(ses)) return;
    this.registered.add(ses);
    ses.registerPreloadScript({ id: PAGE_PRELOAD_ID, type: 'frame', filePath: path.join(browser.preloadDir, 'page.cjs') });
  }

  private wire(): void {
    if (this.wired) return;
    this.wired = true;
    // The preload blocks on this answer while the frame starts; it must always get one.
    ipcMain.on('forma:page-config', (e) => {
      try {
        e.returnValue = this.configFor(e);
      } catch {
        e.returnValue = null;
      }
    });
    ipcMain.on('forma:fp-count', (e, n: unknown) => {
      if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0 || n >= 1_000_000) return;
      this.onCount(e.sender.id, n);
    });
  }

  /** The configuration for the frame that asks; null for anything that is not web content. */
  configFor(e: IpcMainEvent): FarbleConfig | null {
    const ses = e.sender.session;
    const secret = this.secrets.get(ses);
    if (!secret || ses === browser.uiSession) return null;
    const frame = e.senderFrame;
    if (!frame) return null;
    const top = frame.top ?? frame;
    const topOrigin = top.origin;
    const prefs = guardPrefs();
    const site = farbleSite(topOrigin);
    const topHost = hostOfOrigin(topOrigin);
    const excepted = !!topHost && hostCovered(topHost, prefs.siteExceptions.fingerprint);
    const level = levelFor(prefs, topHost);
    const key = level === 'off' ? '' : site ? siteKey(secret, site) : randomBytes(32).toString('hex');
    const tab = browser.tabFor(e.sender);
    const b = tab?.tab.view?.getBounds();
    const ua = this.ua();
    return {
      level,
      key,
      gpu: commonGpu(process.platform),
      lang: prefs.commonLanguage && !excepted,
      ua: { brands: ua.brands, fullVersionList: ua.fullVersionList, uaFullVersion: ua.uaFullVersion },
      view: { w: b?.width || 1280, h: b?.height || 800 },
    };
  }
}
