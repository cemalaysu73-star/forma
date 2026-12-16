// Preload for the trusted UI surfaces only. Web content never gets a preload.
// The bridge is four functions; main validates every message and its sender.

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

function listen(channel: string, cb: (payload: unknown) => void): () => void {
  const handler = (_e: IpcRendererEvent, payload: unknown) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('forma', {
  platform: process.platform,
  hello: () => ipcRenderer.invoke('forma:hello'),
  send: (cmd: unknown) => ipcRenderer.invoke('forma:cmd', cmd),
  query: (q: unknown) => ipcRenderer.invoke('forma:query', q),
  onState: (cb: (s: unknown) => void) => listen('forma:state', cb),
  onEvent: (cb: (e: unknown) => void) => listen('forma:event', cb),
});
