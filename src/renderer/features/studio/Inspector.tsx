// Element and typography inspector. The overlay takes the pointer; each frame at most one
// probe of the element under it runs in the page's isolated world. Click locks the
// selection, arrows walk the tree, Esc releases, then exits. Page values are text only.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { WindowSnapshot } from '../../../shared/types';
import type { InspectStep } from '../../../shared/features/studio';
import { aiPrompt, cssProps, px, toCss, type CssGroup, type CssProp, type InspectResult, type Sides } from '../../../shared/features/studio-inspect';
import { query, send } from '../../lib/bridge';
import { Icon } from '../../icons/Icon';
import { clamp, copy, snap, useOrigin, usePassThrough } from './lib';
import { capsuleFor } from '../../lib/anchor';
import { IslandSurface, type Rect } from '../../island/surface';
import { clamp as clampN, smooth } from '../../island/geometry';
import { Spring } from '../../lib/spring';
import { R6 } from '../../island/springs';
import { isR6, onFrame, reduced } from '../../lib/motion';

/**
 * r6 (settings.motionSet): the highlight boxes glide from one element to the next on a spring
 * (R6.glide) instead of jumping; the first box of a hover appears in place. r5: the box itself.
 */
function useGlide(box: Box | null): Box | null {
  const r6 = isR6();
  const st = useRef<{ x: Spring; y: Spring; w: Spring; h: Spring } | null>(null);
  const stop = useRef<null | (() => void)>(null);
  const [, force] = useState(0);
  useLayoutEffect(() => {
    if (!box || !r6 || reduced()) {
      st.current = null;
      stop.current?.();
      stop.current = null;
      return;
    }
    const g = st.current;
    if (!g) {
      st.current = { x: new Spring(box.x, R6.glide, 0.05), y: new Spring(box.y, R6.glide, 0.05), w: new Spring(box.w, R6.glide, 0.05), h: new Spring(box.h, R6.glide, 0.05) };
      return;
    }
    g.x.to(box.x, R6.glide);
    g.y.to(box.y, R6.glide);
    g.w.to(box.w, R6.glide);
    g.h.to(box.h, R6.glide);
    if (!stop.current) {
      stop.current = onFrame((dt) => {
        const c = st.current;
        if (!c) return false;
        const m = [c.x.step(dt), c.y.step(dt), c.w.step(dt), c.h.step(dt)].some(Boolean);
        force((n) => n + 1);
        if (!m) stop.current = null;
        return m;
      });
    }
  }, [box?.x, box?.y, box?.w, box?.h, r6]);
  useEffect(() => () => stop.current?.(), []);
  const g = st.current;
  if (!box || !g) return box;
  return { x: g.x.x, y: g.y.x, w: Math.max(0, g.w.x), h: Math.max(0, g.h.x) };
}


