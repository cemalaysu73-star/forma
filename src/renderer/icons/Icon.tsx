// FORMA's own icon set: one hand, 16px grid, 1.5px stroke, round caps and joins.
// Filled shapes appear only for the selected state and the mark.

import { useId, type CSSProperties } from 'react';

const P: Record<string, string> = {
  back: 'M9.75 3.75 5.5 8l4.25 4.25',
  forward: 'M6.25 3.75 10.5 8l-4.25 4.25',
  reload: 'M13 8a5 5 0 1 1-1.46-3.54M12 2.25v2.5H9.5',
  close: 'M4.5 4.5l7 7M11.5 4.5l-7 7',
  plus: 'M8 3.25v9.5M3.25 8h9.5',
  search: 'M7 11.25a4.25 4.25 0 1 0 0-8.5 4.25 4.25 0 0 0 0 8.5ZM10.25 10.25 13.25 13.25',
  sidebar: 'M3.75 2.75h8.5a1.5 1.5 0 0 1 1.5 1.5v7.5a1.5 1.5 0 0 1-1.5 1.5h-8.5a1.5 1.5 0 0 1-1.5-1.5v-7.5a1.5 1.5 0 0 1 1.5-1.5ZM6.25 2.75v10.5',
  settings: 'M2.75 5h2M8 5h5.25M2.75 11h6.5M12.5 11h.75M6.5 6.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM10.75 12.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z',
  download: 'M8 2.75v7.5M4.75 7.25 8 10.5l3.25-3.25M3.25 13.25h9.5',
  lock: 'M4.75 7.25h6.5a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-6.5a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1ZM5.75 7.25V5.5a2.25 2.25 0 0 1 4.5 0v1.75',
  caution: 'M8 2.75 13.5 12.5h-11L8 2.75ZM8 6.5v2.5M8 10.9v.1',
  pin: 'M5.5 2.75h5M6.25 2.75v3.5l-2 2.5h7.5l-2-2.5v-3.5M8 8.75v4.5',
  audio: 'M2.75 6.25h2.1L8 3.75v8.5l-3.15-2.5h-2.1v-3.5ZM10.5 6a2.8 2.8 0 0 1 0 4M12.25 4.25a5.3 5.3 0 0 1 0 7.5',
  muted: 'M2.75 6.25h2.1L8 3.75v8.5l-3.15-2.5h-2.1v-3.5ZM10.5 6.25l3 3.5M13.5 6.25l-3 3.5',
  history: 'M8 13.25a5.25 5.25 0 1 0 0-10.5 5.25 5.25 0 0 0 0 10.5ZM8 5.25V8l1.75 1.25',
  favorite: 'M4.75 2.75h6.5a.5.5 0 0 1 .5.5v10l-3.75-2.5-3.75 2.5v-10a.5.5 0 0 1 .5-.5Z',
  copy: 'M6.25 5.5h6a.75.75 0 0 1 .75.75v6a.75.75 0 0 1-.75.75h-6a.75.75 0 0 1-.75-.75v-6a.75.75 0 0 1 .75-.75ZM10.5 5.5V3.75a.75.75 0 0 0-.75-.75h-6a.75.75 0 0 0-.75.75v6a.75.75 0 0 0 .75.75H5.5',
  check: 'M3.5 8.25 6.5 11.25 12.5 4.75',
  code: 'M5.75 4.75 2.5 8l3.25 3.25M10.25 4.75 13.5 8l-3.25 3.25',
  minimize: 'M4 8h8',
  maximize: 'M4.75 4h6.5a.75.75 0 0 1 .75.75v6.5a.75.75 0 0 1-.75.75h-6.5a.75.75 0 0 1-.75-.75v-6.5A.75.75 0 0 1 4.75 4Z',
  restore: 'M4.75 6h5.5a.75.75 0 0 1 .75.75v5.5a.75.75 0 0 1-.75.75h-5.5a.75.75 0 0 1-.75-.75v-5.5A.75.75 0 0 1 4.75 6ZM6 4h5.25a.75.75 0 0 1 .75.75V10',
  more: 'M3.75 8h.01M8 8h.01M12.25 8h.01',
  window: 'M3.75 3.25h8.5a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1h-8.5a1 1 0 0 1-1-1v-7.5a1 1 0 0 1 1-1ZM2.75 6h10.5',
  private: 'M2.25 8S4.25 4.25 8 4.25 13.75 8 13.75 8 11.75 11.75 8 11.75 2.25 8 2.25 8ZM8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM3 13 13 3',
  theme: 'M8 13.25a5.25 5.25 0 1 0 0-10.5v10.5ZM8 13.25a5.25 5.25 0 0 1 0-10.5',
  folder: 'M2.75 4.75a1 1 0 0 1 1-1h2.6l1.4 1.5h4.5a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1h-8.5a1 1 0 0 1-1-1v-7Z',
  spaces: 'M8 2.75 13.25 5.5 8 8.25 2.75 5.5 8 2.75ZM2.75 8.5 8 11.25l5.25-2.75M2.75 11.25 8 14l5.25-2.75',
  note: 'M4.25 2.75h5.25l2.25 2.25v8.25h-7.5V2.75ZM6 7.75h4M6 10.25h2.5',
  external: 'M6.5 3.5h-3v9h9v-3M9 3h4v4M13 3 7.5 8.5',
  zoomIn: 'M8 3.25v9.5M3.25 8h9.5',
  zoomOut: 'M3.25 8h9.5',
  pause: 'M5.75 4v8M10.25 4v8',
  play: 'M5.5 3.75v8.5L12 8 5.5 3.75Z',
  trash: 'M3 4.75h10M6.25 4.75V3.5h3.5v1.25M4.25 4.75l.6 8.5h6.3l.6-8.5',
  find: 'M7 11.25a4.25 4.25 0 1 0 0-8.5 4.25 4.25 0 0 0 0 8.5ZM10.25 10.25 13.25 13.25M5.25 7h3.5',
  chevronDown: 'M4.5 6.5 8 10l3.5-3.5',
  chevronUp: 'M4.5 9.5 8 6l3.5 3.5',
  broken: 'M3.75 2.75h8.5a1 1 0 0 1 1 1v8.5a1 1 0 0 1-1 1h-8.5a1 1 0 0 1-1-1v-8.5a1 1 0 0 1 1-1ZM2.75 9l3-2 2.5 2.5 2.5-3 2.5 2',
  offline: 'M2.75 6.25a7.5 7.5 0 0 1 10.5 0M4.75 8.5a4.5 4.5 0 0 1 6.5 0M7 10.75a1.4 1.4 0 0 1 2 0M3 3l10 10',
  // Studio (notes/r2-studio.md §3)
  studioPick: 'M3 13l1.4-1.4M4.4 11.6V10l4.85-4.85 1.6 1.6L6 11.6H4.4ZM8.25 4.15l3.6 3.6M10.05 5.95l1.7-1.7a1.27 1.27 0 0 0-1.8-1.8l-1.7 1.7',
  studioInspect: 'M2.75 6V3.75a1 1 0 0 1 1-1H6M10 2.75h2.25a1 1 0 0 1 1 1V6M6 13.25H3.75a1 1 0 0 1-1-1V10M8.5 8.5l1.6 4.75.85-2.05 2.05-.85L8.5 8.5Z',
  studioCapture: 'M2.75 5.25v-1.5a1 1 0 0 1 1-1h1.5M10.75 2.75h1.5a1 1 0 0 1 1 1v1.5M13.25 10.75v1.5a1 1 0 0 1-1 1h-1.5M5.25 13.25h-1.5a1 1 0 0 1-1-1v-1.5M8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
  studioOverlay: 'M4.25 2.75h4.5a1.5 1.5 0 0 1 1.5 1.5v4.5a1.5 1.5 0 0 1-1.5 1.5h-4.5a1.5 1.5 0 0 1-1.5-1.5v-4.5a1.5 1.5 0 0 1 1.5-1.5ZM10.25 5.75h1.5a1.5 1.5 0 0 1 1.5 1.5v4.5a1.5 1.5 0 0 1-1.5 1.5h-4.5a1.5 1.5 0 0 1-1.5-1.5v-1.5',
  // Flow (from features/flow/icons.tsx, same hand)
  grid: 'M3.25 3.25h3.5v3.5h-3.5zM9.25 3.25h3.5v3.5h-3.5zM3.25 9.25h3.5v3.5h-3.5zM9.25 9.25h3.5v3.5h-3.5z',
  list: 'M5.75 4.25h7M5.75 8h7M5.75 11.75h7M3.25 4.25h.01M3.25 8h.01M3.25 11.75h.01',
  tag: 'M2.75 8.4V3.75a1 1 0 0 1 1-1H8.4a1 1 0 0 1 .7.3l4.2 4.2a1 1 0 0 1 0 1.4l-4.65 4.65a1 1 0 0 1-1.4 0l-4.2-4.2a1 1 0 0 1-.3-.7ZM5.75 5.75h.01',
  qr: 'M3 3h3.5v3.5H3zM9.5 3H13v3.5H9.5zM3 9.5h3.5V13H3zM9.75 9.75H11v1.25M13 9.5v.01M9.75 13h.01M12 12.25V13h1',
  quote: 'M3.5 7.5V6A2.5 2.5 0 0 1 6 3.5M3.5 7.5H6v4H3.5v-4ZM9.5 7.5V6A2.5 2.5 0 0 1 12 3.5M9.5 7.5H12v4H9.5v-4Z',
  image: 'M3.75 3.25h8.5a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1h-8.5a1 1 0 0 1-1-1v-7.5a1 1 0 0 1 1-1ZM2.75 11.25l3.25-3.25 2.25 2.25 1.75-1.75 3.25 3.25M6 6.25h.01',
  page: 'M4.25 2.75h5.25l2.25 2.25v8.25h-7.5V2.75ZM9.5 2.75V5h2.25',
  collection: 'M4.75 6.25h6.5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-6.5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1ZM5.5 4h5M6.75 2.25h2.5',
  undo: 'M6 3.75 3.25 6.5 6 9.25M3.25 6.5h6a3.25 3.25 0 0 1 0 6.5h-2',
  edit: 'M3 13l.75-3L10.5 3.25a1.2 1.2 0 0 1 1.7 0l.55.55a1.2 1.2 0 0 1 0 1.7L6 12.25 3 13ZM9.25 4.5l2.25 2.25',
  sleep: 'M12.75 9.25A5 5 0 0 1 6.75 3.25a5 5 0 1 0 6 6Z',
  swatch: 'M8 2.75a5.25 5.25 0 1 0 0 10.5c.9 0 1.25-.6 1-1.25-.3-.8.2-1.5 1-1.5h1.25A1.75 1.75 0 0 0 13 8.75C13 5.4 10.9 2.75 8 2.75ZM5.25 8h.01M6.75 5.5h.01M9.5 5.5h.01',
  broom: 'M10.5 2.75 7.25 7M5.5 7.25l3.25 3.25-1 3.25H3.25l1-3.25L5.5 7.25ZM9.5 8.25l1.25 1.25',
  endpoint: 'M2.75 8h3M10.25 8h3M6.5 8a1.75 1.75 0 1 0 3.5 0 1.75 1.75 0 0 0-3.5 0ZM8 3.5v2M8 10.5v2',
  session: 'M3.25 4.25h9.5M3.25 8h9.5M3.25 11.75h5.5M11 10.5l2 1.25-2 1.25v-2.5Z',
  import: 'M8 10.25v-7.5M4.75 5.75 8 2.5l3.25 3.25M3.25 13.25h9.5',
};

