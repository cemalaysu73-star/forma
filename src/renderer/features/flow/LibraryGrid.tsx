// The library's items as a virtualised masonry grid or a list. Positions come from the pure
// layout in shared/features/flow-layout.ts, so only the cards near the viewport exist in the DOM.
// One tab stop: the listbox owns focus and points at the active card (aria-activedescendant).

import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type Ref } from 'react';
import type { LibraryItem } from '../../../shared/features/flow';
import { DEFAULT_LAYOUT, masonry, neighbour, rows, visibleRange, type Direction, type Placed } from '../../../shared/features/flow-layout';
import { itemRatio } from '../../../shared/features/flow-library';
import { Icon } from '../../icons/Icon';
import { SiteIcon } from '../../chrome/TabList';
import { FIcon } from './icons';
import { fmtDate } from './format';
import { useThumb } from './thumbs';

export interface GridHandle {
  focus(): void;
}

interface Props {
  ref?: Ref<GridHandle>;
  items: LibraryItem[];
  layout: 'grid' | 'list';
  selectedId: string | null;
  /** Items that just arrived: they fade in. */
  fresh: ReadonlySet<string>;
  /** Items on their way out: they fade out before the command is sent. */
  leaving: ReadonlySet<string>;
  onSelect: (id: string) => void;
  onOpenSource: (item: LibraryItem) => void;
  onRemove: (item: LibraryItem) => void;
  label: string;
}

const LIST_ROW = 60;
const GAP = DEFAULT_LAYOUT.gap;
const OVERSCAN = 700;

