// The deck: the signature surface (r5, Ada docked at the top).
//
// Opening: the capsule unrolls sideways into the rail (an IslandSurface) while the current page
// shrinks into its card (frame 0 is the page rect with the tab's fresh thumbnail, so it reads as the
// live page) and the other numbered cards fan out from under it, in space groups. Momentum scrub
// (wheel, drag, arrow keys) settles on ISLAND.scrub seeded with the release velocity; the hovered
// card lifts (ISLAND.lift). Choosing a card: `tab.activate` swaps the native view under the overlay
// at once, the card grows into the page rect on ISLAND.grow (corner radius to 0, the one paint
// exception), the others fold under it, the rail folds back into the capsule, and the overlay is
// released only once the last frame is the live page. Esc / the desk return to the current page
// the same way. Reduced motion: cross-fade only.
//
// r6 (settings.motionSet): the same choreography in real depth. The cards sit in perspective
// (each one turned toward the focus by its distance and pushed back in z), the whole fan leans with
// the scrub's velocity, the wheel rubber-bands past the ends (UIScrollView's curve) and a released
// drag carries its momentum (UIScrollView's deceleration). Choosing: the chosen card grows into the
// page on the slowest spring (R6.grow) while the others fall away in depth, nearest first, instead
// of folding under it. Every angle and depth is weighted by (1 - growth), so the last frame is flat
// and exactly the page.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { TabSnapshot, TabThumb, WindowSnapshot, SpaceSnapshot } from '../../shared/types';
import type { Command } from '../../shared/commands';
import { query, send } from '../lib/bridge';
import { isR6, onFrame, reduced, usePresence } from '../lib/motion';
import { DECELERATION, Spring, appleSpring, projectDistance, releaseVelocity, rubberBand } from '../lib/spring';
import { onAnchor, pageFor } from '../lib/anchor';
import { IslandSurface } from '../island/surface';
import { ISLAND, R6 } from '../island/springs';
import { clamp, lerp, smooth, type Rect } from '../island/geometry';
import { SiteMark, capsuleLabel } from '../island/face';
import { Icon } from '../icons/Icon';
import { CapsuleRight, faceStart, homeRect, toRect, MARK_COL, TEXT_COL } from './face';
import { deckMetrics, dragFocus, fan, onScreen, projectFocus, type CardPose } from './deckLayout';

type CardKind = 'tab' | 'new' | 'empty';
interface CardModel {
  key: string;
  kind: CardKind;
  tab: TabSnapshot | null;
  space: SpaceSnapshot | null;
  /** 1-based number among tab cards (0 for new/empty). */
  no: number;
}

interface CardLive {
  x: Spring;
  y: Spring;
  s: Spring;
  lift: Spring;
  press: Spring;
  alpha: Spring;
  /** r6: 0 in the fan, 1 fallen away (chosen elsewhere). */
  fall: Spring;
  fallAt: number;
  hold: number;
  el: HTMLElement | null;
  written: string;
  z: number;
  shown: boolean;
  pose: CardPose | null;
}

/** r6 or r5 springs for this deck (one deck at a time; read at every render). */
let deckR6 = false;
const SP = () => (deckR6 ? R6 : ISLAND);
/** r6: how the fan leans with the scrub velocity (cards/s → degrees), and its follow spring. */
const LEAN = { perCard: 3.2, max: 13, spring: { stiffness: 240, damping: 27 } };
/** r6: the others falling away in depth when a card is chosen. */
const FALL = appleSpring(0.4, 0);
/** r6: perspective depth (px) and the per-card turn and depth. */
const DEPTH = { perspective: 1700, turn: 24, turnFar: 7, z: 110, zFar: 46 };

const RAIL_H = 44;
const HOST_W = 130; // the rail's host label box (ellipsis past it)
const NUM = (n: number) => String(n).padStart(2, '0');

function pageRect(windowId: number): Rect {
  const p = pageFor(windowId);
  if (p && p.width > 0 && p.height > 0) return toRect(p);
  return { x: 0, y: 56, w: window.innerWidth, h: window.innerHeight - 56 };
}

export interface DeckProps {
  s: WindowSnapshot;
  /** Changes on every open. */
  seq: number;
  /** Changes when main asks the deck to close (Esc, the shortcut again). */
  closeReq: number;
  /** The deck is gone and its last frame matched the live page: release, then run `after`. */
  onDone: (after: Command | null) => void;
}