export type IconName = keyof typeof P | 'mark';

interface Props {
  name: IconName;
  size?: number;
  className?: string;
  style?: CSSProperties;
  title?: string;
}

export function Icon({ name, size = 16, className, style, title }: Props) {
  if (name === 'mark') return <Mark size={size} className={className} style={style} />;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={style}
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
    >
      {title ? <title>{title}</title> : null}
      <path d={P[name]} />
    </svg>
  );
}

/**
 * The FORMA mark: the quadrant. A square with one corner swung fully open —
 * the plan symbol of a door, the act the browser performs. Also the shape of
 * the space glyphs and of the loading state, so the brand lives in use.
 *
 * `sweep`: the leaf is drawn open like a compass stroke — a clip pivots on the
 * hinge (bottom-left) from the upright edge to the floor. CSS runs it
 * (`.mark-sweep`, see chrome.css); with --travel 0 it is simply shown.
 */
export function Mark({ size = 16, className, style, sweep }: { size?: number; className?: string; style?: CSSProperties; sweep?: boolean }) {
  const id = useId();
  const d = 'M2 14V3a1 1 0 0 1 1-1 11 11 0 0 1 11 11 1 1 0 0 1-1 1H2Z';
  if (!sweep) {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" className={className} style={style} aria-hidden>
        <path d={d} fill="currentColor" />
      </svg>
    );
  }
  const clip = `q${id.replace(/:/g, '')}`;
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} style={style} aria-hidden>
      <defs>
        <clipPath id={clip}>
          {/* the half-plane above the floor line through the hinge; turned -90° it hides the leaf */}
          <rect className="mark-sweep" x="-30" y="-30" width="60" height="44" />
        </clipPath>
      </defs>
      <path d={d} fill="currentColor" clipPath={`url(#${clip})`} />
      <path className="mark-leaf" d="M2.75 14V2.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" fill="none" />
    </svg>
  );
}

/** Loading: the quadrant pivots on its corner — a quiet, precise turn, not a spinner. */
export function Pivot({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className="pivot" aria-hidden>
      <circle className="pivot-ring" cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path className="pivot-leaf" d="M8 8V2.5A5.5 5.5 0 0 1 13.5 8H8Z" fill="currentColor" />
    </svg>
  );
}
