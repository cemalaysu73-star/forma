// Screenshot tool: a mode bar over the page (visible area, region, element, full page).
// Region is a drag with a live size; element reuses the inspector's probe. Captures open
// the compose sheet.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { WindowSnapshot } from '../../../shared/types';
import type { CaptureMode } from '../../../shared/features/studio';
import { send } from '../../lib/bridge';
import { Pivot } from '../../icons/Icon';
import { SIcon, type StudioIconName } from './icons';
import { clamp, snap, useOrigin, usePassThrough } from './lib';
import { useProbe } from './Inspector';

const MODES: { id: CaptureMode; label: string; icon: StudioIconName; hint: string }[] = [
  { id: 'visible', label: 'Visible', icon: 'visible', hint: 'The part of the page you can see' },
  { id: 'region', label: 'Region', icon: 'region', hint: 'Drag to select an area' },
  { id: 'element', label: 'Element', icon: 'element', hint: 'Click an element' },
  { id: 'full', label: 'Full page', icon: 'fullPage', hint: 'The whole page, top to bottom' },
];

export function CaptureTool({ s, closing }: { s: WindowSnapshot; closing: boolean }) {
  const st = s.studio;
  const view = st.view!;
  const mode = st.captureMode;
  const { ox, oy } = useOrigin(view);
  const pass = usePassThrough(ox, oy);
  const probe = useProbe(s, mode === 'element' && !st.busy);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const dragRef = useRef(drag);
  dragRef.current = drag;

  const setMode = useCallback((m: CaptureMode) => void send({ type: 'studio.captureMode', mode: m }), []);
  const shoot = useCallback(() => {
    if (st.busy) return;
    if (mode === 'visible' || mode === 'full') void send({ type: 'studio.capture', mode });
  }, [mode, st.busy]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const inBar = (e.target as HTMLElement | null)?.closest?.('.sc-bar');
      if (e.key === 'Escape') {
        e.preventDefault();
        if (dragRef.current) setDrag(null);
        else void send({ type: 'studio.tool', tool: null });
        return;
      }
      if (inBar && (e.key === 'Enter' || e.key === ' ')) return;
      const n = Number(e.key);
      if (n >= 1 && n <= 4 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setMode(MODES[n - 1]!.id);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        shoot();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setMode, shoot]);

  // Region: a rectangle in overlay coordinates, kept inside the page; Shift makes a square.
  const rect = drag && norm(drag);
  const finishRegion = () => {
    const r = dragRef.current && norm(dragRef.current);
    setDrag(null);
    if (!r || r.w < 4 || r.h < 4) return;
    void send({ type: 'studio.capture', mode: 'region', rect: { x: r.x - ox, y: r.y - oy, width: r.w, height: r.h } });
  };

  const onSurface = (e: React.SyntheticEvent) => e.target === e.currentTarget;
  const bound = (x: number, y: number) => ({ x: clamp(x, ox, ox + view.width), y: clamp(y, oy, oy + view.height) });

  return (
    <div
      className="sc-surface"
      data-mode={mode}
      data-closing={closing}
      data-busy={st.busy}
      onPointerMove={(e) => {
        if (mode === 'region') {
          setCursor(onSurface(e) ? { x: e.clientX, y: e.clientY } : null);
          if (dragRef.current) {
            const p = bound(e.clientX, e.clientY);
            let { x, y } = p;
            if (e.shiftKey) {
              const d = Math.max(Math.abs(x - dragRef.current.x0), Math.abs(y - dragRef.current.y0));
              x = dragRef.current.x0 + Math.sign(x - dragRef.current.x0 || 1) * d;
              y = dragRef.current.y0 + Math.sign(y - dragRef.current.y0 || 1) * d;
            }
            setDrag({ ...dragRef.current, x1: x, y1: y });
          }
        } else if (mode === 'element' && onSurface(e)) probe.move(e.clientX, e.clientY);
      }}
      onPointerLeave={() => setCursor(null)}
      onPointerDown={(e) => {
        if (!onSurface(e) || e.button !== 0 || st.busy) return;
        e.preventDefault();
        if (mode === 'region') {
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          const p = bound(e.clientX, e.clientY);
          setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
        } else if (mode === 'element' && probe.box) {
          const b = probe.box;
          void send({ type: 'studio.capture', mode: 'element', rect: { x: b.x - ox, y: b.y - oy, width: Math.max(1, b.w), height: Math.max(1, b.h) } });
        }
      }}
      onPointerUp={() => mode === 'region' && dragRef.current && finishRegion()}
      onWheel={(e) => {
        if (!onSurface(e) || drag) return;
        pass.wheel(e);
        if (mode === 'element') probe.settle();
      }}
    >
      {mode === 'region' && !rect && cursor && (
        <div className="sc-cross" aria-hidden>
          <i style={{ transform: `translate(${snap(cursor.x)}px, ${oy}px)`, height: view.height }} />
          <i style={{ transform: `translate(${ox}px, ${snap(cursor.y)}px)`, width: view.width }} />
        </div>
      )}
      {rect && (
        <>
          <div className="sc-sel" style={{ transform: `translate(${snap(rect.x)}px, ${snap(rect.y)}px)`, width: snap(rect.w), height: snap(rect.h) }} aria-hidden />
          <span
            className="sc-size mono"
            style={{ transform: `translate(${snap(rect.x + rect.w)}px, ${snap(rect.y + rect.h + 6)}px) translateX(-100%)` }}
          >
            {Math.round(rect.w / view.zoom)} × {Math.round(rect.h / view.zoom)}
          </span>
        </>
      )}
      {mode === 'element' && probe.box && probe.result && (
        <div className="sc-el" aria-hidden>
          <div className="sc-el-box" style={{ transform: `translate(${snap(probe.box.x)}px, ${snap(probe.box.y)}px)`, width: snap(probe.box.w), height: snap(probe.box.h) }} />
          <span className="si-tag mono" style={{ transform: `translate(${snap(Math.max(ox + 4, probe.box.x))}px, ${snap(Math.max(oy + 4, probe.box.y - 26))}px)` }}>
            <b>{probe.result.tag}</b> {Math.round(probe.result.width)} × {Math.round(probe.result.height)}
          </span>
        </div>
      )}

      <div className="sc-bar st-panel" role="toolbar" aria-label="Screenshot" style={{ left: ox + view.width / 2, top: oy + 12 }}>
        <div className="st-seg" role="radiogroup" aria-label="What to capture">
          {MODES.map((m, i) => (
            <button
              key={m.id}
              role="radio"
              aria-checked={mode === m.id}
              className="st-seg-btn sc-mode"
              title={`${m.hint} (${i + 1})`}
              onClick={() => setMode(m.id)}
            >
              <SIcon name={m.icon} />
              <span>{m.label}</span>
            </button>
          ))}
        </div>
        <span className="sc-divider" aria-hidden />
        {st.busy ? (
          <span className="sc-status" role="status">
            <Pivot /> Capturing
          </span>
        ) : mode === 'visible' || mode === 'full' ? (
          <button className="btn btn-primary sc-go" onClick={shoot}>
            Capture <kbd>↵</kbd>
          </button>
        ) : (
          <span className="sc-status">{MODES.find((m) => m.id === mode)!.hint}</span>
        )}
      </div>
    </div>
  );
}

function norm(d: { x0: number; y0: number; x1: number; y1: number }) {
  return { x: Math.min(d.x0, d.x1), y: Math.min(d.y0, d.y1), w: Math.abs(d.x1 - d.x0), h: Math.abs(d.y1 - d.y0) };
}
