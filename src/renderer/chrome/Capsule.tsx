// The capsule (r5, Ada docked at the top): the whole chrome at rest. One machined object centred in
// the 56 px band: navigation, the site's mark and host, env badge, shield count, the deck, window
// controls. Its body is one rounded rect painted with the island tokens (body, edge, inner top
// light), the same pieces the overlay's 9-slice IslandBody draws, so a surface's frame 0 lands on
// it (the overlay reads this element's rect from anchor.ts). Not the 9-slice itself: at a 1.25
// scale factor its stretched 1 px pieces came out short and translucent (see notes/r5-shell.md).
//
// Motion: the middle slot (host, or the find field) springs its width to its content, the body
// follows it (`width` spring, leads nothing here: the capsule is the rest state); the host
// crossfades by geometry when the site changes; a 1 px load hairline eases along the bottom inner
// edge; counts tick. Transforms and opacity only on the body; one small width per frame on the slot.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { TabSnapshot, WindowSnapshot } from '../../shared/types';
import { displayUrl } from '../../shared/url';
import { keyParts, shortcutFor, type ShortcutAction } from '../../shared/shortcuts';
import { isMac, send, useUiEvent } from '../lib/bridge';
import { onFrame, reduced, Spring } from '../lib/motion';
import { ISLAND_R } from '../island/body';
import { ISLAND } from '../island/springs';
import { Tick } from '../lib/Tick';
import { Mark } from '../icons/Icon';
import { SiteMark, HostLabel, capsuleLabel } from '../island/face';
import { FindBar } from './FindBar';
import { EnvBadge } from '../features/flow/EnvBadge';
import { StudioDock } from '../features/studio/StudioDock';
import { useAnchorPublisher } from '../lib/anchor';
import { CapsuleMotion } from '../island/capsuleMotion';
import { DirSwap, MarkSwap, useSwitchDir } from '../island/swap';

const CAP_H = 44;
/** The middle slot never grows past this; longer addresses fade at their end. */
const HOST_MAX = 420;

// The island's own glyphs: 16 px grid, 1.25 stroke (the capsule's line weight).
const G: Record<string, ReactNode> = {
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
  private: <path d="M2.25 8S4.25 4.25 8 4.25 13.75 8 13.75 8 11.75 11.75 8 11.75 2.25 8 2.25 8ZM8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z" />,
  caution: <path d="M8 2.75 13.5 12.5h-11L8 2.75ZM8 6.5v2.5M8 10.9v.1" />,
};

function Glyph({ name }: { name: keyof typeof G }) {
  return (
    <svg className="cap-g" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {G[name]}
    </svg>
  );
}

const keysOf = (a: ShortcutAction) => {
  const k = shortcutFor(a);
  return k ? keyParts(k, isMac).join(isMac ? '' : '+') : '';
};
const tip = (label: string, a?: ShortcutAction) => (a && keysOf(a) ? `${label} (${keysOf(a)})` : label);

