// The command center as the island growing downward (r5, Ada docked at the top).
//
// The panel IS the island body: it opens from the chrome capsule's rect (frame 0 is the capsule,
// drawn with the shared face), the width leads, then the body grows down. The host text becomes the
// editable field in place; results hang below it, best match next to the field, each revealed by the
// geometry of the growing body. Closing mirrors opening (sink, then narrow), and the overlay is
// released only once the body is back on the capsule. One field for addresses, search, tabs,
// history, commands and feature rows; ranking in ./ranking.ts.
//
// r6 (settings.motionSet, notes/r6-motion.md): the body opens on R6 springs with the width leading
// by 50 ms; rows arrive in a 15 ms stagger, each still revealed by the body's geometry, rising
// 10 px on R6.row; the highlight glides on R6.glide; typing re-ranks with FLIP (a row that stays
// moves from where it was to where it now is, keeping its speed; new rows arrive in a 12 ms
// stagger); choosing a tab, favourite or address sends the chosen row's title travelling to the
// capsule's host position while the body folds back, where it becomes the new host.

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { HistoryEntry, PaletteMode, WindowSnapshot } from '../../shared/types';
import { keyParts, shortcutFor } from '../../shared/shortcuts';
import { isMac, query, send } from '../lib/bridge';
import { featureCommands } from '../features';
import { Icon, type IconName } from '../icons/Icon';
import { GROUP_LABEL, inlineCompletion, rank, type CommandId, type PaletteItem } from './ranking';
import { isR6, onFrame, reduced } from '../lib/motion';
import { Spring } from '../lib/spring';
import { onAnchor } from '../lib/anchor';
import { IslandSurface } from '../island/surface';
import { ISLAND, R6, R6_STAGGER } from '../island/springs';
import { clamp, lerp, smooth } from '../island/geometry';
import { SiteMark, capsuleLabel } from '../island/face';
import { faceStart, homeRect, MARK_COL, TEXT_COL } from './face';

const MODE_LABEL: Record<PaletteMode, string> = { 'new-tab': 'New tab', current: 'Current tab', command: 'Commands' };

const PW = 680; // palette width
const FIELD = 44; // the field row: the capsule's own row, so the host does not move vertically
const FOOT = 36;
const PAD = 6; // list padding

/** r6: one row's own motion (keyed by the row's item key). */
interface RowMotion {
  /** FLIP offset (px) from the row's layout top, gliding to 0 on R6.flip. */
  y: Spring;
  /** Arrival 0..1 on R6.row, started at `at` (ms, performance.now). */
  a: Spring;
  at: number;
  top: number;
}

/** r6: the chosen row on its way to the capsule's host. */
interface Flyer {
  el: HTMLDivElement;
  title: HTMLElement;
  host: HTMLElement;
  mark: HTMLElement;
  from: { tx: number; ty: number; mx: number; my: number };
  p: Spring;
}

interface Props {
  s: WindowSnapshot;
  mode: PaletteMode;
  initial: string;
  /** Changes on every open: a reopen during a close retargets the same body. */
  seq: number;
  onClosed: (refocus: boolean) => void;
}

