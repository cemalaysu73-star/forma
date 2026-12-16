// Screenshot composition: background, padding, radius, shadow, FORMA's frame, annotations
// and redactions, drawn into one raster. The preview and the export use this same code,
// so a redaction in the preview is a solid fill in the file: nothing survives under it.

export type ShadowKind = 'none' | 'soft' | 'deep';
export type FrameKind = 'none' | 'dark' | 'light';
export type ShapeKind = 'box' | 'arrow' | 'redact';

export interface ComposeOpts {
  /** '#RRGGBB' or null for transparent. */
  bg: string | null;
  padding: number; // CSS px
  radius: number; // CSS px
  shadow: ShadowKind;
  frame: FrameKind;
  host: string;
}

/** In image pixels of the original shot. */
export interface Shape {
  kind: ShapeKind;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  color: string;
}

export interface Layout {
  W: number;
  H: number;
  /** Image top-left inside the composite. */
  ix: number;
  iy: number;
  /** Frame rectangle, when drawn. */
  frame: { x: number; y: number; w: number; h: number; bar: number; inset: number } | null;
  k: number;
}

const BAR = 36;
const INSET = 6;

export function layout(shot: { width: number; height: number; scale: number }, o: ComposeOpts): Layout {
  const k = shot.scale || 1;
  const p = Math.round(o.padding * k);
  let ix = p;
  let iy = p;
  let cw = shot.width;
  let ch = shot.height;
  let frame: Layout['frame'] = null;
  if (o.frame !== 'none') {
    const bar = Math.round(BAR * k);
    const inset = Math.round(INSET * k);
    frame = { x: p, y: p, w: shot.width + inset * 2, h: shot.height + bar + inset, bar, inset };
    ix = p + inset;
    iy = p + bar;
    cw = frame.w;
    ch = frame.h;
  }
  return { W: cw + p * 2, H: ch + p * 2, ix, iy, frame, k };
}

/** FORMA's own frame colours, from tokens.css (dark and light --chrome, --raised, --ink-2, --accent). */
const FRAME = {
  dark: { chrome: '#151616', pill: '#1c1d1d', text: '#a2a5a3', mark: '#c5d8b7', line: 'rgba(241, 241, 238, 0.075)' },
  light: { chrome: '#efefea', pill: '#ffffff', text: '#5d605a', mark: '#476442', line: 'rgba(32, 33, 31, 0.08)' },
};
/** Solid redaction fill: the dark canvas token. */
export const REDACT = '#101111';
const MARK = 'M2 14V3a1 1 0 0 1 1-1 11 11 0 0 1 11 11 1 1 0 0 1-1 1H2Z';

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, Math.max(0, Math.min(r, w / 2, h / 2)));
}

export interface RenderExtras {
  draft?: Shape | null;
  selected?: number;
  /** Preview only: a checkerboard under transparent areas. */
  checker?: [string, string];
  /** Preview only: selection ring colour. */
  ring?: string;
}

/**
 * Draws the composite at `out` canvas pixels per composite pixel (1 = full resolution).
 * The canvas must already be sized to round(W * out) × round(H * out).
 */
