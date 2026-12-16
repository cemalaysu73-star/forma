// Studio's own icons, drawn in the same hand as icons/Icon.tsx: 16px grid, 1.5px stroke,
// round caps and joins, currentColor, no fill. Decorative unless given a title.

import type { CSSProperties } from 'react';

const P = {
  pick: 'M3 13l1.4-1.4M4.4 11.6V10l4.85-4.85 1.6 1.6L6 11.6H4.4ZM8.25 4.15l3.6 3.6M10.05 5.95l1.7-1.7a1.27 1.27 0 0 0-1.8-1.8l-1.7 1.7',
  inspect: 'M2.75 6V3.75a1 1 0 0 1 1-1H6M10 2.75h2.25a1 1 0 0 1 1 1V6M6 13.25H3.75a1 1 0 0 1-1-1V10M8.5 8.5l1.6 4.75.85-2.05 2.05-.85L8.5 8.5Z',
  capture: 'M2.75 5.25v-1.5a1 1 0 0 1 1-1h1.5M10.75 2.75h1.5a1 1 0 0 1 1 1v1.5M13.25 10.75v1.5a1 1 0 0 1-1 1h-1.5M5.25 13.25h-1.5a1 1 0 0 1-1-1v-1.5M8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
  overlay: 'M4.25 2.75h4.5a1.5 1.5 0 0 1 1.5 1.5v4.5a1.5 1.5 0 0 1-1.5 1.5h-4.5a1.5 1.5 0 0 1-1.5-1.5v-4.5a1.5 1.5 0 0 1 1.5-1.5ZM10.25 5.75h1.5a1.5 1.5 0 0 1 1.5 1.5v4.5a1.5 1.5 0 0 1-1.5 1.5h-4.5a1.5 1.5 0 0 1-1.5-1.5v-1.5',
  visible: 'M2.75 3.75h10.5v8.5H2.75zM2.75 6.25h10.5',
  region: 'M2.75 5V2.75H5M11 2.75h2.25V5M13.25 11v2.25H11M5 13.25H2.75V11M7.25 2.75h1.5M7.25 13.25h1.5M2.75 7.25v1.5M13.25 7.25v1.5',
  element: 'M4.75 4.75h6.5v6.5h-6.5zM2.75 2.75 4.75 4.75M13.25 2.75l-2 2M2.75 13.25l2-2M13.25 13.25l-2-2',
  fullPage: 'M4.25 2.75h7.5v10.5h-7.5zM6.25 5.25h3.5M6.25 7.75h3.5M6.25 10.25h2',
  arrow: 'M3.5 12.5 12 4M7.25 3.75H12.25V8.75',
  box: 'M4.25 3.75h7.5a.5.5 0 0 1 .5.5v7.5a.5.5 0 0 1-.5.5h-7.5a.5.5 0 0 1-.5-.5v-7.5a.5.5 0 0 1 .5-.5Z',
  redact: 'M3.25 4.25h9.5v7.5h-9.5zM5.5 11.75 9.5 4.25M8.75 11.75l3-5.6',
  undo: 'M6 3.75 3.25 6.5 6 9.25M3.25 6.5h6a3.25 3.25 0 0 1 0 6.5h-2',
  unlock: 'M4.75 7.25h6.5a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-6.5a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1ZM5.75 7.25V5.5a2.25 2.25 0 0 1 4.35-.8',
  eye: 'M2.25 8S4.25 4.25 8 4.25 13.75 8 13.75 8 11.75 11.75 8 11.75 2.25 8 2.25 8ZM8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z',
  hide: 'M2.25 8S4.25 4.25 8 4.25 13.75 8 13.75 8 11.75 11.75 8 11.75 2.25 8 2.25 8ZM8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM3 13 13 3',
  swap: 'M3.75 5.25h8.5M10 3l2.25 2.25L10 7.5M12.25 10.75h-8.5M6 8.5l-2.25 2.25L6 13',
  dock: 'M3.75 2.75h8.5a1 1 0 0 1 1 1v8.5a1 1 0 0 1-1 1h-8.5a1 1 0 0 1-1-1v-8.5a1 1 0 0 1 1-1ZM9.75 2.75v10.5',
  follow: 'M8 2.75v10.5M5.25 10.5 8 13.25l2.75-2.75M5.25 5.5 8 2.75l2.75 2.75',
  blend: 'M6.25 11.75a3.75 3.75 0 1 0 0-7.5 3.75 3.75 0 0 0 0 7.5ZM9.75 11.75a3.75 3.75 0 1 0 0-7.5 3.75 3.75 0 0 0 0 7.5Z',
  parent: 'M8 12.75v-9.5M4.75 6.5 8 3.25l3.25 3.25',
  child: 'M8 3.25v9.5M4.75 9.5 8 12.75l3.25-3.25',
} as const;

export type StudioIconName = keyof typeof P;

export function SIcon({ name, size = 16, className, style, title }: { name: StudioIconName; size?: number; className?: string; style?: CSSProperties; title?: string }) {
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

/** Path strings, for the integration request that adds these to icons/Icon.tsx. */
export const STUDIO_ICON_PATHS = P;