export function Palette({ s, mode, initial, seq, onClosed }: Props) {
  const [q, setQ] = useState(initial);
  const [sel, setSel] = useState(0);
  const [naming, setNaming] = useState(false);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [pending, setPending] = useState(!s.privateMode);
  const [closing, setClosing] = useState(false);
  const [atEnd, setAtEnd] = useState(true);
  const layer = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const scrimEl = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const hl = useRef<HTMLDivElement>(null);
  const pointer = useRef({ x: -1, y: -1 });
  const refocus = useRef(true);

  const activeTab = s.tabs.find((t) => t.id === s.activeTabId) ?? null;
  const guardCount = activeTab ? (s.guard.tabs[activeTab.id]?.trackers ?? 0) : 0;

  // Each open starts from a fresh field (a reopen during a close keeps the body, not the text).
  const lastSeq = useRef(seq);
  if (lastSeq.current !== seq) {
    lastSeq.current = seq;
    setQ(initial);
    setSel(0);
    setNaming(false);
    setClosing(false);
  }

  // History follows the field, debounced; the last results stay until new ones land.
  useEffect(() => {
    if (s.privateMode || naming) return;
    setPending(true);
    let live = true;
    const t = window.setTimeout(() => {
      void query<HistoryEntry[]>({ type: 'history.search', q, limit: 8 }).then((rows) => {
        if (!live) return;
        setHistory(rows ?? []);
        setPending(false);
      });
    }, 60);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, s.privateMode, naming]);

  // Frozen while closing: the chosen tab becomes active under the closing body, and the rows must
  // not re-rank against it while they are still visible (r5 film, 16 Dec).
  const frozen = useRef<PaletteItem[] | null>(null);
  const ranked = useMemo<PaletteItem[]>(
    () =>
      naming
        ? []
        : rank(q, {
            mode,
            activeTab,
            tabs: s.tabs,
            favorites: s.favorites,
            spaces: s.spaces,
            activeSpaceId: s.activeSpaceId,
            history,
            engine: s.settings.searchEngine,
            httpsFirst: s.settings.httpsFirst,
            theme: s.settings.theme,
            sidebarCollapsed: s.ui.sidebarCollapsed,
            closedCount: s.closedCount,
            features: featureCommands(s),
          }),
    [q, mode, activeTab, s, history, naming],
  );
  if (!closing) frozen.current = ranked;
  const items = closing && frozen.current ? frozen.current : ranked;

  useEffect(() => setSel(0), [q, naming]);
  const current = items[Math.min(sel, items.length - 1)];
  const ghost = !naming && sel === 0 && atEnd ? inlineCompletion(q, items) : '';

  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    if (mode === 'current' && !naming) el.select();
  }, [mode, naming, seq]);

  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${sel}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  // ── the island ──────────────────────────────────────────────────────────
  // Everything the frame loop reads lives here, so the per-frame function never re-binds.
  const live = useRef({
    surface: null as IslandSurface | null,
    vField: new Spring(0, ISLAND.fade, 0.002), // host → field
    scrim: new Spring(0, ISLAND.fade, 0.002),
    // the mark and the host leave the capsule's place (0) for the palette's columns (1) only
    // after the cover has hidden the chrome's own copy, and are back before it uncovers it
    mv: new Spring(0, ISLAND.move, 0.002),
    leaving: false,
    hlY: new Spring(0, ISLAND.width, 0.05),
    hlShown: false,
    rows: [] as { el: HTMLElement; top: number; h: number; key: string }[],
    listH: 0,
    start: faceStart(s.windowId),
    stop: null as null | (() => void),
    closed: false,
    // r6
    r6: isR6(),
    motion: new Map<string, RowMotion>(),
    openAt: 0,
    flyer: null as Flyer | null,
  });

  /** The list's visible height: its content, up to what fits under the capsule. */
  const listMax = useCallback(() => {
    const home = live.current.surface?.home ?? homeRect(s.windowId);
    return Math.max(160, Math.min(PAD * 2 + 432, window.innerHeight - (home.y + FIELD) - FOOT - 48));
  }, [s.windowId]);
  const targetHeight = useCallback(() => FIELD + Math.min(live.current.listH, listMax()) + FOOT, [listMax]);

  const frame = useCallback((sf: IslandSurface) => {
    const L = live.current;
    const root = content.current;
    if (!root) return;
    const r = sf.rect;
    const st0 = L.start;
    const cy = r.y + FIELD / 2;
    const f = L.vField.x;
    // The surface's row arrives over the chrome capsule as the cover rises (cv); the mark and the
    // host start exactly on the capsule's own and travel to the palette's columns with the width.
    const cv = sf.cover;
    const px = r.x + (r.w - PW) / 2;
    // (the spring's last 2 % is cut: the face is exactly on the capsule's own before it uncovers)
    const m = clamp((smooth(L.mv.x) - 0.02) / 0.98, 0, 1);
    const markX = lerp(st0.mark.x, px + MARK_COL, m);
    const markY = lerp(st0.mark.y, cy - 8, m);
    const hostX = lerp(st0.host.x, px + TEXT_COL, m);
    const hostY = lerp(st0.host.y, cy - 6.5, m);
    const wf = smooth((r.w - (PW - 80)) / 70); // rows wait for the width
    const put = (el: Element | null | undefined, x: number, y: number, op?: number, extra = '', keep = false) => {
      if (!el) return;
      const st = (el as HTMLElement).style;
      st.transform = `translate3d(${x.toFixed(2)}px,${y.toFixed(2)}px,0)${extra}`;
      if (op !== undefined) {
        const v = op < 0.004 ? 0 : op > 0.996 ? 1 : +op.toFixed(3);
        st.opacity = String(v);
        if (!keep) st.visibility = v === 0 ? 'hidden' : '';
      }
    };
    // face: the mark rides the body's left edge on the capsule mark's column
    const mark = root.querySelector('.pal-mark');
    put(mark, markX, markY, cv);
    const glyph = root.querySelector('.pal-glyph');
    const markOut = mode === 'current' ? 0 : smooth((f - 0.2) / 0.5);
    if (mark) (mark.firstElementChild as HTMLElement | null)?.style.setProperty('opacity', String(1 - markOut));
    put(glyph, markX, markY, markOut * cv);
    // the host grows into the field's size as it hands over to the field, in place
    const host = root.querySelector('.pal-host');
    const sc = lerp(1, 14 / 12.5, smooth(f));
    put(host, hostX, hostY, cv * (1 - smooth((f - 0.1) / 0.35)), ` scale(${sc.toFixed(4)})`);
    // (never visibility:hidden: the field must take focus on frame 0)
    put(root.querySelector('.pal-field'), hostX, r.y, cv * smooth((f - 0.5) / 0.4), '', true); // after the host has left: never two texts in one place
    const hints = root.querySelector<HTMLElement>('.pal-hints');
    put(hints, px + PW - (hints?.offsetWidth ?? 160) - 16, r.y, cv * f * smooth((r.w - 560) / 100));
    // results: rows hang below the field, top-down, revealed by geometry
    const box = list.current;
    const listTop = r.y + FIELD;
    put(box, px, listTop, wf);
    const scroll = box?.scrollTop ?? 0;
    if (L.r6) {
      // r6: geometry reveal × the row's own stagger spring, plus its FLIP offset
      for (const row of L.rows) {
        const rm = L.motion.get(row.key);
        const off = rm ? rm.y.x : 0;
        const y = listTop + row.top - scroll + off;
        const g = sf.reveal(y, row.h);
        const a = rm ? clamp(rm.a.x, 0, 1.2) : 1;
        // a row in fast transit is quieter, so rows passing each other never read as one smear;
        // it dips with its speed (not its distance), so the first and last frames are whole
        const dip = rm ? 1 - 0.62 * smooth(Math.abs(rm.y.v) / 260) : 1;
        const v = Math.min(g, a) * dip;
        const ty = off + (1 - Math.min(1, a)) * 10 + (g - 1) * 6;
        const done = v > 0.999 && Math.abs(ty) < 0.01;
        row.el.style.transform = done ? '' : `translate3d(0,${ty.toFixed(2)}px,0)`;
        row.el.style.opacity = v > 0.999 ? '' : Math.max(0, v).toFixed(3);
      }
    } else for (const row of L.rows) {
      const y = listTop + row.top - scroll;
      const v = sf.reveal(y, row.h);
      row.el.style.transform = v > 0.999 ? '' : `translate3d(0,${((v - 1) * 6).toFixed(2)}px,0)`;
      row.el.style.opacity = v > 0.999 ? '' : v.toFixed(3);
    }
    // the footer rides the body's bottom edge
    const foot = root.querySelector('.pal-foot');
    const fy = r.y + r.h - FOOT;
    put(foot, px, fy, wf * sf.reveal(fy, FOOT) * smooth((r.h - FIELD - FOOT) / 40));
    const sc2 = scrimEl.current;
    if (sc2) sc2.style.opacity = L.scrim.x < 0.002 ? '0' : L.scrim.x.toFixed(3);
    // the one highlight, gliding between rows
    if (hl.current) hl.current.style.transform = `translate3d(0,${L.hlY.x.toFixed(2)}px,0)`;
    // r6: the chosen row travelling to the capsule's host (it replaces the palette's own face)
    const fl = L.flyer;
    if (fl) {
      for (const el of [mark, host, glyph]) if (el) (el as HTMLElement).style.opacity = '0';
      const t = clamp(fl.p.x, 0, 1.05);
      const to = L.start; // live: the capsule re-centres as its host changes width
      const k = smooth(Math.min(1, t));
      fl.title.style.transform = `translate3d(${lerp(fl.from.tx, to.host.x, k).toFixed(2)}px,${lerp(fl.from.ty, to.host.y - 1, k).toFixed(2)}px,0) scale(${lerp(1, 12.5 / 13.5, k).toFixed(4)})`;
      fl.title.style.opacity = (1 - smooth((t - 0.12) / 0.4)).toFixed(3);
      fl.host.style.transform = `translate3d(${lerp(fl.from.tx, to.host.x, k).toFixed(2)}px,${lerp(fl.from.ty + 1, to.host.y, k).toFixed(2)}px,0) scale(${lerp(13.5 / 12.5, 1, k).toFixed(4)})`;
      fl.host.style.opacity = smooth((t - 0.3) / 0.4).toFixed(3);
      fl.mark.style.transform = `translate3d(${lerp(fl.from.mx, to.mark.x, k).toFixed(2)}px,${lerp(fl.from.my, to.mark.y, k).toFixed(2)}px,0)`;
    }
  }, [mode]);
  const frameRef = useRef(frame);
  frameRef.current = frame;

  /** Drive the non-geometry springs alongside the surface. */
  const kick = useCallback(() => {
    const L = live.current;
    if (L.stop) return;
    L.stop = onFrame((dt) => {
      const red = reduced();
      const springs = [L.vField, L.scrim, L.hlY, L.mv];
      if (!L.leaving && (L.surface?.cover ?? 0) >= 0.999 && L.mv.target !== 1) L.mv.to(1, ISLAND.move);
      let moving = !L.leaving && L.mv.target !== 1; // keep watching the cover while opening
      for (const sp of springs) {
        if (red && sp !== L.scrim) sp.jump(sp.target);
        if (sp.step(dt)) moving = true;
      }
      if (L.r6) {
        const now = performance.now();
        for (const rm of L.motion.values()) {
          if (rm.a.target !== 1) {
            if (now >= rm.at) rm.a.to(1, R6.row);
            else moving = true;
          }
          if (red) {
            rm.a.jump(rm.a.target);
            rm.y.jump(0);
          }
          if (rm.a.step(dt)) moving = true;
          if (rm.y.step(dt)) moving = true;
        }
        if (L.flyer) {
          if (red) L.flyer.p.jump(1);
          if (L.flyer.p.step(dt)) moving = true;
        }
      }
      if (L.surface) frameRef.current(L.surface);
      if (!moving) L.stop = null;
      if (!moving && L.closed && L.surface?.phase === 'closed') finish();
      return moving;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const finish = () => {
    const L = live.current;
    if (!L.closed || L.stop || L.surface?.phase !== 'closed') return;
    L.closed = false;
    onClosed(refocus.current);
  };

  // mount: the body starts on the capsule, exactly
  useLayoutEffect(() => {
    const L = live.current;
    const lay = layer.current;
    const cont = content.current;
    if (!lay || !cont) return;
    L.start = faceStart(s.windowId);
    const sf = new IslandSurface({
      parent: lay,
      content: cont,
      from: homeRect(s.windowId),
      className: 'pal-surface',
      onFrame: (x) => frameRef.current(x),
      onClosed: () => finish(),
      r6: L.r6,
    });
    L.surface = sf;
    const off = onAnchor(s.windowId, () => {
      L.start = faceStart(s.windowId);
      sf.setHome(homeRect(s.windowId));
    });
    return () => {
      off();
      L.stop?.();
      L.stop = null;
      sf.destroy();
      L.surface = null;
      L.flyer?.el.remove();
      L.flyer = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // open (and every reopen): width leads, then the body grows down; the field arrives
  useLayoutEffect(() => {
    const L = live.current;
    L.closed = false;
    L.leaving = false;
    L.vField.to(1, L.r6 ? R6.fade : ISLAND.fade);
    L.scrim.to(1, L.r6 ? R6.fade : ISLAND.fade);
    if (L.r6) {
      // every row arrives anew, in a stagger that starts as the body begins to grow down
      L.motion.clear();
      L.openAt = performance.now() + 60;
      L.flyer?.el.remove();
      L.flyer = null;
    }
    L.surface?.open({ w: Math.min(Math.max(PW, (live.current.surface?.home.w ?? 0)), window.innerWidth - 32), h: targetHeight() });
    kick();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seq]);

  // results changed: measure rows, the body follows the content's height
  useLayoutEffect(() => {
    const L = live.current;
    const box = inner.current;
    L.rows = box ? [...box.querySelectorAll<HTMLElement>('[data-reveal]')].map((el, i) => ({ el, top: el.offsetTop, h: el.offsetHeight, key: el.dataset.key ?? `#${i}` })) : [];
    if (L.r6 && !closing) {
      // FLIP: a row that stays moves from where it was seen; a new row arrives in a stagger
      const now = performance.now();
      const seen = new Set<string>();
      let fresh = 0;
      const opening = now < L.openAt + 200;
      L.rows.forEach((row, i) => {
        seen.add(row.key);
        const rm = L.motion.get(row.key);
        if (rm) {
          if (rm.top !== row.top) rm.y.shift(rm.top - row.top).to(0, R6.flip);
          rm.top = row.top;
        } else {
          const at = opening ? Math.max(now, L.openAt) + i * R6_STAGGER : now + fresh++ * 12;
          L.motion.set(row.key, { y: new Spring(0, R6.flip, 0.05), a: new Spring(0, R6.row, 0.002), at, top: row.top });
        }
      });
      for (const k of [...L.motion.keys()]) if (!seen.has(k)) L.motion.delete(k);
    }
    L.listH = box ? box.offsetHeight : 0;
    if (list.current) list.current.style.height = `${Math.min(L.listH, listMax())}px`;
    const c = content.current;
    if (c) {
      c.style.setProperty('--pal-mark', `${MARK_COL}px`);
      c.style.setProperty('--pal-text', `${TEXT_COL}px`);
    }
    if (!closing) L.surface?.morph({ h: targetHeight() });
    // highlight
    const row = box?.querySelector<HTMLElement>(`[data-index="${current ? items.indexOf(current) : -1}"]`);
    const h = hl.current;
    if (h) {
      if (!row) {
        h.style.visibility = 'hidden';
        L.hlShown = false;
      } else {
        h.style.height = `${row.offsetHeight}px`;
        h.style.visibility = '';
        if (!L.hlShown) L.hlY.jump(row.offsetTop);
        else L.hlY.to(row.offsetTop, L.r6 ? R6.glide : undefined);
        L.hlShown = true;
      }
    }
    if (L.surface) frameRef.current(L.surface);
    kick();
  });

  // ── closing ─────────────────────────────────────────────────────────────
  const close = useCallback(
    (again: boolean) => {
      const L = live.current;
      refocus.current = again;
      setClosing(true);
      L.closed = true;
      L.leaving = true;
      L.mv.to(0, { stiffness: 900, damping: 60 });
      input.current?.blur();
      L.vField.to(0, L.r6 ? R6.fade : ISLAND.fade);
      L.scrim.to(0, L.r6 ? R6.fade : ISLAND.fade);
      L.surface?.close();
      kick();
    },
    [kick],
  );

  /**
   * r6: the chosen row's title (and mark) travel to where the capsule draws its host (and mark),
   * crossfading into the new host text in the capsule's own type on the way. Drawn above the body
   * (outside its clip), so the folding body never cuts it.
   */
  const launchFlyer = (item: PaletteItem, label: string) => {
    const L = live.current;
    const lay = layer.current;
    if (!L.r6 || reduced() || !lay || !label) return;
    const i = items.indexOf(item);
    const row = inner.current?.querySelector<HTMLElement>(`[data-index="${i}"]`);
    const t = row?.querySelector<HTMLElement>('.pal-title');
    const ic = row?.querySelector<HTMLElement>('.pal-icon');
    if (!row || !t || !ic) return;
    const tr = t.getBoundingClientRect();
    const ir = ic.getBoundingClientRect();
    const el = document.createElement('div');
    el.className = 'pal-flyer';
    const title = document.createElement('span');
    title.className = 'pal-title pal-fly-title';
    title.textContent = item.title;
    title.style.maxWidth = `${tr.width}px`;
    const host = document.createElement('span');
    host.className = 'isl-host pal-fly-host';
    host.textContent = label;
    const mark = ic.cloneNode(true) as HTMLElement;
    mark.classList.add('pal-fly-mark');
    el.append(mark, title, host);
    lay.append(el);
    L.flyer?.el.remove();
    L.flyer = {
      el, title, host, mark,
      from: { tx: tr.left, ty: tr.top + (tr.height - 16.2) / 2, mx: ir.left, my: ir.top },
      p: new Spring(0, R6.width, 0.001).to(1),
    };
    row.style.visibility = 'hidden'; // the row has left its place: never two copies
  };
  const labelForUrl = (url: string | undefined) =>
    url && /^https?:/i.test(url) ? capsuleLabel({ kind: 'web', page: null, url }) : '';

  // ── running ──
  const run = (item: PaletteItem | undefined, newTab: boolean) => {
    if (!item) return;
    const a = item.action;
    switch (a.kind) {
      case 'navigate':
        if (mode === 'current' && activeTab && !newTab) void send({ type: 'tab.navigate', id: activeTab.id, input: a.input });
        else {
          void send({ type: 'tab.new', url: a.input });
          // (in place, the capsule keeps the old host until the navigation commits: no travel then)
          launchFlyer(item, labelForUrl(item.url));
        }
        return close(true);
      case 'switchTab': {
        // The native page swaps under the closing body: one page carries the move, the other is gone.
        void send({ type: 'tab.activate', id: a.id });
        const to = s.tabs.find((x) => x.id === a.id) ?? null;
        launchFlyer(item, to ? capsuleLabel(to) : '');
        return close(true);
      }
      case 'favorite':
        void send({ type: 'favorite.open', id: a.id });
        launchFlyer(item, labelForUrl(item.url));
        return close(true);
      case 'space':
        void send({ type: 'space.switch', id: a.id });
        return close(true);
      case 'command':
        return runCommand(a.id);
      case 'send':
        void send(a.command);
        return close(a.refocus);
    }
  };

  const runCommand = (id: CommandId) => {
    const t = activeTab;
    if (id === 'new-space') {
      setNaming(true);
      setQ('');
      return;
    }
    let again = true;
    switch (id) {
      case 'new-window': void send({ type: 'window.new' }); again = false; break;
      case 'private-window': void send({ type: 'window.new', privateMode: true }); again = false; break;
      case 'close-tab': if (t) void send({ type: 'tab.close', id: t.id }); break;
      case 'reopen': void send({ type: 'tab.reopenClosed' }); break;
      case 'pin': if (t) void send({ type: 'tab.pin', id: t.id, pinned: !t.pinned }); break;
      case 'mute': if (t) void send({ type: 'tab.mute', id: t.id, muted: !t.muted }); break;
      case 'favorite': if (t) void send({ type: 'favorite.toggle', tabId: t.id }); break;
      case 'duplicate': if (t) void send({ type: 'tab.duplicate', id: t.id }); break;
      case 'copy-url': void send({ type: 'copy.url', markdown: false }); break;
      case 'copy-md': void send({ type: 'copy.url', markdown: true }); break;
      case 'devtools': void send({ type: 'devtools.toggle' }); again = false; break;
      case 'settings': void send({ type: 'tab.new', page: 'settings' }); break;
      case 'history': void send({ type: 'tab.new', page: 'history' }); break;
      case 'downloads': void send({ type: 'tab.new', page: 'downloads' }); break;
      case 'theme-dark': void send({ type: 'settings.set', patch: { theme: 'dark' } }); break;
      case 'theme-light': void send({ type: 'settings.set', patch: { theme: 'light' } }); break;
      case 'theme-system': void send({ type: 'settings.set', patch: { theme: 'system' } }); break;
      case 'zoom-in': void send({ type: 'zoom', delta: 1 }); break;
      case 'zoom-out': void send({ type: 'zoom', delta: -1 }); break;
      case 'zoom-reset': void send({ type: 'zoom', delta: 0 }); break;
    }
    close(again);
  };

  const createSpace = () => {
    const name = q.trim();
    if (!name) return;
    void send({ type: 'space.create', name });
    close(true);
  };

  // ── keyboard ──
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || closing) return;
    const n = items.length;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        if (n) setSel((i) => (i + 1) % n);
        return;
      case 'ArrowUp':
        e.preventDefault();
        if (n) setSel((i) => (i - 1 + n) % n);
        return;
      case 'Tab':
      case 'ArrowRight':
        if (ghost && (e.key === 'Tab' || input.current?.selectionStart === q.length)) {
          e.preventDefault();
          setQ(q + ghost);
          return;
        }
        if (e.key === 'Tab') e.preventDefault();
        return;
      case 'Enter':
        e.preventDefault();
        if (naming) return createSpace();
        return run(current, isMac ? e.metaKey : e.ctrlKey);
      case 'Escape':
        e.preventDefault();
        if (naming) {
          setNaming(false);
          setQ('');
          return;
        }
        if (q && q !== initial) return setQ('');
        return close(true);
    }
  };

  const activeId = current && !naming ? `pi-${items.indexOf(current)}` : undefined;
  const placeholder = naming
    ? 'Name the new space'
    : mode === 'command'
      ? 'Type a command, or search'
      : s.privateMode
        ? 'Search privately or enter address'
        : 'Search or enter address';
  const glyph: IconName = naming ? 'spaces' : mode === 'command' ? 'code' : 'search';
  const label = capsuleLabel(activeTab);

  return (
    <div className="pal-layer" ref={layer} data-closing={closing}>
      <div className="pal-scrim" ref={scrimEl} onMouseDown={() => !closing && close(true)} aria-hidden />
      <div className="isl-content pal-content" ref={content} role="dialog" aria-modal="true" aria-label="Command center">
        {/* the capsule's face, frame 0 identical to the chrome's */}
        <span className="pal-mark" aria-hidden="true">
          <SiteMark favicon={activeTab?.favicon ?? null} url={activeTab?.url ?? ''} label={label} />
        </span>
        <span className="pal-glyph" aria-hidden="true"><Icon name={glyph} /></span>
        <span className="pal-host isl-host" aria-hidden="true">{label}</span>

        <div className="pal-field">
          <input
            ref={input}
            className="pal-input"
            value={q}
            placeholder={placeholder}
            spellCheck={false}
            autoComplete="off"
            role="combobox"
            aria-expanded={!naming && items.length > 0}
            aria-controls="pal-list"
            aria-autocomplete="both"
            aria-activedescendant={activeId}
            aria-label={placeholder}
            maxLength={naming ? 48 : 8192}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onKeyDown}
            onSelect={(e) => setAtEnd(e.currentTarget.selectionStart === e.currentTarget.value.length && e.currentTarget.selectionEnd === e.currentTarget.value.length)}
          />
          {ghost && (
            <span className="pal-ghost" aria-hidden="true">
              <span className="pal-ghost-typed">{q}</span>
              {ghost}
            </span>
          )}
        </div>
        <span className="pal-hints" aria-hidden="true">
          <span><kbd className="isl-key">↑</kbd><kbd className="isl-key">↓</kbd></span>
          <span><kbd className="isl-key">↵</kbd>open</span>
          <span><kbd className="isl-key">esc</kbd></span>
        </span>

        <div className="pal-list" id="pal-list" role="listbox" aria-label="Results" ref={list}
          onScroll={() => live.current.surface && frameRef.current(live.current.surface)}
          onPointerMove={(e) => { pointer.current = { x: e.clientX, y: e.clientY }; }}>
          <div className="pal-list-inner" ref={inner}>
            <div className="pal-hl" ref={hl} aria-hidden="true" />
            {naming ? (
              <p className="pal-note" data-reveal data-key="note:space">
                A space keeps its own tabs, favorites and note. Cookies and sign-ins are shared with your other spaces.
              </p>
            ) : (
              <>
                {items.length === 0 && !pending && (
                  <p className="pal-note" data-reveal data-key="note:empty">Type an address or a search. History stays on this computer.</p>
                )}
                {items.map((item, i) => {
                  const prev = items[i - 1];
                  const heading = item.group !== 'top' && item.group !== prev?.group;
                  return (
                    <Fragment key={item.key}>
                      {heading && (
                        <div className="pal-group" role="presentation" data-reveal data-key={`g:${item.group}`}>
                          {GROUP_LABEL[item.group]}
                          {item.group === 'history' && !s.privateMode && <span className="pal-group-note">on this computer</span>}
                        </div>
                      )}
                      <Row
                        item={item}
                        index={i}
                        selected={item === current}
                        onHover={(e) => {
                          const p = pointer.current;
                          if (p.x === e.clientX && p.y === e.clientY) return; // the list moved under a still pointer
                          pointer.current = { x: e.clientX, y: e.clientY };
                          setSel(i);
                        }}
                        onRun={(newTab) => !closing && run(item, newTab)}
                      />
                    </Fragment>
                  );
                })}
              </>
            )}
          </div>
        </div>

        <footer className="pal-foot" aria-hidden="true">
          <span className="pal-mode">
            {naming ? 'New space' : MODE_LABEL[mode]}
            {!naming && items.length > 0 && <span className="pal-count"> · {String(items.length).padStart(2, '0')}</span>}
          </span>
          <span className="pal-foot-keys">
            {naming ? (
              <><span><kbd className="isl-key">↵</kbd>create</span><span><kbd className="isl-key">esc</kbd>back</span></>
            ) : (
              <>
                {ghost && <span><kbd className="isl-key">tab</kbd>complete</span>}
                {mode === 'current' && (
                  <span>
                    {keyParts('Mod', isMac).map((k) => <kbd className="isl-key" key={k}>{k}</kbd>)}
                    <kbd className="isl-key">↵</kbd>new tab
                  </span>
                )}
              </>
            )}
          </span>
        </footer>
      </div>
    </div>
  );
}

function Row({
  item,
  index,
  selected,
  onHover,
  onRun,
}: {
  item: PaletteItem;
  index: number;
  selected: boolean;
  onHover: (e: React.PointerEvent) => void;
  onRun: (newTab: boolean) => void;
}) {
  const keys = item.shortcut ? shortcutFor(item.shortcut) : undefined;
  const verb = item.action.kind === 'switchTab' ? 'Switch' : item.action.kind === 'command' || item.action.kind === 'send' ? 'Run' : 'Open';
  return (
    <div
      id={`pi-${index}`}
      data-index={index}
      data-reveal
      data-key={item.key}
      role="option"
      aria-selected={selected}
      className="pal-row"
      onPointerMove={onHover}
      onMouseDown={(e) => e.preventDefault()} // keep focus in the field
      onClick={(e) => onRun(isMac ? e.metaKey : e.ctrlKey)}
      onAuxClick={(e) => e.button === 1 && onRun(true)}
    >
      <span className="pal-icon">
        {item.icon && (item.group === 'commands' || item.group === 'spaces' || !item.url || item.key === 'go') ? (
          <Icon name={item.icon as IconName} />
        ) : (
          <SiteMark favicon={item.favicon ?? null} url={item.url ?? ''} />
        )}
      </span>
      <span className="pal-title">
        <Highlight text={item.title} hits={item.hits} />
      </span>
      {item.subtitle && <span className="pal-sub">{item.subtitle}</span>}
      <span className="pal-right">
        <span className="pal-go"><kbd className="isl-key">↵</kbd>{verb}</span>
        {item.hint && item.hint !== 'Open' && <span className="pal-hint">{item.hint}</span>}
        {keys && (
          <span className="pal-keys">
            {keyParts(keys, isMac).map((k) => (
              <kbd className="isl-key" key={k}>{k}</kbd>
            ))}
          </span>
        )}
      </span>
    </div>
  );
}

function Highlight({ text, hits }: { text: string; hits: number[] }) {
  if (!hits.length) return <>{text}</>;
  const set = new Set(hits);
  const out: React.ReactNode[] = [];
  let run = '';
  let on = false;
  const flush = (k: number) => {
    if (!run) return;
    out.push(on ? <mark key={k}>{run}</mark> : run);
    run = '';
  };
  for (let i = 0; i < text.length; i++) {
    const hit = set.has(i);
    if (hit !== on) {
      flush(i);
      on = hit;
    }
    run += text[i];
  }
  flush(text.length);
  return <>{out}</>;
}
