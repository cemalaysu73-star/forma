// Studio's layer inside the transparent overlay surface (above the page).
// Owned by the studio workstream. Renders nothing while no tool is active.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { WindowSnapshot } from '../../../shared/types';
import type { StudioDesign, StudioShot, StudioTool } from '../../../shared/features/studio';
import { send, useUiEvent } from '../../lib/bridge';
import { Icon } from '../../icons/Icon';
import { useLinger, useOrigin } from './lib';
import { Picker } from './Picker';
import { Inspector } from './Inspector';
import { CaptureTool } from './Capture';
import { Composer } from './Composer';
import { DesignLayer } from './Design';

const EXIT_MS = 150;
const INSPECT_EXIT_MS = 370;

export function StudioLayer({ s }: { s: WindowSnapshot }) {
  const st = s.studio;
  const lastTool = useRef<StudioTool | null>(null);
  const live = !!st.view;
  usePaletteFit();
  // the inspector's island folds back under the band before it goes (main keeps the overlay 380 ms)
  const tool = useLinger<StudioTool>(live && !st.shot ? st.tool : null, st.tool === 'inspect' || lastTool.current === 'inspect' ? INSPECT_EXIT_MS : EXIT_MS);
  if (st.tool) lastTool.current = st.tool;
  const shot = useLinger<StudioShot>(live ? st.shot : null, EXIT_MS);
  const design = useLinger<StudioDesign>(live && st.design?.visible ? st.design : null, EXIT_MS);
  useKeepFocus(!!(st.tool || st.shot || (st.design?.visible && !st.design.locked)));

  if (!st.view && !tool.value && !shot.value && !design.value) return null;
  const view = st.view;
  return (
    <div className="studio" style={{ ['--hair' as string]: `${1 / (window.devicePixelRatio || 1)}px` }}>
      {design.value && view && (
        <DesignLayer s={s} d={design.value} closing={design.closing} keys={!st.tool && !st.shot} />
      )}
      {view && tool.value === 'pick' && <Picker s={s} closing={tool.closing} />}
      {view && tool.value === 'inspect' && <Inspector s={s} closing={tool.closing} />}
      {view && tool.value === 'capture' && <CaptureTool s={s} closing={tool.closing} />}
      {shot.value && <Composer s={s} shot={shot.value} closing={shot.closing} />}
      <Toasts s={s} />
    </div>
  );
}

/**
 * While only Studio holds the overlay, main fits it to the page so the sidebar stays live.
 * The command center needs the whole window: say when it opens and when it has gone.
 */
function usePaletteFit(): void {
  useUiEvent(
    useCallback((e) => {
      if (e.type !== 'palette:open') return;
      void send({ type: 'studio.fit', region: 'full' });
    }, []),
  );
  useEffect(() => {
    let open = !!document.querySelector('.palette-root');
    const mo = new MutationObserver(() => {
      const now = !!document.querySelector('.palette-root');
      if (open && !now) void send({ type: 'studio.fit', region: 'canvas' });
      open = now;
    });
    mo.observe(document.getElementById('root') ?? document.body, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, []);
}

/** If the keyboard ended up elsewhere (e.g. after the command center), take it back on pointer entry. */
function useKeepFocus(want: boolean): void {
  const last = useRef(0);
  useEffect(() => {
    if (!want) return;
    const on = () => {
      if (document.hasFocus() || performance.now() - last.current < 400) return;
      last.current = performance.now();
      void send({ type: 'studio.focus' });
    };
    window.addEventListener('pointermove', on);
    return () => window.removeEventListener('pointermove', on);
  }, [want]);
}

interface Toast {
  n: number;
  text: string;
  reveal: boolean;
  error: boolean;
  closing: boolean;
}

function Toasts({ s }: { s: WindowSnapshot }) {
  const view = s.studio.view;
  const { ox, oy } = useOrigin(view);
  const [t, setT] = useState<Toast | null>(null);
  const timers = useRef<number[]>([]);
  const clear = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };
  useEffect(() => clear, []);
  useUiEvent(
    useCallback((e) => {
      if (e.type !== 'studio:done' && e.type !== 'studio:error') return;
      clear();
      const n = Date.now();
      setT({ n, text: e.text, reveal: e.type === 'studio:done' && e.reveal, error: e.type === 'studio:error', closing: false });
      const hold = e.type === 'studio:done' && e.reveal ? 4200 : 2200;
      timers.current.push(window.setTimeout(() => setT((x) => (x && x.n === n ? { ...x, closing: true } : x)), hold));
      timers.current.push(window.setTimeout(() => setT((x) => (x && x.n === n ? null : x)), hold + 160));
    }, []),
  );
  if (!t || !view) return null;
  // Above the design bar and the compose sheet's own footer.
  const bottom = s.studio.design?.visible && !s.studio.tool ? 116 : 20;
  return (
    <div
      key={t.n}
      className="st-toast st-panel"
      role={t.error ? 'alert' : 'status'}
      data-closing={t.closing}
      data-error={t.error}
      style={{ left: ox + view.width / 2, top: oy + view.height - bottom - 36 }}
    >
      <Icon name={t.error ? 'caution' : 'check'} />
      <span className="st-toast-text">{t.text}</span>
      {t.reveal && (
        <button className="btn btn-quiet st-toast-btn" onClick={() => void send({ type: 'studio.reveal' })}>
          Show in folder
        </button>
      )}
    </div>
  );
}
