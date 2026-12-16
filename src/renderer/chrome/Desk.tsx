// The page area under the band (r5: edge to edge, radius 0, no rulers). A tab can still be given
// a fixed viewport width (palette rows "Viewport 390 px", or dragging a grip): the sheet then sits
// centred on the ground and its edges can be dragged, a real responsive preview, not emulation.
// Only the sheet's rect is reported to main, which places the native view.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import type { WindowSnapshot } from '../../shared/types';
import { MIN_FRAME, MAX_FRAME } from '../../shared/commands';
import { send } from '../lib/bridge';
import { Canvas } from './Canvas';
import { SplitPanes } from './Split';

export const BREAKPOINTS = [390, 768, 1024, 1440] as const;
const SNAP_PX = 10; // screen px within which a drag snaps to a breakpoint

export function Desk({ s, canvasRef }: { s: WindowSnapshot; canvasRef: RefObject<HTMLDivElement | null> }) {
  const tab = s.tabs.find((t) => t.id === s.activeTabId) ?? null;
  const web = tab?.kind === 'web' && !tab.error && !tab.crashed ? tab : null;
  const zoom = web?.zoom ?? 1;
  const tableRef = useRef<HTMLDivElement>(null);
  const [table, setTable] = useState({ w: 0, h: 0 });
  const [live, setLive] = useState<number | null>(null); // width during a drag, CSS px
  const [snap, setSnap] = useState<number | null>(null); // breakpoint the drag just clicked into

  useLayoutEffect(() => {
    const el = tableRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      if (e) setTable({ w: e.contentRect.width, h: e.contentRect.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // A drag in progress belongs to the tab it started on.
  useEffect(() => setLive(null), [web?.id]);

  const split =
    s.split && tab && s.split.ids.includes(tab.id) && s.split.ids.filter((id) => s.tabs.some((t) => t.id === id)).length >= 2
      ? s.split
      : null;
  const [paneRect, setPaneRect] = useState<{ left: number; width: number; height: number } | null>(null);
  const onFocusRect = useCallback((r: { left: number; width: number; height: number }) => {
    setPaneRect((p) => (p && p.left === r.left && p.width === r.width && p.height === r.height ? p : r));
  }, []);

  const width = web && !split ? (live ?? web.frameWidth) : null;
  let sheet = width ? Math.min(Math.round(width * zoom), table.w) : table.w;
  let left = Math.round((table.w - sheet) / 2);
  let vh = Math.round(table.h / zoom);
  // In a sheet set the focused pane is drawn at scale: its rulers read the page's own px.
  const setWidth = split?.widths && tab ? split.widths[split.ids.indexOf(tab.id)] : undefined;
  let scale = zoom;
  if (split && paneRect) {
    sheet = Math.round(paneRect.width);
    left = Math.round(paneRect.left);
    if (setWidth) scale = paneRect.width / setWidth;
    vh = Math.round(paneRect.height / scale);
  }
  const vw = setWidth ?? Math.round(sheet / scale);
  const maxWidth = Math.floor(table.w / zoom);

  const commit = (w: number | null) => {
    if (!web) return;
    const fill = w === null || w >= maxWidth - 1;
    void send({ type: 'tab.frame', id: web.id, width: fill ? null : clamp(Math.round(w), MIN_FRAME, MAX_FRAME) });
  };

  const resize = useResize({ tableRef, zoom, maxWidth, onLive: setLive, onCommit: commit, onSnap: setSnap });

  return (
    <div
      className="desk"
      data-rulers={false}
      data-framed={!!width}
      data-split={!!split}
      data-dragging={live !== null || undefined}
      data-snap={snap ?? undefined}
    >
      <div className="table" ref={tableRef}>
        {split ? (
          <SplitPanes s={s} split={split} onFocusRect={onFocusRect} />
        ) : (
          <Canvas s={s} canvasRef={canvasRef} width={width ? sheet : null} />
        )}
        {web && !split && width !== null && (
          <>
            <Grip side="left" x={left} vw={vw} min={MIN_FRAME} max={maxWidth} onGrab={resize.start} onKey={(w) => commit(w)} />
            <Grip side="right" x={left + sheet} vw={vw} min={MIN_FRAME} max={maxWidth} onGrab={resize.start} onKey={(w) => commit(w)} />
          </>
        )}
      </div>
    </div>
  );
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Symmetric resize around the table's centre, with breakpoint snapping. */
function useResize(o: {
  tableRef: RefObject<HTMLDivElement | null>;
  zoom: number;
  maxWidth: number;
  onLive: (w: number | null) => void;
  onCommit: (w: number | null) => void;
  onSnap: (bp: number | null) => void;
}) {
  const start = (e: PointerEvent<HTMLElement>, side: 'left' | 'right') => {
    const el = o.tableRef.current;
    if (!el || e.button !== 0) return;
    e.preventDefault();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const rect = el.getBoundingClientRect();
    const centre = rect.left + rect.width / 2;
    let last: number | null = null;
    let snapped: number | null = null;
    const at = (clientX: number) => {
      const half = side === 'right' ? clientX - centre : centre - clientX;
      let w = (2 * half) / o.zoom;
      let hit: number | null = null;
      for (const bp of BREAKPOINTS) if (Math.abs(w - bp) * o.zoom <= SNAP_PX) (w = bp), (hit = bp);
      // A detent: report only the moment the edge clicks into a breakpoint, and when it leaves.
      if (hit !== snapped) o.onSnap((snapped = hit));
      return clamp(Math.round(w), MIN_FRAME, o.maxWidth);
    };
    const move = (ev: globalThis.PointerEvent) => {
      last = at(ev.clientX);
      o.onLive(last);
    };
    const end = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', end);
      target.removeEventListener('pointercancel', end);
      if (last !== null) o.onCommit(last);
      o.onSnap(null);
      // Hold the live width until main's snapshot carries the committed one.
      requestAnimationFrame(() => requestAnimationFrame(() => o.onLive(null)));
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', end);
    target.addEventListener('pointercancel', end);
  };
  return { start };
}

function Grip(props: {
  side: 'left' | 'right';
  x: number;
  vw: number;
  min: number;
  max: number;
  onGrab: (e: PointerEvent<HTMLElement>, side: 'left' | 'right') => void;
  onKey: (w: number | null) => void;
}) {
  const key = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 10 : 1;
    const grow = props.side === 'right' ? 'ArrowRight' : 'ArrowLeft';
    const shrink = props.side === 'right' ? 'ArrowLeft' : 'ArrowRight';
    if (e.key === grow) props.onKey(Math.min(props.max, props.vw + 2 * step));
    else if (e.key === shrink) props.onKey(Math.max(props.min, props.vw - 2 * step));
    else if (e.key === 'Home') props.onKey(props.min);
    else if (e.key === 'End' || e.key === 'Escape') props.onKey(null);
    else return;
    e.preventDefault();
  };
  return (
    <div
      className="grip"
      data-side={props.side}
      style={{ left: props.x }}
      role="separator"
      aria-orientation="vertical"
      aria-label="Viewport width"
      aria-valuenow={props.vw}
      aria-valuemin={props.min}
      aria-valuemax={props.max}
      tabIndex={0}
      title="Drag to resize the viewport · double-click to fill"
      onPointerDown={(e) => props.onGrab(e, props.side)}
      onDoubleClick={() => props.onKey(null)}
      onKeyDown={key}
    >
      <span className="grip-bar" />
    </div>
  );
}
