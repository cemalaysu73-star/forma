// IslandSurface: the one way an overlay surface (palette, deck rail, shield, inspector) grows out
// of the capsule (r5, Ada docked at the top). See notes/r5-surfaces.md "IslandSurface API".
//
// - Frame 0 is the chrome capsule's rect exactly (the hand-off is invisible).
// - open(target): width leads (ISLAND.width), the height grows downward (ISLAND.height).
// - Rows are revealed by geometry: `reveal(top, h)` is how much of a row the body covers (eased),
//   and the content layer is clipped to the body, so nothing shows outside the object.
// - close(): mirrored. Sinks first (ISLAND.sink); narrows (ISLAND.narrow) within 110 px of the capsule.
//   `onClosed` fires once the body is back on the capsule and at rest: release the overlay then.
// - Interruptible: open() during a close (or close() during an open) retargets with velocity kept.
// - Reduced motion: geometry jumps; only the surface's opacity changes.
//
// Transform-only: the body is the 9-slice in body.ts; the content layer moves by clip-path and the
// rows by transform/opacity written by the caller in `onFrame`.

import { onFrame, reduced } from '../lib/motion';
import { Spring } from '../lib/spring';
import { IslandBody, ISLAND_R } from './body';
import { IslandGeometry, clamp, smooth, revealFraction, insideFraction, type Rect, type Target } from './geometry';
import { ISLAND, R6, type IslandSprings } from './springs';

export type { Rect, Target } from './geometry';

export interface IslandSurfaceOptions {
  /** Where the surface draws: a positioned element covering the window (window CSS px). */
  parent: HTMLElement;
  /** The chrome capsule's rect (from lib/anchor `capsuleFor(windowId)`). */
  from: Rect;
  /**
   * Optional content element you already render (e.g. a React ref, class `isl-content`). The body is
   * inserted just before it, in its parent, and the content is clipped to the body. Without it the
   * surface makes its own root and content layer inside `parent`.
   */
  content?: HTMLDivElement;
  /** Extra class on the surface root (e.g. 'pal-surface'). */
  className?: string;
  /** Called every frame after the body moved: position and reveal your rows here. */
  onFrame?: (s: IslandSurface) => void;
  /** Called once when a close has finished (body on the capsule, at rest, or faded under reduced motion). */
  onClosed?: () => void;
  /**
   * r6: the body uses the R6 springs, and the height waits `heightDelay` seconds (default 0.05)
   * so the width visibly leads.
   */
  r6?: boolean;
  heightDelay?: number;
}

export class IslandSurface {
  /** Root: holds the body and, above it, the content layer. */
  readonly root: HTMLDivElement;
  readonly body: IslandBody;
  /** Put rows here. Clipped to the body's current shape. */
  readonly content: HTMLDivElement;
  readonly geo: IslandGeometry;
  private opts: IslandSurfaceOptions;
  private target: Target;
  private stop: (() => void) | null = null;
  private fade: Spring;
  /** The spring set this surface moves on (r5 ISLAND or R6). */
  readonly sp: IslandSprings;
  private closedFired = false;
  private writtenClip = '';
  private writtenOpacity = '';
  private destroyed = false;
  private ownRoot = true;
  /** Over the capsule the body is open (a hole) and the chrome's own capsule shows through; a
   *  cover in the body's material fades over it as the body grows (see draw()). */
  private coverBox: HTMLDivElement;
  private coverEl: HTMLDivElement;
  private coverV = 0;
  private writtenHole = '';
  private writtenCover = '';
  private writtenCoverClip = '';
  private bodyHidden = false;

  constructor(opts: IslandSurfaceOptions) {
    this.opts = opts;
    this.sp = opts.r6 ? R6 : ISLAND;
    this.fade = new Spring(1, this.sp.fade, 0.002);
    if (opts.content) {
      // The caller renders the content (React): the body goes just before it, in the same parent.
      const host = opts.content.parentElement ?? opts.parent;
      this.root = host as HTMLDivElement;
      this.ownRoot = false;
      this.body = new IslandBody(host, opts.className ? `${opts.className}-body` : '');
      host.insertBefore(this.body.el, opts.content);
      this.content = opts.content;
      this.coverBox = document.createElement('div');
      host.insertBefore(this.coverBox, opts.content);
    } else {
      const root = document.createElement('div');
      root.className = `isl-surface ${opts.className ?? ''}`.trim();
      opts.parent.appendChild(root);
      this.root = root;
      this.body = new IslandBody(root);
      this.coverBox = document.createElement('div');
      root.appendChild(this.coverBox);
      const content = document.createElement('div');
      content.className = 'isl-content';
      root.appendChild(content);
      this.content = content;
    }
    this.coverBox.className = 'isl-cover-box';
    this.coverEl = document.createElement('div');
    this.coverEl.className = 'isl-cover';
    this.coverBox.appendChild(this.coverEl);
    this.geo = new IslandGeometry(opts.from, this.sp);
    this.target = { w: opts.from.w, h: opts.from.h };
    this.draw(); // frame 0: exactly the capsule
  }

