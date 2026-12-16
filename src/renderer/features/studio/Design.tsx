// Design overlay: a local PNG/JPEG/WebP mock floated over the live page for pixel-perfect
// checks. Opacity, difference blend (against a fresh frame of the page), 1x / @2x / fit
// width, nudge with arrows (Shift: 10 px), drag to move, follow the page's scroll, and a
// lock that passes the pointer through to the page.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { WindowSnapshot } from '../../../shared/types';
import type { DesignPatch, StudioDesign, StudioFrame, StudioImage } from '../../../shared/features/studio';
import { query, send, useUiEvent } from '../../lib/bridge';
import { Icon } from '../../icons/Icon';
import { SIcon } from './icons';
import { clamp, useOrigin, usePassThrough } from './lib';
import { Range } from './ui';

const set = (patch: DesignPatch) => void send({ type: 'studio.design.set', patch });

export function DesignLayer({ s, d, closing, keys }: { s: WindowSnapshot; d: StudioDesign; closing: boolean; keys: boolean }) {
  const view = s.studio.view;
  const { ox, oy } = useOrigin(view);
  const pass = usePassThrough(ox, oy);
  const [image, setImage] = useState<StudioImage | null>(null);
  const [scroll, setScroll] = useState({ x: 0, y: 0 });
  const [cursor, setCursor] = useState('default');
  const drag = useRef<{ x: number; y: number; dx: number; dy: number } | null>(null);
  const [local, setLocal] = useState<{ x: number; y: number } | null>(null);
  const refresh = useRef(0);
  useEffect(() => () => clearTimeout(refresh.current), []);

  useEffect(() => {
    let live = true;
    void query<StudioImage | null>({ type: 'studio.design.image' }).then((r) => live && setImage(r));
    return () => {
      live = false;
    };
  }, [d.id]);

  // ── follow the page's scroll: a light poll while visible, bursts after wheel input ──
  const poll = useCallback(async () => {
    const r = await query<{ x: number; y: number } | null>({ type: 'studio.scroll' });
    if (r) setScroll((p) => (p.x === r.x && p.y === r.y ? p : r));
  }, []);
  useEffect(() => {
    if (!d.follow || !d.visible) return;
    void poll();
    const t = window.setInterval(() => void poll(), 250);
    return () => clearInterval(t);
  }, [d.follow, d.visible, poll, view?.tabId]);
  const burst = useCallback(() => {
    const until = performance.now() + 500;
    const tick = () => {
      void poll();
      if (performance.now() < until) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, [poll]);

  useUiEvent(useCallback((e) => e.type === 'studio:cursor' && setCursor(e.cursor), []));

  // ── keyboard (only while no tool is active: tools own the keys then) ──
  useEffect(() => {
    if (!keys || d.locked) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'range') return;
      const step = e.shiftKey ? 10 : 1;
      const move: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      const m = move[e.key];
      if (m && t?.getAttribute('type') !== 'range') {
        e.preventDefault();
        set({ x: clamp(d.x + m[0], -20_000, 20_000), y: clamp(d.y + m[1], -20_000, 20_000) });
      } else if (e.key === 'Escape') {
        e.preventDefault();
        set({ visible: false });
      } else if (e.ctrlKey || e.metaKey || e.altKey) {
        return;
      } else if (e.key.toLowerCase() === 'l') {
        set({ locked: true });
      } else if (e.key.toLowerCase() === 'd') {
        set({ blend: d.blend === 'difference' ? 'normal' : 'difference' });
      } else if (/^[0-9]$/.test(e.key)) {
        // Figma's habit: 1 = 10% … 9 = 90%, 0 = 100%.
        set({ opacity: e.key === '0' ? 1 : Number(e.key) / 10 });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keys, d]);

  if (!view) return null;
  const zoom = view.zoom;
  const density = d.scale === '2x' ? 2 : d.scale === 'fit' ? d.width / (view.width / zoom) : 1;
  const w = (d.width / density) * zoom;
  const h = (d.height / density) * zoom;
  const pos = local ?? { x: d.x, y: d.y };
  const sx = d.follow ? scroll.x : 0;
  const sy = d.follow ? scroll.y : 0;
  const left = ox + (pos.x - sx) * zoom;
  const top = oy + (pos.y - sy) * zoom;

  const surface = d.locked
    ? {
        onPointerMove: (e: React.PointerEvent) => e.target === e.currentTarget && pass.move(e),
        onPointerDown: (e: React.PointerEvent) => {
          if (e.target !== e.currentTarget) return;
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          pass.press('down', e);
        },
        onPointerUp: (e: React.PointerEvent) => pass.press('up', e),
        onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
      }
    : {};

  return (
    <div
      className="sd-root"
      data-closing={closing}
      data-locked={d.locked}
      data-interactive={keys}
      style={{ left: ox, top: oy, width: view.width, height: view.height, cursor: d.locked ? cursor : undefined }}
      onWheel={(e) => {
        if ((e.target as HTMLElement).closest('.sd-bar')) return;
        pass.wheel(e);
        burst();
        if (d.blend === 'difference') {
          clearTimeout(refresh.current);
          refresh.current = window.setTimeout(() => void send({ type: 'studio.refresh' }), 160);
        }
      }}
      {...surface}
    >
      <div className="sd-stack" data-blend={d.blend} aria-hidden>
        {d.blend === 'difference' && <PageFrame view={view} ox={ox} oy={oy} />}
        {image && (
          <img
            className="sd-img"
            src={image.dataUrl}
            alt=""
            draggable={false}
            data-movable={!d.locked && keys}
            style={{ left: left - ox, top: top - oy, width: w, height: h, opacity: d.opacity }}
            onPointerDown={(e) => {
              if (d.locked || !keys || e.button !== 0) return;
              e.preventDefault();
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
              drag.current = { x: e.clientX, y: e.clientY, dx: d.x, dy: d.y };
            }}
            onPointerMove={(e) => {
              const g = drag.current;
              if (!g) return;
              setLocal({ x: Math.round(g.dx + (e.clientX - g.x) / zoom), y: Math.round(g.dy + (e.clientY - g.y) / zoom) });
            }}
            onPointerUp={() => {
              if (drag.current && local) set({ x: local.x, y: local.y });
              drag.current = null;
              window.setTimeout(() => setLocal(null), 0);
            }}
          />
        )}
      </div>
      <Bar d={d} view={{ w: view.width, h: view.height }} pos={pos} />
    </div>
  );
}

/** The page's own pixels under the design, so `difference` has something to subtract from. */
function PageFrame({ view, ox, oy }: { view: { width: number; height: number }; ox: number; oy: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const last = useRef(0);
  const load = useCallback(async () => {
    const f = await query<StudioFrame | null>({ type: 'studio.frame' });
    const c = ref.current;
    if (!f || !c || f.id <= last.current) return;
    last.current = f.id;
    c.width = f.width;
    c.height = f.height;
    const data = new Uint8ClampedArray(f.rgba.buffer as ArrayBuffer, f.rgba.byteOffset, f.rgba.byteLength);
    c.getContext('2d')!.putImageData(new ImageData(data, f.width, f.height), 0, 0);
  }, []);
  useEffect(() => {
    void load();
    // Keep the page frame current while comparing: interactions and a slow refresh.
    const t = window.setInterval(() => void send({ type: 'studio.refresh' }), 900);
    return () => clearInterval(t);
  }, [load]);
  useUiEvent(useCallback((e) => e.type === 'studio:frame' && void load(), [load]));
  return <canvas ref={ref} className="sd-page" style={{ left: 0, top: 0, width: view.width, height: view.height }} data-ox={ox} data-oy={oy} />;
}

function Bar({ d, view, pos }: { d: StudioDesign; view: { w: number; h: number }; pos: { x: number; y: number } }) {
  if (d.locked) {
    return (
      <div className="sd-bar sd-pill st-panel" role="toolbar" aria-label="Design overlay, locked" style={{ left: view.w / 2, top: view.h - 52 }}>
        <Icon name="lock" />
        <span>Overlay locked</span>
        <span className="mono sd-dim">{Math.round(d.opacity * 100)}%</span>
        <button className="btn btn-quiet sd-unlock" onClick={() => set({ locked: false })}>
          Unlock
        </button>
      </div>
    );
  }
  const compact = view.w < 760;
  return (
    <div className="sd-bar st-panel" role="toolbar" aria-label="Design overlay" data-compact={compact} style={{ left: view.w / 2, top: view.h - 60 }}>
      {!compact && (
        <span className="sd-name" title={d.name}>
          {d.name}
        </span>
      )}
      <div className="sd-opacity">
        <Range value={Math.round(d.opacity * 100)} min={0} max={100} step={1} label="Opacity" onChange={(v) => set({ opacity: v / 100 })} />
        <span className="mono sd-dim">{Math.round(d.opacity * 100)}%</span>
      </div>
      <button
        className="icon-btn"
        aria-pressed={d.blend === 'difference'}
        aria-label="Difference blend (D)"
        title="Difference blend (D)"
        onClick={() => set({ blend: d.blend === 'difference' ? 'normal' : 'difference' })}
      >
        <SIcon name="blend" />
      </button>
      <div className="st-seg" role="radiogroup" aria-label="Scale">
        {(['1x', '2x', 'fit'] as const).map((k) => (
          <button key={k} role="radio" aria-checked={d.scale === k} className="st-seg-btn" onClick={() => set({ scale: k })} title={k === 'fit' ? 'Match the page width' : k === '2x' ? 'A @2x export: two image pixels per CSS pixel' : 'One image pixel per CSS pixel'}>
            {k === '2x' ? '@2x' : k === 'fit' ? 'Fit' : '1x'}
          </button>
        ))}
      </div>
      <span className="sd-xy mono" title="Offset in CSS px (arrows nudge, Shift ×10)">
        {pos.x}, {pos.y}
      </span>
      <button
        className="icon-btn"
        aria-pressed={d.follow}
        aria-label="Move with the page when it scrolls"
        title="Follow scroll"
        onClick={() => set({ follow: !d.follow })}
      >
        <SIcon name="follow" />
      </button>
      <span className="sc-divider" aria-hidden />
      <button className="icon-btn" aria-label="Lock: let the pointer through to the page (L)" title="Lock (L)" onClick={() => set({ locked: true })}>
        <SIcon name="unlock" />
      </button>
      <button className="icon-btn" aria-label="Hide overlay (Esc)" title="Hide (Esc)" onClick={() => set({ visible: false })}>
        <SIcon name="hide" />
      </button>
      <button className="icon-btn" aria-label="Remove overlay" title="Remove" onClick={() => void send({ type: 'studio.design.remove' })}>
        <Icon name="trash" />
      </button>
    </div>
  );
}
