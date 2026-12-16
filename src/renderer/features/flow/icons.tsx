// Flow's own icons, drawn in the same hand as icons/Icon.tsx: 16px grid, 1.5px stroke,
// round caps and joins, currentColor, no fill. Decorative unless given a title.

import type { CSSProperties } from 'react';

const P = {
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
} as const;

export type FlowIconName = keyof typeof P;

export function FIcon({
  name, size = 16, className, style, title,
}: { name: FlowIconName; size?: number; className?: string; style?: CSSProperties; title?: string }) {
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