export function Deck({ s, seq, closeReq, onDone }: DeckProps) {
  deckR6 = isR6();
  const layer = useRef<HTMLDivElement>(null);
  const railContent = useRef<HTMLDivElement>(null);
  const desk = useRef<HTMLDivElement>(null);
  const cardsEl = useRef<HTMLDivElement>(null);
  const capEl = useRef<HTMLDivElement>(null);
  const ticksEl = useRef<HTMLDivElement>(null);
  const [thumbs, setThumbs] = useState<Map<string, string>>(new Map());
  const [page, setPage] = useState<Rect>(() => pageRect(s.windowId));
  const [, bump] = useState(0);

  // ── the model: cards in space groups, a new-tab card at the end of the current space ──
  const model = useMemo(() => {
    const cards: CardModel[] = [];
    const groupStarts: number[] = [];
    const groups: { space: SpaceSnapshot; first: number; count: number }[] = [];
    let no = 0;
    for (const sp of s.spaces) {
      const tabs = s.tabs.filter((t) => t.spaceId === sp.id);
      const first = cards.length;
      if (first > 0) groupStarts.push(first);
      for (const t of tabs) cards.push({ key: t.id, kind: 'tab', tab: t, space: sp, no: ++no });
      if (sp.id === s.activeSpaceId) cards.push({ key: `new:${sp.id}`, kind: 'new', tab: null, space: sp, no: 0 });
      else if (!tabs.length) cards.push({ key: `empty:${sp.id}`, kind: 'empty', tab: null, space: sp, no: 0 });
      groups.push({ space: sp, first, count: tabs.length });
    }
    return { cards, groupStarts, groups };
  }, [s.spaces, s.tabs, s.activeSpaceId]);

  const { list: presence, release } = usePresence(model.cards, (c) => c.key, 900);

  const activeIndex = useCallback(() => {
    const L = live.current;
    const id = L.s.activeTabId;
    let i = L.model.cards.findIndex((c) => c.kind === 'tab' && c.tab?.id === id);
    if (i < 0) i = L.model.cards.findIndex((c) => c.kind === 'new');
    return Math.max(0, i);
  }, []);

  // ── everything the frame loop reads ──
  const live = useRef({
    s,
    model,
    page,
    cards: new Map<string, CardLive>(),
    surface: null as IslandSurface | null,
    f: new Spring(0, SP().scrub, 0.0005),
    dp: new Spring(0, SP().fade, 0.002), // how "deck" the world is: labels, shades, tags
    fade: new Spring(1, SP().fade, 0.002), // whole-deck opacity (reduced motion, no-thumb open)
    rail: new Spring(0, SP().fade, 0.002), // rail contents
    mv: new Spring(0, SP().move, 0.002), // rail face: capsule's place (0) → rail columns (1), after the cover
    phase: 'wait' as 'wait' | 'open' | 'leaving' | 'done',
    primeUntil: 0,
    chosen: -1,
    chosenKey: '',
    after: null as Command | null,
    target: { tab: '' as string, space: '' as string },
    activatedAt: 0,
    startAt: 0,
    capShown: '',
    capAt: 0,
    drag: null as null | { x0: number; f0: number; moved: boolean; samples: { t: number; y: number }[]; key: string | null; id: number },
    wheelT: 0,
    hover: '',
    keyboard: false,
    start: faceStart(s.windowId),
    chipsW: 160,
    ctlW: 110,
    ticksW: 0,
    stop: null as null | (() => void),
    /** r6: the fan's lean (degrees) and the wheel's unbanded focus. */
    lean: new Spring(0, LEAN.spring, 0.01),
    wheelRaw: 0,
    wheelOn: false,
    persp: '',
    fadeWait: false,
  });
  live.current.s = s;
  live.current.model = model;
  live.current.page = page;

  const metrics = useMemo(() => {
    const m = deckMetrics(page);
    return deckR6 ? { ...m, step: 62 } : m; // a turned card shows less of itself: a wider strip
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, deckR6]);
  const metricsRef = useRef(metrics);
  metricsRef.current = metrics;

  const cardLive = (key: string): CardLive => {
    const L = live.current;
    let c = L.cards.get(key);
    if (!c) {
      c = {
        x: new Spring(0, SP().card, 0.05),
        y: new Spring(0, SP().card, 0.05),
        s: new Spring(metricsRef.current.sn, SP().card, 0.0002),
        lift: new Spring(0, SP().lift, 0.002),
        press: new Spring(0, SP().lift, 0.002),
        alpha: new Spring(1, SP().fade, 0.002),
        fall: new Spring(0, FALL, 0.002),
        fallAt: 0,
        hold: 0,
        el: null,
        written: '',
        z: -1,
        shown: false,
        pose: null,
      };
      L.cards.set(key, c);
    }
    return c;
  };

  const layoutFor = useCallback((f: number): CardPose[] => {
    const L = live.current;
    const m = metricsRef.current;
    return fan({ n: L.model.cards.length, f, groupStarts: L.model.groupStarts, page: L.page, sf: m.sf, sn: m.sn, step: m.step, gap: m.gap, cy: m.cy, vw: window.innerWidth, margin: m.margin });
  }, []);

  // ── per frame ──
  const frame = useCallback((dt: number): boolean => {
    const L = live.current;
    const red = reduced();
    const now = performance.now();
    const P = L.page;
    const m = metricsRef.current;
    let moving = false;
    if (!L.drag?.moved) {
      if (red) L.f.jump(L.f.target);
      if (L.f.step(dt)) moving = true;
    } else moving = true;
    const priming = now < L.primeUntil;
    if (priming) moving = true;
    const leaving = L.phase === 'leaving' || L.phase === 'done';
    if (leaving) {
      if (L.mv.target !== 0) L.mv.to(0, { stiffness: 900, damping: 60 });
    } else if ((L.surface?.cover ?? 0) >= 0.999 && L.mv.target !== 1) L.mv.to(1, SP().move);
    if (!leaving && L.mv.target !== 1) moving = true; // keep watching the cover while opening
    for (const sp of [L.dp, L.fade, L.rail, L.mv]) {
      if (priming && (sp === L.dp || sp === L.fade)) continue; // held until the layers are rastered
      if (red && sp !== L.fade) sp.jump(sp.target);
      if (sp.step(dt)) moving = true;
    }
    const n = L.model.cards.length;
    const lay = layoutFor(clamp(L.f.x, -0.6, n - 0.4));
    const vw = window.innerWidth;
    if (deckR6) {
      // the fan leans with the scrub: the velocity of the focus (drag samples while dragging)
      const v = L.drag?.moved ? releaseVelocity(L.drag.samples) : L.f.v;
      const lean = L.phase === 'open' && !red ? clamp(v * LEAN.perCard, -LEAN.max, LEAN.max) : 0;
      L.lean.to(lean, LEAN.spring);
      if (red) L.lean.jump(lean);
      if (L.lean.step(dt)) moving = true;
      const persp = `${DEPTH.perspective}px|${(vw / 2).toFixed(0)}px ${m.cy.toFixed(0)}px`;
      if (cardsEl.current && L.persp !== persp) {
        L.persp = persp;
        cardsEl.current.style.perspective = `${DEPTH.perspective}px`;
        cardsEl.current.style.perspectiveOrigin = `${(vw / 2).toFixed(0)}px ${m.cy.toFixed(0)}px`;
      }
    }
    const chosenPose = L.chosen >= 0 ? layoutFor(L.chosen)[L.chosen] : null;

    // cards (live ones by index, exiting ones keep their last pose)
    const seen = new Set<string>();
    L.model.cards.forEach((card, i) => {
      seen.add(card.key);
      const c = cardLive(card.key);
      const pose = lay[i]!;
      c.pose = pose;
      if (L.phase === 'open') {
        if (now >= c.hold) {
          c.x.to(pose.x, SP().card);
          c.y.to(pose.y - c.lift.x * 8, SP().card);
          c.s.to(pose.s, SP().card);
        }
      } else if (deckR6 && L.phase === 'leaving' && i !== L.chosen) {
        // r6: the others keep their place in the fan (which re-centres on the chosen card) and fall
        // away in depth, nearest first
        c.x.to(pose.x, SP().card);
        c.y.to(pose.y, SP().card);
        c.s.to(pose.s, SP().card);
        if (now >= c.fallAt && c.fall.target !== 1) c.fall.to(1, FALL);
      } else if (L.phase === 'leaving' && i !== L.chosen && chosenPose) {
        c.x.to(chosenPose.x, SP().card);
        c.y.to(chosenPose.y, SP().card);
        c.s.to(chosenPose.s, SP().card);
      }
    });
    const index = new Map(L.model.cards.map((x, i) => [x.key, i]));
    for (const [key, c] of L.cards) {
      const ci = index.get(key);
      const card = ci === undefined ? undefined : L.model.cards[ci];
      const exiting = !seen.has(key);
      if (exiting) {
        c.alpha.to(0, SP().fade);
        if (c.pose) c.s.to(c.pose.s * 0.94, SP().card);
      }
      if (red) {
        c.x.jump(c.x.target);
        c.y.jump(c.y.target);
        c.s.jump(c.s.target);
        c.lift.jump(c.lift.target);
        c.fall.jump(c.fall.target);
      }
      const a = c.x.step(dt), b = c.y.step(dt), d = c.s.step(dt), e = c.lift.step(dt), g = c.press.step(dt), h = c.alpha.step(dt);
      const fl = c.fall.step(dt);
      if (a || b || d || e || g || h || fl) moving = true;
      if (deckR6 && L.phase === 'leaving' && ci !== L.chosen && c.fall.target !== 1) moving = true; // waiting to fall
      if (exiting && !h && c.alpha.x <= 0.002) {
        L.cards.delete(key);
        queueMicrotask(() => release(key));
        continue;
      }
      if (!c.el) continue;
      const sc = c.s.x * (1 - 0.02 * c.press.x);
      const pose = { x: c.x.x, y: c.y.x, s: sc, d: c.pose?.d ?? 0 };
      const visible = onScreen(pose, P.w, vw) && c.alpha.x > 0.002;
      if (!visible) {
        if (c.shown) {
          c.el.style.visibility = 'hidden';
          c.shown = false;
        }
        continue;
      }
      if (!c.shown) {
        c.el.style.visibility = '';
        c.shown = true;
      }
      const isChosen = ci !== undefined && ci === L.chosen;
      const z = isChosen && L.phase === 'leaving' ? 500 : 100 - Math.round(Math.abs(pose.d) * 2);
      const p = clamp((sc - m.sn) / (1 - m.sn), 0, 1); // 0 as a card, 1 as the page
      // The card's box is the page at the normal card scale (so it rasters at card size, not page
      // size: page-sized layers starved the tile budget and showed missing tiles mid-flight).
      const k = sc / m.sn;
      const radius = lerp(12, 0, smooth(p)) / k;
      const dpv = L.dp.x;
      const shade = Math.min(0.5, Math.abs(pose.d) * 0.07 + (Math.abs(pose.d) > 0.5 ? 0.06 : 0)) * dpv;
      const side = smooth(clamp(pose.d, 0, 1));
      // r6 depth: turned toward the focus by distance, pushed back in z, leaning with the scrub;
      // all of it weighted by (1 - growth) so a card that becomes the page is flat at the end
      let ry = 0;
      let tz = 0;
      let alpha = c.alpha.x;
      let ty = pose.y;
      if (deckR6) {
        const ad = Math.abs(pose.d);
        const flat = 1 - smooth(p);
        const sg = Math.sign(pose.d);
        // Cover Flow's sense: a card's inner edge recedes behind the focus, its outer edge comes forward
        ry = (-sg * (DEPTH.turn * smooth(Math.min(ad, 1)) + DEPTH.turnFar * smooth(clamp(ad - 1, 0, 2) / 2)) + L.lean.x) * flat;
        tz = -(DEPTH.z * smooth(Math.min(ad, 1)) + DEPTH.zFar * Math.min(Math.max(ad - 1, 0), 3)) * flat + c.lift.x * 26;
        const fall = c.fall.x;
        if (fall > 0.0005) {
          tz -= fall * 460;
          ty += fall * 26;
          alpha *= 1 - smooth(fall / 0.85);
        }
      }
      const key2 = `${pose.x.toFixed(2)}|${ty.toFixed(2)}|${sc.toFixed(5)}|${z}|${dpv.toFixed(3)}|${shade.toFixed(3)}|${side.toFixed(3)}|${alpha.toFixed(3)}|${ry.toFixed(2)}|${tz.toFixed(1)}`;
      if (key2 === c.written) continue;
      c.written = key2;
      const st = c.el.style;
      if (deckR6 && (Math.abs(ry) > 0.01 || Math.abs(tz) > 0.05)) {
        // about the card's centre: the box is the page at the normal card scale (w0 × h0)
        const w0 = P.w * m.sn;
        const h0 = P.h * m.sn;
        st.transform = `translate3d(${(pose.x + (k * w0) / 2).toFixed(2)}px,${(ty + (k * h0) / 2).toFixed(2)}px,${tz.toFixed(1)}px) rotateY(${ry.toFixed(2)}deg) scale(${k.toFixed(5)}) translate(${(-w0 / 2).toFixed(2)}px,${(-h0 / 2).toFixed(2)}px)`;
      } else st.transform = `translate3d(${pose.x.toFixed(2)}px,${ty.toFixed(2)}px,0) scale(${k.toFixed(5)})`;
      st.opacity = alpha > 0.998 ? '' : Math.max(0, alpha).toFixed(3);
      if (c.z !== z) {
        st.zIndex = String(z);
        c.z = z;
      }
      const clip = c.el.querySelector<HTMLElement>('.deck-clip');
      if (clip) clip.style.borderRadius = `${radius.toFixed(2)}px`; // the one paint exception: 12 px as a card, 0 as the page
      const shadow = c.el.querySelector<HTMLElement>('.deck-shadow');
      if (shadow) {
        shadow.style.opacity = (1 - p).toFixed(3);
        shadow.style.borderRadius = `${radius.toFixed(2)}px`;
      }
      const rim = c.el.querySelector<HTMLElement>('.deck-rim');
      if (rim) rim.style.opacity = dpv.toFixed(3);
      const shadeEl = c.el.querySelector<HTMLElement>('.deck-shade');
      if (shadeEl) shadeEl.style.opacity = shade.toFixed(3);
      const tag = c.el.querySelector<HTMLElement>('.deck-tag');
      if (tag) {
        const tw = 32; // .deck-tag width (no layout read per frame)
        tag.style.transform = `translate3d(${lerp(11, P.w * m.sn - 11 - tw, side).toFixed(1)}px,0,0)`;
        tag.style.opacity = dpv.toFixed(3);
        tag.classList.toggle('dim', Math.abs(pose.d) > 0.5);
      }
    }

    // the desk under the cards (nothing at all until the thumbnails are in: no late layer)
    const vis = L.phase === 'wait' ? 0 : priming ? 0.003 : L.fade.x;
    for (const el of [desk.current, cardsEl.current]) {
      if (!el) continue;
      el.style.opacity = vis >= 0.999 ? '' : vis.toFixed(3);
      el.style.visibility = vis <= 0.001 ? 'hidden' : '';
    }

    // space labels over their groups
    const top = m.cy - (P.h * m.sf) / 2 - 32;
    for (const el of layer.current?.querySelectorAll<HTMLElement>('.deck-label') ?? []) {
      const i = Number(el.dataset.first);
      const pose = lay[i];
      if (!pose) continue;
      let vx = pose.x;
      if (pose.d > 0 && i > 0) {
        const prev = lay[i - 1]!;
        vx = Math.max(vx, prev.x + P.w * prev.s);
      }
      el.style.transform = `translate3d(${Math.max(m.margin, vx + 6).toFixed(1)}px,${top.toFixed(1)}px,0)`;
      el.style.opacity = (L.dp.x * L.fade.x).toFixed(3);
    }

    // the caption under the focused card
    const fi = clamp(Math.round(L.f.x), 0, n - 1);
    const fc = L.model.cards[fi];
    if (fc && capEl.current) {
      if (L.capShown !== fc.key) {
        L.capShown = fc.key;
        L.capAt = now;
        fillCaption(capEl.current, fc);
      }
      const pose = lay[fi]!;
      const ca = clamp((now - L.capAt) / 160, 0, 1);
      if (ca < 1) moving = true;
      const cw = capEl.current.offsetWidth || 600;
      capEl.current.style.transform = `translate3d(${(pose.x + (P.w * pose.s) / 2 - cw / 2).toFixed(1)}px,${(m.cy + (P.h * m.sf) / 2 + 22 + (1 - smooth(ca)) * 4).toFixed(1)}px,0)`;
      capEl.current.style.opacity = (L.dp.x * smooth(ca) * L.fade.x).toFixed(3);
    }

    // the rail
    if (L.surface) railFrame(L.surface, lay);

    // done? the chosen card is the page, the rail is the capsule, the native view is the chosen tab
    if (L.phase === 'leaving' && L.fadeWait) {
      const swappedNow = L.s.activeTabId === L.target.tab && now - L.activatedAt > 60;
      if (swappedNow || now - L.activatedAt > 700) {
        L.fadeWait = false;
        L.fade.to(0, SP().fade);
      }
    }
    if (L.phase === 'leaving') {
      const key = L.chosenKey;
      const c = L.cards.get(key);
      // grown: within a third of a pixel of the page rect, everywhere (the spring's tail is invisible)
      const grown = !c || L.fade.target === 0 || (Math.abs(c.x.x - L.page.x) < 0.34 && Math.abs(c.y.x - L.page.y) < 0.34 && Math.abs(c.s.x - 1) * Math.max(L.page.w, L.page.h) < 0.34 && Math.abs(c.s.v) < 0.02);
      const faded = (L.fade.target !== 0 && !L.fadeWait) || L.fade.x <= 0.002;
      const railHome = !L.surface || L.surface.phase === 'closed';
      const tab = L.target.tab ? L.s.tabs.find((t) => t.id === L.target.tab) : null;
      const swapped = !L.target.tab || (L.s.activeTabId === L.target.tab && now - L.activatedAt > 140);
      const painted = !tab || !tab.loading || now - L.activatedAt > 1800; // a sleeping tab wakes: keep its card until it painted
      if (grown && faded && railHome && swapped && painted) {
        L.phase = 'done';
        queueMicrotask(() => onDone(L.after));
        return false;
      }
      moving = true;
    }
    return moving;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const kick = useCallback(() => {
    const L = live.current;
    if (L.stop) return;
    L.stop = onFrame((dt) => {
      const moving = frame(dt);
      if (!moving) L.stop = null;
      return moving;
    });
  }, [frame]);

  // ── the rail (IslandSurface) ──
  const railFrame = (sf: IslandSurface, lay: CardPose[]) => {
    const L = live.current;
    const root = railContent.current;
    if (!root) return;
    const r = sf.rect;
    const put = (el: Element | null | undefined, x: number, y: number, op?: number) => {
      if (!el) return;
      const st = (el as HTMLElement).style;
      st.transform = `translate3d(${x.toFixed(2)}px,${y.toFixed(2)}px,0)`;
      if (op !== undefined) {
        const v = op < 0.004 ? 0 : op > 0.996 ? 1 : +op.toFixed(3);
        st.opacity = String(v);
        st.visibility = v === 0 ? 'hidden' : '';
      }
    };
    // The rail's row fades in over the chrome capsule as the cover rises; the mark and the host
    // start exactly on the capsule's own and slide to the rail's columns with the width.
    const cv = sf.cover;
    const cy = r.y + RAIL_H / 2;
    // (the spring's last 2 % is cut: the face is exactly on the capsule's own before it uncovers)
    const m = clamp((smooth(L.mv.x) - 0.02) / 0.98, 0, 1);
    const st0 = L.start;
    put(root.querySelector('.deck-mark'), lerp(st0.mark.x, r.x + MARK_COL, m), lerp(st0.mark.y, cy - 8, m), cv);
    put(root.querySelector('.deck-host'), lerp(st0.host.x, r.x + TEXT_COL, m), lerp(st0.host.y, cy - 6.5, m), cv);
    put(root.querySelector('.deck-right'), r.x + r.w, r.y, cv * m); // gone before the chrome's controls show again
    const wf = smooth((r.w - (railWidth() - 260)) / 200) * L.rail.x * cv * smooth((m - 0.7) / 0.3); // after the host has moved off
    const chipsX = r.x + TEXT_COL + HOST_W + 20;
    put(root.querySelector('.deck-chips'), chipsX, r.y, wf);
    const ticks = root.querySelector<HTMLElement>('.deck-ticks');
    const tx = chipsX + L.chipsW + 18;
    const avail = Math.max(60, r.x + r.w - L.ctlW - 10 - tx);
    put(ticks, tx, r.y, wf);
    if (ticks && Math.abs(L.ticksW - avail) > 0.5) {
      L.ticksW = avail;
      ticks.style.width = `${avail}px`;
    }
    // indicator and the tick strip: the focus stays in view on a long rail
    const strip = ticksEl.current;
    if (strip) {
      const tabCards = L.model.cards.map((c, i) => ({ c, i })).filter((x) => x.c.kind === 'tab');
      const f = L.f.x;
      // continuous position of the focus among the tab ticks
      let pos = 0;
      for (let k = 0; k < tabCards.length; k++) {
        const i = tabCards[k]!.i;
        const next = tabCards[k + 1]?.i ?? i + 1;
        if (f >= i) pos = k + clamp((f - i) / Math.max(1, next - i), 0, 1) * (k + 1 < tabCards.length ? 1 : 0);
      }
      const tickW = 24;
      const stripW = tabCards.length * tickW + groupGapCount() * 10;
      const focusX = tickX(pos);
      const shift = stripW > avail ? clamp(avail / 2 - focusX, avail - stripW, 0) : 0;
      strip.style.transform = `translate3d(${shift.toFixed(1)}px,0,0)`;
      const ind = strip.querySelector<HTMLElement>('.deck-ind');
      if (ind) ind.style.transform = `translate3d(${(focusX + 4).toFixed(2)}px,0,0)`;
      const fi = Math.round(f);
      const curSpace = L.model.cards[clamp(fi, 0, L.model.cards.length - 1)]?.space?.id ?? '';
      if (strip.dataset.on !== String(fi)) {
        strip.dataset.on = String(fi);
        for (const t of strip.querySelectorAll<HTMLElement>('.deck-tick')) t.classList.toggle('on', Number(t.dataset.i) === fi);
        for (const c of root.querySelectorAll<HTMLElement>('.deck-chip')) c.classList.toggle('on', c.dataset.space === curSpace);
        // the rail's host shows the focused card's site
        const card = L.model.cards[fi];
        const host = root.querySelector<HTMLElement>('.deck-host');
        if (host && card) host.textContent = card.kind === 'tab' ? capsuleLabel(card.tab) : card.kind === 'new' ? 'new tab' : (card.space?.name ?? '');
        const mark = root.querySelector<HTMLElement>('.deck-mark');
        if (mark) mark.dataset.k = card?.key ?? '';
        bump((x) => x + 1);
      }
    }
    void lay;
  };

  const groupGapCount = () => live.current.model.groupStarts.length;
  const tickX = (k: number) => {
    // tick k's x on the strip, with a 10 px gap between spaces
    const L = live.current;
    const tabIdx = L.model.cards.map((c, i) => ({ c, i })).filter((x) => x.c.kind === 'tab');
    const k0 = Math.floor(k);
    const at = (kk: number) => {
      const card = tabIdx[clamp(kk, 0, tabIdx.length - 1)];
      const gaps = card ? L.model.groupStarts.filter((b) => card.i >= b).length : 0;
      return clamp(kk, 0, Math.max(0, tabIdx.length - 1)) * 24 + gaps * 10;
    };
    return lerp(at(k0), at(k0 + 1), k - k0);
  };

  const railWidth = () => Math.max(live.current.surface?.home.w ?? 0, Math.min(940, window.innerWidth - 48));

  // ── mount: the rail on the capsule; thumbnails first, then everything starts together ──
  useLayoutEffect(() => {
    const L = live.current;
    const lay2 = layer.current;
    const cont = railContent.current;
    if (!lay2 || !cont) return;
    L.start = faceStart(s.windowId);
    L.chipsW = cont.querySelector<HTMLElement>('.deck-chips')?.offsetWidth ?? 160;
    L.ctlW = cont.querySelector<HTMLElement>('.cap-extras-in')?.offsetWidth ?? 110;
    const sf = new IslandSurface({
      parent: lay2,
      content: cont,
      from: homeRect(s.windowId),
      className: 'deck-rail',
      onFrame: (x) => railFrame(x, []),
    });
    L.surface = sf;
    const off = onAnchor(s.windowId, () => {
      L.start = faceStart(s.windowId);
      sf.setHome(homeRect(s.windowId));
      setPage(pageRect(s.windowId));
    });
    return () => {
      off();
      L.stop?.();
      L.stop = null;
      sf.destroy();
      L.surface = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // open (and a reopen while leaving: the cards fan out again)
  useEffect(() => {
    const L = live.current;
    let cancelled = false;
    let started = false;
    const go = (map: Map<string, string>) => {
      if (cancelled || started || (L.phase === 'leaving' && L.chosen < 0)) return;
      started = true;
      setThumbs(map);
      const wasLeaving = L.phase === 'leaving';
      L.phase = 'open';
      L.fadeWait = false;
      L.chosen = -1;
      L.chosenKey = '';
      L.after = null;
      L.target = { tab: '', space: '' };
      const a = activeIndex();
      const now = performance.now();
      L.startAt = now;
      if (!wasLeaving) {
        // Prime: the cards are laid out at their first poses at a near-zero opacity for ~6
        // frames, so the compositor rasters their layers while nothing moves. Starting the
        // motion on unrastered layers stalled the compositor and showed as a jump.
        L.primeUntil = now + 100;
        const t0 = L.primeUntil;
        L.f.jump(a);
        const lay = layoutFor(a);
        const activeCard = L.model.cards[a];
        const hasThumb = !!(activeCard?.tab && map.has(activeCard.tab.id));
        const P = L.page;
        L.model.cards.forEach((card, i) => {
          const c = cardLive(card.key);
          c.written = '';
          if (i === a && hasThumb) {
            c.x.jump(P.x); // frame 0: the live page, as its card
            c.y.jump(P.y);
            c.s.jump(1);
            c.hold = t0;
          } else {
            const from = hasThumb ? lay[a]! : lay[i]!;
            c.x.jump(from.x);
            c.y.jump(from.y);
            c.s.jump(from.s);
            c.hold = t0 + (i === a ? 0 : 40 + Math.abs(i - a) * 14);
          }
          c.alpha.jump(1);
          c.fall.jump(0);
        });
        if (!hasThumb || reduced()) {
          L.fade.jump(0);
          L.fade.to(1, SP().fade);
        } else L.fade.jump(1);
      }
      if (wasLeaving) for (const c of L.cards.values()) c.fall.to(0, SP().card); // back into the fan
      L.dp.to(1, SP().card);
      L.rail.to(1, { stiffness: 380, damping: 39 });
      L.surface?.open({ w: railWidth(), h: RAIL_H });
      kick();
    };
    // The capsule answers at once: it starts unrolling into the rail while main captures the
    // current page fresh. The cards start together once the thumbnails are in and decoded.
    if (L.phase === 'wait') {
      L.f.jump(activeIndex()); // the rail's host and ticks show the current tab from frame 0
      L.rail.to(1, { stiffness: 380, damping: 39 });
      L.surface?.open({ w: railWidth(), h: RAIL_H });
      kick();
    }
    const timer = window.setTimeout(() => go(new Map()), 700);
    void query<TabThumb[]>({ type: 'tabs.thumbs' }).then(async (list) => {
      if (cancelled || started) return;
      window.clearTimeout(timer);
      const map = new Map((list ?? []).map((t) => [t.id, t.url]));
      // Put the thumbnails into the (still hidden) cards now and wait until those very elements
      // have decoded: a card must never show its face for a few frames, and a synchronous decode
      // must never stall the first frames of the motion.
      flushSync(() => setThumbs(map));
      const imgs = [...(layer.current?.querySelectorAll<HTMLImageElement>('img.deck-thumb') ?? [])];
      await Promise.race([Promise.all(imgs.map((im) => im.decode().catch(() => undefined))), new Promise((r) => setTimeout(r, 400))]);
      go(map);
    });
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seq]);

  // ── choosing ──
  const choose = useCallback(
    (index: number, after: Command | null = null) => {
      const L = live.current;
      if (L.phase !== 'open') return;
      const card = L.model.cards[index];
      if (!card) return;
      L.phase = 'leaving';
      L.after = after;
      L.chosen = index;
      L.chosenKey = card.key;
      L.activatedAt = performance.now();
      if (card.kind === 'tab' && card.tab) {
        L.target = { tab: card.tab.id, space: card.tab.spaceId };
        if (L.s.activeTabId !== card.tab.id) void send({ type: 'tab.activate', id: card.tab.id });
      } else if (card.kind === 'empty' && card.space) {
        L.target = { tab: '', space: card.space.id };
        void send({ type: 'space.switch', id: card.space.id });
      }
      L.f.to(index, SP().scrub);
      if (deckR6) {
        const now = performance.now();
        L.model.cards.forEach((x, i) => {
          if (i !== index) cardLive(x.key).fallAt = now + 20 + Math.min(Math.abs(i - index), 6) * 22;
        });
      }
      const c = cardLive(card.key);
      const P = L.page;
      const hasThumb = card.kind === 'tab' && !!card.tab && thumbsRef.current.has(card.tab.id);
      if (reduced() || !hasThumb) {
        // nothing true to grow into the page: cross-fade the deck away over the live page (r6:
        // once the chosen tab is the live page, so the old page never shows through the fade)
        if (deckR6 && L.target.tab && L.s.activeTabId !== L.target.tab) L.fadeWait = true;
        else L.fade.to(0, SP().fade);
      } else {
        c.x.to(P.x, SP().grow);
        c.y.to(P.y, SP().grow);
        c.s.to(1, SP().grow);
        c.lift.to(0);
      }
      L.dp.to(0, SP().fade);
      L.rail.to(0, { stiffness: 1100, damping: 66 });
      L.surface?.close();
      kick();
    },
    [kick],
  );
  const thumbsRef = useRef(thumbs);
  thumbsRef.current = thumbs;

  /** Back to the page you came from, the same way (Esc, the desk, the shortcut again). */
  const back = useCallback(
    (after: Command | null = null) => {
      const L = live.current;
      if (L.phase === 'wait') {
        // closed before the cards came: the rail folds back into the capsule, nothing else drew
        L.phase = 'leaving';
        L.chosen = -1;
        L.chosenKey = '';
        L.after = after;
        L.target = { tab: '', space: '' };
        L.fade.jump(0);
        L.rail.to(0, { stiffness: 1100, damping: 66 });
        L.surface?.close();
        kick();
        return;
      }
      const i = L.model.cards.findIndex((c) => c.kind === 'tab' && c.tab?.id === L.s.activeTabId);
      if (i >= 0) choose(i, after);
      else {
        // no current tab (an empty space): fade the deck off the page
        L.phase = 'open';
        choose(Math.max(0, activeIndex()), after);
      }
    },
    [choose, activeIndex, kick],
  );

  const lastClose = useRef(closeReq);
  useEffect(() => {
    if (closeReq === lastClose.current) return;
    lastClose.current = closeReq;
    back();
  }, [closeReq, back]);

  const activate = (index: number) => {
    const L = live.current;
    const card = L.model.cards[index];
    if (!card) return;
    if (card.kind === 'new') return back({ type: 'tab.new' });
    choose(index);
  };

  // ── input: keys, wheel, drag ──
  useEffect(() => {
    const L = live.current;
    const onKey = (e: KeyboardEvent) => {
      if (L.phase !== 'open') return;
      const n = L.model.cards.length;
      const cur = clamp(Math.round(L.f.target), 0, n - 1);
      L.keyboard = true;
      if (e.key === 'Escape') {
        // main normally takes Esc first (island:close {released:false}); this is the same request
        e.preventDefault();
        back();
        return;
      }
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        const to = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : clamp(cur + (e.key === 'ArrowRight' ? 1 : -1), 0, n - 1);
        L.f.to(to, SP().scrub);
        kick();
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        activate(cur);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        const card = L.model.cards[cur];
        if (card?.kind === 'tab' && card.tab) {
          e.preventDefault();
          void send({ type: 'tab.close', id: card.tab.id });
        }
      }
    };
    const onWheel = (e: WheelEvent) => {
      if (L.phase !== 'open') return;
      e.preventDefault();
      const n = L.model.cards.length;
      const dv = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) / 90;
      if (deckR6) {
        // UIScrollView's rubber band past either end: the farther you push, the less it gives
        if (!L.wheelOn) L.wheelRaw = L.f.target;
        L.wheelOn = true;
        const max = n - 1;
        L.wheelRaw = clamp(L.wheelRaw + dv, -3, max + 3);
        const r = L.wheelRaw;
        const t = r < 0 ? -rubberBand(-r, 0.9) : r > max ? max + rubberBand(r - max, 0.9) : r;
        L.f.to(t, { stiffness: 520, damping: 46 });
      } else L.f.to(clamp(L.f.target + dv, -0.3, n - 0.7), { stiffness: 520, damping: 46 });
      window.clearTimeout(L.wheelT);
      L.wheelT = window.setTimeout(() => {
        L.wheelOn = false;
        L.f.to(clamp(Math.round(L.f.target), 0, n - 1), SP().scrub);
        kick();
      }, 130);
      kick();
    };
    const onMove = () => {
      L.keyboard = false;
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointermove', onMove, { passive: true });
    const el = layer.current;
    el?.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointermove', onMove);
      el?.removeEventListener('wheel', onWheel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kick]);

  const onPointerDown = (e: React.PointerEvent) => {
    const L = live.current;
    if (L.phase !== 'open' || e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return;
    const cardEl = (e.target as HTMLElement).closest<HTMLElement>('[data-card]');
    L.drag = { x0: e.clientX, f0: L.f.x, moved: false, samples: [{ t: performance.now(), y: L.f.x }], key: cardEl?.dataset.card ?? null, id: e.pointerId };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (cardEl) cardLive(cardEl.dataset.card!).press.to(1, SP().lift);
    kick();
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const L = live.current;
    const d = L.drag;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x0;
    if (!d.moved && Math.abs(dx) > 4) {
      d.moved = true;
      if (d.key) cardLive(d.key).press.to(0, SP().lift);
    }
    if (d.moved) {
      const f = dragFocus(d.f0, dx, metricsRef.current.step, L.model.cards.length);
      L.f.jump(f);
      d.samples.push({ t: performance.now(), y: f });
      if (d.samples.length > 8) d.samples.shift();
      kick();
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const L = live.current;
    const d = L.drag;
    if (!d || d.id !== e.pointerId) return;
    L.drag = null;
    if (d.key) cardLive(d.key).press.to(0, SP().lift);
    if (!d.moved) {
      if (d.key) {
        const i = L.model.cards.findIndex((c) => c.key === d.key);
        if (i >= 0) activate(i);
      } else back(); // the desk: back to the page
      kick();
      return;
    }
    const v = reduced() ? 0 : releaseVelocity(d.samples);
    const to = deckR6
      ? clamp(Math.round(L.f.x + projectDistance(clamp(v, -40, 40), DECELERATION.normal)), 0, Math.max(0, L.model.cards.length - 1))
      : projectFocus(L.f.x, v, L.model.cards.length);
    L.f.v = v;
    L.f.to(to, SP().scrub);
    kick();
  };

  const hover = (key: string, on: boolean) => {
    const L = live.current;
    if (L.phase !== 'open') return;
    cardLive(key).lift.to(on ? 1 : 0, SP().lift);
    kick();
  };

  useLayoutEffect(() => {
    kick();
  });

  // ── render ──
  const activeTab = s.tabs.find((t) => t.id === s.activeTabId) ?? null;
  const guardCount = activeTab ? (s.guard.tabs[activeTab.id]?.trackers ?? 0) : 0;
  const tabCards = model.cards.map((c, i) => ({ c, i })).filter((x) => x.c.kind === 'tab');
  const focusIdx = clamp(Math.round(live.current.f.target), 0, model.cards.length - 1);
  const focusCard = model.cards[focusIdx];

  return (
    <div className="deck-layer" ref={layer} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
      role="dialog" aria-modal="true" aria-label="Tabs and spaces">
      <div className="deck-desk" ref={desk} style={{ left: page.x, top: page.y, width: page.w, height: page.h }} />
      <div className="deck-cards" ref={cardsEl} style={{ '--k': 1 } as React.CSSProperties}>
        {presence.map(({ item: card, p }) => (
          <Card
            key={card.key}
            card={card}
            page={page}
            sn={metrics.sn}
            thumb={card.tab ? thumbs.get(card.tab.id) : undefined}
            exiting={p === 'exit'}
            focused={card === focusCard}
            ring={live.current.keyboard && card === focusCard}
            bind={(el) => {
              const c = cardLive(card.key);
              c.el = el;
              c.written = '';
              c.z = -1;
              c.shown = !!el && el.style.visibility !== 'hidden';
            }}
            onHover={(on) => hover(card.key, on)}
            onClose={() => card.tab && void send({ type: 'tab.close', id: card.tab.id })}
          />
        ))}
      </div>
      {model.groups.map((g) => (
        <div className="deck-label" key={g.space.id} data-first={g.first} aria-hidden="true">
          <Icon name="spaces" /><span>{g.space.name}</span><i>{NUM(g.count)}</i>
        </div>
      ))}
      <div className="deck-cap" ref={capEl} aria-live="polite">
        <div className="t1"><span className="n" /><span className="tt" /></div>
        <div className="t2"><span className="hh" /><span className="aw" /></div>
      </div>

      {/* the rail: the capsule unrolled sideways */}
      <div className="isl-content deck-rail-content" ref={railContent}>
        <span className="deck-mark" aria-hidden="true">
          {focusCard?.kind === 'tab' ? (
            <SiteMark favicon={focusCard.tab?.favicon ?? null} url={focusCard.tab?.url ?? ''} label={capsuleLabel(focusCard.tab)} />
          ) : (
            <SiteMark favicon={activeTab?.favicon ?? null} url={activeTab?.url ?? ''} label={capsuleLabel(activeTab)} />
          )}
        </span>
        <span className="deck-host isl-host">{capsuleLabel(activeTab)}</span>
        <div className="deck-chips" role="tablist" aria-label="Spaces">
          {model.groups.map((g) => (
            <button key={g.space.id} className="deck-chip isl-ctl isl-focus" data-space={g.space.id} role="tab"
              aria-selected={focusCard?.space?.id === g.space.id}
              onClick={() => {
                const L = live.current;
                const i = L.model.cards.findIndex((c) => c.space?.id === g.space.id);
                if (i >= 0) {
                  L.f.to(i, SP().scrub);
                  kick();
                }
              }}>
              {g.space.name} <i>{g.count}</i>
            </button>
          ))}
        </div>
        <div className="deck-ticks" aria-hidden="true">
          <div className="deck-strip" ref={ticksEl}>
            {tabCards.map(({ c, i }, k) => (
              <button key={c.key} className="deck-tick" data-i={i} tabIndex={-1}
                style={{ left: k * 24 + model.groupStarts.filter((b) => i >= b).length * 10 }}
                onClick={() => {
                  live.current.f.to(i, SP().scrub);
                  kick();
                }}>
                {NUM(c.no)}
              </button>
            ))}
            <i className="deck-ind" />
          </div>
        </div>
        <CapsuleRight className="deck-right" count={guardCount} maximized={s.ui.maximized} live />
      </div>
    </div>
  );
}

function fillCaption(el: HTMLElement, c: CardModel) {
  const set = (sel: string, v: string) => {
    const x = el.querySelector(sel);
    if (x) x.textContent = v;
  };
  if (c.kind === 'tab' && c.tab) {
    set('.n', NUM(c.no));
    set('.tt', c.tab.title || capsuleLabel(c.tab));
    set('.hh', capsuleLabel(c.tab));
    set('.aw', [c.space?.name, c.tab.sleeping ? 'asleep' : c.tab.loading ? 'loading' : c.tab.audible ? 'playing' : ''].filter(Boolean).join(' · '));
  } else if (c.kind === 'new') {
    set('.n', '+');
    set('.tt', 'New tab');
    set('.hh', c.space ? `in ${c.space.name}` : '');
    set('.aw', '');
  } else {
    set('.n', '');
    set('.tt', `No tabs in ${c.space?.name ?? 'this space'}`);
    set('.hh', 'Open the space');
    set('.aw', '');
  }
}

function Card({
  card,
  page,
  sn,
  thumb,
  exiting,
  focused,
  ring,
  bind,
  onHover,
  onClose,
}: {
  card: CardModel;
  page: Rect;
  sn: number;
  thumb: string | undefined;
  exiting: boolean;
  focused: boolean;
  ring: boolean;
  bind: (el: HTMLDivElement | null) => void;
  onHover: (on: boolean) => void;
  onClose: () => void;
}) {
  const t = card.tab;
  const label = card.kind === 'tab' ? capsuleLabel(t) : card.kind === 'new' ? 'New tab' : (card.space?.name ?? '');
  return (
    <div
      className={`deck-card deck-card--${card.kind}${focused ? ' is-focus' : ''}${ring ? ' is-ring' : ''}`}
      data-card={exiting ? undefined : card.key}
      ref={bind}
      style={{ width: page.w * sn, height: page.h * sn }}
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => onHover(false)}
      aria-hidden={exiting || undefined}
    >
      <div className="deck-shadow" />
      <div className="deck-clip">
        {/* the face: shown until the thumbnail has decoded (never a grey box) */}
        <div className="deck-face">
          {card.kind === 'tab' ? (
            <>
              <SiteMark favicon={t?.favicon ?? null} url={t?.url ?? ''} label={label} size={64} />
              <span className="deck-face-host">{label}</span>
              {t?.title && <span className="deck-face-title">{t.title}</span>}
            </>
          ) : card.kind === 'new' ? (
            <>
              <span className="deck-face-plus"><Icon name="plus" /></span>
              <span className="deck-face-host">New tab</span>
              {card.space && <span className="deck-face-title">in {card.space.name}</span>}
            </>
          ) : (
            <>
              <span className="deck-face-plus"><Icon name="spaces" /></span>
              <span className="deck-face-host">No tabs in {card.space?.name}</span>
              <span className="deck-face-title">Open the space</span>
            </>
          )}
        </div>
        {thumb && <img className="deck-thumb" src={thumb} alt="" draggable={false} decoding="async" />}
        <div className="deck-shade" />
        <div className="deck-rim" />
      </div>
      {(card.kind === 'tab' || card.kind === 'new') && (
        <div className="deck-tag">
          <b>{card.kind === 'tab' ? NUM(card.no) : '+'}</b>
          {card.kind === 'tab' && <SiteMark favicon={t?.favicon ?? null} url={t?.url ?? ''} label={label} size={32} />}
          {t?.sleeping && <span className="deck-zz"><Icon name="sleep" /></span>}
          {card.kind === 'tab' && (
            <button className="deck-close isl-focus" aria-label={`Close ${label}`} tabIndex={-1}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => { e.stopPropagation(); onClose(); }}>
              <Icon name="close" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
