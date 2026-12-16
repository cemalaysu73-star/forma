// A number that ticks instead of jumping, like the counter of a drafting
// instrument: only the digits that change move. A larger value rolls in from
// below, a smaller one from above, on the snap spring; under reduced motion the
// new digit only fades in. Digits are keyed from the right, so 9 → 10 rolls the
// ones column and the tens column arrives. Renders text, mono via the caller.

import { memo, useLayoutEffect, useRef } from 'react';
import { reduced } from './motion';
import { SPRINGS, springEasing } from './spring';

const SNAP = springEasing(SPRINGS.snap);

function Digit({ ch, dir }: { ch: string; dir: number }) {
  const box = useRef<HTMLSpanElement>(null);
  const cur = useRef<HTMLSpanElement>(null);
  const last = useRef(ch);

  useLayoutEffect(() => {
    const was = last.current;
    last.current = ch;
    if (was === ch || !box.current || !cur.current) return;
    if (reduced() || !dir) {
      cur.current.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: 'cubic-bezier(0, 0, 0, 1)' });
      return;
    }
    const old = document.createElement('span');
    old.className = 'tick-old';
    old.textContent = was;
    box.current.appendChild(old);
    const o = { duration: SNAP.ms, easing: SNAP.easing };
    cur.current.animate([{ transform: `translateY(${dir * 100}%)`, opacity: 0 }, { transform: 'none', opacity: 1 }], o);
    const a = old.animate([{ transform: 'none', opacity: 1 }, { transform: `translateY(${-dir * 100}%)`, opacity: 0 }], {
      ...o,
      fill: 'forwards',
    });
    const done = () => old.remove();
    a.finished.then(done, done);
  }, [ch, dir]);

  return (
    <span className="tick-d" ref={box}>
      <span ref={cur}>{ch}</span>
    </span>
  );
}

/** `value` is shown as given (pad it first); `label` is what a screen reader hears instead. */
export const Tick = memo(function Tick({ value, label, className }: { value: string; label?: string; className?: string }) {
  const prev = useRef(value);
  const dirRef = useRef(0);
  if (prev.current !== value) {
    const a = parseFloat(prev.current.replace(/[^\d.]/g, ''));
    const b = parseFloat(value.replace(/[^\d.]/g, ''));
    dirRef.current = Number.isFinite(a) && Number.isFinite(b) && a !== b ? (b > a ? 1 : -1) : 0;
    prev.current = value;
  }
  const chars = [...value];
  return (
    <span className={className ? `tick ${className}` : 'tick'}>
      <span aria-hidden={label ? true : undefined}>
        {chars.map((c, i) => (
          <Digit key={chars.length - i} ch={c} dir={dirRef.current} />
        ))}
      </span>
      {label ? <span className="visually-hidden">{label}</span> : null}
    </span>
  );
});
