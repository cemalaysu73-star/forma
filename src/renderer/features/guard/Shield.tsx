// The shield (r5, Ada docked at the top): the capsule grows down into a panel that says what
// FORMA is doing for this site, with true numbers only. Owned by the guard workstream.
//
// Drawn in the overlay with B's IslandSurface (island/surface.ts): frame 0 is the capsule, the
// width leads, the height grows downward and every section is revealed by geometry. The blocked
// count flies from the capsule into the panel's big number and back on close (shared element).
//
// Every number comes from the guard snapshot (per-tab counters main keeps) or the `guard.siteInfo`
// query (certificate, cookies, effective protection). Every switch runs an existing guard command.
// The encryption section states what is true in this build, read from the vault status: the
// cookie-encryption fuse is off in development builds, and the panel says so.
//
// r6 (settings.motionSet): R6 springs (the width leads with a head start, then the height), the
// sections unfold in sequence from a hinge at their top edge (each one a beat after the one above;
// on close the bottom one folds first), the per-protection counts count up as their tile unfolds,
// and the switches are physical: the knob squashes wide under the finger and overshoots on release.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { UiEvent, WindowSnapshot, TabSnapshot } from '../../../shared/types';
import {
  EMPTY_TAB_GUARD, hostCovered, normalizeHost,
  type ClearOnExit, type ExceptionKind, type FingerprintLevel, type GuardSnapshot, type SiteInfoData, type TabGuard,
} from '../../../shared/features/guard';
import { isMac, query, send, useUiEvent } from '../../lib/bridge';
import { capsuleFor, onAnchor, partsFor, type AnchorRect } from '../../lib/anchor';
import { IslandSurface, type Rect } from '../../island/surface';
import { SiteMark, capsuleLabel } from '../../island/face';
import { displayUrl } from '../../../shared/url';
import { smooth, clamp } from '../../island/geometry';
import { appleSpring, springEasing } from '../../lib/spring';
import { ISLAND, R6 } from '../../island/springs';
import { isR6, onFrame, reduced } from '../../lib/motion';
import { ConfirmButton, PERMISSION_LABEL, Segmented } from '../../pages/Settings';
import { Glyph, type GlyphName } from './glyphs';

const PANEL_W = 600;
const ROW = 44;
const MARGIN = 12; // from the window's edges
const BOTTOM = 10; // air under the last section

// ── host: lifecycle from main's island events ───────────────────────────────────────────

/** Mount once in the overlay. Draws the shield while main holds the island for it. */
export function ShieldHost({ s }: { s: WindowSnapshot }) {
  const [st, setSt] = useState<{ open: boolean; closing: boolean; n: number }>({ open: false, closing: false, n: 0 });
  useUiEvent(
    useCallback((e: UiEvent) => {
      if (e.type === 'island:open') {
        if (e.surface === 'shield') setSt((p) => (p.open ? { ...p, closing: false } : { open: true, closing: false, n: p.n + 1 }));
        else setSt((p) => (p.open ? { ...p, open: false, closing: false } : p)); // the deck takes the overlay
      } else if (e.type === 'island:close') {
        setSt((p) => (!p.open ? p : e.released ? { ...p, open: false, closing: false } : { ...p, closing: true }));
      }
    }, []),
  );
  const close = useCallback(() => setSt((p) => (p.open ? { ...p, closing: true } : p)), []);
  const closed = useCallback(() => {
    setSt((p) => ({ ...p, open: false, closing: false }));
    void send({ type: 'island.close', refocus: true });
  }, []);
  if (!st.open) return null;
  return <Shield key={st.n} s={s} closing={st.closing} onClose={close} onClosed={closed} />;
}

// ── geometry helpers ─────────────────────────────────────────────────────────────────────

type Parts = { mark?: AnchorRect; host?: AnchorRect; count?: AnchorRect; ctl?: AnchorRect };

/** The capsule's part rects as the chrome last published them. */
function partsOf(windowId: number): Parts | null {
  return partsFor(windowId);
}

const toRect = (r: AnchorRect): Rect => ({ x: r.x, y: r.y, w: r.width, h: r.height });

function homeRect(windowId: number): Rect {
  const c = capsuleFor(windowId);
  if (c) return toRect(c);
  const w = 360;
  return { x: Math.round((innerWidth - w) / 2), y: 6, w, h: ROW };
}

function activeTab(s: WindowSnapshot): TabSnapshot | null {
  return s.tabs.find((t) => t.id === s.activeTabId) ?? null;
}

function webHost(tab: TabSnapshot | null): string {
  if (!tab || tab.kind !== 'web') return '';
  try {
    const u = new URL(tab.url);
    return /^https?:$/.test(u.protocol) ? normalizeHost(u.hostname) : '';
  } catch {
    return '';
  }
}

// ── the surface ──────────────────────────────────────────────────────────────────────────

interface Section {
  el: HTMLElement;
  off: number;
  h: number;
}