export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Live hover + lock, shared by the inspector and the element mode of the capture tool. */
export function useProbe(s: WindowSnapshot, enabled: boolean) {
  const view = s.studio.view!;
  const { ox, oy } = useOrigin(view);
  const [result, setResult] = useState<InspectResult | null>(null);
  const [locked, setLocked] = useState(false);
  const point = useRef<{ x: number; y: number } | null>(null);
  const sent = useRef<string>('');
  const busy = useRef(false);
  const lockedRef = useRef(false);
  const raf = useRef(0);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      cancelAnimationFrame(raf.current);
    };
  }, []);

  const run = useCallback(
    async (force = false) => {
      const p = point.current;
      if (!enabled || busy.current || !p || lockedRef.current) return;
      const key = `${p.x}|${p.y}`;
      if (!force && key === sent.current) return;
      sent.current = key;
      busy.current = true;
      const r = await query<InspectResult | null>({
        type: 'studio.inspect',
        x: clamp((p.x - ox) / view.zoom, -1, 20_000),
        y: clamp((p.y - oy) / view.zoom, -1, 20_000),
        lock: false,
      });
      busy.current = false;
      if (!live.current || lockedRef.current) return;
      setResult(r);
      if (`${point.current?.x}|${point.current?.y}` !== key) void run(); // the pointer moved meanwhile
    },
    [enabled, ox, oy, view.zoom],
  );

  const move = useCallback(
    (clientX: number, clientY: number) => {
      point.current = { x: clientX, y: clientY };
      if (!raf.current)
        raf.current = requestAnimationFrame(() => {
          raf.current = 0;
          void run();
        });
    },
    [run],
  );

  const lock = useCallback(async () => {
    const p = point.current;
    if (!p) return;
    lockedRef.current = true;
    setLocked(true);
    const r = await query<InspectResult | null>({
      type: 'studio.inspect',
      x: clamp((p.x - ox) / view.zoom, -1, 20_000),
      y: clamp((p.y - oy) / view.zoom, -1, 20_000),
      lock: true,
    });
    if (live.current && r) setResult(r);
  }, [ox, oy, view.zoom]);

  const step = useCallback(async (dir: InspectStep) => {
    const r = await query<InspectResult | null>({ type: 'studio.inspect.step', dir });
    if (live.current && r) setResult(r);
  }, []);

  const unlock = useCallback(() => {
    lockedRef.current = false;
    setLocked(false);
    sent.current = '';
    void run(true);
  }, [run]);

  /** After the page scrolls under us, re-read geometry for a few frames while it settles. */
  const settle = useCallback(() => {
    const until = performance.now() + 360;
    const tick = () => {
      if (!live.current) return;
      if (lockedRef.current) void step('self');
      else void run(true);
      if (performance.now() < until) window.setTimeout(tick, 60);
    };
    window.setTimeout(tick, 30);
  }, [run, step]);

  const box: Box | null = result
    ? { x: ox + result.x * view.zoom, y: oy + result.y * view.zoom, w: result.width * view.zoom, h: result.height * view.zoom }
    : null;
  return { ox, oy, result, box, locked, move, lock, unlock, step, settle };
}

export function Inspector({ s, closing }: { s: WindowSnapshot; closing: boolean }) {
  const view = s.studio.view!;
  const probe = useProbe(s, true);
  const { ox, oy, result, box, locked } = probe;
  const glided = useGlide(result ? box : null);
  const pass = usePassThrough(ox, oy);
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set());
  const props = result ? cssProps(result) : [];
  const chosen = props.filter((p) => !excluded.has(p.prop));

  const copyCss = useCallback(() => {
    if (!chosen.length) return;
    copy(toCss(chosen), `${chosen.length} CSS ${chosen.length === 1 ? 'property' : 'properties'}`);
  }, [chosen]);

  const copyAi = useCallback(() => {
    if (!result) return;
    const tab = s.tabs.find((t) => t.id === view.tabId) ?? s.tabs.find((t) => t.id === s.activeTabId);
    copy(aiPrompt(result, toCss(chosen), { url: tab?.url ?? '', title: tab?.title ?? '' }, view.width / (view.zoom || 1)), 'Element for AI');
  }, [result, chosen, s.tabs, s.activeTabId, view]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const inCard = (e.target as HTMLElement | null)?.closest?.('.si-card');
      if (e.key === 'Escape') {
        e.preventDefault();
        if (locked) probe.unlock();
        else void send({ type: 'studio.tool', tool: null });
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && result) {
        e.preventDefault();
        copyCss();
        return;
      }
      if (inCard && (e.key === 'Enter' || e.key === ' ')) return;
      if (e.key === 'Enter' && !locked) {
        e.preventDefault();
        void probe.lock();
        return;
      }
      if (!locked) return;
      const dirs: Record<string, InspectStep> = { ArrowUp: 'parent', ArrowDown: 'child', ArrowLeft: 'prev', ArrowRight: 'next' };
      const dir = dirs[e.key];
      if (dir) {
        e.preventDefault();
        void probe.step(dir);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [locked, probe, result, copyCss]);

  return (
    <div
      className="si-surface"
      data-closing={closing}
      data-locked={locked}
      onPointerMove={(e) => {
        if (e.target === e.currentTarget || !locked) probe.move(e.clientX, e.clientY);
      }}
      onPointerDown={(e) => {
        if (e.target !== e.currentTarget || e.button !== 0) return;
        e.preventDefault();
        if (locked) probe.unlock();
        probe.move(e.clientX, e.clientY);
        void probe.lock();
      }}
      onWheel={(e) => {
        if (e.target !== e.currentTarget) return;
        pass.wheel(e);
        probe.settle();
      }}
    >
      {result && glided && <Boxes r={result} box={glided} zoom={view.zoom} locked={locked} />}
      <InspectDock
        s={s}
        r={result}
        box={box}
        view={{ x: ox, y: oy, w: view.width, h: view.height }}
        zoom={view.zoom}
        locked={locked}
        closing={closing}
        props={props}
        excluded={excluded}
        toggle={(p) =>
          setExcluded((old) => {
            const next = new Set(old);
            if (next.has(p)) next.delete(p);
            else next.add(p);
            return next;
          })
        }
        onCopy={copyCss}
        onCopyAi={copyAi}
        count={chosen.length}
        step={probe.step}
      />
    </div>
  );
}

