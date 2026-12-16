// The only code Studio ever runs inside a page. It runs in a fixed isolated world (never
// the page's main world), only while the user has a Studio tool active, and only reads:
// the element under a point, its computed box and type, or the scroll offset. The page
// cannot see the world's globals, so the locked selection is invisible to it.
//
// `probe` is serialised with Function.prototype.toString, so it must stay self-contained:
// no imports, no outer variables, plain ES2023.

import type { WebContents } from 'electron';

/** Fixed isolated world id for Studio (Electron reserves 0 for the main world, 999 for its own). */
export const STUDIO_WORLD = 1717;

export type ProbeOp = 'at' | 'lock' | 'self' | 'parent' | 'child' | 'next' | 'prev' | 'release' | 'scroll';

/* eslint-disable */
function probe(op: string, x: number, y: number): unknown {
  const W = window as unknown as { __formaStudio?: { sel: Element | null; ctx: CanvasRenderingContext2D | null; avail: Map<string, boolean> } };
  const S = W.__formaStudio || (W.__formaStudio = { sel: null, ctx: null, avail: new Map() });

  if (op === 'scroll') return [window.scrollX, window.scrollY];
  if (op === 'release') {
    S.sel = null;
    return null;
  }

  const at = (px: number, py: number): Element | null => {
    let el = document.elementFromPoint(px, py);
    // Open shadow roots: keep descending to the innermost element under the point.
    for (let i = 0; el && el.shadowRoot && i < 16; i++) {
      const inner = el.shadowRoot.elementFromPoint(px, py);
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  };
  const parentOf = (el: Element): Element | null => {
    if (el.parentElement) return el.parentElement;
    const root = el.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  };

  let el: Element | null = null;
  if (op === 'at' || op === 'lock') {
    el = at(x, y);
    if (op === 'lock') S.sel = el;
  } else if (S.sel && S.sel.isConnected) {
    const cur: Element = S.sel;
    if (op === 'parent') el = parentOf(cur);
    else if (op === 'child') el = cur.firstElementChild;
    else if (op === 'next') el = cur.nextElementSibling;
    else if (op === 'prev') el = cur.previousElementSibling;
    if (!el) el = cur;
    S.sel = el;
  }
  if (!el) return null;

  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  const n = (v: string) => Number.parseFloat(v) || 0;
  const sides = (p: string, suffix = '') =>
    ['top', 'right', 'bottom', 'left'].map((s) => n(cs.getPropertyValue(`${p}-${s}${suffix}`)));

  const label = (e: Element) => {
    let s = e.tagName.toLowerCase();
    if (e.id) s += `#${e.id}`;
    const cls = typeof e.className === 'string' ? e.className.trim().split(/\s+/).filter(Boolean).slice(0, 2) : [];
    for (const c of cls) s += `.${c}`;
    return s;
  };
  const path: string[] = [];
  for (let p: Element | null = el, i = 0; p && i < 4; p = parentOf(p), i++) path.unshift(label(p));

  let hasText = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
  for (const c of el.childNodes) {
    if (c.nodeType === 3 && (c.textContent || '').trim()) {
      hasText = true;
      break;
    }
  }

  // The family the page can actually use: the first entry of the stack that is a generic
  // family, a loaded web font, or an installed font (measured against two fallbacks).
  const rendered = (stack: string): string => {
    const generic = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-serif|ui-sans-serif|ui-monospace|ui-rounded|emoji|math|fangsong|-apple-system|blinkmacsystemfont)$/i;
    const fams = stack.split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
    for (const f of fams.slice(0, 12)) {
      if (generic.test(f)) return f;
      let declared = false;
      let loaded = false;
      document.fonts.forEach((ff) => {
        if (ff.family.replace(/^["']|["']$/g, '').toLowerCase() !== f.toLowerCase()) return;
        declared = true;
        if (ff.status === 'loaded') loaded = true;
      });
      if (loaded) return f;
      if (declared) continue;
      let ok = S.avail.get(f);
      if (ok === undefined) {
        if (!S.ctx) S.ctx = document.createElement('canvas').getContext('2d');
        const ctx = S.ctx;
        ok = false;
        if (ctx) {
          const probeText = 'mmmmmmmmmmlli1|WQ@#';
          for (const base of ['monospace', 'serif']) {
            ctx.font = `72px ${base}`;
            const w0 = ctx.measureText(probeText).width;
            ctx.font = `72px "${f.replace(/"/g, '')}", ${base}`;
            if (ctx.measureText(probeText).width !== w0) ok = true;
          }
        }
        S.avail.set(f, ok);
      }
      if (ok) return f;
    }
    return '';
  };

  // A selector that finds this element again (stops at the nearest usable id).
  const selParts: string[] = [];
  for (let p: Element | null = el, i = 0; p && i < 7; p = p.parentElement, i++) {
    if (p.id && /^[A-Za-z][\w-]*$/.test(p.id)) {
      selParts.unshift(`#${p.id}`);
      break;
    }
    let part = p.tagName.toLowerCase();
    const par = p.parentElement;
    if (par) {
      const same = Array.from(par.children).filter((c) => c.tagName === p!.tagName);
      if (same.length > 1) part += `:nth-of-type(${same.indexOf(p) + 1})`;
    }
    selParts.unshift(part);
  }
  // Markup and text for "Copy for AI": read only now, on the user's click; never typed values.
  const secret = el instanceof HTMLInputElement && el.type === 'password';
  const html = secret
    ? ''
    : el.outerHTML
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<style[\s\S]*?<\/style>/gi, '')
        .replace(/<svg[\s\S]*?<\/svg>/gi, '<svg>…</svg>')
        .replace(/\s+/g, ' ')
        .slice(0, 2000);
  const text = secret ? '' : ((el as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim().slice(0, 400);

  const display = cs.display;
  const bgImage = cs.backgroundImage;
  return {
    tag: el.tagName,
    id: el.id,
    classes: typeof el.className === 'string' ? el.className : '',
    path: path.join(' › '),
    x: r.left,
    y: r.top,
    width: r.width,
    height: r.height,
    margin: sides('margin'),
    padding: sides('padding'),
    border: sides('border', '-width'),
    radius: cs.borderRadius,
    background: cs.backgroundColor,
    backgroundImage: bgImage === 'none' ? 'none' : /gradient\(/.test(bgImage) ? 'gradient' : 'image',
    color: cs.color,
    opacity: cs.opacity,
    shadow: cs.boxShadow,
    display,
    position: cs.position,
    boxSizing: cs.boxSizing,
    flex: /flex/.test(display)
      ? { direction: cs.flexDirection, wrap: cs.flexWrap, justify: cs.justifyContent, align: cs.alignItems, gap: cs.gap }
      : null,
    grid: /grid/.test(display)
      ? { columns: cs.gridTemplateColumns, rows: cs.gridTemplateRows, gap: cs.gap, justify: cs.justifyItems, align: cs.alignItems }
      : null,
    font: {
      family: cs.fontFamily,
      rendered: rendered(cs.fontFamily),
      size: cs.fontSize,
      weight: cs.fontWeight,
      lineHeight: cs.lineHeight,
      letterSpacing: cs.letterSpacing,
      style: cs.fontStyle,
      transform: cs.textTransform,
      align: cs.textAlign,
    },
    hasText,
    selector: selParts.join(' > '),
    html,
    text,
    canParent: !!parentOf(el),
    canChild: !!el.firstElementChild,
  };
}
/* eslint-enable */

const SOURCE = probe.toString();

/** Runs the probe in Studio's isolated world, giving up after `timeoutMs` (a hung page never blocks the UI). */
export async function runProbe(wc: WebContents, op: ProbeOp, x = 0, y = 0, timeoutMs = 900): Promise<unknown> {
  if (wc.isDestroyed()) return null;
  const code = `(${SOURCE})(${JSON.stringify(op)}, ${Number(x) || 0}, ${Number(y) || 0})`;
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    return await Promise.race([wc.executeJavaScriptInIsolatedWorld(STUDIO_WORLD, [{ code }], false), timeout]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