export function LibraryGrid({ ref, items, layout, selectedId, fresh, leaving, onSelect, onOpenSource, onRemove, label }: Props) {
  const scroll = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [view, setView] = useState({ top: 0, height: 800 });
  const [activeId, setActiveId] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [resizing, setResizing] = useState(false);
  const lastWidth = useRef(0);
  const resizeTimer = useRef(0);

  useImperativeHandle(ref, () => ({ focus: () => scroll.current?.focus() }), []);

  useLayoutEffect(() => {
    const el = box.current;
    const sc = scroll.current;
    if (!el || !sc) return;
    const measure = () => {
      const w = Math.floor(el.clientWidth);
      if (lastWidth.current && w !== lastWidth.current) {
        setResizing(true);
        clearTimeout(resizeTimer.current);
        resizeTimer.current = window.setTimeout(() => setResizing(false), 160);
      }
      lastWidth.current = w;
      setWidth(w);
      setView((v) => ({ top: sc.scrollTop, height: sc.clientHeight || v.height }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    ro.observe(sc);
    return () => ro.disconnect();
  }, []);

  const onScroll = useCallback(() => {
    const sc = scroll.current;
    if (sc) setView({ top: sc.scrollTop, height: sc.clientHeight });
  }, []);

  const placed = useMemo(
    () =>
      layout === 'grid'
        ? masonry(items.map((i) => ({ id: i.id, ratio: itemRatio(i) })), width)
        : rows(items.map((i) => i.id), width, LIST_ROW),
    [items, layout, width],
  );
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const shown = useMemo(() => visibleRange(placed.placed, view.top, view.height, OVERSCAN), [placed, view]);

  // The active card follows the items: if it vanished, fall back to the selection or the first.
  const active = activeId && byId.has(activeId) ? activeId : (selectedId && byId.has(selectedId) ? selectedId : (items[0]?.id ?? null));

  const reveal = useCallback(
    (id: string) => {
      const sc = scroll.current;
      const p = placed.placed.find((x) => x.id === id);
      if (!sc || !p) return;
      const pad = 24;
      if (p.y < sc.scrollTop + pad) sc.scrollTop = Math.max(0, p.y - pad);
      else if (p.y + p.h > sc.scrollTop + sc.clientHeight - pad) sc.scrollTop = p.y + p.h - sc.clientHeight + pad;
    },
    [placed],
  );

  const move = (id: string | null) => {
    if (!id) return;
    setActiveId(id);
    reveal(id);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const cur = active ? byId.get(active) : undefined;
    const dirs: Record<string, Direction> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
    const dir = dirs[e.key];
    if (dir) {
      e.preventDefault();
      move(active ? (neighbour(placed.placed, active, dir) ?? active) : (items[0]?.id ?? null));
      return;
    }
    switch (e.key) {
      case 'Home': e.preventDefault(); return move(items[0]?.id ?? null);
      case 'End': e.preventDefault(); return move(items[items.length - 1]?.id ?? null);
      case 'PageDown':
      case 'PageUp': {
        e.preventDefault();
        const from = placed.placed.find((p) => p.id === active);
        if (!from) return;
        const target = from.y + (e.key === 'PageDown' ? 1 : -1) * (view.height - 80);
        const same = placed.placed.filter((p) => p.column === from.column);
        const next = same.reduce((best, p) => (Math.abs(p.y - target) < Math.abs(best.y - target) ? p : best), from);
        return move(next.id);
      }
      case 'Enter':
      case ' ':
        e.preventDefault();
        if (cur) onSelect(cur.id);
        return;
      case 'o':
      case 'O':
        if (cur) onOpenSource(cur);
        return;
      case 'Delete':
      case 'Backspace':
        e.preventDefault();
        if (cur) {
          // Keep the cursor close: the next card, else the previous one.
          const i = items.indexOf(cur);
          setActiveId(items[i + 1]?.id ?? items[i - 1]?.id ?? null);
          onRemove(cur);
        }
        return;
    }
  };

  return (
    <div
      ref={scroll}
      className="lib-scroll scroll"
      role="listbox"
      aria-label={label}
      aria-orientation={layout === 'list' ? 'vertical' : undefined}
      aria-activedescendant={active ? `lib-${active}` : undefined}
      tabIndex={0}
      data-layout={layout}
      data-focus={focused || undefined}
      data-resizing={resizing || undefined}
      onScroll={onScroll}
      onKeyDown={onKeyDown}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      <div ref={box} className="lib-box">
        <div className="lib-canvas" style={{ height: placed.height }}>
          {shown.map((p) => {
            const item = byId.get(p.id);
            if (!item) return null;
            const common = {
              item, p, active: p.id === active, selected: p.id === selectedId, fresh: fresh.has(p.id), leaving: leaving.has(p.id),
              onClick: () => {
                setActiveId(p.id);
                onSelect(p.id);
              },
              onOpenSource: () => onOpenSource(item),
              onRemove: () => onRemove(item),
            };
            return layout === 'grid' ? <Card key={p.id} {...common} /> : <Row key={p.id} {...common} />;
          })}
        </div>
      </div>
    </div>
  );
}

interface CardProps {
  item: LibraryItem;
  p: Placed;
  active: boolean;
  selected: boolean;
  fresh: boolean;
  leaving: boolean;
  onClick: () => void;
  onOpenSource: () => void;
  onRemove: () => void;
}

const place = (p: Placed) => ({ width: p.w, height: p.h, transform: `translate(${p.x}px, ${p.y}px)` });
const describe = (i: LibraryItem) => `${i.title || i.site}, ${i.kind === 'text' ? 'quote' : i.kind === 'image' ? 'image' : 'page'} from ${i.site}`;

function Card({ item, p, active, selected, fresh, leaving, onClick, onOpenSource, onRemove }: CardProps) {
  return (
    <div
      id={`lib-${item.id}`}
      role="option"
      aria-selected={selected}
      aria-label={describe(item)}
      className="lib-card"
      data-active={active || undefined}
      data-selected={selected || undefined}
      data-fresh={fresh || undefined}
      data-leaving={leaving || undefined}
      style={place(p)}
      onClick={onClick}
      onDoubleClick={onOpenSource}
    >
      <div className="lib-visual" style={{ height: p.visual }}>
        <Visual item={item} height={p.visual} />
        <Strip item={item} />
        <span className="lib-ring" aria-hidden />
      </div>
      <div className="lib-caption">
        <span className="lib-title">{item.title || item.site}</span>
        <span className="lib-meta">
          <SiteIcon favicon={item.favicon} url={item.url} size={12} />
          <span className="lib-site mono">{item.site}</span>
          {item.kind !== 'page' && (
            <span className="lib-kind">
              <FIcon name={item.kind === 'text' ? 'quote' : 'image'} size={12} />
              {item.kind === 'text' ? 'Quote' : 'Image'}
            </span>
          )}
        </span>
      </div>
      <Actions onOpenSource={onOpenSource} onRemove={onRemove} />
    </div>
  );
}

function Row({ item, p, active, selected, fresh, leaving, onClick, onOpenSource, onRemove }: CardProps) {
  const thumb = useThumb(item);
  return (
    <div
      id={`lib-${item.id}`}
      role="option"
      aria-selected={selected}
      aria-label={describe(item)}
      className="lib-row"
      data-active={active || undefined}
      data-selected={selected || undefined}
      data-fresh={fresh || undefined}
      data-leaving={leaving || undefined}
      style={place(p)}
      onClick={onClick}
      onDoubleClick={onOpenSource}
    >
      <span className="lib-row-thumb">
        {item.kind === 'text' ? (
          <FIcon name="quote" size={16} />
        ) : thumb ? (
          <img src={thumb} alt="" draggable={false} />
        ) : (
          <span className="lib-row-ph" aria-hidden>{(item.site[0] ?? '·').toUpperCase()}</span>
        )}
      </span>
      <span className="lib-row-main">
        <span className="lib-title">{item.title || item.site}</span>
        <span className="lib-meta">
          <SiteIcon favicon={item.favicon} url={item.url} size={12} />
          <span className="lib-site mono">{item.site}</span>
          {item.kind !== 'page' && <span className="lib-kind">{item.kind === 'text' ? 'Quote' : 'Image'}</span>}
        </span>
      </span>
      <span className="lib-row-tags">{item.tags.slice(0, 3).map((t) => <span key={t} className="lib-tag">{t}</span>)}</span>
      <span className="lib-row-strip" aria-hidden>
        {item.palette.slice(0, 5).map((c) => <i key={c.hex} style={{ background: c.hex }} />)}
      </span>
      <time className="mono lib-row-date" dateTime={new Date(item.createdAt).toISOString()}>{fmtDate(item.createdAt)}</time>
      <Actions onOpenSource={onOpenSource} onRemove={onRemove} />
    </div>
  );
}

/** Mouse shortcuts, kept out of the tab order: the keyboard has O and Delete on the list. */
function Actions({ onOpenSource, onRemove }: { onOpenSource: () => void; onRemove: () => void }) {
  const stop = (fn: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    fn();
  };
  return (
    <span className="lib-actions" aria-hidden>
      <button type="button" tabIndex={-1} className="lib-act" title="Open source" onMouseDown={(e) => e.preventDefault()} onClick={stop(onOpenSource)} onDoubleClick={(e) => e.stopPropagation()}>
        <Icon name="external" size={14} />
      </button>
      <button type="button" tabIndex={-1} className="lib-act" title="Remove" onMouseDown={(e) => e.preventDefault()} onClick={stop(onRemove)} onDoubleClick={(e) => e.stopPropagation()}>
        <Icon name="trash" size={14} />
      </button>
    </span>
  );
}

function Visual({ item, height }: { item: LibraryItem; height: number }) {
  const thumb = useThumb(item);
  if (item.kind === 'text') {
    const lines = Math.max(2, Math.floor((height - 56) / 22));
    return (
      <blockquote className="lib-quote" style={{ ['--lines' as string]: lines }}>
        <span className="lib-quote-mark" aria-hidden>“</span>
        <span className="lib-quote-text">{item.text}</span>
      </blockquote>
    );
  }
  if (thumb) {
    return <FadeImg key={thumb} src={thumb} />;
  }
  return (
    <span className="lib-ph" data-loading={thumb === undefined || undefined} aria-hidden>
      {thumb === null ? <FIcon name={item.kind === 'image' ? 'image' : 'page'} size={20} /> : null}
    </span>
  );
}

/** The item's palette as a thin band along the foot of its picture. */
function Strip({ item }: { item: LibraryItem }) {
  if (!item.palette.length) return null;
  return (
    <span className="lib-strip" aria-hidden>
      {item.palette.map((c) => (
        <i key={c.hex} style={{ background: c.hex, flexGrow: Math.max(0.12, c.weight) }} />
      ))}
    </span>
  );
}

/** Fades in once decoded. Keyed by source, so a new picture starts hidden again. */
function FadeImg({ src }: { src: string }) {
  const [loaded, setLoaded] = useState(false);
  return (
    <img
      ref={(el) => {
        if (el?.complete && el.naturalWidth) setLoaded(true);
      }}
      className="lib-img"
      data-loaded={loaded || undefined}
      src={src}
      alt=""
      draggable={false}
      onLoad={() => setLoaded(true)}
    />
  );
}
