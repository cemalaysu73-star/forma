// r6 capsule face changes (notes/r6-motion.md): the host slides by the direction of the tab
// switch, in step with the carried page (the old page leaves left when you go to the next tab, so
// the old host leaves left too); the site mark crossfades to the new favicon. WAAPI only (no
// stylesheet needed), transform and opacity, interruptible: a change mid-flight starts from where
// the elements are. Reduced motion: opacity only.

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { WindowSnapshot } from '../../shared/types';
import { reduced } from '../lib/motion';
import { springEasing } from '../lib/spring';
import { R6 } from './springs';
import { SiteMark } from './face';

const IN = springEasing(R6.row);
const TRAVEL = 14; // px

/**
 * Which way the last tab switch went: +1 to a tab further right in the order (the next tab),
 * -1 to one further left, 0 for anything else (navigation in place, a new tab, first render).
 */
export function useSwitchDir(s: WindowSnapshot): -1 | 0 | 1 {
  const order = s.tabs.map((t) => t.id);
  const prev = useRef<{ id: string | null; order: string[] }>({ id: s.activeTabId, order });
  const dir = useRef<-1 | 0 | 1>(0);
  if (prev.current.id !== s.activeTabId) {
    const a = prev.current.order.indexOf(prev.current.id ?? '');
    const b = order.indexOf(s.activeTabId ?? '');
    dir.current = a >= 0 && b >= 0 && a !== b ? (b > a ? 1 : -1) : 0;
    prev.current = { id: s.activeTabId, order };
  } else prev.current.order = order;
  return dir.current;
}

interface Item {
  k: string;
  node: ReactNode;
  out: boolean;
  dir: number;
}

/**
 * The capsule's host text, changing by direction: the old one slides out `-dir` and fades in
 * 150 ms, the new one slides in from `+dir` on R6.row. With dir 0 the change is vertical (rises
 * 5 px), as in r5. Children are the current content for key `k`.
 */
export function DirSwap({ k, dir, children, className }: { k: string; dir: -1 | 0 | 1; children: ReactNode; className?: string }) {
  const [items, setItems] = useState<Item[]>([{ k, node: children, out: false, dir: 0 }]);
  if (items.find((p) => !p.out)?.k !== k) {
    const next = [...items.filter((p) => p.k !== k).map((p) => ({ ...p, out: true, dir })), { k, node: children, out: false, dir }];
    setItems(next);
  }
  const els = useRef(new Map<string, HTMLSpanElement>());
  // the state each element was last animated to (per element, so a host that leaves, comes back
  // and leaves again animates every time: a key-based memo left it standing over the new host)
  const shown = useRef(new WeakMap<HTMLElement, boolean>());
  useLayoutEffect(() => {
    const red = reduced();
    for (const it of items) {
      const el = els.current.get(it.k);
      if (!el || shown.current.get(el) === it.out) continue;
      shown.current.set(el, it.out);
      if (items.length === 1 && !it.out) {
        el.getAnimations().forEach((a) => a.cancel()); // back in place (a return mid-exit)
        continue; // first render: no motion
      }
      const dx = it.dir * TRAVEL;
      const off = it.dir ? `translate3d(${-dx}px,0,0)` : 'translate3d(0,-5px,0)';
      const on = it.dir ? `translate3d(${dx}px,0,0)` : 'translate3d(0,5px,0)';
      if (it.out) {
        el.getAnimations().forEach((a) => a.cancel());
        const a = el.animate(
          red ? [{ opacity: 1 }, { opacity: 0 }] : [{ transform: 'none', opacity: 1 }, { transform: off, opacity: 0 }],
          { duration: red ? 120 : 150, easing: 'cubic-bezier(.3,0,.8,.15)', fill: 'forwards' },
        );
        const done = () => setItems((p) => p.filter((x) => !(x.k === it.k && x.out)));
        a.finished.then(done, done);
      } else if (red) {
        el.getAnimations().forEach((a) => a.cancel());
        el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: 'linear' });
      } else {
        el.getAnimations().forEach((a) => a.cancel());
        el.animate([{ transform: on }, { transform: 'none' }], { duration: IN.ms, easing: IN.easing });
        el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, delay: 40, easing: 'cubic-bezier(0,0,.2,1)', fill: 'backwards' });
      }
    }
  });
  return (
    <span className={className} style={{ position: 'relative', display: 'inline-grid' }}>
      {items.map((it) => (
        <span
          key={it.k}
          ref={(el) => {
            if (el) els.current.set(it.k, el);
            else els.current.delete(it.k);
          }}
          style={it.out ? { gridArea: '1 / 1', position: 'absolute', left: 0, top: 0, pointerEvents: 'none', whiteSpace: 'nowrap' } : { gridArea: '1 / 1' }}
          aria-hidden={it.out || undefined}
        >
          {it.out ? it.node : children}
        </span>
      ))}
    </span>
  );
}

/**
 * The site mark, crossfading to a new favicon: the old plate shrinks to 0.86 and fades, the new
 * one settles from 1.12 on R6.row. Same element size as SiteMark (16 px by default).
 */
export function MarkSwap({ favicon, url, label, size = 16 }: { favicon: string | null; url: string; label?: string; size?: number }) {
  const k = favicon ?? `l:${label ?? url}`;
  const [items, setItems] = useState<{ k: string; favicon: string | null; url: string; label?: string; out: boolean }[]>([
    { k, favicon, url, label, out: false },
  ]);
  if (items.find((p) => !p.out)?.k !== k) {
    setItems([...items.filter((p) => p.k !== k).map((p) => ({ ...p, out: true })), { k, favicon, url, label, out: false }]);
  }
  const els = useRef(new Map<string, HTMLSpanElement>());
  const shown = useRef(new WeakMap<HTMLElement, boolean>());
  useLayoutEffect(() => {
    const red = reduced();
    for (const it of items) {
      const el = els.current.get(it.k);
      if (!el || shown.current.get(el) === it.out) continue;
      shown.current.set(el, it.out);
      if (!it.out) el.getAnimations().forEach((a) => a.cancel());
      if (items.length === 1 && !it.out) continue;
      if (it.out) {
        const a = el.animate(
          red ? [{ opacity: 1 }, { opacity: 0 }] : [{ transform: 'none', opacity: 1 }, { transform: 'scale(.86)', opacity: 0 }],
          { duration: 140, easing: 'cubic-bezier(.3,0,.8,.15)', fill: 'forwards' },
        );
        const done = () => setItems((p) => p.filter((x) => !(x.k === it.k && x.out)));
        a.finished.then(done, done);
      } else if (red) {
        el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120 });
      } else {
        el.animate([{ transform: 'scale(1.12)' }, { transform: 'none' }], { duration: IN.ms, easing: IN.easing });
        el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: 'cubic-bezier(0,0,.2,1)' });
      }
    }
  });
  return (
    <span style={{ position: 'relative', display: 'inline-grid', width: size, height: size }}>
      {items.map((it) => (
        <span
          key={it.k}
          ref={(el) => {
            if (el) els.current.set(it.k, el);
            else els.current.delete(it.k);
          }}
          style={{ gridArea: '1 / 1', display: 'grid' }}
          aria-hidden={it.out || undefined}
        >
          <SiteMark favicon={it.favicon} url={it.url} label={it.label} size={size} />
        </span>
      ))}
    </span>
  );
}
