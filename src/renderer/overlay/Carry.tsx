// The carried page (r6 motion pass, notes/r6-motion.md "Tab switching" and "Window opening").
//
// The page is a native view: nothing can move it. So when the active tab changes, main captures
// the old page and holds the overlay (holder `carry`); this layer shows that image exactly where
// the page is (frame 0 = the live page), tells main it has painted it (`carry.ready`), main swaps
// the native view underneath, and then the image leaves with direction and depth: it travels
// sideways off the page area on R6.carry while it recedes (scale 0.94, darkening), and a veil
// over the revealed new page lifts as it goes. The image is opaque and the only thing that moves,
// so the two pages never overlap: one page carries the move. Then `carry.done` releases the hold.
//
// Window opening (kind 'arrive'): the page area starts as the ground (the capsule assembles in
// the band, in the chrome), then main sends the first painted frame of the page and it rises into
// place on R6.rise; with no image (a slow site, the start page) the ground simply lifts.
//
// Interruptible: a new switch during a flight adds a new sheet on top; the old one keeps flying.
// Reduced motion: the image fades out over the new page instead of travelling.
//
// Protocol (main side by agent L): event `carry:start {id, kind, dir, image}`, event
// `carry:image {id, image}`; commands `carry.ready {id}`, `carry.done {id}`. Unknown to an older
// main, so every message here is typed loosely and harmless when ignored.

import { useCallback, useEffect, useRef } from 'react';
import type { WindowSnapshot } from '../../shared/types';
import type { Command } from '../../shared/commands';
import { send, useUiEvent } from '../lib/bridge';
import { onFrame, reduced } from '../lib/motion';
import { Spring } from '../lib/spring';
import { pageFor } from '../lib/anchor';
import { R6 } from '../island/springs';
import { clamp, smooth } from '../island/geometry';
import { afterPaint } from './afterPaint';

type Kind = 'switch' | 'arrive';
interface CarryStart { type: 'carry:start'; id: number; kind: Kind; dir: -1 | 0 | 1; image: string | null }
interface CarryImage { type: 'carry:image'; id: number; image: string | null }

const tell = (cmd: { type: 'carry.ready' | 'carry.done'; id: number }) => void send(cmd as unknown as Command);

interface Flight {
  id: number;
  kind: Kind;
  dir: number;
  el: HTMLDivElement;
  img: HTMLImageElement | null;
  shade: HTMLDivElement | null;
  edge: HTMLDivElement | null;
  veil: HTMLDivElement | null;
  cover: HTMLDivElement | null;
  page: { x: number; y: number; w: number; h: number };
  from: string | null;
  phase: 'loading' | 'ready' | 'go' | 'gone';
  t: number;
  waitFor: number;
  x: Spring;
  y: Spring;
  o: Spring;
  written: string;
}

function rectOfPage(windowId: number) {
  const p = pageFor(windowId);
  if (p && p.width > 0 && p.height > 0) return { x: p.x, y: p.y, w: p.width, h: p.height };
  return { x: 0, y: 56, w: innerWidth, h: innerHeight - 56 };
}

const div = (css: string) => {
  const d = document.createElement('div');
  d.style.cssText = css;
  return d;
};