  /** The body's last drawn rect (pixel-snapped). */
  get rect(): Rect {
    return this.body.rect;
  }

  /**
   * 0 while the body sits on the capsule (the chrome's capsule shows through it, pixel for
   * pixel), 1 once it has grown ~36 px: the surface's own row content fades in by this, over the
   * chrome capsule's content, which the cover hides at the same rate.
   */
  get cover(): number {
    return this.coverV;
  }

  get phase() {
    return this.geo.phase;
  }

  /** The capsule's rect the surface opened from and closes to. */
  get home(): Rect {
    return this.geo.home;
  }

  /** 0 at the capsule height, 1 at the current target height. */
  get progress(): number {
    return this.geo.heightProgress(this.target.h);
  }

  /** How far the width has travelled toward the target (0..1), for rows that wait for the width. */
  get widthProgress(): number {
    const d = this.target.w - this.geo.home.w;
    return d > 0 ? Math.max(0, Math.min(1, (this.geo.w.x - this.geo.home.w) / d)) : 1;
  }

  /** Open from the capsule (or retarget an open/closing surface). */
  open(target: Target): void {
    this.target = { ...target };
    this.closedFired = false;
    if (reduced()) {
      const t = this.resolve(target);
      this.geo.jump(t);
      this.geo.phase = 'open';
      if (this.fade.x >= 0.999) this.fade.jump(0);
      this.fade.to(1, this.sp.fade);
    } else {
      this.fade.jump(1);
      this.geo.open(target, this.opts.r6 ? (this.opts.heightDelay ?? 0.05) : 0);
    }
    this.kick();
  }

  /** Change the target size while open (content changed). Same springs, velocity kept. */
  morph(target: Partial<Target>): void {
    if (this.geo.phase === 'closing' || this.geo.phase === 'closed') return;
    this.open({ ...this.target, ...target });
  }

  /** Close mirrored; `onClosed` fires when done. */
  close(): void {
    if (this.geo.phase === 'closed' && !this.stop) {
      this.fireClosed();
      return;
    }
    if (reduced()) {
      this.geo.phase = 'closing';
      this.fade.to(0, this.sp.fade);
    } else {
      this.geo.close();
    }
    this.kick();
  }

  /** The capsule moved under an open surface (window resize). */
  setHome(r: Rect): void {
    this.geo.setHome(r);
    if (this.geo.phase === 'open' || this.geo.phase === 'opening') this.geo.open(this.target);
    this.kick();
  }

  /** Reveal by geometry: eased visibility of a row [top, top+height] in window px. */
  reveal(top: number, height: number): number {
    const r = this.body.rect;
    return revealFraction(top, height, r.y, r.h);
  }

  /** Raw fraction of a row inside the body (body.inside()). */
  inside(top: number, height: number): number {
    const r = this.body.rect;
    return insideFraction(top, height, r.y, r.h);
  }

  destroy(): void {
    this.destroyed = true;
    this.stop?.();
    this.stop = null;
    if (this.ownRoot) this.root.remove();
    else {
      this.body.destroy();
      this.coverBox.remove();
      this.content.style.clipPath = '';
      this.content.style.opacity = '';
    }
  }

  private resolve(t: Target): Rect {
    const home = this.geo.home;
    const cx = t.cx ?? home.x + home.w / 2;
    return { x: cx - t.w / 2, y: t.y ?? home.y, w: t.w, h: t.h };
  }

  private kick(): void {
    if (this.stop || this.destroyed) return;
    this.stop = onFrame((dt) => {
      const a = this.geo.step(dt);
      const b = this.fade.step(dt);
      if (reduced() && this.geo.phase === 'closing' && !b && this.fade.x <= 0.002) {
        this.geo.jump(this.geo.home);
        this.geo.phase = 'closed';
      }
      this.draw();
      const moving = a || b;
      if (!moving) {
        this.stop = null;
        if (this.geo.phase === 'closed') this.fireClosed();
      }
      return moving;
    });
  }

