// Page preload: the only script FORMA runs in web content without a user action. Registered by
// the guard feature on every web session (session.registerPreloadScript, type 'frame'), it runs
// in every frame, including cross-origin iframes, before any page script, in this isolated world.
//
// It asks main for this frame's configuration (protection level, a per-site key derived in main,
// the common values to report) and installs the fingerprinting protection in the page's main
// world with contextBridge.executeInMainWorld (see farble.ts). It exposes nothing to the page:
// no global, no bridge. The only message back is a count of randomised calls, debounced.
// Nothing about the page (URL, content, call arguments) is sent; main already knows which frame
// is asking.

import { contextBridge, ipcRenderer } from 'electron';
import { installFarbling, type FarbleConfig } from './farble';

let cfg: FarbleConfig | null = null;
try {
  cfg = ipcRenderer.sendSync('forma:page-config') as FarbleConfig | null;
} catch {
  cfg = null;
}

if (cfg && typeof cfg === 'object') {
  const report = (n: unknown): void => {
    if (typeof n === 'number' && Number.isInteger(n) && n > 0 && n < 1_000_000) ipcRenderer.send('forma:fp-count', n);
  };
  try {
    contextBridge.executeInMainWorld({ func: installFarbling, args: [cfg, report] });
  } catch {
    /* a frame torn down mid-load: nothing to protect */
  }
}
