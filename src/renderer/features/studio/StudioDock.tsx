// Studio's satellites (r5, Ada): the creative tools live behind the capsule's left end. A grip
// marks the place; resting the pointer on the capsule (or focusing the grip) slides the tools out
// to the left, one after another, inside the band. They stay out while a tool, a sheet set or the
// design overlay is on. Owned by the studio workstream; the chrome mounts it as the first child of
// the capsule's row (`<StudioDock s={s} compact />`).
//
// Motion: one spring per satellite (ISLAND.sat out, 34 ms stagger; ISLAND.sink back, 18 ms reverse
// stagger), driven by lib/motion onFrame, transforms only. The satellites emerge from behind the
// capsule's edge: their row is clipped at that edge, so nothing scales or fades from nothing.
// Reduced motion: they appear and leave in place.
// r6 (settings.motionSet): R6.sat (bounce 0.32: they are thrown out of the capsule and dock with a
// visible overshoot), 26 ms stagger out / 14 ms back on R6.sink; each face settles from 0.86
// with its own spring, so the dock reads as objects landing, never as a fade.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { WindowSnapshot } from '../../../shared/types';
import { keyParts, shortcutFor, type ShortcutAction } from '../../../shared/shortcuts';
import { isMac, send } from '../../lib/bridge';
import { isR6, onFrame, reduced, Spring, useMotionSet } from '../../lib/motion';
import { ISLAND, R6 } from '../../island/springs';
import { Glyph, type GlyphName } from '../guard/glyphs';

type SatId = 'inspect' | 'pick' | 'sheets' | 'overlay' | 'capture';
const SATS: { id: SatId; label: string; glyph: GlyphName; action?: ShortcutAction }[] = [
  { id: 'inspect', label: 'Inspect element', glyph: 'inspect', action: 'studio.inspect' },
  { id: 'pick', label: 'Colour picker', glyph: 'picker', action: 'studio.pick' },
  { id: 'sheets', label: 'Responsive sheets', glyph: 'sheets' },
  { id: 'overlay', label: 'Design overlay', glyph: 'overlay', action: 'studio.overlay' },
  { id: 'capture', label: 'Screenshot', glyph: 'shot', action: 'studio.capture' },
];
/** The sheet set's widths: phone, tablet, desktop. */
const SHEET_WIDTHS = [390, 768, 1440];

const SAT = 36; // diameter
const STEP = 42; // centre to centre
const GAP = 10; // from the capsule's edge to the nearest satellite
const WAKE_MS = 220; // pointer resting on the capsule
const SLEEP_MS = 650; // pointer gone

function keysFor(action?: ShortcutAction): string | null {
  const k = action ? shortcutFor(action) : null;
  return k ? keyParts(k, isMac).join(isMac ? '' : '+') : null;
}

