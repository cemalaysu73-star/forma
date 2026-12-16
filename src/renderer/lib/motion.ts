// FORMA's motion runtime. One frame loop drives every JS spring (springs from
// ./spring), and only `transform`, `opacity` and `clip-path` are written per
// frame. Everything is interruptible: a new state retargets the running
// springs and keeps their velocity. Under reduced motion springs jump to their
// targets and only opacity changes (see docs/MOTION.md).

import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { SPRINGS, Spring, releaseVelocity, type SpringParams } from './spring';

export { SPRINGS, Spring } from './spring';

// ── frame loop ─────────────────────────────────────────────────────────────

type Tick = (dt: number) => boolean;
const ticks = new Set<Tick>();
let raf = 0;
let last = 0;

function loop(now: number) {
  // Clamp long frames (a hidden window, a GC pause): the closed-form springs stay exact,
  // but a frame worth of motion should never exceed what a person can follow.
  const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
  last = now;
  for (const t of [...ticks]) if (!t(dt)) ticks.delete(t);
  raf = ticks.size ? requestAnimationFrame(loop) : 0;
}

/** Run `t` every frame until it returns false. Returns a cancel function. */
export function onFrame(t: Tick): () => void {
  ticks.add(t);
  if (!raf) {
    last = performance.now();
    raf = requestAnimationFrame(loop);
  }
  return () => ticks.delete(t);
}

/** True when the UI asked for reduced motion (setting or OS). */
export function reduced(): boolean {
  return document.documentElement.dataset.motion === 'reduced';
}

/** Distance multiplier, as in CSS `--travel`. */
export const travel = () => (reduced() ? 0 : 1);

// ── motion set (r6 try-out) ──────────────────────────────────────────────

/**
 * Which motion pass runs: `settings.motionSet` ('r6' default since 16 Dec 2026, 'r5' the earlier pass). Mirrored on
 * `<html data-motion-set>` so CSS can scope r6 rules (`[data-motion-set='r6'] ...`).
 */
export function motionSet(): 'r5' | 'r6' {
  return document.documentElement.dataset.motionSet === 'r6' ? 'r6' : 'r5';
}

/** True when the r6 motion pass is on. */
export const isR6 = () => motionSet() === 'r6';

/** Keep `<html data-motion-set>` in step with the snapshot's setting (call once per surface). */
export function useMotionSet(s: { settings: { motionSet?: string } } | null | undefined): void {
  const v = s?.settings.motionSet === 'r6' ? 'r6' : 'r5';
  useLayoutEffect(() => {
    if (!s) return;
    document.documentElement.dataset.motionSet = v;
  }, [v, !!s]);
}

// ── presence ──────────────────────────────────────────────────────────────

export type Presence = 'live' | 'exit';

/**
 * Keeps removed items mounted, in place, until `release(key)` is called (or a
 * safety timeout passes) so they can animate out while neighbours close the gap.
 * An item that comes back while leaving is live again at once.
 */
export function usePresence<T>(
  items: T[],
  key: (t: T) => string,
  maxExitMs = 700,
): { list: { item: T; p: Presence }[]; release: (k: string) => void } {
  const prev = useRef<{ item: T; p: Presence }[]>([]);
  const exiting = useRef(new Map<string, { item: T; index: number; timer: number }>());
  const [, bump] = useState(0);
  const release = useRef((k: string) => {
    const e = exiting.current.get(k);
    if (!e) return;
    clearTimeout(e.timer);
    exiting.current.delete(k);
    bump((n) => n + 1);
  }).current;

  const keys = new Set(items.map(key));
  for (const k of keys) {
    const e = exiting.current.get(k);
    if (e) {
      clearTimeout(e.timer);
      exiting.current.delete(k);
    }
  }
  prev.current.forEach((x, index) => {
    const k = key(x.item);
    if (x.p === 'exit' || keys.has(k) || exiting.current.has(k)) return;
    const timer = window.setTimeout(() => release(k), maxExitMs);
    exiting.current.set(k, { item: x.item, index, timer });
  });

  const list: { item: T; p: Presence }[] = items.map((item) => ({ item, p: 'live' }));
  for (const e of [...exiting.current.values()].sort((a, b) => a.index - b.index)) {
    list.splice(Math.min(e.index, list.length), 0, { item: e.item, p: 'exit' });
  }
  prev.current = list;
  return { list, release };
}

// ── list physics ──────────────────────────────────────────────────────────