export function Capsule({ s, pageRef, hidden }: {
  s: WindowSnapshot;
  pageRef: React.RefObject<HTMLDivElement | null>;
  /** The band is away (focus mode, HTML fullscreen): nothing to draw or publish. */
  hidden: boolean;
}) {
  const tab = s.tabs.find((t) => t.id === s.activeTabId) ?? null;
  const web = tab?.kind === 'web' ? tab : null;
  // The stage fills the band; the body lives in it. (Not the band's own ref: an ancestor's ref is
  // attached after this component's layout effects run.)
  const bandRef = useRef<HTMLDivElement>(null);
  const capRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const slotRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const loadRef = useRef<HTMLElement>(null);

  // ── find in page takes the host's place, inside the capsule ──
  const [finding, setFinding] = useState(false);
  useUiEvent(useCallback((e) => {
    if (e.type === 'find:open') setFinding(true);
  }, []));
  useEffect(() => {
    if (!s.find && finding && tab?.kind !== 'web') setFinding(false);
  }, [s.find, finding, tab?.kind]);

  // ── "copied": the host says so for a moment ──
  const [copied, setCopied] = useState<{ n: number; cleaned: number } | null>(null);
  useUiEvent(useCallback((e) => {
    if (e.type !== 'copied') return;
    const n = Date.now();
    setCopied({ n, cleaned: e.cleaned ?? 0 });
    window.setTimeout(() => setCopied((c) => (c?.n === n ? null : c)), 1500);
  }, []));

  // ── geometry: body + springs, one frame loop ──
  const bodyRef = useRef<HTMLDivElement>(null);
  const springs = useRef({ w: new Spring(0, ISLAND.width, 0.25), slot: new Spring(0, ISLAND.width, 0.25) });
  const load = useRef({ p: 0, o: 0, t0: 0, end: 0, on: false });
  const running = useRef<(() => void) | null>(null);
  // r6 motion set (D2's island/capsuleMotion.ts): arrival, load-line physics, the settle breath.
  const cm = useRef(new CapsuleMotion()).current;
  const r6m = s.settings.motionSet === 'r6';
  const r6mRef = useRef(r6m);
  r6mRef.current = r6m;
  const dir = useSwitchDir(s);

  const frame = useCallback((dt: number): boolean => {
    const band = bandRef.current, cap = capRef.current, row = rowRef.current, slot = slotRef.current, b = bodyRef.current;
    if (!band || !cap || !row || !slot || !b) return false;
    const sp = springs.current;
    // The slot follows its content (host text, find field): in-flow width only, capped.
    const host = hostRef.current;
    if (host) {
      const full = host.offsetWidth;
      const target = Math.min(HOST_MAX, full);
      if (sp.slot.x === 0 || reduced()) sp.slot.jump(target);
      else if (sp.slot.target !== target) sp.slot.to(target);
      if (slot.hasAttribute('data-over') !== full > HOST_MAX) slot.toggleAttribute('data-over', full > HOST_MAX);
    }
    let moving = sp.slot.step(dt);
    const m6 = r6mRef.current;
    if (m6) moving = cm.step(dt, reduced()) || moving;
    slot.style.width = `${Math.round(sp.slot.x)}px`;
    // The row's natural width at this slot width is the capsule's width: the body follows it.
    const natural = row.offsetWidth;
    if (sp.w.target !== natural) sp.w.to(natural);
    if (sp.w.x === 0 || reduced()) sp.w.jump(natural);
    moving = sp.w.step(dt) || moving;
    const W = band.clientWidth;
    const w = Math.round(m6 ? cm.width(sp.w.x) : sp.w.x);
    const x = Math.round((W - w) / 2);
    const y = Math.round((band.clientHeight - CAP_H) / 2);
    b.style.transform = `translate(${x}px, ${y}px)`;
    b.style.width = `${w}px`;
    cap.style.transform = `translate(${x}px, ${y}px)`;
    cap.style.width = `${w}px`;
    row.style.transform = `translateX(${Math.round((w - natural) / 2)}px)`;
    if (m6) {
      cm.applyRow(x + Math.round((w - natural) / 2), x, w);
      cm.applyStage(band);
    }

    // Load hairline along the bottom inner edge: eases in, crawls, completes, then fades.
    const l = load.current, bar = loadRef.current;
    if (bar) {
      const now = performance.now();
      if (l.on) {
        const t = (now - l.t0) / 1000;
        const target = t < 0.25 ? (t / 0.25) * 0.35 : t < 1.1 ? 0.35 + ((t - 0.25) / 0.85) * 0.55 : 0.9 + 0.08 * (1 - Math.exp(-(t - 1.1) / 3));
        l.p = Math.max(l.p, target);
        l.o = Math.min(1, l.o + dt / 0.12);
        moving = true;
      } else if (l.o > 0) {
        l.p += (1 - l.p) * Math.min(1, dt / 0.08);
        const since = (now - l.end) / 1000;
        l.o = since < 0.22 ? l.o : Math.max(0, 1 - (since - 0.22) / 0.32);
        moving = true;
      }
      const x0 = x + ISLAND_R, x1 = x + w - ISLAND_R;
      if (bar.dataset.row === 'r6') {
        // r6: a 2-device-px line with a rounded head, clipped to a track along the bottom inner
        // edge; the bar slides inside the track (transform only), so its head stays round.
        const track = Math.max(0, x1 - x0);
        const h = bar.offsetHeight || 2;
        bar.style.width = `${track}px`;
        bar.style.transform = `translate(${x0}px, ${y + CAP_H - 2 - h}px)`;
        const head = bar.firstElementChild as HTMLElement | null;
        const p = m6 ? cm.load.x : l.p;
        if (head) head.style.transform = `translateX(${((p - 1) * track).toFixed(1)}px)`;
      } else {
        bar.style.width = '';
        bar.style.transform = `translate(${x0}px, ${y + CAP_H - 3}px) scaleX(${Math.max(0, (x1 - x0) * l.p).toFixed(1)})`;
      }
      bar.style.opacity = (m6 ? cm.load.opacity : l.o).toFixed(3);
    }
    if (!moving) {
      running.current = null;
      document.dispatchEvent(new Event('forma:anchor')); // at rest: the overlay learns the final rects
    }
    return moving;
  }, [bandRef]);

  const kick = useCallback(() => {
    if (running.current) return;
    running.current = onFrame(frame);
  }, [frame]);
  useEffect(() => () => running.current?.(), []);
  // r6: once, after the first layout (the window opening), the body draws out and the row resolves.
  useLayoutEffect(() => {
    if (r6mRef.current) {
      cm.arrive(rowRef.current, reduced());
      kick();
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Any change of content restarts the loop; the frame retargets the slot to it.
  const content = finding && web ? 'find' : `${tab?.id}|${tab?.kind}|${web?.url ?? tab?.page ?? ''}|${copied?.n ?? ''}|${s.privateMode}`;
  useLayoutEffect(() => {
    kick();
  });
  useEffect(() => {
    const ro = new ResizeObserver(kick);
    if (bandRef.current) ro.observe(bandRef.current);
    if (rowRef.current) ro.observe(rowRef.current);
    if (hostRef.current) ro.observe(hostRef.current);
    // Fonts arriving change text widths.
    void document.fonts.ready.then(() => kick());
    return () => ro.disconnect();
  }, [bandRef, kick]);

  // Loading state drives the hairline.
  const loading = !!web?.loading;
  useEffect(() => {
    const l = load.current;
    if (loading && !l.on) {
      Object.assign(l, { on: true, t0: performance.now(), p: 0, o: reduced() ? 1 : 0 });
      cm.loadStart();
    } else if (!loading && l.on) {
      Object.assign(l, { on: false, end: performance.now() });
      cm.loadEnd();
    }
    kick();
  }, [loading, tab?.id, kick]);
  // A different tab is not "finishing": it simply has no bar.
  const lastTab = useRef(tab?.id);
  useEffect(() => {
    if (lastTab.current !== tab?.id) {
      lastTab.current = tab?.id;
      if (!loading) {
        Object.assign(load.current, { on: false, o: 0, p: 0 });
        cm.loadReset();
      }
      kick();
    }
  }, [tab?.id, loading, kick]);

  useAnchorPublisher(
    hidden ? undefined : s.windowId,
    () => ({ field: hostRef.current, capsule: capRef.current, page: pageRef.current }),
    [hidden, content],
  );

  if (hidden) return null;

  const blocked = web ? (s.guard.tabs[web.id]?.trackers ?? 0) : 0;
  const inSpace = s.tabs.filter((t) => t.spaceId === s.activeSpaceId).length;
  const dl = s.downloads.filter((d) => d.state === 'progressing');
  const dlProgress = dl.length ? dl.reduce((a, d) => a + (d.total ? d.received / d.total : 0), 0) / dl.length : 0;
  const island = s.ui.island;
  const r6 = (s.settings.capsuleStyle ?? 'graphite') !== 'ada';

  return (
    <div className="cap-stage" ref={bandRef}>
      <div className="cap-body" ref={bodyRef} aria-hidden />
      <i className="cap-load" ref={loadRef} data-row={r6 || r6m ? 'r6' : 'r5'} aria-hidden>{(r6 || r6m) && <i className="cap-load-bar" />}</i>
      <div className="cap" ref={capRef} role="toolbar" aria-label="Browser controls" data-private={s.privateMode || undefined} data-row={r6 ? 'r6' : 'r5'}>
        <div className="cap-row" ref={rowRef}>
          {/* Studio's grip and satellites (C): the satellites slide out to the left of the capsule. */}
          <div className="cap-dock">
            <StudioDock s={s} compact />
          </div>
          <div className="cap-nav">
            <button className="cap-ctl isl-ctl" aria-label="Back" title={tip('Back', 'nav.back')} disabled={!web?.canGoBack}
              onClick={() => web && void send({ type: 'tab.back', id: web.id })}>
              <Glyph name="back" />
            </button>
            <button className="cap-ctl isl-ctl" aria-label="Forward" title={tip('Forward', 'nav.forward')} disabled={!web?.canGoForward}
              onClick={() => web && void send({ type: 'tab.forward', id: web.id })}>
              <Glyph name="forward" />
            </button>
            {loading ? (
              <button className="cap-ctl isl-ctl" aria-label="Stop loading" title="Stop" onClick={() => void send({ type: 'tab.stop', id: web!.id })}>
                <Glyph name="stop" />
              </button>
            ) : (
              <button className="cap-ctl cap-reload isl-ctl" aria-label="Reload" title={tip('Reload', 'nav.reload')} disabled={!web}
                onClick={() => web && void send({ type: 'tab.reload', id: web.id })}>
                <Glyph name="reload" />
              </button>
            )}
          </div>

          <div className="cap-slot" ref={slotRef}>
            <div className="cap-host-box" ref={hostRef}>
              {finding && web ? (
                <FindBar s={s} onClose={() => setFinding(false)} />
              ) : (
                <SiteButton s={s} tab={tab} copied={copied} r6m={r6m} dir={dir} />
              )}
            </div>
          </div>

          {web && <span className="cap-env"><EnvBadge s={s} tab={web} /></span>}
          {s.privateMode && (
            <span className="cap-private mono" title="Private window: nothing is saved when it closes">
              <Glyph name="private" />
              Private
            </span>
          )}

          <span className="cap-div" aria-hidden />

          {web && (
            <button
              className="cap-seg isl-ctl"
              aria-expanded={island === 'shield'}
              aria-label={`Shield: ${blocked} ${blocked === 1 ? 'request' : 'requests'} blocked on this page`}
              title="Shield"
              onClick={() => void send({ type: 'island.open', surface: 'shield' })}
            >
              <span className={`isl-count${blocked === 0 ? ' zero' : ''}`} data-isl="count">
                <Glyph name="shield" />
                <b><Tick value={String(blocked)} /></b>
              </span>
            </button>
          )}
          <button
            className="cap-seg isl-ctl"
            aria-expanded={island === 'deck'}
            aria-label={`Tabs and spaces: ${inSpace} ${inSpace === 1 ? 'tab' : 'tabs'} in this space`}
            title={tip('Tabs and spaces', 'deck.toggle')}
            onClick={() => void send({ type: 'island.open', surface: 'deck' })}
          >
            <span className="isl-count cap-tabs">
              <Glyph name="deck" />
              <b><Tick value={String(inSpace)} /></b>
            </span>
          </button>
          {dl.length > 0 && (
            <button className="cap-ctl isl-ctl" aria-label={`Downloads, ${Math.round(dlProgress * 100)}% done`} title={tip('Downloads', 'downloads')}
              onClick={() => void send({ type: 'tab.new', page: 'downloads' })}>
              <Ring value={dlProgress} />
            </button>
          )}

          {!isMac && (
            <>
              <span className="cap-div" aria-hidden />
              <div className="cap-wc" role="group" aria-label="Window" data-isl="ctl">
                <button className="cap-ctl cap-w isl-ctl" aria-label="Minimize" title="Minimize" onClick={() => void send({ type: 'window.minimize' })}>
                  <Glyph name="min" />
                </button>
                <button className="cap-ctl cap-w isl-ctl" aria-label={s.ui.maximized ? 'Restore' : 'Maximize'} title={s.ui.maximized ? 'Restore' : 'Maximize'}
                  onClick={() => void send({ type: 'window.maximize' })}>
                  <Glyph name={s.ui.maximized ? 'restore' : 'max'} />
                </button>
                <button className="cap-ctl cap-w cap-x isl-ctl" aria-label="Close window" title="Close" onClick={() => void send({ type: 'window.close' })}>
                  <Glyph name="close" />
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * The site's mark and its address. Clicking it opens the palette in address mode (the host
 * becomes the field in place, drawn by the overlay). When the site changes, the old address
 * leaves upward as the new one arrives from below, inside the slot's springing width.
 */
function SiteButton({ s, tab, copied, r6m, dir }: {
  s: WindowSnapshot;
  tab: TabSnapshot | null;
  copied: { n: number; cleaned: number } | null;
  /** r6 motion set: the host slides the way the page went (DirSwap), the mark crossfades (MarkSwap). */
  r6m: boolean;
  dir: -1 | 0 | 1;
}) {
  const web = tab?.kind === 'web' ? tab : null;
  const { host, rest } = web ? displayUrl(web.url) : { host: '', rest: '' };
  const security = web?.security ?? 'none';
  const open = () => void send({ type: 'palette.open', mode: web ? 'current' : 'new-tab', initial: web?.url ?? '' });

  let key: string;
  let text: ReactNode;
  if (copied) {
    key = `copied-${copied.n}`;
    text = (
      <span className="isl-host">
        Copied
        {copied.cleaned > 0 && <span className="path"> · {copied.cleaned} {copied.cleaned === 1 ? 'tracker' : 'trackers'} left out</span>}
      </span>
    );
  } else if (web) {
    key = `h-${host}`;
    text = <HostLabel host={capsuleLabel(web)} path={/^https?:/i.test(web.url) ? rest : ''} />;
  } else if (tab?.kind === 'internal') {
    key = `p-${tab.page}`;
    text = <span className="isl-host">{capsuleLabel(tab)}</span>;
  } else {
    key = 'empty';
    text = <span className="isl-host cap-placeholder">{s.privateMode ? 'Search privately' : 'Search or enter address'}</span>;
  }

  return (
    <button
      className="cap-site isl-ctl"
      data-security={security}
      onClick={open}
      title={tip(web ? 'Edit address' : 'Search or enter address', 'palette.current')}
      aria-label={web ? `Address: ${web.url}. Edit` : tab?.kind === 'internal' ? `FORMA ${tab.page}. Search or enter address` : 'Search or enter address'}
    >
      {web ? (
        <span className="cap-mark" data-isl="mark">{r6m ? <MarkSwap favicon={web.favicon} url={web.url} /> : <SiteMark favicon={web.favicon} url={web.url} />}</span>
      ) : (
        <span className="cap-mark" data-isl="mark"><Mark size={14} className="cap-quadrant" /></span>
      )}
      {security === 'insecure' && (
        <span className="cap-flag">
          <Glyph name="caution" />
          Not secure
        </span>
      )}
      <span className="cap-host" data-isl="host">{r6m ? <DirSwap k={key} dir={dir}>{text}</DirSwap> : <Swap k={key}>{text}</Swap>}</span>
    </button>
  );
}

/**
 * Crossfade by geometry: the outgoing text rises 4 px and fades in 110 ms while the incoming one
 * rises from 4 px below in 220 ms (both clipped by the capsule's slot, which springs its width).
 * Under reduced motion it only fades.
 */
function Swap({ k, children }: { k: string; children: ReactNode }) {
  const [items, setItems] = useState<{ k: string; node: ReactNode; out: boolean }[]>([{ k, node: children, out: false }]);
  // Derived during render (not in an effect), so the capsule measures the new text in this commit.
  if (items.find((p) => !p.out)?.k !== k) {
    const next = [...items.filter((p) => p.k !== k).map((p) => ({ ...p, out: true })), { k, node: children, out: false }];
    setItems(reduced() ? next.filter((p) => !p.out) : next);
  }
  return (
    <span className="cap-swap">
      {items.map((it) => (
        <span
          key={it.k}
          className="cap-swap-item"
          data-out={it.out || undefined}
          onAnimationEnd={it.out ? () => setItems((p) => p.filter((x) => x.k !== it.k)) : undefined}
        >
          {it.out ? it.node : children}
        </span>
      ))}
    </span>
  );
}

function Ring({ value }: { value: number }) {
  const r = 5.5;
  const c = 2 * Math.PI * r;
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden className="cap-g">
      <circle cx="8" cy="8" r={r} fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="1.25" />
      <circle cx="8" cy="8" r={r} fill="none" stroke="var(--island-accent)" strokeWidth="1.25" strokeLinecap="round"
        strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(0.04, value))} transform="rotate(-90 8 8)" />
    </svg>
  );
}