export function CarryLayer({ s }: { s: WindowSnapshot }) {
  const root = useRef<HTMLDivElement>(null);
  const flights = useRef<Flight[]>([]);
  const stop = useRef<null | (() => void)>(null);
  const snap = useRef(s);
  snap.current = s;
  const lastId = useRef(0);

  const finishIfIdle = useCallback(() => {
    if (flights.current.length) return;
    const id = lastId.current;
    // one painted empty frame before main hides the overlay: the next show starts clean
    afterPaint(() => {
      if (!flights.current.length) tell({ type: 'carry.done', id });
    });
  }, []);

  const frame = useCallback((dt: number): boolean => {
    const red = reduced();
    const now = performance.now();
    let moving = false;
    for (const f of [...flights.current]) {
      f.t += dt;
      const cur = snap.current;
      if (f.phase === 'ready') {
        moving = true;
        if (f.kind === 'switch') {
          const swapped = cur.activeTabId !== f.from;
          const tab = cur.tabs.find((t) => t.id === cur.activeTabId);
          // a tab waking from sleep has nothing painted yet: hold the old page a little longer
          const painted = !tab?.loading || f.t > 0.26;
          if ((swapped && painted && now >= f.waitFor) || f.t > 0.9) {
            if (!f.waitFor) {
              // two frames after the swap so the new view has composited under us
              f.waitFor = now + 34;
            } else {
              f.phase = 'go';
              f.x.to(-f.dir * (f.page.w + 60), R6.carry);
              if (f.veil) f.veil.style.opacity = red ? '0' : '0.22';
              if (red || !f.dir) f.o.to(0, R6.fade);
            }
          } else if (swapped && painted && !f.waitFor) f.waitFor = now + 34;
        } else if (f.kind === 'arrive' && f.img && f.t > 0.3) {
          f.phase = 'go';
          f.o.to(1, R6.fade);
          if (red) {
            f.y.jump(0);
          } else f.y.to(0, R6.rise);
        }
      }
      if (f.phase === 'go') {
        const a = red ? (f.x.jump(f.x.target), false) : f.x.step(dt);
        const b = f.y.step(dt);
        const c = f.o.step(dt);
        moving = moving || a || b || c;
        const fades = red || !f.dir;
        const done =
          f.kind === 'switch'
            ? fades ? !c && f.o.x <= 0.002 : Math.abs(f.x.x) >= f.page.w
            : !b && !c && f.o.x >= 0.998;
        if (done) {
          f.phase = 'gone';
          f.el.remove();
          f.veil?.remove();
          flights.current = flights.current.filter((x) => x !== f);
          continue;
        }
      }
      draw(f);
    }
    if (!moving) {
      stop.current = null;
      finishIfIdle();
    }
    return moving;
  }, [finishIfIdle]);

  const kick = useCallback(() => {
    if (!stop.current) stop.current = onFrame(frame);
  }, [frame]);

  function draw(f: Flight) {
    if (f.kind === 'switch') {
      const prog = clamp(Math.abs(f.x.x) / f.page.w, 0, 1);
      const sc = 1 - 0.06 * smooth(Math.min(1, prog * 1.7));
      const key = `${f.x.x.toFixed(2)}|${sc.toFixed(4)}|${f.o.x.toFixed(3)}`;
      if (key === f.written) return;
      f.written = key;
      f.el.style.transform = `translate3d(${f.x.x.toFixed(2)}px,0,0) scale(${sc.toFixed(4)})`;
      f.el.style.opacity = f.o.x >= 0.999 ? '' : f.o.x.toFixed(3);
      if (f.shade) f.shade.style.opacity = (0.3 * smooth(prog * 1.4)).toFixed(3);
      if (f.edge) f.edge.style.opacity = (smooth(prog * 6) * (1 - smooth((prog - 0.75) / 0.25))).toFixed(3);
      if (f.veil && f.phase === 'go') f.veil.style.opacity = (0.22 * (1 - smooth(prog))).toFixed(3);
    } else {
      const key = `${f.y.x.toFixed(2)}|${f.o.x.toFixed(3)}`;
      if (key === f.written) return;
      f.written = key;
      if (f.img) {
        f.img.style.transform = `translate3d(0,${f.y.x.toFixed(2)}px,0)`;
        f.img.style.opacity = f.o.x.toFixed(3);
      }
    }
  }

  const start = useCallback((e: CarryStart) => {
    const host = root.current;
    if (!host) return;
    lastId.current = Math.max(lastId.current, e.id);
    const page = rectOfPage(snap.current.windowId);
    const el = div(`position:absolute;left:${page.x}px;top:${page.y}px;width:${page.w}px;height:${page.h}px;transform-origin:50% 50%;will-change:transform,opacity;contain:strict;`);
    const f: Flight = {
      id: e.id, kind: e.kind, dir: e.dir, el, img: null, shade: null, edge: null, veil: null, cover: null, page,
      from: snap.current.activeTabId, phase: 'loading', t: 0, waitFor: 0,
      x: new Spring(0, R6.carry, 0.2), y: new Spring(0, R6.rise, 0.05), o: new Spring(1, R6.fade, 0.002), written: '',
    };
    if (e.kind === 'switch') {
      if (!e.image) {
        tell({ type: 'carry.done', id: e.id });
        return;
      }
      // the veil sits over the new page, under the sheet: it lifts as the sheet leaves
      const veil = div(`position:absolute;left:${page.x}px;top:${page.y}px;width:${page.w}px;height:${page.h}px;background:#000;opacity:0;will-change:opacity;`);
      const img = document.createElement('img');
      img.style.cssText = `position:absolute;inset:0;width:${page.w}px;height:${page.h}px;display:block;`;
      img.draggable = false;
      img.alt = '';
      const shade = div('position:absolute;inset:0;background:#000;opacity:0;will-change:opacity;');
      // a soft shadow along the edge that leads the reveal (the trailing edge of the sheet)
      const side = e.dir >= 0 ? 'right' : 'left';
      const edge = div(`position:absolute;top:0;bottom:0;${side}:-28px;width:28px;opacity:0;background:linear-gradient(to ${side}, rgba(0,0,0,.28), rgba(0,0,0,0));`);
      el.append(img, shade, edge);
      Object.assign(f, { img, shade, edge, veil });
      host.append(veil, el);
      img.src = e.image;
      f.el.style.visibility = 'hidden';
      void img.decode().catch(() => undefined).then(() => {
        if (f.phase === 'gone') return;
        f.el.style.visibility = '';
        f.phase = 'ready';
        afterPaint(() => tell({ type: 'carry.ready', id: e.id }));
        f.t = 0;
        kick();
      });
    } else {
      // arrive: the ground covers the page area from the first frame
      const cover = div('position:absolute;inset:0;background:var(--island-ground);');
      el.append(cover);
      f.cover = cover;
      host.append(el);
      f.phase = 'ready';
      afterPaint(() => tell({ type: 'carry.ready', id: e.id }));
      kick();
    }
    flights.current.push(f);
  }, [kick]);

  const image = useCallback((e: CarryImage) => {
    const f = flights.current.find((x) => x.id === e.id && x.kind === 'arrive');
    if (!f) return;
    if (!e.image) {
      // nothing to raise: the ground lifts away over whatever the page has drawn
      f.img = null;
      f.phase = 'go';
      f.o.jump(1);
      f.o.to(0, R6.fade);
      const cover = f.cover;
      f.cover = null;
      const tick = onFrame((dt) => {
        f.o.step(dt);
        if (cover) cover.style.opacity = f.o.x.toFixed(3);
        if (f.o.x <= 0.002) {
          f.el.remove();
          flights.current = flights.current.filter((x) => x !== f);
          finishIfIdle();
          return false;
        }
        return true;
      });
      void tick;
      return;
    }
    const img = document.createElement('img');
    img.style.cssText = `position:absolute;inset:0;width:${f.page.w}px;height:${f.page.h}px;display:block;opacity:0;will-change:transform,opacity;`;
    img.draggable = false;
    img.alt = '';
    img.src = e.image;
    void img.decode().catch(() => undefined).then(() => {
      f.el.append(img);
      f.img = img;
      f.o.jump(0);
      f.y.jump(reduced() ? 0 : 40);
      f.t = Math.max(f.t, 0);
      kick();
    });
  }, [kick, finishIfIdle]);

  useUiEvent(
    useCallback((e: { type: string }) => {
      if (e.type === 'carry:start') start(e as unknown as CarryStart);
      else if (e.type === 'carry:image') image(e as unknown as CarryImage);
    }, [start, image]) as never,
  );

  useEffect(() => () => stop.current?.(), []);

  return <div ref={root} className="carry-layer" style={{ position: 'fixed', inset: 0, pointerEvents: 'none', overflow: 'hidden' }} aria-hidden="true" />;
}
