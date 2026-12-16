// The chrome surface (r5, Ada docked at the top): a 56 px band holding the capsule, and under it the
// page area. The page itself is a native view main places exactly over `.canvas`, so nothing
// privileged ever overlaps it; surfaces that grow over the page (palette, deck, shield) are drawn
// by the overlay, starting pixel-identical on the capsule (lib/anchor.ts).

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { send, useAppearance, useSnapshot } from '../lib/bridge';
import { Desk } from './Desk';
import { Capsule } from './Capsule';
import { PermissionPrompt } from './PermissionPrompt';
import { GuardPrompts } from '../features/guard/GuardPrompts';
import { Exit } from '../lib/presence';

export function ChromeApp() {
  const s = useSnapshot();
  useAppearance(s);
  const canvasRef = useRef<HTMLDivElement>(null);
  const bandRef = useRef<HTMLDivElement>(null);
  const last = useRef('');

  const measure = useCallback(() => {
    const el = canvasRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const radius = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
    const rect = { x: r.left, y: r.top, width: r.width, height: r.height, radius };
    const key = JSON.stringify(rect);
    if (key === last.current) return;
    last.current = key;
    void send({ type: 'layout.canvas', ...rect });
  }, []);

  // Follow the page area through resizes and through the band's own transition, frame by frame.
  useLayoutEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    let raf = 0;
    let until = 0;
    const loop = () => {
      measure();
      if (performance.now() < until) raf = requestAnimationFrame(loop);
    };
    const kick = () => {
      until = performance.now() + 420;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(loop);
    };
    document.addEventListener('transitionrun', kick);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
      document.removeEventListener('transitionrun', kick);
      window.removeEventListener('resize', measure);
    };
  }, [measure, s !== null]);

  // Focus mode: the band goes away; the pointer at the top edge brings it back until it leaves.
  const [reveal, setReveal] = useState(false);
  const revealTimer = useRef(0);
  useEffect(() => {
    if (!s?.ui.focus) setReveal(false);
  }, [s?.ui.focus]);
  useEffect(() => () => clearTimeout(revealTimer.current), []);

  const full = !!s?.ui.htmlFullscreen;
  const focus = !!s?.ui.focus && !full;
  const bandAway = full || (focus && !reveal);
  useEffect(measure, [bandAway, measure]);

  if (!s) return <div className="app app--loading" />;
  const prompt = s.permissionRequests.find((r) => r.tabId === s.activeTabId);

  return (
    <div
      className="app"
      data-fullscreen={full}
      data-focus={focus}
      data-band={bandAway ? 'away' : 'on'}
      data-private={s.privateMode}
      data-blur={!s.ui.focused || undefined}
    >
      <div
        className="band"
        ref={bandRef}
        onPointerEnter={() => clearTimeout(revealTimer.current)}
        onPointerLeave={
          focus && reveal
            ? () => {
                clearTimeout(revealTimer.current);
                revealTimer.current = window.setTimeout(() => setReveal(false), 480);
              }
            : undefined
        }
      >
        <Capsule s={s} pageRef={canvasRef} hidden={full} />
      </div>
      {focus && !reveal && (
        <div
          className="focus-edge"
          aria-hidden="true"
          onPointerEnter={() => {
            clearTimeout(revealTimer.current);
            revealTimer.current = window.setTimeout(() => setReveal(true), 160);
          }}
          onPointerLeave={() => clearTimeout(revealTimer.current)}
        />
      )}
      {/* Questions only trusted chrome may ask (site permissions, sign-in, screen capture): they
          take room from the page instead of covering it, so a site can never draw over them. */}
      <div className="tray" aria-live="polite">
        <Exit show={!!prompt}>{prompt ? <PermissionPrompt request={prompt} /> : null}</Exit>
        <GuardPrompts guard={s.guard} />
      </div>
      <main className="canvas-wrap">
        <Desk s={s} canvasRef={canvasRef} />
      </main>
    </div>
  );
}