interface Row {
  id: string;
  el: HTMLElement;
  /** Layout top in the container's content box (offsetTop: transforms excluded). */
  top: number;
  height: number;
  /** Visual offset from `top`, px. FLIP lives here: a layout change shifts it, keeping velocity. */
  y: Spring;
  /** Revealed height while entering or leaving (clip from the bottom), px. */
  size: Spring | null;
  fade: Spring;
  lift: Spring;
  exiting: boolean;
  /** Set while the pointer holds the row: its offset is the pointer's, not a spring's. */
  held: number | null;
  /** Last written style key, to skip identical writes. */
  written: string;
}

export interface DragGroup {
  ids: string[];
}

/**
 * Physics for a vertical list of rows marked `data-row="<id>"` (and
 * `data-p="exit"` while leaving) inside a positioned scroll container:
 *
 * - open: the new row's slot opens with the rows below sliding down (transform), the row is
 *   revealed by a clip that tracks the slot, fades in and settles from 4 px above;
 * - close: the row leaves the flow at once and stays drawn where it was while its clip closes
 *   and it fades; the rows below slide up into the space;
 * - reorder (any cause): FLIP, velocity preserved across interruptions;
 * - drag: the held row follows the pointer 1:1 and lifts; siblings yield with springs;
 * - an indicator element (`data-indicator`) travels to the active row and then stays glued to it.
 */
export class ListPhysics {
  private rows = new Map<string, Row>();
  private mounted = false;
  private stop: (() => void) | null = null;
  private indicator: HTMLElement | null = null;
  private ind = { y: new Spring(0, SPRINGS.snap, 0.1), fade: new Spring(0, SPRINGS.snap, 0.01), glued: false, id: null as string | null, h: 0, left: 0, width: 0, written: '' };
  private drag: {
    id: string;
    group: string[];
    from: number;
    to: number;
    startY: number;
    startScroll: number;
    pitch: number;
    pointerY: number;
    samples: { t: number; y: number }[];
    active: boolean;
  } | null = null;

  constructor(
    private container: HTMLElement,
    private onExitDone: (id: string) => void,
  ) {}

  dispose(): void {
    this.stop?.();
    this.stop = null;
  }

  /** Call after every render (layout effect). `activeId` is the row the indicator marks. */
  sync(activeId: string | null): void {
    const c = this.container;
    this.indicator = c.querySelector<HTMLElement>(':scope > [data-indicator]');
    const els = [...c.querySelectorAll<HTMLElement>('[data-row]')];
    const red = reduced();

    // Reads first (one layout), then writes.
    const measured = els.map((el) => {
      const exiting = el.dataset.p === 'exit';
      return { el, id: el.dataset.row!, exiting, top: exiting ? 0 : el.offsetTop, height: exiting ? 0 : el.offsetHeight };
    });
    const seen = new Set<string>();

    // A drop settles once main's order arrives: the dropped row's layout slot moved.
    if (this.pending) {
      const m = measured.find((x) => x.id === this.pending!.id && !x.exiting);
      if (!m || m.top !== this.pending.top) {
        window.clearTimeout(this.pending.timer);
        this.pending = null;
        this.frozen = null;
      }
    }

    for (const m of measured) {
      seen.add(m.id);
      let r = this.rows.get(m.id);
      if (m.exiting) {
        if (!r || red) {
          // Never seen it settled, or no motion: let it go now.
          if (r) this.rows.delete(m.id);
          queueMicrotask(() => this.onExitDone(m.id));
          continue;
        }
        if (!r.exiting) {
          // It just left the flow: draw it where it was seen, then close and fade.
          r.exiting = true;
          r.held = null;
          r.el = m.el;
          const at = r.top + r.y.x;
          r.el.style.top = `${at}px`;
          r.top = at;
          r.y.jump(0);
          r.size = r.size ?? new Spring(r.height, SPRINGS.settle, 0.2);
          r.size.to(0);
          r.fade.params = SPRINGS.snap;
          r.fade.to(0);
          r.written = '';
        } else if (r.el !== m.el) {
          r.el = m.el;
          r.el.style.top = `${r.top}px`;
          r.written = '';
        }
        continue;
      }

      if (r && !r.exiting) {
        // FLIP: keep where it was seen; the layout moved under it.
        r.y.shift(r.top - m.top);
        r.top = m.top;
        r.height = m.height;
        if (r.el !== m.el) {
          r.el = m.el; // remounted (e.g. moved between groups)
          r.written = '';
        }
        if (red) r.y.jump(0);
      } else {
        if (r?.exiting) {
          // Came back while leaving: continue from what is visible.
          r.el.style.top = '';
        }
        const enter = this.mounted && !red;
        r = {
          id: m.id,
          el: m.el,
          top: m.top,
          height: m.height,
          y: new Spring(enter ? -4 : 0, SPRINGS.settle, 0.2),
          size: enter ? new Spring(0, SPRINGS.settle, 0.2) : null,
          fade: new Spring(this.mounted ? 0 : 1, red ? SPRINGS.sheet : SPRINGS.settle, 0.01),
          lift: new Spring(0, SPRINGS.lift, 0.002),
          exiting: false,
          held: null,
          written: '',
        };
        r.y.to(0);
        r.size?.to(m.height);
        r.fade.to(1);
        this.rows.set(m.id, r);
      }
      r.y.to(this.yieldTarget(r.id));
    }

    for (const [id, r] of this.rows) if (!seen.has(id)) this.rows.delete(id);

    this.syncIndicator(activeId);
    this.mounted = true;
    // Draw the new state before this frame paints: the layout already moved, the
    // springs say where things are seen. Without this write one frame shows the jump.
    for (const r of this.rows.values()) this.write(r);
    this.placeIndicator();
    this.writeIndicator();
    this.kick();
  }