function Shield({ s, closing, onClose, onClosed }: { s: WindowSnapshot; closing: boolean; onClose: () => void; onClosed: () => void }) {
  const tab = activeTab(s);
  const host = webHost(tab);
  const live: TabGuard = (tab && s.guard.tabs[tab.id]) || EMPTY_TAB_GUARD;
  const [info, setInfo] = useState<SiteInfoData | null>(null);
  const [changed, setChanged] = useState(false);
  const [layer, setLayer] = useState<HTMLElement | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  const flyRef = useRef<HTMLSpanElement>(null);
  const surface = useRef<IslandSurface | null>(null);
  const motion = useRef({
    sections: [] as Section[],
    total: 0,
    scroll: 0,
    avail: 0,
    home: { x: 0, y: 0, w: 0, h: 0 } as Rect,
    parts: null as Parts | null,
    opened: false,
    /** Cached offsets (read after each render, never per frame). */
    markX: 20,
    /** The shield count's <b>, from the body's right edge. */
    small: { x: 0, y: 0 },
    big: { x: 0, y: 0 },
  });
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;

  // site facts: fetched on open and whenever the page or the protection changes
  const prefsKey = JSON.stringify([s.guard.prefs.siteExceptions, s.guard.prefs.trackerBlocking, s.guard.prefs.thirdPartyCookies, s.guard.prefs.fingerprinting, s.guard.prefs.httpsOnly]);
  const refresh = useCallback(() => {
    if (!tab || !host) {
      setInfo(null);
      return;
    }
    void query<SiteInfoData | null>({ type: 'guard.siteInfo', tabId: tab.id }).then(setInfo);
  }, [tab?.id, host]);
  useEffect(refresh, [refresh, tab?.url, prefsKey]);

  // ── build the surface (before the first paint: frame 0 is the capsule) ──
  useLayoutEffect(() => {
    const stage = stageRef.current!;
    const m = motion.current;
    m.home = homeRect(s.windowId);
    m.parts = partsOf(s.windowId);
    const sf = new IslandSurface({
      parent: stage,
      from: m.home,
      className: 'shield-surface',
      r6: isR6(),
      onFrame: (x) => frame(x),
      onClosed: () => {
        sf.destroy();
        onClosedRef.current();
      },
    });
    surface.current = sf;
    setLayer(sf.content);
    const off = onAnchor(s.windowId, (msg) => {
      m.home = toRect(msg.capsule);
      m.parts = partsOf(s.windowId);
      sf.setHome(m.home);
    });
    return () => {
      off();
      sf.destroy();
      surface.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── measure the sections (after every render) and retarget the height ──
  const measure = useCallback(() => {
    const sf = surface.current;
    const root = layer;
    if (!sf || !root) return;
    const m = motion.current;
    const els = [...root.querySelectorAll<HTMLElement>(':scope > .sh-panel > .sh-sec')];
    let off = 0;
    m.sections = els.map((el) => {
      const h = el.offsetHeight;
      const sec = { el, off, h };
      off += h;
      return sec;
    });
    m.total = off + BOTTOM;
    // the right end copies the capsule's: lay the counts where the chrome has its shield count
    const capr = root.querySelector<HTMLElement>('.sh-capr');
    const counts = root.querySelector<HTMLElement>('.sh-capr-counts');
    const cnt = root.querySelector<HTMLElement>('.sh-capr-counts .isl-count');
    const small = cnt?.querySelector<HTMLElement>('b');
    const end = root.querySelector<HTMLElement>('.sh-capr-end');
    if (capr) capr.style.setProperty('--sh-end', `${end?.offsetWidth ?? 0}px`);
    if (capr && counts && cnt && small) {
      counts.style.transform = '';
      const a = capr.getBoundingClientRect();
      const pc = m.parts?.count;
      const dx = pc ? pc.x - (m.home.x + m.home.w) - (cnt.getBoundingClientRect().left - a.right) : 0;
      counts.style.transform = dx ? `translate3d(${dx.toFixed(1)}px,0,0)` : '';
      const b = small.getBoundingClientRect();
      m.small = { x: b.left - a.right, y: b.top - a.top };
    }
    const big = root.querySelector<HTMLElement>('.sh-big');
    if (big) m.big = { x: big.offsetLeft, y: big.offsetTop };
    const maxH = Math.max(ROW + 120, innerHeight - m.home.y - MARGIN);
    const h = Math.min(ROW + m.total, maxH);
    m.avail = h - ROW;
    m.scroll = clamp(m.scroll, 0, Math.max(0, m.total - m.avail));
    // never narrower than the capsule, so the chrome's capsule never shows past the body
    const w = Math.max(PANEL_W, Math.round(m.home.w));
    const cx = clamp(m.home.x + m.home.w / 2, w / 2 + MARGIN, innerWidth - w / 2 - MARGIN);
    if (closing) return;
    if (!m.opened) {
      m.opened = true;
      sf.open({ w, h, cx });
    } else sf.morph({ w, h, cx });
    frame(sf); // place the row now: the first paint must already be the capsule's face
  }, [layer, closing]);

  useLayoutEffect(() => {
    measure();
  });
  useEffect(() => {
    if (!layer) return;
    const ro = new ResizeObserver(() => measure());
    for (const el of layer.querySelectorAll(':scope > .sh-panel > .sh-sec')) ro.observe(el);
    void document.fonts.ready.then(() => measure());
    return () => ro.disconnect();
  }, [layer, measure, !!info]);

  // ── close: mirrored, then release ──
  useEffect(() => {
    if (closing) surface.current?.close();
  }, [closing]);

  // keyboard: focus lands in the panel once it is open enough to read
  useEffect(() => {
    if (!layer || closing) return;
    const t = window.setTimeout(() => {
      layer.querySelector<HTMLElement>('.sh-capr-main [role="switch"], .sh-sec button, .sh-sec [role="switch"]')?.focus({ preventScroll: true });
    }, 180);
    return () => clearTimeout(t);
  }, [layer, closing]);

  // ── every frame: place the row, the sections, the flying count and the scrim ──
  function frame(sf: IslandSurface) {
    const m = motion.current;
    const r = sf.rect;
    const root = sf.content;
    // The content layer is clipped to the body, so rows only wait a little for the width.
    const wp = smooth((sf.widthProgress - 0.15) / 0.5);
    const p = clamp(sf.progress, 0, 1);

    // the row: mark and host ride the body's left edge; the capsule's right end rides its right
    // edge. The counts give their place to the site's switch as the panel opens; the window
    // controls stay where the capsule has them and keep working.
    const row = root.querySelector<HTMLElement>('.sh-row');
    if (row) row.style.transform = `translate3d(${r.x}px,${r.y}px,0)`;
    // mark and host move from the capsule's columns to the panel's left column as it opens
    const lc = root.querySelector<HTMLElement>('.sh-row-l');
    if (lc) {
      const to = (r.w - PANEL_W) / 2 + 24 - m.markX;
      lc.style.transform = `translate3d(${(to * smooth(p)).toFixed(2)}px,0,0)`;
    }
    const gone = String(1 - smooth(p / 0.3));
    for (const el of root.querySelectorAll<HTMLElement>('.sh-row-nav, .sh-row-host .path')) el.style.opacity = gone;
    const capr = root.querySelector<HTMLElement>('.sh-capr');
    if (capr) capr.style.transform = `translate3d(${(r.x + r.w).toFixed(2)}px,${r.y}px,0)`;
    const counts = root.querySelector<HTMLElement>('.sh-capr-counts');
    if (counts) counts.style.opacity = String(1 - smooth(p / 0.3));
    const main = root.querySelector<HTMLElement>('.sh-capr-main');
    if (main) {
      // arrives after the count has left, and is gone before it comes home on close
      const ro = Math.min(wp, smooth((p - 0.42) / 0.33));
      main.style.opacity = ro.toFixed(3);
      main.style.visibility = ro < 0.01 ? 'hidden' : '';
    }

    // sections hang below the row, top-down, revealed by how much of each the body covers
    const left = r.x + (r.w - PANEL_W) / 2;
    const panel = root.querySelector<HTMLElement>('.sh-panel');
    if (panel) panel.style.transform = `translate3d(${left}px,0,0)`;
    const r6 = sf.sp === R6;
    m.sections.forEach((sec, i) => {
      const top = r.y + ROW + sec.off - m.scroll;
      let v = sf.reveal(top, sec.h);
      if (r6) {
        // unfold in sequence: a beat per section after the one above, from a hinge at its top edge
        const q = smooth((p - 0.18 - Math.min(i, 6) * 0.075) / 0.42);
        v = Math.min(v, q);
        const deg = (1 - v) * -14;
        sec.el.style.transformOrigin = '50% 0';
        sec.el.style.transform = v > 0.999
          ? `translate3d(0,${top.toFixed(2)}px,0)`
          : `translate3d(0,${(top - (1 - v) * 10).toFixed(2)}px,0) perspective(900px) rotateX(${deg.toFixed(2)}deg)`;
      } else sec.el.style.transform = `translate3d(0,${(top - (1 - v) * 8).toFixed(2)}px,0)`;
      const o = v * wp;
      sec.el.style.opacity = o < 0.004 ? '0' : o > 0.996 ? '1' : o.toFixed(3);
      sec.el.style.visibility = o < 0.004 ? 'hidden' : 'visible';
      if (r6) sec.el.dataset.unfolded = v > 0.6 ? '1' : '';
    });

    // the count flies: capsule count <-> the panel's big number (shared element)
    const fly = flyRef.current;
    const big = root.querySelector<HTMLElement>('.sh-big');
    const small = root.querySelector<HTMLElement>('.sh-capr-counts .isl-count b');
    const hd = m.sections[0];
    if (fly && big && small && hd) {
      // lands before the header around it is fully revealed, so the two never overlap
      // across first, then down: the number travels over the row, never through the header text
      const k = smooth(p / 0.8);
      const kx = smooth(p / 0.55);
      const flying = p > 0.002 && k < 0.998;
      const sx = r.x + r.w + m.small.x;
      const sy = r.y + m.small.y;
      const hdTop = r.y + ROW + hd.off - m.scroll;
      const v = sf.reveal(hdTop, hd.h);
      const bx = left + m.big.x;
      const by = hdTop - (1 - v) * 8 + m.big.y;
      if (flying) {
        const x = sx + (bx - sx) * kx;
        const y = sy + (by - sy) * k;
        const sc = 12.5 / 46 + (1 - 12.5 / 46) * k;
        fly.style.transform = `translate3d(${x.toFixed(2)}px,${y.toFixed(2)}px,0) scale(${sc.toFixed(4)})`;
      }
      fly.style.opacity = flying ? '1' : '0';
      big.style.opacity = flying || k < 0.5 ? '0' : '1';
      small.style.opacity = flying || k >= 0.5 ? '0' : '1';
    }

    const scrim = scrimRef.current;
    if (scrim) scrim.style.opacity = (0.2 * p).toFixed(3);
  }

  // ── pointer: outside the body closes; the wheel scrolls a panel taller than the window ──
  const onDown = (e: React.PointerEvent) => {
    const t = e.target as Element;
    if (t.closest('.sh-row, .sh-capr, .sh-sec')) return;
    e.preventDefault();
    onClose();
  };
  const onWheel = (e: React.WheelEvent) => {
    const m = motion.current;
    const max = Math.max(0, m.total - m.avail);
    if (!max) return;
    m.scroll = clamp(m.scroll + e.deltaY, 0, max);
    if (surface.current) frame(surface.current);
  };

  // ── actions ──
  const setSite = (what: ExceptionKind, allow: boolean) => {
    if (!host) return;
    void send({ type: 'guard.site', host, what, allow }).then(refresh);
    setChanged(true);
  };
  const p = s.guard.prefs;
  const exc = (k: ExceptionKind) => !!host && hostCovered(host, p.siteExceptions[k]);
  const masterKinds: ExceptionKind[] = ['trackers', 'cookies', 'fingerprint'];
  const excepted = masterKinds.filter(exc).length;
  const master = excepted === 0 ? 'on' : excepted === masterKinds.length ? 'off' : 'mixed';
  const toggleMaster = () => {
    const allow = master === 'on'; // on → add exceptions; off or mixed → remove them all
    for (const k of masterKinds) if (exc(k) !== allow) void send({ type: 'guard.site', host, what: k, allow });
    setChanged(true);
    window.setTimeout(refresh, 60);
  };

  const reload = () => {
    if (tab) void send({ type: 'tab.reload', id: tab.id });
    setChanged(false);
  };
  const label = capsuleLabel(tab);
  const parts = motion.current.parts;
  const home = motion.current.home;
  const markX = parts?.mark ? parts.mark.x - home.x : 20;
  const hostX = parts?.host ? parts.host.x - home.x : 45;
  motion.current.markX = markX;
  const path = tab?.kind === 'web' && /^https?:/i.test(tab.url) ? displayUrl(tab.url).rest : '';
  const inSpace = s.tabs.filter((t) => t.spaceId === s.activeSpaceId).length;

  const content = layer
    ? createPortal(
        <>
          <div className="sh-row" style={{ width: 0 }}>
            {/* the capsule's Studio grip, back, forward and reload, drawn only while the capsule turns into the panel */}
            <span className="sh-row-nav" aria-hidden="true" style={{ left: markX - 9 - 90 - 22 }}>
              <span className="sdock-grip"><Glyph name="grip" /></span>
              <span className="cap-ctl" data-off={!tab?.canGoBack || undefined}><CapGlyph d={CAP_G.back} /></span>
              <span className="cap-ctl" data-off={!tab?.canGoForward || undefined}><CapGlyph d={CAP_G.forward} /></span>
              <span className="cap-ctl"><CapGlyph d={tab?.loading ? CAP_G.stop : CAP_G.reload} /></span>
            </span>
            <span className="sh-row-l">
              <span className="sh-row-mark" style={{ left: markX }}>
                <SiteMark favicon={tab?.favicon ?? null} url={tab?.url ?? ''} label={label} />
              </span>
              <span className="isl-host sh-row-host" style={{ left: hostX, maxWidth: parts?.host ? Math.ceil(parts.host.width) : undefined }}>
                {label}
                {path && <span className="path">{path}</span>}
              </span>
            </span>
          </div>
          <div className="sh-capr">
            <span className="sh-capr-slot">
              <span className="sh-capr-counts" aria-hidden="true">
                <span className="cap-div" />
                <span className="cap-seg">
                  <span className={`isl-count${live.trackers === 0 ? ' zero' : ''}`}>
                    <CapGlyph d={CAP_G.shield} />
                    <b>{live.trackers}</b>
                  </span>
                </span>
                <span className="cap-seg">
                  <span className="isl-count cap-tabs">
                    <CapGlyph d={CAP_G.deck} />
                    <b>{inSpace}</b>
                  </span>
                </span>
              </span>
              <span className="sh-capr-main">
                {host && (
                  <>
                    {changed ? (
                      <button type="button" className="sh-btn sh-btn-accent sh-btn-sm isl-focus" onClick={reload}>
                        Reload to apply
                      </button>
                    ) : null}
                    <span id="sh-master" className="sh-ft" hidden={changed}>Protection on this site</span>
                    <IslSwitch
                      labelledBy="sh-master"
                      checked={master !== 'off'}
                      mixed={master === 'mixed'}
                      disabled={!p.trackerBlocking && p.thirdPartyCookies === 'allow' && p.fingerprinting === 'off'}
                      onChange={toggleMaster}
                    />
                  </>
                )}
                <button type="button" className="cap-ctl isl-ctl isl-focus sh-set" aria-label="Privacy settings" title="Privacy settings" onClick={() => void send({ type: 'tab.new', page: 'settings' })}>
                  <Glyph name="settings" />
                </button>
              </span>
            </span>
            {!isMac && <WindowControls maximized={s.ui.maximized} />}
          </div>
          <div className="sh-panel" onWheel={onWheel}>
            <ShieldSections s={s} tab={tab} host={host} live={live} info={info} exc={exc} setSite={setSite} refresh={refresh} />
          </div>
        </>,
        layer,
      )
    : null;

  // Esc folds the shield back into the capsule; focus starts inside the dialog.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    rootRef.current?.focus({ preventScroll: true });
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      className="shield-root"
      role="dialog"
      aria-label={host ? `Protection on ${host}` : 'Protection'}
      onPointerDown={onDown}
      style={{ ['--sh-ease' as string]: CELL_EASE.easing, ['--sh-ease-ms' as string]: `${CELL_EASE.ms}ms` }}
    >
      <div ref={scrimRef} className="shield-scrim" />
      <div ref={stageRef} className="shield-stage" />
      <span ref={flyRef} className="sh-fly" aria-hidden>{live.trackers}</span>
      {content}
    </div>
  );
}

const CELL_EASE = springEasing(ISLAND.card);

// ── controls in the island's hand ────────────────────────────────────────────────────────

/**
 * r6: the knob is a physical thing. Pressed, it squashes wide toward its travel (scaleX 1.28,
 * scaleY 0.9) in 70 ms; released, it travels on a bouncy spring and overshoots its stop.
 * Written with WAAPI on the knob's individual `scale` and `translate`, so the r5 CSS stays as is.
 */
const KNOB_TRAVEL = appleSpring(0.34, 0.36);
const KNOB_EASE = springEasing(KNOB_TRAVEL);
function knobDown(el: HTMLElement) {
  if (!isR6() || reduced()) return;
  const k = el.querySelector<HTMLElement>('.switch-thumb');
  k?.animate([{ scale: '1 1' }, { scale: '1.28 0.9' }], { duration: 70, easing: 'cubic-bezier(.2,0,0,1)', fill: 'forwards' });
}
function knobUp(el: HTMLElement) {
  const k = el.querySelector<HTMLElement>('.switch-thumb');
  if (!k) return;
  for (const a of k.getAnimations()) a.cancel();
  if (!isR6() || reduced()) return;
  k.animate([{ scale: '1.28 0.9' }, { scale: '1 1' }], { duration: KNOB_EASE.ms, easing: KNOB_EASE.easing });
}
function IslSwitch({ checked, mixed, disabled, labelledBy, onChange }: { checked: boolean; mixed?: boolean; disabled?: boolean; labelledBy: string; onChange: (v: boolean) => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const was = useRef(mixed ? 0.5 : checked ? 1 : 0);
  // the travel itself: from where the knob was to the new stop, overshooting (r6)
  useLayoutEffect(() => {
    const now = mixed ? 0.5 : checked ? 1 : 0;
    const from = was.current;
    was.current = now;
    const k = ref.current?.querySelector<HTMLElement>('.switch-thumb');
    if (!k || from === now || !isR6() || reduced()) return;
    k.animate([{ translate: `${((from - now) * 14).toFixed(1)}px 0` }, { translate: '0 0' }], { duration: KNOB_EASE.ms, easing: KNOB_EASE.easing, composite: 'add' });
  }, [checked, mixed]);
  return (
    <button
      ref={ref}
      onPointerDown={(e) => knobDown(e.currentTarget)}
      onPointerUp={(e) => knobUp(e.currentTarget)}
      onPointerLeave={(e) => knobUp(e.currentTarget)}
      type="button"
      role="switch"
      aria-checked={mixed ? 'mixed' : checked}
      aria-labelledby={labelledBy}
      className="switch isl-focus"
      data-mixed={mixed || undefined}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="switch-thumb" aria-hidden />
    </button>
  );
}

// The capsule's own glyph paths (chrome/Capsule.tsx), so the right end is the same pixels.
const CAP_G = {
  back: <path d="M9.75 3.75 5.5 8l4.25 4.25" />,
  forward: <path d="M6.25 3.75 10.5 8l-4.25 4.25" />,
  reload: <path d="M13 8a5 5 0 1 1-1.46-3.54M12.1 2.4v2.4H9.7" />,
  stop: <path d="M4.75 4.75l6.5 6.5M11.25 4.75l-6.5 6.5" />,
  shield: <path d="M8 1.9 13 3.6v3.9c0 3-2.1 5.2-5 6.6-2.9-1.4-5-3.6-5-6.6V3.6Z" />,
  deck: (
    <>
      <rect x="2.25" y="4.25" width="11.5" height="8.5" rx="1.5" />
      <path d="M4.5 2.25h7" />
    </>
  ),
  min: <path d="M4 8.5h8" />,
  max: <rect x="4" y="4" width="8" height="8" rx="1.25" />,
  restore: (
    <>
      <rect x="4" y="5.75" width="6.25" height="6.25" rx="1.1" />
      <path d="M6 3.75h5a1.25 1.25 0 0 1 1.25 1.25v5" />
    </>
  ),
  close: <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />,
};
function CapGlyph({ d }: { d: ReactNode }) {
  return (
    <svg className="cap-g" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {d}
    </svg>
  );
}

/** The window controls stay reachable while the shield covers the capsule. */
function WindowControls({ maximized }: { maximized: boolean }) {
  return (
    <span className="sh-capr-end">
      <span className="cap-div" aria-hidden />
      <div className="cap-wc" role="group" aria-label="Window">
        <button type="button" className="cap-ctl cap-w isl-ctl isl-focus" aria-label="Minimize" title="Minimize" onClick={() => void send({ type: 'window.minimize' })}>
          <CapGlyph d={CAP_G.min} />
        </button>
        <button type="button" className="cap-ctl cap-w isl-ctl isl-focus" aria-label={maximized ? 'Restore' : 'Maximize'} title={maximized ? 'Restore' : 'Maximize'} onClick={() => void send({ type: 'window.maximize' })}>
          <CapGlyph d={maximized ? CAP_G.restore : CAP_G.max} />
        </button>
        <button type="button" className="cap-ctl cap-w cap-x isl-ctl isl-focus" aria-label="Close window" title="Close" onClick={() => void send({ type: 'window.close' })}>
          <CapGlyph d={CAP_G.close} />
        </button>
      </div>
    </span>
  );
}

// ── the sections ─────────────────────────────────────────────────────────────────────────

const fmtN = (n: number) => n.toLocaleString('en-US');

/** r6: a count that counts up from 0 the first time its tile unfolds, then follows the value. */
const COUNT_MS = 620;
function Up({ n }: { n: number }) {
  const el = useRef<HTMLSpanElement>(null);
  const done = useRef(!isR6() || reduced());
  useLayoutEffect(() => {
    const span = el.current;
    if (!span) return;
    if (done.current) {
      span.textContent = fmtN(n);
      return;
    }
    span.textContent = '0';
    const sec = span.closest<HTMLElement>('.sh-sec');
    let t0 = 0;
    const stop = onFrame(() => {
      if (!t0) {
        if (sec && !sec.dataset.unfolded) return true; // waits for its section
        t0 = performance.now();
      }
      const t = Math.min(1, (performance.now() - t0) / COUNT_MS);
      const e = 1 - (1 - t) ** 4; // fast out, gentle landing
      span.textContent = fmtN(Math.round(n * e));
      if (t >= 1) done.current = true;
      return t < 1;
    });
    return stop;
  }, [n]);
  return <span ref={el} className="sh-up">{fmtN(done.current ? n : 0)}</span>;
}
const date = (ms: number) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(ms));

function ShieldSections({
  s, tab, host, live, info, exc, setSite, refresh,
}: {
  s: WindowSnapshot;
  tab: TabSnapshot | null;
  host: string;
  live: TabGuard;
  info: SiteInfoData | null;
  exc: (k: ExceptionKind) => boolean;
  setSite: (what: ExceptionKind, allow: boolean) => void;
  refresh: () => void;
}) {
  const g = s.guard;
  const p = g.prefs;
  return (
    <>
      <Header host={host} live={live} g={g} excepted={exc('trackers')} />
      {host && <Protection s={s} host={host} live={live} info={info} exc={exc} setSite={setSite} />}
      {host && <Fingerprint level={p.fingerprinting} live={live} excepted={exc('fingerprint')} host={host} setSite={setSite} />}
      <Encryption g={g} />
      {host && tab && <Connection tab={tab} host={host} live={live} info={info} refresh={refresh} />}
    </>
  );
}

function Sec({ cls, children }: { cls: string; children: ReactNode }) {
  return <section className={`sh-sec ${cls}`}>{children}</section>;
}

function Lbl({ glyph, title, note, children }: { glyph: GlyphName; title: string; note?: ReactNode; children?: ReactNode }) {
  return (
    <div className="sh-lbl">
      <span className="sh-lbl-t">
        <Glyph name={glyph} size={14} />
        {title}
      </span>
      {note != null && <span className="sh-dim mono">{note}</span>}
      {children}
    </div>
  );
}

/** The part of a host people recognise: the last two labels (three for co.uk-style suffixes). */
function siteName(host: string): string {
  const l = host.split('.');
  if (l.length <= 2) return host;
  const two = l.slice(-2);
  return two[0]!.length <= 3 && two[1]!.length === 2 ? l.slice(-3).join('.') : two.join('.');
}

/** One cell per blocked request (or, past 60, cells shared out by count), shaded by domain rank. */
function cellsFor(domains: { domain: string; count: number }[], total: number): { cells: number[]; per: number } {
  const MAX = 60;
  const n = Math.max(total, domains.reduce((a, d) => a + d.count, 0));
  if (n === 0) return { cells: [], per: 1 };
  if (n <= MAX) {
    const cells: number[] = [];
    domains.forEach((d, i) => {
      for (let k = 0; k < d.count; k++) cells.push(i);
    });
    while (cells.length < n) cells.push(-1); // requests whose domain list was trimmed
    return { cells, per: 1 };
  }
  // largest remainder: each domain gets a share of MAX cells by its count
  const shares = domains.map((d, i) => ({ i, exact: (d.count / n) * MAX }));
  const base = shares.map((x) => Math.floor(x.exact));
  let left = MAX - base.reduce((a, b) => a + b, 0);
  for (const x of [...shares].sort((a, b) => (b.exact % 1) - (a.exact % 1))) {
    if (left <= 0) break;
    base[x.i]! += 1;
    left--;
  }
  const cells: number[] = [];
  base.forEach((c, i) => {
    for (let k = 0; k < c; k++) cells.push(i);
  });
  while (cells.length < MAX) cells.push(-1);
  return { cells, per: n / MAX };
}

function Header({ host, live, g, excepted }: { host: string; live: TabGuard; g: GuardSnapshot; excepted: boolean }) {
  const [hover, setHover] = useState<string | null>(null);
  const domains = useMemo(() => [...live.domains].sort((a, b) => b.count - a.count), [live.domains]);
  const { cells, per } = useMemo(() => cellsFor(domains, live.trackers), [domains, live.trackers]);
  const on = g.prefs.trackerBlocking && !excepted;
  let title: string;
  let sub: ReactNode;
  if (!host) {
    title = 'Nothing to protect on this page';
    sub = 'FORMA pages and local files make no network requests to trackers.';
  } else if (!g.prefs.trackerBlocking) {
    title = `requests blocked on ${host}`;
    sub = 'Tracker blocking is off for every site in Settings.';
  } else if (excepted) {
    title = `requests blocked on ${host}`;
    sub = 'Tracker blocking is off for this site.';
  } else {
    title = `requests blocked on ${host}`;
    sub =
      live.trackers > 0
        ? `${domains.length} tracker ${domains.length === 1 ? 'host' : 'hosts'} · ${fmtN(g.lists.rules)} rules · live`
        : 'Nothing has tried to track you on this page yet.';
  }
  return (
    <Sec cls="sh-hd">
      <div className="sh-bign">
        <b className="sh-big mono">{live.trackers}</b>
        <div className="sh-bl">
          <span className="sh-k1">{title}</span>
          <span className="sh-k2 mono" data-live={on && live.trackers > 0 || undefined}>{sub}</span>
        </div>
      </div>
      {cells.length > 0 && (
        <>
          <div className="sh-mx" role="img" aria-label={`${live.trackers} blocked requests to ${domains.length} hosts`} onPointerLeave={() => setHover(null)}>
            {cells.map((c, i) => (
              <i
                key={i}
                className="sh-cell"
                data-rank={c < 0 ? 4 : Math.min(c, 3)}
                style={{ animationDelay: `${120 + i * 9}ms` }}
                onPointerEnter={() => setHover(c >= 0 ? `${domains[c]!.domain} · ${domains[c]!.count}` : 'other hosts')}
              />
            ))}
          </div>
          <div className="sh-cos mono">
            {domains.slice(0, 2).map((d, i) => (
              <span key={d.domain} className="sh-co" title={d.domain}>
                <i className="sh-sw" data-rank={i} />
                <span className="sh-co-n">{siteName(d.domain)}</span> <b>{d.count}</b>
              </span>
            ))}
            {domains.length > 2 && <span className="sh-co">+{domains.length - 2} more</span>}
            <span className="sh-hov">{hover ?? (per > 1 ? `1 cell ≈ ${per.toFixed(1)} requests` : '')}</span>
          </div>
        </>
      )}
    </Sec>
  );
}

function Tile({ id, title, scope, value, children }: { id: string; title: string; scope: 'this site' | 'all sites'; value: ReactNode; children: ReactNode }) {
  return (
    <div className="sh-tile">
      <div className="sh-tile-top">
        <span id={id} className="sh-tile-t">{title}</span>
        {children}
      </div>
      <div className="sh-tile-bot">
        <span className="sh-tile-v mono">{value}</span>
        <span className="sh-scope mono">{scope}</span>
      </div>
    </div>
  );
}

function Protection({ s, host, live, info, exc, setSite }: { s: WindowSnapshot; host: string; live: TabGuard; info: SiteInfoData | null; exc: (k: ExceptionKind) => boolean; setSite: (what: ExceptionKind, allow: boolean) => void }) {
  const p = s.guard.prefs;
  const httpsState = info?.httpsOnly.excepted
    ? 'off for this site'
    : live.httpsFailed
      ? 'https failed here'
      : live.upgraded
        ? 'upgraded to https'
        : info?.security === 'secure'
          ? 'already https'
          : p.httpsOnly
            ? 'on'
            : 'off';
  return (
    <Sec cls="sh-pr">
      <div className="sh-tiles">
        <Tile id="sh-t-trk" title="Trackers and ads" scope="this site" value={!p.trackerBlocking ? 'off in Settings' : exc('trackers') ? 'allowed here' : <><Up n={live.trackers} /> blocked</>}>
          <IslSwitch labelledBy="sh-t-trk" checked={p.trackerBlocking && !exc('trackers')} disabled={!p.trackerBlocking} onChange={(on) => setSite('trackers', !on)} />
        </Tile>
        <Tile
          id="sh-t-ck"
          title="Third-party cookies"
          scope="this site"
          value={p.thirdPartyCookies === 'allow' ? 'allowed in Settings' : exc('cookies') ? 'allowed here' : <><Up n={live.cookies} /> blocked{info ? <> · <Up n={info.cookieCount} /> stored</> : null}</>}
        >
          <IslSwitch labelledBy="sh-t-ck" checked={p.thirdPartyCookies === 'block' && !exc('cookies')} disabled={p.thirdPartyCookies === 'allow'} onChange={(on) => setSite('cookies', !on)} />
        </Tile>
        <Tile id="sh-t-https" title="HTTPS-Only" scope="all sites" value={httpsState}>
          <IslSwitch labelledBy="sh-t-https" checked={p.httpsOnly} onChange={(on) => void send({ type: 'guard.set', patch: { httpsOnly: on } })} />
        </Tile>
        <Tile id="sh-t-gpc" title="Global Privacy Control" scope="all sites" value={p.gpc ? 'Sec-GPC: 1 sent' : 'not sent'}>
          <IslSwitch labelledBy="sh-t-gpc" checked={p.gpc} onChange={(on) => void send({ type: 'guard.set', patch: { gpc: on } })} />
        </Tile>
      </div>
    </Sec>
  );
}

const FP_LEVELS: { value: FingerprintLevel; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'standard', label: 'Standard' },
  { value: 'strict', label: 'Strict' },
];

/** What each fingerprinting surface returns at a level (src/preload/farble.ts). */
function wells(level: FingerprintLevel): { k: 'canvas' | 'webgl' | 'audio' | 'hw'; name: string; v: string }[] {
  const off = level === 'off';
  const strict = level === 'strict';
  return [
    { k: 'canvas', name: 'Canvas', v: off ? 'real pixels' : strict ? 'replaced' : 'noise per site' },
    { k: 'webgl', name: 'WebGL', v: off ? 'real, your GPU' : strict ? 'replaced, no GPU' : 'noise, common GPU' },
    { k: 'audio', name: 'Audio', v: off ? 'real signal' : 'noise per site' },
    { k: 'hw', name: 'Hardware', v: off ? 'real values' : 'common values' },
  ];
}

function Fingerprint({ level, live, excepted, host, setSite }: { level: FingerprintLevel; live: TabGuard; excepted: boolean; host: string; setSite: (what: ExceptionKind, allow: boolean) => void }) {
  const eff: FingerprintLevel = excepted ? 'off' : level;
  return (
    <Sec cls="sh-fp">
      <Lbl glyph="fp" title="Fingerprint" note={eff === 'off' ? 'not protected here' : <><Up n={live.fingerprint} /> {live.fingerprint === 1 ? 'call' : 'calls'} randomised on this page</>}>
        <span className="sh-seg" id="sh-fp-l">
          <Segmented value={level} options={FP_LEVELS} labelledBy="sh-fp-l" onChange={(v) => void send({ type: 'guard.set', patch: { fingerprinting: v } })} />
        </span>
      </Lbl>
      <div className="sh-wells">
        {wells(eff).map((w) => (
          <div key={w.k} className="sh-well" data-level={eff}>
            <span className="sh-well-n mono">{w.name}</span>
            <WellArt k={w.k} level={eff} />
            <span className="sh-well-v mono">{w.v}</span>
          </div>
        ))}
      </div>
      <div className="sh-line">
        <span className="sh-note">Keyed to {host} and to this session: other sites see other values.</span>
        <span className="sh-inline">
          <span id="sh-fp-site" className="sh-ft">This site</span>
          <IslSwitch labelledBy="sh-fp-site" checked={level !== 'off' && !excepted} disabled={level === 'off'} onChange={(on) => setSite('fingerprint', !on)} />
        </span>
      </div>
    </Sec>
  );
}

/** Small drawings of what a reader gets back at this level. Illustrations, not readings. */
function WellArt({ k, level }: { k: 'canvas' | 'webgl' | 'audio' | 'hw'; level: FingerprintLevel }) {
  const noise = level === 'standard' ? 26 : level === 'strict' ? 150 : 0;
  const dots = useMemo(() => {
    let seed = k.length * 7919 + noise;
    const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    return Array.from({ length: noise }, () => [4 + r() * 112, 3 + r() * 34] as const);
  }, [k, noise]);
  const replaced = level === 'strict' && (k === 'canvas' || k === 'webgl');
  return (
    <svg className="sh-art" viewBox="0 0 120 40" aria-hidden>
      {!replaced && k === 'canvas' && (
        <>
          <text x="10" y="29" className="sh-art-aa">Aa</text>
          <circle cx="86" cy="20" r="11" />
        </>
      )}
      {!replaced && k === 'webgl' && <path d="M8 32 30 8 52 30 74 6 96 28 112 12M30 8 74 6M52 30 96 28M8 32 52 30" />}
      {k === 'audio' && (
        <path
          d={Array.from({ length: 57 }, (_, i) => {
            const x = 4 + i * 2;
            const j = level === 'off' ? 0 : Math.sin(i * 12.9898) * (level === 'strict' ? 1.6 : 1.1);
            const y = 20 + Math.sin(x / 6.5) * 12 * Math.sin(x / 38) + j;
            return `${i ? 'L' : 'M'}${x} ${y.toFixed(1)}`;
          }).join('')}
        />
      )}
      {k === 'hw' && [10, 22, 34].map((y, i) => <path key={y} d={`M6 ${y}H${level === 'off' ? [96, 64, 110][i] : 80}`} />)}
      {(k === 'canvas' || k === 'webgl') && dots.map(([x, y], i) => <rect key={i} x={x} y={y} width="1.4" height="1.4" className="sh-art-dot" />)}
    </svg>
  );
}

const STATE_LINE: Record<string, string> = {
  secure: 'HTTPS · certificate verified',
  insecure: 'HTTP · not encrypted',
  local: 'local address',
  file: 'local file',
  internal: 'FORMA page',
  none: 'no connection',
};

function Connection({ tab, host, live, info, refresh }: { tab: TabSnapshot; host: string; live: TabGuard; info: SiteInfoData | null; refresh: () => void }) {
  const sec = info?.security ?? tab.security;
  const cert = info?.cert;
  return (
    <Sec cls="sh-cn">
      <div className="sh-half">
        <Lbl glyph={sec === 'secure' ? 'lock' : 'unlock'} title="Connection" />
        <div className="sh-facts mono">
          <span data-tone={sec === 'insecure' ? 'warn' : undefined}><b>{STATE_LINE[sec] ?? sec}</b></span>
          {cert ? (
            <>
              <span>{cert.issuer.organization || cert.issuer.commonName || 'issuer not stated'} · to {date(cert.validTo)}</span>
              <span className="sh-dim" title={`Issued to ${cert.subject.commonName}, valid ${date(cert.validFrom)} to ${date(cert.validTo)}. SHA-256 ${cert.fingerprint}`}>
                {cert.subject.commonName || host} · sha-256 {cert.fingerprint.split(':').slice(0, 3).join(':')}…
              </span>
            </>
          ) : sec === 'secure' ? (
            <span className="sh-dim">{info ? 'reused connection: no certificate details' : 'reading…'}</span>
          ) : sec === 'insecure' ? (
            <span className="sh-dim">anyone on the network can read this page</span>
          ) : null}
        </div>
        {live.httpsFailed && (
          <div className="sh-alert" role="alert">
            <span>HTTPS failed here and HTTPS-Only did not fall back.</span>
            <button
              type="button"
              className="sh-btn sh-btn-sm isl-focus"
              onClick={() =>
                void send({ type: 'guard.site', host, what: 'http', allow: true }).then(() =>
                  send({ type: 'tab.navigate', id: tab.id, input: tab.url.replace(/^https:/, 'http:') }),
                )
              }
            >
              Allow plain http
            </button>
          </div>
        )}
      </div>
      <div className="sh-half">
        <Lbl glyph="cookie" title="Site data">
          <span className="sh-clear">
            <ConfirmButton what={`Clear cookies and data for ${host}`} label="Forget this site" onConfirm={() => void send({ type: 'guard.clearSite', tabId: tab.id }).then(refresh)} />
          </span>
        </Lbl>
        <div className="sh-facts mono">
          <span><b>{info ? info.cookieCount : '–'}</b> {info?.cookieCount === 1 ? 'cookie' : 'cookies'} · {info ? info.permissions.length : '–'} {info?.permissions.length === 1 ? 'permission' : 'permissions'}</span>
          <span className="sh-dim">{live.cleaned > 0 ? `${live.cleaned} tracking ${live.cleaned === 1 ? 'parameter' : 'parameters'} removed` : 'no tracking parameters in the address'}</span>
        </div>
        {info && info.permissions.length > 0 && (
          <ul className="sh-perms">
            {info.permissions.map((pm) => (
              <li key={pm.permission}>
                <span className="sh-pname">{PERMISSION_LABEL[pm.permission] ?? pm.permission}</span>
                <span className="sh-pstate mono" data-allow={pm.decision === 'allow' || undefined}>{pm.decision === 'allow' ? 'allowed' : 'blocked'}</span>
                <button
                  type="button"
                  className="sh-chip isl-focus"
                  aria-label={`Revoke ${PERMISSION_LABEL[pm.permission] ?? pm.permission}`}
                  onClick={() => void send({ type: 'permission.revoke', origin: pm.origin, permission: pm.permission }).then(refresh)}
                >
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Sec>
  );
}

function Encryption({ g }: { g: GuardSnapshot }) {
  const v = g.vault;
  const on = v.state !== 'unavailable';
  const store = v.keyStore || 'the system key store';
  const coe = g.prefs.clearOnExit;
  const setCoe = (k: keyof ClearOnExit) => void send({ type: 'guard.set', patch: { clearOnExit: { ...coe, [k]: !coe[k] } } });
  const sealed = ['history', 'session', 'favorites', 'permissions', ...(v.library === 'sealed' ? ['library'] : [])];
  const cookie =
    v.cookieEncryption === 'on'
      ? { v: 'encrypted by Chromium', note: `Chromium encrypts the cookie store with a key from ${store}.` }
      : v.cookieEncryption === 'off'
        ? {
            v: 'not encrypted in this build',
            note: 'Chromium encrypts cookies only with its EnableCookieEncryption fuse on: off in development builds, on once FORMA is packaged. Its cache and site storage are not sealed.',
          }
        : { v: 'checking this build…', note: '' };
  return (
    <Sec cls="sh-en">
      <Lbl glyph="lock" title="Encrypted at rest" note={on ? `AES-256-GCM · key sealed by ${store}` : 'not available on this system'} />
      <div className="sh-vault">
        <div className="sh-vr" data-on={on || undefined}>
          <Glyph name={on ? 'lock' : 'unlock'} size={12} className="sh-lk" />
          <span className="sh-vk">{on ? 'Sealed by FORMA' : 'Stored unencrypted'}</span>
          <span className="sh-vv mono">{sealed.join(' · ')}{v.library === 'plain' ? ' · library plain' : ''}</span>
        </div>
        <div className="sh-vr" data-on={v.cookieEncryption === 'on' || undefined} data-warn={v.cookieEncryption === 'off' || undefined}>
          <Glyph name={v.cookieEncryption === 'on' ? 'lock' : 'unlock'} size={12} className="sh-lk" />
          <span className="sh-vk">Cookies</span>
          <span className="sh-vv mono">{cookie.v}</span>
        </div>
      </div>
      {cookie.note && <p className="sh-note">{cookie.note}</p>}
      {v.state === 'key-replaced' && <p className="sh-note" data-tone="warn">The key was replaced: {v.unreadable} older records cannot be opened.</p>}
      <div className="sh-line">
        <span className="sh-note">When you quit FORMA, forget</span>
        <span className="sh-chips">
          {(['history', 'siteData', 'cache'] as const).map((k) => (
            <button key={k} type="button" className="sh-chip isl-focus" aria-pressed={coe[k]} onClick={() => setCoe(k)}>
              {k === 'siteData' ? 'Site data' : k === 'history' ? 'History' : 'Cache'}
            </button>
          ))}
        </span>
      </div>
    </Sec>
  );
}