// ── the boxes over the page ───────────────────────────────────────────────────

const grow = (b: Box, s: Sides, k: number): Box => ({
  x: b.x - s[3] * k,
  y: b.y - s[0] * k,
  w: b.w + (s[1] + s[3]) * k,
  h: b.h + (s[0] + s[2]) * k,
});

function band(b: Box, s: Sides, k: number): React.CSSProperties {
  const sx = snap(b.x);
  const sy = snap(b.y);
  return {
    transform: `translate(${sx}px, ${sy}px)`,
    width: Math.max(0, snap(b.x + b.w) - sx),
    height: Math.max(0, snap(b.y + b.h) - sy),
    borderWidth: s.map((v) => `${snap(Math.max(0, v) * k)}px`).join(' '),
  };
}

export function Boxes({ r, box, zoom, locked }: { r: InspectResult; box: Box; zoom: number; locked: boolean }) {
  const pos = (v: Sides) => v.map((x) => Math.max(0, x)) as Sides;
  const margin = grow(box, pos(r.margin), zoom);
  const inner = grow(box, pos(r.border).map((x) => -x) as Sides, zoom);
  const zero: Sides = [0, 0, 0, 0];
  const labels: { x: number; y: number; v: number; kind: 'm' | 'p' }[] = [];
  const addLabels = (outer: Box, s: Sides, kind: 'm' | 'p') => {
    const k = zoom;
    const [t, rt, b, l] = s.map((v) => Math.max(0, v)) as Sides;
    if (t * k >= 14) labels.push({ x: outer.x + outer.w / 2, y: outer.y + (t * k) / 2, v: t, kind });
    if (b * k >= 14) labels.push({ x: outer.x + outer.w / 2, y: outer.y + outer.h - (b * k) / 2, v: b, kind });
    if (l * k >= 22) labels.push({ x: outer.x + (l * k) / 2, y: outer.y + outer.h / 2, v: l, kind });
    if (rt * k >= 22) labels.push({ x: outer.x + outer.w - (rt * k) / 2, y: outer.y + outer.h / 2, v: rt, kind });
  };
  addLabels(margin, pos(r.margin), 'm');
  addLabels(inner, pos(r.padding), 'p');

  const below = box.y + box.h + 28;
  const tagY = below < window.innerHeight - 8 ? box.y + box.h + 6 : box.y - 26;
  return (
    <div className="si-boxes" data-locked={locked} aria-hidden>
      <div className="si-band si-margin" style={band(margin, pos(r.margin), zoom)} />
      <div className="si-band si-border" style={band(box, pos(r.border), 1 * zoom)} />
      <div className="si-band si-padding" style={band(inner, pos(r.padding), zoom)} />
      <div className="si-band si-content" style={band(grow(inner, pos(r.padding).map((x) => -x) as Sides, zoom), zero, zoom)} />
      <div className="si-band si-outline" style={{ ...band(box, zero, zoom), borderWidth: undefined }} />
      {labels.map((l, i) => (
        <span key={i} className="si-num mono" data-kind={l.kind} style={{ transform: `translate(${snap(l.x)}px, ${snap(l.y)}px) translate(-50%, -50%)` }}>
          {Math.round(l.v * 10) / 10}
        </span>
      ))}
      <span className="si-tag mono" style={{ transform: `translate(${snap(Math.max(4, box.x))}px, ${snap(Math.max(4, tagY))}px)` }}>
        <b>{r.tag}</b> {fmt(r.width)} × {fmt(r.height)}
      </span>
    </div>
  );
}

