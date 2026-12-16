// "Clear browsing data on exit": runs when FORMA quits normally (last window closed, Quit,
// Ctrl+Q). It cannot run if the process is killed, the OS shuts down abruptly or the app
// crashes, and the UI says so. The saved session of open tabs is a separate setting.

import { app } from 'electron';
import type { ClearOnExit } from '../../../shared/features/guard';
import { browser } from '../../browser';
import { guardPrefs } from './prefs';

export async function clearNow(what: ClearOnExit): Promise<void> {
  if (what.history) {
    browser.store.clearHistory(0);
    browser.store.clearFavicons();
  }
  // The shared web session and every isolated space's (opened if needed: their data is on disk).
  for (const ses of browser.allSpaceSessionsOnDisk()) {
    if (what.siteData) {
      await ses.clearStorageData();
      await ses.clearCache();
    } else if (what.cache) {
      await ses.clearCache();
    }
    ses.flushStorageData();
  }
}

export function registerExitClearing(): void {
  let started = false;
  let done = false;
  app.on('before-quit', (e) => {
    if (done) return;
    const c = guardPrefs().clearOnExit;
    if (!c.history && !c.siteData && !c.cache) return;
    e.preventDefault();
    if (started) return;
    started = true;
    const giveUp = new Promise<void>((r) => setTimeout(r, 6000)); // never trap the user in a quit
    void Promise.race([clearNow(c), giveUp])
      .catch(() => undefined)
      .finally(() => {
        done = true;
        app.quit();
      });
  });
}