  private drawCover(growPx: number): void {
    // Opening: the cover rises over the first 36 px of growth. Closing: it stays up until the last
    // 14 px (the body crosses those in a frame or two, sinking into the capsule), so the body's edge
    // and the capsule's never show as two outlines.
    const zone = this.geo.phase === 'closing' ? 14 : 36;
    const c = smooth(clamp(growPx / zone, 0, 1));
    this.coverV = c;
    const d = window.devicePixelRatio || 1;
    const hm = this.geo.home;
    const sn = (v: number) => Math.round(v * d) / d;
    const hx = sn(hm.x), hy = sn(hm.y), hw = sn(hm.x + hm.w) - hx, hh = sn(hm.y + hm.h) - hy;
    // On the capsule exactly: draw nothing at all (the chrome capsule is the frame).
    const hide = growPx < 0.5;
    if (hide !== this.bodyHidden) {
      this.bodyHidden = hide;
      this.body.el.style.visibility = hide ? 'hidden' : '';
      this.coverBox.style.visibility = hide ? 'hidden' : '';
    }
    const R = Math.min(ISLAND_R, hh / 2);
    const hole =
      c >= 0.999 || hide
        ? 'none'
        : `path(evenodd, "M0 0H${window.innerWidth}V${window.innerHeight}H0Z M${hx + R} ${hy}H${hx + hw - R}A${R} ${R} 0 0 1 ${hx + hw} ${hy + R}V${hy + hh - R}A${R} ${R} 0 0 1 ${hx + hw - R} ${hy + hh}H${hx + R}A${R} ${R} 0 0 1 ${hx} ${hy + hh - R}V${hy + R}A${R} ${R} 0 0 1 ${hx + R} ${hy}Z")`;
    if (hole !== this.writtenHole) {
      this.writtenHole = hole;
      this.body.el.style.clipPath = hole === 'none' ? '' : hole;
    }
    const cv = c >= 0.999 || hide ? 'none' : `${hx},${hy},${hw},${hh},${c.toFixed(3)}`;
    if (cv !== this.writtenCover) {
      this.writtenCover = cv;
      const st = this.coverEl.style;
      if (cv === 'none') st.display = 'none';
      else {
        st.display = '';
        st.transform = `translate(${hx}px,${hy}px)`;
        st.width = `${hw}px`;
        st.height = `${hh}px`;
        st.opacity = c.toFixed(3);
      }
    }
    if (cv !== 'none') {
      // the cover is clipped to the body's shape (its corners follow the body's)
      const b = this.body.rect;
      const clip = `inset(${b.y}px ${window.innerWidth - (b.x + b.w)}px ${window.innerHeight - (b.y + b.h)}px ${b.x}px round ${ISLAND_R}px)`;
      if (clip !== this.writtenCoverClip) {
        this.writtenCoverClip = clip;
        this.coverBox.style.clipPath = clip;
      }
    }
  }

  private fireClosed(): void {
    if (this.closedFired) return;
    this.closedFired = true;
    this.opts.onClosed?.();
  }

  private draw(): void {
    const r = this.geo.rect;
    this.body.set(r.x, r.y, r.w, r.h);
    // The chrome capsule carries its own resting shadow: on the capsule the body adds none, and
    // its own soft shadow grows in over the first 40 px of growth (so frame 0 is the capsule).
    const hm = this.geo.home;
    const growPx = Math.max(r.w - hm.w, r.h - hm.h, Math.abs(r.x + r.w / 2 - (hm.x + hm.w / 2)) * 2, 0);
    this.body.shadow(smooth(clamp(growPx / 40, 0, 1)));
    this.drawCover(growPx);
    const b = this.body.rect;
    // The content is clipped to the body (1 px inside the machined edge), corners included.
    const W = window.innerWidth;
    const H = window.innerHeight;
    const clip = `inset(${b.y + 1}px ${W - (b.x + b.w) + 1}px ${H - (b.y + b.h) + 1}px ${b.x + 1}px round ${ISLAND_R - 1}px)`;
    if (clip !== this.writtenClip) {
      this.writtenClip = clip;
      this.content.style.clipPath = clip;
    }
    const o = this.fade.x >= 0.999 ? '' : Math.max(0, this.fade.x).toFixed(3);
    if (o !== this.writtenOpacity) {
      this.writtenOpacity = o;
      if (this.ownRoot) this.root.style.opacity = o;
      else {
        this.body.el.style.opacity = o;
        this.content.style.opacity = o;
      }
    }
    this.opts.onFrame?.(this);
  }
}