const fmt = (n: number) => String(Math.round(n * 100) / 100);

// ── the readout card ─────────────────────────────────────────────────────────

const CARD_W = 384;
const EDGE = 12; // from the page's edges

const GROUPS: CssGroup[] = ['Box', 'Layout', 'Fill', 'Type'];

type Side = 'right' | 'left';

/** How much of `b` lies inside the column a docked card takes on `side`. */
function overlapX(b: Box, side: Side, v: Box): number {
  const x0 = side === 'right' ? v.x + v.w - EDGE - CARD_W - EDGE : v.x;
  const x1 = side === 'right' ? v.x + v.w : v.x + EDGE + CARD_W + EDGE;
  return Math.max(0, Math.min(b.x + b.w, x1) - Math.max(b.x, x0));
}

/**
 * The readout docks at the page's top right (Ada, still 05): an island body that comes out from
 * under the band at the capsule, moves aside (ISLAND.move) and grows down to its content. When the
 * element under the pointer sits in its column it moves to the other side. Closing mirrors it.
 */
function InspectDock(props: {
  s: WindowSnapshot;
  r: InspectResult | null;
  box: Box | null;
  view: Box;
  zoom: number;
  locked: boolean;
  closing: boolean;
  props: CssProp[];
  excluded: Set<string>;
  toggle: (prop: string) => void;
  onCopy: () => void;
  onCopyAi: () => void;
  count: number;
  step: (d: InspectStep) => void;
}) {
  const { s, r, box, view, closing } = props;
  const stageRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLElement | null>(null);
  const surface = useRef<IslandSurface | null>(null);
  const [layer, setLayer] = useState<HTMLElement | null>(null);
  const [side, setSide] = useState<Side>('right');
  const opened = useRef(false);

  // the capsule, in this overlay's coordinates (the overlay is fitted to the page)
  const home = (): Rect => {
    const sv = s.studio.view;
    const c = capsuleFor(s.windowId);
    const dx = sv ? sv.x - view.x : 0;
    const dy = sv ? sv.y - view.y : 56;
    if (c && c.width > 0) return { x: c.x - dx, y: c.y - dy, w: c.width, h: c.height };
    return { x: view.x + view.w / 2 - 180, y: view.y - 50, w: 360, h: 44 };
  };

  useLayoutEffect(() => {
    const sf = new IslandSurface({
      parent: stageRef.current!,
      from: home(),
      className: 'si-island',
      r6: isR6(),
      onFrame: (x) => {
        const card = cardRef.current;
        if (!card) return;
        const rr = x.rect;
        card.style.transform = `translate3d(${rr.x.toFixed(2)}px,${rr.y.toFixed(2)}px,0)`;
        // the text arrives once the body has left the band and found its width
        const o = smooth(clampN((x.progress - 0.2) / 0.5, 0, 1));
        card.style.opacity = o > 0.996 ? '' : o.toFixed(3);
      },
      onClosed: () => sf.destroy(),
    });
    surface.current = sf;
    setLayer(sf.content);
    return () => {
      sf.destroy();
      surface.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // aside: leave the column the element is in
  useEffect(() => {
    if (!box) return;
    const other: Side = side === 'right' ? 'left' : 'right';
    if (overlapX(box, side, view) > 0 && overlapX(box, other, view) < overlapX(box, side, view)) setSide(other);
  }, [box?.x, box?.w, side, view.x, view.w]);

  // target: the card's height, the side
  const retarget = useCallback(() => {
    const sf = surface.current;
    const card = cardRef.current;
    if (!sf || closing) return;
    const h = Math.min(card ? card.offsetHeight : 120, view.h - EDGE * 2);
    const cx = side === 'right' ? view.x + view.w - EDGE - CARD_W / 2 : view.x + EDGE + CARD_W / 2;
    const t = { w: CARD_W, h: Math.max(44, h), cx, y: view.y + EDGE };
    if (!opened.current) {
      opened.current = true;
      sf.open(t);
    } else sf.morph(t);
  }, [closing, side, view.x, view.y, view.w, view.h]);
  useLayoutEffect(() => {
    retarget();
  });
  useEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const ro = new ResizeObserver(() => retarget());
    ro.observe(card);
    return () => ro.disconnect();
  }, [layer, retarget]);
  useEffect(() => {
    if (closing) {
      surface.current?.setHome(home());
      surface.current?.close();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [closing]);

  return (
    <div ref={stageRef} className="si-dock">
      {layer &&
        createPortal(
          <InspectCard {...props} maxH={view.h - EDGE * 2} cardRef={(el) => { cardRef.current = el; }} />,
          layer,
        )}
    </div>
  );
}

function InspectCard({
  s, r, view, locked, props, excluded, toggle, onCopy, onCopyAi, count, step, maxH, cardRef,
}: {
  s: WindowSnapshot;
  r: InspectResult | null;
  view: Box;
  locked: boolean;
  props: CssProp[];
  excluded: Set<string>;
  toggle: (prop: string) => void;
  onCopy: () => void;
  onCopyAi: () => void;
  count: number;
  step: (d: InspectStep) => void;
  maxH: number;
  cardRef: (el: HTMLElement | null) => void;
}) {
  const ident = r ? `${r.id ? `#${r.id}` : ''}${r.classes ? `.${r.classes.trim().split(/\s+/).slice(0, 3).join('.')}` : ''}` : '';
  const host = s.studio.view?.host ?? '';

  return (
    <aside
      ref={cardRef}
      className="si-card"
      data-locked={locked}
      aria-label={r ? `Inspector: ${r.tag}` : 'Inspector'}
      style={{ width: CARD_W, maxHeight: maxH }}
    >
      <header className="si-head">
        {r ? (
          <>
            <div className="si-title">
              {r.path && <span className="si-path mono">{r.path}</span>}
              {r.path && <span className="si-sep" aria-hidden>›</span>}
              <span className="si-el mono">{r.tag}{ident && <span className="si-ident">{ident}</span>}</span>
            </div>
            <div className="si-meta mono">
              <span>{fmt(r.width)} × {fmt(r.height)}</span>
              {host && <span className="si-mhost">{host}</span>}
            </div>
          </>
        ) : (
          <>
            <div className="si-title"><span className="si-el si-wait">Point at an element</span></div>
            <div className="si-meta mono">{host && <span className="si-mhost">{host}</span>}</div>
          </>
        )}
        {locked && r && (
          <div className="si-nav">
            <button className="si-ib isl-ctl isl-focus" aria-label="Select parent" title="Parent (↑)" disabled={!r.canParent} onClick={() => step('parent')}>
              <Icon name="chevronUp" />
            </button>
            <button className="si-ib isl-ctl isl-focus" aria-label="Select first child" title="First child (↓)" disabled={!r.canChild} onClick={() => step('child')}>
              <Icon name="chevronDown" />
            </button>
          </div>
        )}
      </header>

      {r && <BoxModel r={r} />}

      {r && (
        <div className="si-rows scroll">
          {GROUPS.map((g) => {
            const rows = props.filter((p) => p.group === g);
            if (!rows.length) return null;
            return (
              <section key={g} className="si-group" aria-label={g}>
                <div className="si-group-label">{g === 'Type' ? 'Typography' : g}</div>
                {g === 'Type' && r.font.rendered && (
                  <div className="si-rendered">
                    <span className="si-rendered-k">Rendered</span>
                    <span className="si-rendered-v">{r.font.rendered}</span>
                  </div>
                )}
                {rows.map((p) => (
                  <Row key={p.prop} p={p} on={!excluded.has(p.prop)} locked={locked} toggle={toggle} />
                ))}
              </section>
            );
          })}
          {r.backgroundImage !== 'none' && <p className="si-note">Background has an {r.backgroundImage === 'gradient' ? 'gradient' : 'image'}; it is not copied.</p>}
        </div>
      )}

      <footer className="si-foot">
        {locked && r ? (
          <>
            <button className="si-btn isl-ctl isl-focus si-copy" onClick={onCopy} disabled={!count}>
              <Icon name="copy" /> Copy CSS <span className="mono si-count">{count}</span>
            </button>
            <button className="si-btn si-btn-accent isl-ctl isl-focus si-copy-ai" onClick={onCopyAi} title="Selector, box, layout, type, text, markup and CSS as one prompt">
              Copy for AI
            </button>
            <span className="st-keys si-keys" aria-hidden title="Arrow keys walk the tree, Esc unlocks">
              <span><kbd>Esc</kbd></span>
            </span>
          </>
        ) : (
          <span className="st-keys" aria-hidden>
            <span>Click to lock</span>
            <span><kbd>Esc</kbd> Done</span>
          </span>
        )}
      </footer>
    </aside>
  );
}

const COLORISH = /^(rgb|hsl|oklch|lab|lch|color|#)/i;

function Row({ p, on, locked, toggle }: { p: CssProp; on: boolean; locked: boolean; toggle: (p: string) => void }) {
  const swatch = (p.prop === 'color' || p.prop === 'background-color') && COLORISH.test(p.value);
  return (
    <button
      className="si-row"
      role="checkbox"
      aria-checked={on}
      tabIndex={locked ? 0 : -1}
      disabled={!locked}
      onClick={() => toggle(p.prop)}
      title={`${p.prop}: ${p.value}`}
    >
      <span className="si-box" aria-hidden>
        <Icon name="check" size={10} />
      </span>
      <span className="si-k">{p.prop}</span>
      <span className="si-v mono">
        {swatch && <i className="si-sw" style={{ background: p.value }} />}
        {p.value}
      </span>
    </button>
  );
}

function BoxModel({ r }: { r: InspectResult }) {
  const n = (v: number) => (Math.abs(v) < 0.005 ? '–' : fmt(v));
  const ring = (s: Sides, cls: string, label: string, inner: React.ReactNode) => (
    <div className={`bm ${cls}`}>
      <span className="bm-label">{label}</span>
      <span className="bm-t mono">{n(s[0])}</span>
      <span className="bm-r mono">{n(s[1])}</span>
      <span className="bm-b mono">{n(s[2])}</span>
      <span className="bm-l mono">{n(s[3])}</span>
      {inner}
    </div>
  );
  const cw = r.width - r.padding[1] - r.padding[3] - r.border[1] - r.border[3];
  const ch = r.height - r.padding[0] - r.padding[2] - r.border[0] - r.border[2];
  return (
    <div className="si-bm" aria-label={`Box: ${px(r.width)} by ${px(r.height)}`}>
      {ring(
        r.margin,
        'bm-margin',
        'margin',
        ring(r.border, 'bm-border', 'border', ring(r.padding, 'bm-padding', 'padding', <div className="bm-content mono">{fmt(Math.max(0, cw))} × {fmt(Math.max(0, ch))}</div>)),
      )}
    </div>
  );
}
