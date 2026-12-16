// Internal pages share one title block, like the corner of a drawing sheet: a stamp with the
// page's own glyph, the page's address in mono, the title, a live figure (count) and the
// page's actions. Under it runs a ruler hairline with ticks, drawn in once on arrival.
//
// Empty states are drawn as a blank sheet on the table: crop marks registered at the corners,
// the page's glyph, one sentence that says what will appear and how to make it appear.

import type { ReactNode } from 'react';
import { Icon, type IconName } from '../icons/Icon';

export function PageHead({
  icon,
  address,
  title,
  meta,
  children,
  compact,
}: {
  icon: IconName;
  address: string;
  title: string;
  meta?: ReactNode;
  children?: ReactNode;
  compact?: boolean;
}) {
  return (
    <header className="phead" data-compact={compact || undefined}>
      <span className="phead-stamp" aria-hidden="true">
        <Icon name={icon} size={16} />
      </span>
      <div className="phead-text">
        <span className="phead-addr mono" aria-hidden="true">
          {address}
        </span>
        <h1 className="phead-title">{title}</h1>
      </div>
      {meta != null && <div className="phead-meta mono">{meta}</div>}
      {children && <div className="phead-actions">{children}</div>}
      <span className="phead-rule" aria-hidden="true" />
    </header>
  );
}

export function EmptySheet({
  icon,
  title,
  children,
  action,
}: {
  icon: IconName;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty-sheet" role="status">
      <div className="empty-frame" aria-hidden="true">
        <i data-c="tl" />
        <i data-c="tr" />
        <i data-c="bl" />
        <i data-c="br" />
        <Icon name={icon} size={20} />
      </div>
      <p className="empty-title">{title}</p>
      {children && <p className="empty-text">{children}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

/** Marks every case-insensitive occurrence of `q` in `text`. */
export function Hi({ text, q }: { text: string; q: string }) {
  const n = q.trim().toLowerCase();
  if (!n) return <>{text}</>;
  const low = text.toLowerCase();
  const out: ReactNode[] = [];
  let i = 0;
  for (let at = low.indexOf(n); at !== -1; at = low.indexOf(n, i)) {
    if (at > i) out.push(text.slice(i, at));
    out.push(
      <mark key={at} className="hi">
        {text.slice(at, at + n.length)}
      </mark>,
    );
    i = at + n.length;
  }
  if (i < text.length) out.push(text.slice(i));
  // One inline box, so a flex parent (a section title) does not split the word at the mark.
  return <span className="hi-text">{out}</span>;
}
