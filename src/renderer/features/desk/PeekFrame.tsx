// Peek: a link laid on a sheet over the page. Main places the live page (a native view)
// at `peek.rect`, above this overlay; here we draw what surrounds it: the dimmed table,
// the sheet's crop marks and its head strip. A click on the table puts the sheet away.

import type { WindowSnapshot } from '../../../shared/types';
import { hostOf } from '../../../shared/url';
import { send } from '../../lib/bridge';
import { Icon } from '../../icons/Icon';
import { SiteIcon } from '../../chrome/TabList';
import { Exit } from '../../lib/presence';

/** Main keeps the overlay up a moment after the sheet goes, so the table can fade back. */
export const PEEK_EXIT_MS = 140;

export function PeekFrame({ s }: { s: WindowSnapshot }) {
  return (
    <Exit show={!!s.peek} ms={PEEK_EXIT_MS}>
      {s.peek ? <Sheet p={s.peek} /> : null}
    </Exit>
  );
}

function Sheet({ p }: { p: NonNullable<WindowSnapshot['peek']> }) {
  const { x, y, width, height } = p.rect;
  const host = hostOf(p.url) || p.url;
  return (
    <div className="peek" role="dialog" aria-label={`Peek: ${p.title || host}`}>
      <button className="peek-scrim" aria-label="Put the sheet away" tabIndex={-1} onClick={() => void send({ type: 'peek.close' })} />
      <div className="peek-sheet" style={{ left: x, top: y, width, height }} data-loading={p.loading || undefined}>
        <span className="peek-mark" data-c="tl" />
        <span className="peek-mark" data-c="tr" />
        <span className="peek-mark" data-c="bl" />
        <span className="peek-mark" data-c="br" />
        <span className="peek-progress" aria-hidden="true" />
      </div>
      <header className="peek-head" style={{ left: x, top: y - 38, width }}>
        <SiteIcon favicon={p.favicon} url={p.url} size={14} />
        <span className="peek-host mono">{host}</span>
        <span className="peek-title">{p.title && p.title !== p.url ? p.title : ''}</span>
        <button className="peek-btn" onClick={() => void send({ type: 'peek.promote' })} title="Keep it: open as a tab">
          <Icon name="external" size={14} />
          <span>Open as tab</span>
        </button>
        <button className="peek-btn peek-close" onClick={() => void send({ type: 'peek.close' })} title="Put away (Esc)">
          <span className="kbd">Esc</span>
          <Icon name="close" size={14} />
        </button>
      </header>
    </div>
  );
}
