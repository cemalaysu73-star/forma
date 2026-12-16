// Shared plumbing for Studio's overlay layer: where the page sits inside the overlay,
// pointer pass-through to the page, lingering presence for exits, and token reads.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { PointerMod, StudioView } from '../../../shared/features/studio';
import { send } from '../../lib/bridge';

/**
 * Origin of the page inside the overlay surface. While only Studio holds the overlay it
 * is fitted to the page (origin 0,0); while the command center is open it spans the window.
 */
export function useOrigin(view: StudioView | null): { ox: number; oy: number } {
  const [size, setSize] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  useEffect(() => {
    const on = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  if (!view) return { ox: 0, oy: 0 };
  const fitted = Math.abs(size.w - view.width) <= 1 && Math.abs(size.h - view.height) <= 1;
  return fitted ? { ox: 0, oy: 0 } : { ox: view.x, oy: view.y };
}

/** Keeps the last non-null value mounted for `ms` after it goes null, flagged as closing. */
export function useLinger<T>(value: T | null, ms: number): { value: T | null; closing: boolean } {
  const [kept, setKept] = useState<T | null>(value);
  const timer = useRef(0);
  useEffect(() => {
    if (value !== null) {
      clearTimeout(timer.current);
      setKept(value);
      return;
    }
    timer.current = window.setTimeout(() => setKept(null), ms);
    return () => clearTimeout(timer.current);
  }, [value, ms]);
  return value !== null ? { value, closing: false } : { value: kept, closing: kept !== null };
}

export const mods = (e: { shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean }): PointerMod[] => {
  const m: PointerMod[] = [];
  if (e.shiftKey) m.push('shift');
  if (e.ctrlKey) m.push('control');
  if (e.altKey) m.push('alt');
  if (e.metaKey) m.push('meta');
  return m;
};

const BUTTON = ['left', 'middle', 'right'] as const;

/**
 * Passes pointer input through to the page, coalescing moves to one per frame and
 * flushing a pending move before any press so the page sees events in order.
 */
export function usePassThrough(ox: number, oy: number) {
  const pending = useRef<{ x: number; y: number; m: PointerMod[] } | null>(null);
  const raf = useRef(0);
  const flush = useCallback(() => {
    cancelAnimationFrame(raf.current);
    raf.current = 0;
    const p = pending.current;
    pending.current = null;
    if (p) void send({ type: 'studio.pointer', kind: 'move', x: p.x, y: p.y, mods: p.m });
  }, []);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  const move = useCallback(
    (e: React.PointerEvent | PointerEvent) => {
      pending.current = { x: e.clientX - ox, y: e.clientY - oy, m: mods(e) };
      if (!raf.current) raf.current = requestAnimationFrame(flush);
    },
    [ox, oy, flush],
  );
  const press = useCallback(
    (kind: 'down' | 'up', e: React.PointerEvent | PointerEvent) => {
      flush();
      void send({
        type: 'studio.pointer', kind, x: e.clientX - ox, y: e.clientY - oy,
        button: BUTTON[e.button] ?? 'left', clicks: Math.min(3, Math.max(1, e.detail || 1)), mods: mods(e),
      });
    },
    [ox, oy, flush],
  );
  const wheel = useCallback(
    (e: React.WheelEvent | WheelEvent) => {
      const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
      void send({ type: 'studio.pointer', kind: 'wheel', x: e.clientX - ox, y: e.clientY - oy, dx: e.deltaX * k, dy: e.deltaY * k, mods: mods(e) });
    },
    [ox, oy],
  );
  return { move, press, wheel };
}

/** Current value of a design token on <html>, e.g. token('--accent'). */
export function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export const reduced = () => document.documentElement.dataset.motion === 'reduced';

/** Snap a CSS length to the device pixel grid so 1-device-pixel lines stay crisp. */
export function snap(v: number): number {
  const d = window.devicePixelRatio || 1;
  return Math.round(v * d) / d;
}

export const hair = () => 1 / (window.devicePixelRatio || 1);

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** Text the user might paste somewhere: never an element, always a string. */
export function copy(text: string, label?: string): void {
  void send({ type: 'studio.copy', text: text.slice(0, 8000), label: label?.slice(0, 48) });
}