  /** Glue the indicator to its row (or let it travel) without advancing time. */
  private placeIndicator() {
    const ind = this.ind;
    const target = ind.id ? this.rows.get(ind.id) : undefined;
    if (!target || target.exiting) return;
    if (ind.glued) ind.y.jump(target.top + (target.held ?? target.y.x));
    else ind.y.to(target.top + (target.held ?? target.y.target));
  }

  // ── indicator ──
  private syncIndicator(activeId: string | null) {
    const ind = this.ind;
    const row = activeId ? this.rows.get(activeId) : undefined;
    const live = row && !row.exiting ? row : undefined;
    if (live) {
      const inner = live.el.firstElementChild as HTMLElement | null;
      ind.h = inner?.offsetHeight ?? live.height;
      ind.left = (inner?.offsetLeft ?? 0) + live.el.offsetLeft;
      ind.width = inner?.offsetWidth ?? live.el.offsetWidth;
    }
    if (activeId !== ind.id) {
      const visible = ind.fade.target > 0 && ind.fade.x > 0.5;
      ind.id = activeId;
      if (!live) {
        ind.fade.to(0);
      } else if (!visible || reduced()) {
        // Nothing to travel from: appear in place (a quick fade carries the change).
        ind.y.jump(live.top + live.y.x);
        ind.glued = true;
        ind.fade.jump(reduced() ? 0.35 : 0).to(1);
      } else {
        ind.glued = false;
        ind.y.to(live.top + live.y.target, SPRINGS.snap);
        ind.fade.to(1);
      }
    } else if (!live) {
      ind.fade.to(0);
    } else {
      ind.fade.to(1);
    }
    ind.written = '';
  }

  // ── drag ──
  /** Pointer down on a row. Returns false if the row cannot be dragged. */
  press(id: string, group: string[], clientY: number): boolean {
    const r = this.rows.get(id);
    if (!r || r.exiting) return false;
    const from = group.indexOf(id);
    if (from < 0) return false;
    const next = this.rows.get(group[from + 1] ?? '') ?? this.rows.get(group[from - 1] ?? '');
    this.drag = {
      id,
      group,
      from,
      to: from,
      startY: clientY,
      startScroll: this.container.scrollTop,
      pitch: next ? Math.abs(next.top - r.top) : r.height,
      pointerY: clientY,
      samples: [{ t: performance.now(), y: clientY }],
      active: false,
    };
    return true;
  }

  /** Pointer moved. Returns true once the press became a drag. */
  move(clientY: number): boolean {
    const d = this.drag;
    if (!d) return false;
    d.pointerY = clientY;
    d.samples.push({ t: performance.now(), y: clientY });
    if (d.samples.length > 8) d.samples.shift();
    if (!d.active) {
      if (Math.abs(clientY - d.startY) < 5) return false;
      d.active = true;
      const r = this.rows.get(d.id)!;
      r.held = r.y.x; // continue from where it is seen (it may still be settling)
      r.lift.to(1);
      d.startY = clientY - r.y.x;
    }
    this.place();
    this.kick();
    return true;
  }