export function StudioDock({ s }: { s: WindowSnapshot; compact?: boolean }) {
  // The chrome surface learns the motion set here too (the capsule mounts the dock on every page).
  useMotionSet(s);
  const st = s.studio;
  const tab = s.tabs.find((t) => t.id === s.activeTabId) ?? null;
  const live = !!st.view;
  const sheetsOn = !!s.split?.widths;
  const on = (id: SatId): boolean =>
    id === 'inspect' ? st.tool === 'inspect'
    : id === 'pick' ? st.tool === 'pick'
    : id === 'capture' ? st.tool === 'capture' || !!st.shot
    : id === 'overlay' ? !!st.design?.visible
    : sheetsOn;
  const pinned = live && (!!st.tool || !!st.shot || !!st.design?.visible || sheetsOn);

  const [awake, setAwake] = useState(false);
  const [held, setHeld] = useState(false); // the grip was clicked: out until clicked again
  const [focusIn, setFocusIn] = useState(false);
  const out = live && (awake || held || focusIn || pinned);

  const rootRef = useRef<HTMLDivElement>(null);
  const clipRef = useRef<HTMLDivElement>(null);
  const satRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const springs = useRef(SATS.map(() => new Spring(0, ISLAND.sat, 0.002)));
  const startAt = useRef<number[]>(SATS.map(() => 0));
  const want = useRef(0);
  const stop = useRef<(() => void) | null>(null);
  const edge = useRef(0); // the capsule's left edge, from the dock's left edge (px, ≤ 0)

  // ── frame loop ──
  const place = useCallback(() => {
    const clip = clipRef.current;
    if (!clip) return;
    const w = clip.offsetWidth;
    SATS.forEach((_, i) => {
      const el = satRefs.current[i];
      if (!el) return;
      const p = springs.current[i]!.x;
      // from just inside the capsule's edge (hidden by the clip) to its slot
      const from = w + 4;
      const to = w - GAP - SAT - i * STEP;
      el.style.transform = `translate3d(${(from + (to - from) * p).toFixed(2)}px,0,0)`;
      el.style.visibility = p < 0.001 ? 'hidden' : 'visible';
      const face = el.firstElementChild as HTMLElement | null;
      if (face) {
        // r6: the face lands with the satellite: from 0.86, through the overshoot, to 1
        const sc = isR6() && !reduced() ? 0.86 + 0.14 * p : 1;
        const v = Math.abs(sc - 1) < 0.0005 ? '' : `scale(${sc.toFixed(4)})`;
        if (face.style.transform !== v) face.style.transform = v;
      }
    });
  }, []);

  const tick = useCallback((dt: number) => {
    const now = performance.now();
    let moving = false;
    springs.current.forEach((sp, i) => {
      if (sp.target !== want.current) {
        const set = isR6() ? R6 : ISLAND;
        if (now >= startAt.current[i]!) sp.to(want.current, want.current ? set.sat : set.sink);
        else moving = true;
      }
      if (sp.step(dt)) moving = true;
    });
    place();
    if (!moving) stop.current = null;
    return moving;
  }, [place]);

  useEffect(() => {
    const target = out ? 1 : 0;
    if (want.current === target) return;
    want.current = target;
    const now = performance.now();
    const n = SATS.length;
    if (reduced()) {
      springs.current.forEach((sp) => sp.jump(target));
      place();
      return;
    }
    // out: nearest first, 34 ms apart; back: farthest first, 18 ms apart
    const [outMs, backMs] = isR6() ? [26, 14] : [34, 18];
    startAt.current = SATS.map((_, i) => now + (target ? i * outMs : (n - 1 - i) * backMs));
    if (!stop.current) stop.current = onFrame(tick);
  }, [out, tick, place]);
  useEffect(() => () => stop.current?.(), []);

  // ── the clip's right edge sits on the capsule's left edge ──
  useLayoutEffect(() => {
    const root = rootRef.current;
    const clip = clipRef.current;
    if (!root || !clip) return;
    const fit = () => {
      const cap = root.closest('.cap');
      if (!cap) return;
      const a = cap.getBoundingClientRect();
      const b = root.getBoundingClientRect();
      edge.current = Math.round(a.left - b.left);
      clip.style.right = `${root.offsetWidth - edge.current}px`;
      clip.style.width = `${Math.max(0, Math.min(GAP + SATS.length * STEP + 8, a.left - 4))}px`;
      place();
    };
    fit();
    const ro = new ResizeObserver(fit);
    const cap = root.closest('.cap');
    if (cap) ro.observe(cap);
    window.addEventListener('resize', fit);
    document.addEventListener('forma:anchor', fit);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', fit);
      document.removeEventListener('forma:anchor', fit);
    };
  }, [place]);

  // ── wake: the pointer rests on the capsule or on the satellites ──
  useEffect(() => {
    const root = rootRef.current;
    const cap = root?.closest('.cap');
    if (!root || !cap) return;
    let wakeT = 0;
    let sleepT = 0;
    const enter = () => {
      clearTimeout(sleepT);
      if (!wakeT) wakeT = window.setTimeout(() => { wakeT = 0; setAwake(true); }, WAKE_MS);
    };
    const leave = (e: PointerEvent) => {
      const to = e.relatedTarget as Node | null;
      if (to && (cap.contains(to) || clipRef.current?.contains(to))) return;
      clearTimeout(wakeT);
      wakeT = 0;
      sleepT = window.setTimeout(() => setAwake(false), SLEEP_MS);
    };
    cap.addEventListener('pointerenter', enter as EventListener);
    cap.addEventListener('pointerleave', leave as EventListener);
    return () => {
      clearTimeout(wakeT);
      clearTimeout(sleepT);
      cap.removeEventListener('pointerenter', enter as EventListener);
      cap.removeEventListener('pointerleave', leave as EventListener);
    };
  }, []);

  // ── actions: every satellite runs an existing command ──
  const activate = (id: SatId) => {
    if (!live) return;
    if (id === 'overlay') {
      if (!st.design) void send({ type: 'studio.design.load' });
      else void send({ type: 'studio.design.set', patch: { visible: !st.design.visible } });
    } else if (id === 'sheets') {
      if (sheetsOn) void send({ type: 'split.close' });
      else if (tab) void send({ type: 'split.compare', id: tab.id, widths: SHEET_WIDTHS });
    } else {
      void send({ type: 'studio.tool', tool: st.tool === id ? null : id });
    }
  };

  const gripLabel = !live ? 'Studio tools work on web pages'
    : pinned ? 'Studio tools (out while a tool is on)'
    : held ? 'Hide Studio tools' : 'Show Studio tools';

  return (
    <div
      ref={rootRef}
      className="sdock"
      data-live={live || undefined}
      data-out={out || undefined}
      onFocus={(e) => {
        // keyboard focus brings the tools out; a click's focus does not keep them out
        if ((e.target as HTMLElement).matches(':focus-visible')) setFocusIn(true);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocusIn(false);
      }}
    >
      <button
        type="button"
        className="sdock-grip cap-ctl isl-ctl cap-first"
        aria-label={gripLabel}
        title={gripLabel}
        aria-expanded={out}
        aria-disabled={!live || undefined}
        onClick={() => live && !pinned && setHeld((h) => !h)}
      >
        <Glyph name="grip" />
      </button>
      <div ref={clipRef} className="sdock-clip" role="toolbar" aria-label="Studio" aria-hidden={!out || undefined}>
        {SATS.map((sat, i) => {
          const k = keysFor(sat.action);
          const label = sat.id === 'overlay' && st.design?.visible ? 'Hide design overlay'
            : sat.id === 'sheets' && sheetsOn ? 'Close responsive sheets'
            : sat.label;
          return (
            <button
              key={sat.id}
              ref={(el) => { satRefs.current[i] = el; }}
              type="button"
              className="sdock-sat"
              data-id={sat.id}
              aria-pressed={on(sat.id)}
              aria-label={label}
              aria-keyshortcuts={k ?? undefined}
              title={k ? `${label} (${k})` : label}
              tabIndex={out ? 0 : -1}
              style={{ zIndex: SATS.length - i }}
              onClick={() => activate(sat.id)}
            >
              <span className="sdock-face isl-ctl">
                <Glyph name={sat.glyph} />
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