export function render(
  ctx: CanvasRenderingContext2D,
  img: CanvasImageSource,
  shot: { width: number; height: number; scale: number },
  o: ComposeOpts,
  shapes: Shape[],
  out: number,
  x: RenderExtras = {},
): Layout {
  const L = layout(shot, o);
  const { k } = L;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.setTransform(out, 0, 0, out, 0, 0);
  ctx.imageSmoothingQuality = 'high';

  if (!o.bg && x.checker) {
    const sq = 8 / out;
    ctx.fillStyle = x.checker[0];
    ctx.fillRect(0, 0, L.W, L.H);
    ctx.fillStyle = x.checker[1];
    for (let yy = 0; yy < L.H; yy += sq) for (let xx = (Math.round(yy / sq) % 2) * sq; xx < L.W; xx += sq * 2) ctx.fillRect(xx, yy, sq, sq);
  }
  if (o.bg) {
    ctx.fillStyle = o.bg;
    ctx.fillRect(0, 0, L.W, L.H);
  }

  const radius = o.radius * k;
  const box = L.frame
    ? { x: L.frame.x, y: L.frame.y, w: L.frame.w, h: L.frame.h, r: radius + L.frame.inset }
    : { x: L.ix, y: L.iy, w: shot.width, h: shot.height, r: radius };

  // Shadow: canvas shadow sizes ignore the transform, so they are scaled by `out` here.
  const shadows: [number, number, string][] =
    o.shadow === 'soft'
      ? [[32, 12, 'rgba(0, 0, 0, 0.26)']]
      : o.shadow === 'deep'
        ? [[64, 24, 'rgba(0, 0, 0, 0.45)'], [8, 2, 'rgba(0, 0, 0, 0.22)']]
        : [];
  for (const [blur, dy, color] of shadows) {
    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = blur * k * out;
    ctx.shadowOffsetY = dy * k * out;
    ctx.fillStyle = L.frame ? FRAME[o.frame as 'dark' | 'light'].chrome : '#000';
    rr(ctx, box.x, box.y, box.w, box.h, box.r);
    ctx.fill();
    ctx.restore();
  }

  if (L.frame) {
    const f = L.frame;
    const c = FRAME[o.frame as 'dark' | 'light'];
    ctx.fillStyle = c.chrome;
    rr(ctx, f.x, f.y, f.w, f.h, box.r);
    ctx.fill();
    // The mark, 14 css px, at the bar's left.
    const ms = 14 * k;
    ctx.save();
    ctx.translate(f.x + 14 * k, f.y + (f.bar - ms) / 2);
    ctx.scale(ms / 16, ms / 16);
    ctx.fillStyle = c.mark;
    ctx.fill(new Path2D(MARK));
    ctx.restore();
    // Address pill with the host, centred on the bar.
    const pw = Math.min(360 * k, f.w * 0.5);
    const ph = 22 * k;
    const px = f.x + (f.w - pw) / 2;
    const py = f.y + (f.bar - ph) / 2;
    ctx.fillStyle = c.pill;
    rr(ctx, px, py, pw, ph, 6 * k);
    ctx.fill();
    ctx.fillStyle = c.text;
    ctx.font = `500 ${12 * k}px Geist, "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const host = o.host.length > 48 ? `${o.host.slice(0, 47)}…` : o.host;
    ctx.fillText(host, px + pw / 2, py + ph / 2 + 0.5 * k, pw - 16 * k);
  }

  // The shot itself, clipped to its corners; annotations share the clip.
  ctx.save();
  rr(ctx, L.ix, L.iy, shot.width, shot.height, radius);
  ctx.clip();
  ctx.drawImage(img, L.ix, L.iy, shot.width, shot.height);
  ctx.translate(L.ix, L.iy);
  const all = x.draft ? [...shapes, x.draft] : shapes;
  all.forEach((s, i) => drawShape(ctx, s, k, i === x.selected ? x.ring : undefined));
  ctx.restore();
  ctx.restore();
  return L;
}

function drawShape(ctx: CanvasRenderingContext2D, s: Shape, k: number, ring?: string) {
  const x = Math.min(s.x0, s.x1);
  const y = Math.min(s.y0, s.y1);
  const w = Math.abs(s.x1 - s.x0);
  const h = Math.abs(s.y1 - s.y0);
  const lw = Math.max(2, 3 * k);
  if (s.kind === 'redact') {
    ctx.fillStyle = REDACT;
    ctx.fillRect(x, y, w, h);
  } else if (s.kind === 'box') {
    ctx.strokeStyle = s.color;
    ctx.lineWidth = lw;
    ctx.lineJoin = 'round';
    rr(ctx, x, y, w, h, 4 * k);
    ctx.stroke();
  } else {
    const len = Math.hypot(s.x1 - s.x0, s.y1 - s.y0);
    if (len < 1) return;
    const ang = Math.atan2(s.y1 - s.y0, s.x1 - s.x0);
    const head = Math.min(len * 0.6, 16 * k);
    const spread = 0.5;
    ctx.strokeStyle = s.color;
    ctx.fillStyle = s.color;
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(s.x0, s.y0);
    ctx.lineTo(s.x1 - Math.cos(ang) * head * 0.6, s.y1 - Math.sin(ang) * head * 0.6);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(s.x1, s.y1);
    ctx.lineTo(s.x1 - Math.cos(ang - spread) * head, s.y1 - Math.sin(ang - spread) * head);
    ctx.lineTo(s.x1 - Math.cos(ang + spread) * head, s.y1 - Math.sin(ang + spread) * head);
    ctx.closePath();
    ctx.lineJoin = 'round';
    ctx.lineWidth = lw * 0.6;
    ctx.fill();
    ctx.stroke();
  }
  if (ring) {
    ctx.save();
    ctx.strokeStyle = ring;
    ctx.lineWidth = Math.max(1, 1.5 * k);
    ctx.setLineDash([4 * k, 3 * k]);
    const pad = 4 * k;
    ctx.strokeRect(x - pad, y - pad, w + pad * 2, h + pad * 2);
    ctx.restore();
  }
}

/** Index of the topmost shape under an image-space point, or -1. `tol` in image px. */
export function hitShape(shapes: Shape[], px: number, py: number, tol: number): number {
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i]!;
    if (s.kind === 'arrow') {
      const dx = s.x1 - s.x0;
      const dy = s.y1 - s.y0;
      const l2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((px - s.x0) * dx + (py - s.y0) * dy) / l2));
      if (Math.hypot(px - (s.x0 + t * dx), py - (s.y0 + t * dy)) <= tol) return i;
    } else {
      const x = Math.min(s.x0, s.x1) - tol;
      const y = Math.min(s.y0, s.y1) - tol;
      if (px >= x && py >= y && px <= Math.max(s.x0, s.x1) + tol && py <= Math.max(s.y0, s.y1) + tol) return i;
    }
  }
  return -1;
}