  /** Distance the held row is from its layout slot, with rubber-banding past the ends. */
  private place() {
    const d = this.drag!;
    const r = this.rows.get(d.id)!;
    const raw = d.pointerY - d.startY + (this.container.scrollTop - d.startScroll);
    const min = -d.from * d.pitch;
    const max = (d.group.length - 1 - d.from) * d.pitch;
    const band = (over: number) => (d.pitch * 0.6 * over) / (over + d.pitch * 0.6); // resists, never stops
    r.held = raw < min ? min - band(min - raw) : raw > max ? max + band(raw - max) : raw;
    d.to = Math.max(0, Math.min(d.group.length - 1, d.from + Math.round(r.held / d.pitch)));
    for (const id of d.group) {
      if (id === d.id) continue;
      this.rows.get(id)?.y.to(this.yieldTarget(id), SPRINGS.glide);
    }
  }

  private yieldTarget(id: string): number {
    const d = this.drag;
    if (!d || !d.active) return this.frozen?.get(id) ?? 0;
    if (id === d.id) return 0;
    const i = d.group.indexOf(id);
    if (i < 0) return 0;
    if (d.from < d.to && i > d.from && i <= d.to) return -d.pitch;
    if (d.from > d.to && i < d.from && i >= d.to) return d.pitch;
    return 0;
  }

  /**
   * Pointer released (or cancelled). Returns the move when the row changed
   * place. The row flies to its new slot at once, carrying the release
   * velocity; siblings hold their yielded places; when main's new order
   * arrives the layout lands under all of them without a jump.
   */
  release(cancel: boolean): { from: number; to: number } | null {
    const d = this.drag;
    this.drag = null;
    if (!d) return null;
    const r = this.rows.get(d.id);
    if (!d.active || !r) return null;
    r.y.x = r.held ?? r.y.x;
    r.y.v = reduced() ? 0 : releaseVelocity(d.samples);
    r.held = null;
    r.lift.to(0);
    const moved = !cancel && d.to !== d.from;
    if (moved) {
      const frozen = new Map<string, number>();
      for (const id of d.group) {
        const i = d.group.indexOf(id);
        let t = 0;
        if (id === d.id) t = (d.to - d.from) * d.pitch;
        else if (d.from < d.to && i > d.from && i <= d.to) t = -d.pitch;
        else if (d.from > d.to && i < d.from && i >= d.to) t = d.pitch;
        frozen.set(id, t);
      }
      this.frozen = frozen;
      window.clearTimeout(this.pending?.timer);
      // If main never reorders (it refused), everything returns home.
      this.pending = { id: d.id, top: r.top, timer: window.setTimeout(() => this.unfreeze(), 700) };
    } else {
      this.frozen = null;
    }
    for (const id of d.group) this.rows.get(id)?.y.to(this.yieldTarget(id), SPRINGS.glide);
    if (reduced()) for (const row of this.rows.values()) row.y.jump(row.y.target);
    this.kick();
    return moved ? { from: d.from, to: d.to } : null;
  }

  /** Targets frozen at a drop, until main's order arrives. */
  private frozen: Map<string, number> | null = null;
  private pending: { id: string; top: number; timer: number } | null = null;

  private unfreeze(): void {
    if (this.pending) window.clearTimeout(this.pending.timer);
    this.pending = null;
    this.frozen = null;
    for (const r of this.rows.values()) if (!r.exiting && r.held === null) r.y.to(0, SPRINGS.glide);
    this.kick();
  }

  get dragging(): string | null {
    return this.drag?.active ? this.drag.id : null;
  }

  // ── frame ──
  private kick() {
    if (this.stop) return;
    this.stop = onFrame((dt) => {
      const moving = this.frame(dt);
      if (!moving) this.stop = null;
      return moving;
    });
  }

  private frame(dt: number): boolean {
    let moving = false;
    const red = reduced();
    const d = this.drag;
    if (d?.active) {
      // Auto-scroll near the edges while dragging.
      const box = this.container.getBoundingClientRect();
      const edge = 28;
      const over = d.pointerY < box.top + edge ? d.pointerY - (box.top + edge) : d.pointerY > box.bottom - edge ? d.pointerY - (box.bottom - edge) : 0;
      if (over) {
        this.container.scrollTop += Math.max(-14, Math.min(14, over * 0.4));
        this.place();
      }
      moving = true;
    }

    for (const r of this.rows.values()) {
      if (red) {
        r.y.jump(r.y.target);
        r.size?.jump(r.size.target);
        r.lift.jump(r.lift.target);
      }
      const a = r.held === null ? r.y.step(dt) : false;
      const b = r.size ? r.size.step(dt) : false;
      const c = r.fade.step(dt);
      const e = r.lift.step(dt);
      if (a || b || c || e || r.held !== null) moving = true;
      if (r.size && !b && r.size.target === r.height && !r.exiting) r.size = null;
      this.write(r);
      if (r.exiting && !b && !c && r.fade.target === 0) {
        r.exiting = false; // released once
        this.rows.delete(r.id);
        const id = r.id;
        queueMicrotask(() => this.onExitDone(id));
      }
    }

    // indicator
    const ind = this.ind;
    const target = ind.id ? this.rows.get(ind.id) : undefined;
    if (target && !target.exiting) {
      // Travelling: head for where the row will rest (never toward where it happens to be),
      // then stay glued to it once they meet.
      const at = target.top + (target.held ?? target.y.x);
      if (ind.glued) ind.y.jump(at);
      else {
        ind.y.to(target.top + (target.held ?? target.y.target));
        if (ind.y.step(dt)) moving = true;
        if (Math.abs(ind.y.x - at) < 0.5 && Math.abs(ind.y.v - target.y.v) < 40) {
          ind.glued = true;
          ind.y.jump(at);
        } else if (!ind.y.resting) moving = true;
      }
    }
    if (ind.fade.step(dt)) moving = true;
    this.writeIndicator();
    return moving;
  }

