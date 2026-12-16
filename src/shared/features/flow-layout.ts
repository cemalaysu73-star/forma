// Masonry layout and spatial keyboard navigation for the library grid. Pure geometry:
// card heights follow the image's aspect ratio, so every position is known without
// measuring the DOM, which is what lets the grid render only what is in view.

export interface LayoutInput {
  id: string;
  /** Height divided by width of the visual area. */
  ratio: number;
}

export interface Placed {
  id: string;
  x: number;
  y: number;
  w: number;
  /** Total card height: visual area plus caption. */
  h: number;
  /** Height of the visual area alone. */
  visual: number;
  column: number;
}

export interface Layout {
  columns: number;
  colWidth: number;
  height: number;
  placed: Placed[];
}

export interface LayoutOptions {
  gap: number;
  /** Narrowest a column may get before one is dropped. */
  minColumn: number;
  maxColumns: number;
  caption: number;
  minRatio: number;
  maxRatio: number;
}

export const DEFAULT_LAYOUT: LayoutOptions = { gap: 16, minColumn: 220, maxColumns: 8, caption: 52, minRatio: 0.45, maxRatio: 1.7 };

/** Place cards in the shortest column, in order, so reading order stays roughly left to right. */
export function masonry(items: readonly LayoutInput[], width: number, o: LayoutOptions = DEFAULT_LAYOUT): Layout {
  const usable = Math.max(0, width);
  const columns = Math.max(1, Math.min(o.maxColumns, Math.floor((usable + o.gap) / (o.minColumn + o.gap))));
  const colWidth = Math.max(1, Math.floor((usable - o.gap * (columns - 1)) / columns));
  const heights = new Array<number>(columns).fill(0);
  const placed: Placed[] = [];
  for (const it of items) {
    let c = 0;
    for (let k = 1; k < columns; k++) if (heights[k]! < heights[c]! - 0.5) c = k;
    const ratio = Math.min(o.maxRatio, Math.max(o.minRatio, Number.isFinite(it.ratio) && it.ratio > 0 ? it.ratio : 0.75));
    const visual = Math.round(colWidth * ratio);
    const h = visual + o.caption;
    placed.push({ id: it.id, x: c * (colWidth + o.gap), y: heights[c]!, w: colWidth, h, visual, column: c });
    heights[c]! += h + o.gap;
  }
  return { columns, colWidth, height: Math.max(0, Math.max(0, ...heights) - (placed.length ? o.gap : 0)), placed };
}

/** The list layout: one fixed-height row per item, as placements so the same range and keyboard code works. */
export function rows(ids: readonly string[], width: number, rowHeight: number): Layout {
  const placed = ids.map((id, i) => ({ id, x: 0, y: i * rowHeight, w: Math.max(1, width), h: rowHeight, visual: rowHeight, column: 0 }));
  return { columns: 1, colWidth: Math.max(1, width), height: ids.length * rowHeight, placed };
}

/** Cards that intersect [top - overscan, bottom + overscan]. */
export function visibleRange(placed: readonly Placed[], top: number, viewport: number, overscan: number): Placed[] {
  const lo = top - overscan;
  const hi = top + viewport + overscan;
  return placed.filter((p) => p.y + p.h >= lo && p.y <= hi);
}

export type Direction = 'left' | 'right' | 'up' | 'down';

/**
 * The card a directional key moves to. Up and down stay in the column. Left and right go to
 * the adjacent column's card whose centre is nearest in height. Null at an edge.
 */
export function neighbour(placed: readonly Placed[], fromId: string, dir: Direction): string | null {
  const from = placed.find((p) => p.id === fromId);
  if (!from) return placed[0]?.id ?? null;
  const cy = from.y + from.h / 2;
  let best: { id: string; cost: number } | null = null;
  for (const p of placed) {
    if (p.id === from.id) continue;
    let cost: number;
    if (dir === 'up' || dir === 'down') {
      if (p.column !== from.column) continue;
      const d = p.y - from.y;
      if (dir === 'down' ? d <= 0 : d >= 0) continue;
      cost = Math.abs(d);
    } else {
      if (p.column !== from.column + (dir === 'right' ? 1 : -1)) continue;
      cost = Math.abs(p.y + p.h / 2 - cy);
    }
    if (!best || cost < best.cost) best = { id: p.id, cost };
  }
  return best?.id ?? null;
}
