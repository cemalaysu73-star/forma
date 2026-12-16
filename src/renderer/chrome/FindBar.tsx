import { useEffect, useRef, useState } from 'react';
import type { WindowSnapshot } from '../../shared/types';
import { send } from '../lib/bridge';
import { Icon } from '../icons/Icon';
import { Tick } from '../lib/Tick';

/** Find in page takes the address slot's place: same position, same height. */
export function FindBar({ s, onClose }: { s: WindowSnapshot; onClose: () => void }) {
  const [q, setQ] = useState(s.find?.query ?? '');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  const go = (forward: boolean, query = q) => void send({ type: 'find.query', query, forward });
  const [leaving, setLeaving] = useState(false);
  const close = () => {
    // Stop at once; only the bar's own exit (fade, 100 ms) runs before it gives the slot back.
    void send({ type: 'find.stop' });
    if (leaving) return;
    setLeaving(true);
    window.setTimeout(onClose, document.documentElement.dataset.motion === 'reduced' ? 0 : 100);
  };
  const f = s.find;
  const has = !!(f && f.query && q);
  const count = has ? (f!.matches ? `${f!.active} of ${f!.matches}` : 'No matches') : '';

  return (
    <div className="address find" role="search" data-leaving={leaving || undefined} data-miss={(has && !f!.matches) || undefined}>
      <Icon name="find" size={14} className="find-icon" />
      <input
        ref={input}
        className="find-input"
        value={q}
        placeholder="Find in page"
        aria-label="Find in page"
        spellCheck={false}
        onChange={(e) => {
          setQ(e.target.value);
          go(true, e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') go(!e.shiftKey);
          if (e.key === 'Escape') close();
        }}
      />
      <span className="find-count mono" aria-hidden="true">
        {has ? (f!.matches ? (
          <>
            <b>
              <Tick value={String(f!.active)} />
            </b>
            /<Tick value={String(f!.matches)} />
          </>
        ) : (
          'none'
        )) : ''}
      </span>
      <span className="visually-hidden" aria-live="polite">
        {count}
      </span>
      <button className="icon-btn" aria-label="Previous match" onClick={() => go(false)} disabled={!f?.matches}>
        <Icon name="chevronUp" size={14} />
      </button>
      <button className="icon-btn" aria-label="Next match" onClick={() => go(true)} disabled={!f?.matches}>
        <Icon name="chevronDown" size={14} />
      </button>
      <button className="icon-btn" aria-label="Close find" onClick={close}>
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}
