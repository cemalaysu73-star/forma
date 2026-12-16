import { app } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const isMac = process.platform === 'darwin';
export const devUrl = process.env.FORMA_DEV_URL ?? '';
export const UI_SCHEME = 'forma-ui';
export const UI_ORIGIN = devUrl ? new URL(devUrl).origin : `${UI_SCHEME}://app`;

const here = path.dirname(fileURLToPath(import.meta.url));
/** out/ — the build output root (main, preload, renderer live side by side). */
export const outDir = path.resolve(here, '..');
export const rendererDir = path.join(outDir, 'renderer');

export function surfaceUrl(surface: 'chrome' | 'overlay'): string {
  return devUrl ? `${devUrl}/index.html?surface=${surface}` : `${UI_ORIGIN}/index.html?surface=${surface}`;
}

export function appVersion(): string {
  return app.getVersion();
}
