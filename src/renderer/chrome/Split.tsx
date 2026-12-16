// Split view on the drafting table: two to four live pages side by side (or stacked),
// each its own sheet with a slim head. Dividers resize; a click into a page focuses it.
// Every sheet's rect is reported to main, which places that tab's native view on it.

import { Fragment, useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { SplitSnapshot, TabSnapshot, WindowSnapshot } from '../../shared/types';
import { hostOf } from '../../shared/url';
import { send } from '../lib/bridge';
import { Icon } from '../icons/Icon';
import { SiteIcon } from './TabList';

const MIN_FRACTION = 0.12;

export function SplitPanes({
  s,
  split,
  onFocusRect,
}: {
  s: WindowSnapshot;
  split: SplitSnapshot;
  /** The active pane's sheet, relative to the table, for the rulers. */
  onFocusRect: (r: { left: number; width: number; height: number }) => void;
}) {
  const tabs = split.ids.map((id) => s.tabs.find((t) => t.id === id)).filter((t): t is TabSnapshot => !!t);
  const boxRef = useRef<HTMLDivElement>(null);
  const sheets = useRef(new Map<string, HTMLDivElement>());
  const [live, setLive] = useState<number[] | null>(null);
  const sizes = live ?? split.sizes;
  const last = useRef('');
  const row = split.dir === 'row';
  const [paneW, setPaneW] = useState<Record<string, number>>({}); // measured sheet widths, for the scale label

  const measure = useCallback(() => {
    const box = boxRef.current;
    if (!box) return;
    const table = box.getBoundingClientRect();
    const panes = tabs.flatMap((t) => {
      const el = sheets.current.get(t.id);
      if (!el) return [];
      const r = el.getBoundingClientRect();
      const radius = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
      if (t.id === s.activeTabId) onFocusRect({ left: r.left - table.left, width: r.width, height: r.height });
      return [{ id: t.id, x: r.left, y: r.top, width: r.width, height: r.height, radius }];
    });
    const key = JSON.stringify(panes);
    if (key === last.current) return;
    last.current = key;
    setPaneW(Object.fromEntries(panes.map((p) => [p.id, p.width])));
    void send({ type: 'layout.panes', panes });
  }, [tabs.map((t) => t.id).join(), s.activeTabId, onFocusRect]);

  useLayoutEffect(() => {
    measure();
    const ro = new ResizeObserver(measure);
    for (const el of sheets.current.values()) ro.observe(el);
    if (boxRef.current) ro.observe(boxRef.current);
    let raf = 0;
    let until = 0;
    const loop = () => {
      measure();
      if (performance.now() < until) raf = requestAnimationFrame(loop);
    };
    const kick = () => {
      until = performance.now() + 420;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(loop);
    };
    document.addEventListener('transitionrun', kick);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
      document.removeEventListener('transitionrun', kick);
      window.removeEventListener('resize', measure);
    };
  }, [measure, sizes.join(), split.dir]);

  const startDrag = (e: PointerEvent<HTMLDivElement>, i: number) => {
    const box = boxRef.current;
    if (!box || e.button !== 0) return;
    e.preventDefault();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const rect = box.getBoundingClientRect();
    const total = row ? rect.width : rect.height;
    const origin = row ? rect.left : rect.top;
    const base = [...split.sizes];
    const before = base.slice(0, i - 1).reduce((a, b) => a + b, 0);
    const pair = (base[i - 1] ?? 0) + (base[i] ?? 0);
    let next: number[] | null = null;
    const move = (ev: globalThis.PointerEvent) => {
      const at = ((row ? ev.clientX : ev.clientY) - origin) / total - before;
      const a = Math.min(pair - MIN_FRACTION, Math.max(MIN_FRACTION, at));
      next = [...base];
      next[i - 1] = a;
      next[i] = pair - a;
      setLive(next);
    };
    const end = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', end);
      target.removeEventListener('pointercancel', end);
      if (next) void send({ type: 'split.resize', sizes: next });
      requestAnimationFrame(() => requestAnimationFrame(() => setLive(null)));
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', end);
    target.addEventListener('pointercancel', end);
  };

  const keyDrag = (e: KeyboardEvent, i: number) => {
    const back = row ? 'ArrowLeft' : 'ArrowUp';
    const fwd = row ? 'ArrowRight' : 'ArrowDown';
    if (e.key !== back && e.key !== fwd && e.key !== 'Home') return;
    e.preventDefault();
    const next = [...split.sizes];
    const pair = (next[i - 1] ?? 0) + (next[i] ?? 0);
    const step = (e.shiftKey ? 0.1 : 0.02) * (e.key === back ? -1 : 1);
    const a = e.key === 'Home' ? pair / 2 : Math.min(pair - MIN_FRACTION, Math.max(MIN_FRACTION, (next[i - 1] ?? 0) + step));
    next[i - 1] = a;
    next[i] = pair - a;
    void send({ type: 'split.resize', sizes: next });
  };

  const leave = (id: string) => {
    const rest = split.ids.filter((x) => x !== id);
    if (rest.length >= 2) void send({ type: 'split.open', ids: rest, dir: split.dir });
    else void send({ type: 'split.close' });
  };

  return (
    <div className="panes" ref={boxRef} data-dir={split.dir} data-dragging={live !== null || undefined}>
      {tabs.map((t, i) => (
        <Fragment key={t.id}>
          {i > 0 && (
            <div
              className="divider"
              role="separator"
              aria-orientation={row ? 'vertical' : 'horizontal'}
              aria-label="Resize panes"
              aria-valuenow={Math.round((sizes[i - 1] ?? 0) * 100)}
              tabIndex={0}
              onPointerDown={(e) => startDrag(e, i)}
              onDoubleClick={() => void send({ type: 'split.resize', sizes: split.ids.map(() => 1) })}
              onKeyDown={(e) => keyDrag(e, i)}
              title="Drag to resize · double-click to even out"
            >
              <span className="divider-bar" />
            </div>
          )}
          <section
            className="pane"
            data-active={t.id === s.activeTabId}
            style={{ flexGrow: sizes[i] ?? 1 }}
            aria-label={t.title || hostOf(t.url)}
          >
            <header className="pane-head" onClick={() => void send({ type: 'tab.activate', id: t.id })}>
              <span className="pane-index">{String(i + 1).padStart(2, '0')}</span>
              <SiteIcon favicon={t.favicon} url={t.url} size={14} />
              <span className="pane-host">{hostOf(t.url) || t.title}</span>
              <span className="pane-title">{t.title}</span>
              {split.widths?.[i] && paneW[t.id] ? (
                <span className="pane-scale mono" title="Viewport width and drawing scale">
                  {split.widths[i]}
                  <i>px</i>
                  <b>1:{(split.widths[i]! / paneW[t.id]!).toFixed(1)}</b>
                </span>
              ) : null}
              <button
                className="icon-btn pane-close"
                aria-label={`Take ${hostOf(t.url) || 'this tab'} out of the split`}
                title="Take out of split"
                onClick={(e) => {
                  e.stopPropagation();
                  leave(t.id);
                }}
              >
                <Icon name="close" size={14} />
              </button>
            </header>
            <div
              className="canvas pane-sheet"
              data-kind="web"
              ref={(el) => {
                if (el) sheets.current.set(t.id, el);
                else sheets.current.delete(t.id);
              }}
            >
              {(t.crashed || t.error) && (
                <div className="state-panel">
                  <p className="state-text">{t.crashed ? 'This page stopped working.' : 'This page could not load.'}</p>
                  <button
                    className="btn btn-secondary"
                    onClick={() => {
                      leave(t.id);
                      void send({ type: 'tab.activate', id: t.id });
                    }}
                  >
                    Open on its own
                  </button>
                </div>
              )}
            </div>
          </section>
        </Fragment>
      ))}
    </div>
  );
}
