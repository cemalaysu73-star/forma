// Keep a conditionally rendered child mounted for its exit. The child stays at
// the same place in the tree (no remount); while leaving, the wrapper carries
// `data-exit` and `inert`, and CSS runs the exit. Under reduced motion the
// child leaves at once.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { reduced } from './motion';

export function Exit({ show, ms = 160, children }: { show: boolean; ms?: number; children: ReactNode }) {
  const last = useRef<ReactNode>(null);
  const [gone, setGone] = useState(!show);
  if (show) last.current = children;

  useEffect(() => {
    if (show) {
      setGone(false);
      return;
    }
    if (reduced()) {
      setGone(true);
      return;
    }
    const t = window.setTimeout(() => setGone(true), ms);
    return () => clearTimeout(t);
  }, [show, ms]);

  if (!show && gone) return null;
  const leaving = !show;
  return (
    <div style={{ display: 'contents' }} data-exit={leaving || undefined} inert={leaving || undefined}>
      {leaving ? last.current : children}
    </div>
  );
}
