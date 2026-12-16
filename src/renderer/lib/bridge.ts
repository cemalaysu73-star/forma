// Typed access to the preload bridge and a tiny snapshot store for React.

import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Command, Query } from '../../shared/commands';
import type { UiEvent, WindowSnapshot } from '../../shared/types';

interface FormaBridge {
  platform: string;
  hello(): Promise<WindowSnapshot | null>;
  send(cmd: Command): Promise<unknown>;
  query(q: Query): Promise<unknown>;
  onState(cb: (s: WindowSnapshot) => void): () => void;
  onEvent(cb: (e: UiEvent) => void): () => void;
}

declare global {
  interface Window {
    forma: FormaBridge;
  }
}

export const forma = window.forma;
export const isMac = forma.platform === 'darwin';
export const send = (cmd: Command) => forma.send(cmd);
export const query = <T,>(q: Query) => forma.query(q) as Promise<T>;

let snapshot: WindowSnapshot | null = null;
const listeners = new Set<() => void>();
const set = (s: WindowSnapshot | null) => {
  if (!s) return;
  snapshot = s;
  for (const l of listeners) l();
};
void forma.hello().then(set);
forma.onState(set);

export function useSnapshot(): WindowSnapshot | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => snapshot,
  );
}

export function useUiEvent(cb: (e: UiEvent) => void): void {
  useEffect(() => forma.onEvent(cb), [cb]);
}

/** Effective theme and motion, written onto <html> so tokens follow. */
export function useAppearance(s: WindowSnapshot | null): void {
  const dark = useMedia('(prefers-color-scheme: dark)');
  const reduce = useMedia('(prefers-reduced-motion: reduce)');
  useEffect(() => {
    if (!s) return;
    const root = document.documentElement;
    const theme = s.settings.theme === 'system' ? (dark ? 'dark' : 'light') : s.settings.theme;
    root.dataset.theme = theme;
    root.dataset.density = s.settings.density;
    root.dataset.motion = s.settings.motion === 'system' ? (reduce ? 'reduced' : 'full') : s.settings.motion;
    root.style.setProperty('--inset', `${s.settings.canvasInset}px`);
  }, [s, dark, reduce]);
}

export function useMedia(q: string): boolean {
  const [m, setM] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const mq = matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [q]);
  return m;
}