  private write(r: Row) {
    const y = r.held ?? r.y.x;
    const lift = r.lift.x;
    const clip = r.size ? Math.max(0, r.height - r.size.x) : 0;
    const op = r.fade.x;
    const key = `${y.toFixed(2)}|${lift.toFixed(3)}|${clip.toFixed(2)}|${op.toFixed(3)}`;
    if (key === r.written) return;
    r.written = key;
    const s = r.el.style;
    const still = Math.abs(y) < 0.01 && lift < 0.001;
    s.transform = still ? '' : `translate3d(0, ${y.toFixed(2)}px, 0)${lift > 0.001 ? ` scale(${(1 + 0.012 * lift).toFixed(4)})` : ''}`;
    s.clipPath = clip > 0.01 ? `inset(0 0 ${clip.toFixed(2)}px 0)` : '';
    s.opacity = op > 0.999 ? '' : op.toFixed(3);
    if (lift > 0.001) s.setProperty('--lift', lift.toFixed(3));
    else s.removeProperty('--lift');
  }

  private writeIndicator() {
    const el = this.indicator;
    if (!el) return;
    const ind = this.ind;
    const key = `${ind.y.x.toFixed(2)}|${ind.fade.x.toFixed(3)}|${ind.h}|${ind.left}|${ind.width}`;
    if (key === ind.written) return;
    ind.written = key;
    el.style.transform = `translate3d(${ind.left}px, ${ind.y.x.toFixed(2)}px, 0)`;
    el.style.height = `${ind.h}px`;
    el.style.width = `${ind.width}px`;
    el.style.opacity = ind.fade.x.toFixed(3);
  }
}

/** Binds a ListPhysics to a container for the component's life. */
export function useListPhysics(
  container: RefObject<HTMLElement | null>,
  activeId: string | null,
  onExitDone: (id: string) => void,
): RefObject<ListPhysics | null> {
  const phys = useRef<ListPhysics | null>(null);
  const done = useRef(onExitDone);
  done.current = onExitDone;
  useLayoutEffect(() => {
    const el = container.current;
    if (!el) return;
    const p = new ListPhysics(el, (id) => done.current(id));
    phys.current = p;
    return () => {
      p.dispose();
      phys.current = null;
    };
  }, [container]);
  // After every commit: measure and retarget.
  useLayoutEffect(() => {
    phys.current?.sync(activeId);
  });
  return phys;
}

// ── a single sprung style value ───────────────────────────────────────────

/**
 * Drives one element property from a spring: `set(v)` retargets with velocity
 * kept; `jump(v)` places. `apply` writes the value (keep it to transform,
 * opacity, or a single size on a small subtree).
 */
export class SpringStyle {
  readonly s: Spring;
  private stop: (() => void) | null = null;
  constructor(
    initial: number,
    private apply: (v: number) => void,
    params: SpringParams = SPRINGS.snap,
    precision = 0.1,
  ) {
    this.s = new Spring(initial, params, precision);
    apply(initial);
  }
  set(v: number, params?: SpringParams): void {
    if (reduced()) return this.jump(v);
    if (v === this.s.target && this.stop) return;
    this.s.to(v, params);
    if (this.stop) return;
    this.stop = onFrame((dt) => {
      const moving = this.s.step(dt);
      this.apply(this.s.x);
      if (!moving) this.stop = null;
      return moving;
    });
  }
  jump(v: number): void {
    this.stop?.();
    this.stop = null;
    this.s.jump(v);
    this.apply(v);
  }
  dispose(): void {
    this.stop?.();
    this.stop = null;
  }
}
