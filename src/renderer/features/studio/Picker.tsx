// Colour picker: a frozen frame of the page, a pixel loupe on the pointer, and a card with
// the colour in four notations, the space's palette, a contrast check and exports.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { WindowSnapshot } from '../../../shared/types';
import type { StudioFrame } from '../../../shared/features/studio';
import {
  COLOR_FORMATS,
  contrast,
  formatColor,
  formatRatio,
  parseHex,
  toHex,
  type ColorFormat,
  type Rgb,
} from '../../../shared/features/studio-color';
import { query, send, useUiEvent } from '../../lib/bridge';
import { Icon } from '../../icons/Icon';
import { SIcon } from './icons';
import { clamp, copy, token, useOrigin, usePassThrough } from './lib';

const CELLS = 11;
const CELL = 12; // CSS px per magnified pixel
const LOUPE = CELLS * CELL;
const MID = (CELLS - 1) / 2;
const LABEL: Record<ColorFormat, string> = { hex: 'HEX', rgb: 'RGB', hsl: 'HSL', oklch: 'OKLCH' };

interface Loaded {
  id: number;
  w: number;
  h: number;
  scale: number;
  rgba: Uint8Array;
  canvas: HTMLCanvasElement;
}

export function Picker({ s, closing }: { s: WindowSnapshot; closing: boolean }) {
  const view = s.studio.view!;
  const { ox, oy } = useOrigin(view);
  const pass = usePassThrough(ox, oy);
  const frame = useRef<Loaded | null>(null);
  const [frameId, setFrameId] = useState(0);
  const [stale, setStale] = useState(false);
  const [pos, setPos] = useState<{ px: number; py: number } | null>(null);
  const [onPage, setOnPage] = useState(false);
  const [picked, setPicked] = useState<{ rgb: Rgb; px: number; py: number; n: number } | null>(null);
  const [side, setSide] = useState<'right' | 'left'>('right');
  const [said, setSaid] = useState('');
  const refreshTimer = useRef(0);

  // ── frame ──
  const load = useCallback(async () => {
    const f = await query<StudioFrame | null>({ type: 'studio.frame' });
    if (!f || (frame.current && f.id <= frame.current.id)) return;
    const canvas = document.createElement('canvas');
    canvas.width = f.width;
    canvas.height = f.height;
    const data = new Uint8ClampedArray(f.rgba.buffer as ArrayBuffer, f.rgba.byteOffset, f.rgba.byteLength);
    canvas.getContext('2d')!.putImageData(new ImageData(data, f.width, f.height), 0, 0);
    frame.current = { id: f.id, w: f.width, h: f.height, scale: f.scale, rgba: f.rgba, canvas };
    setFrameId(f.id);
    setStale(false);
  }, []);
  useEffect(() => {
    void load();
    return () => {
      frame.current = null; // let the pixels go with the tool
      clearTimeout(refreshTimer.current);
    };
  }, [load]);
  useUiEvent(useCallback((e) => e.type === 'studio:frame' && void load(), [load]));

  const at = useCallback((px: number, py: number): Rgb | null => {
    const f = frame.current;
    if (!f || px < 0 || py < 0 || px >= f.w || py >= f.h) return null;
    const i = (py * f.w + px) * 4;
    return { r: f.rgba[i]!, g: f.rgba[i + 1]!, b: f.rgba[i + 2]! };
  }, []);

  const toPixel = (clientX: number, clientY: number) => {
    const f = frame.current;
    const k = f?.scale ?? window.devicePixelRatio;
    return { px: Math.floor((clientX - ox) * k), py: Math.floor((clientY - oy) * k) };
  };

  const pick = useCallback(
    (p: { px: number; py: number } | null) => {
      if (!p) return;
      const rgb = at(p.px, p.py);
      if (!rgb) return;
      setPicked((old) => ({ rgb, px: p.px, py: p.py, n: (old?.n ?? 0) + 1 }));
      setSaid(`Picked ${toHex(rgb)}`);
    },
    [at],
  );

  // ── keyboard: Enter picks, arrows nudge by one device pixel (Shift: 10), Esc exits ──
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const inCard = (e.target as HTMLElement | null)?.closest?.('.sp-card');
      if (e.key === 'Escape') {
        e.preventDefault();
        void send({ type: 'studio.tool', tool: null });
        return;
      }
      if (inCard && (e.key === 'Enter' || e.key === ' ')) return; // buttons keep their keys
      const f = frame.current;
      const step = e.shiftKey ? 10 : 1;
      const d: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      const dir = d[e.key];
      if (dir && f) {
        e.preventDefault();
        setOnPage(true);
        setPos((p) => {
          const base = p ?? { px: Math.floor(f.w / 2), py: Math.floor(f.h / 2) };
          return { px: clamp(base.px + dir[0], 0, f.w - 1), py: clamp(base.py + dir[1], 0, f.h - 1) };
        });
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        pick(pos);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && picked && !String(window.getSelection() ?? '')) {
        e.preventDefault();
        copy(toHex(picked.rgb), toHex(picked.rgb));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pick, pos, picked]);

  // ── pointer ──
  const onSurface = (e: React.PointerEvent) => e.target === e.currentTarget;
  const hover = at(pos?.px ?? -1, pos?.py ?? -1);
  const f = frame.current;
  const scale = f?.scale ?? window.devicePixelRatio;
  const loupeX = pos ? ox + (pos.px + 0.5) / scale : 0;
  const loupeY = pos ? oy + (pos.py + 0.5) / scale : 0;
  const nearBottom = pos ? loupeY + LOUPE / 2 + 40 > oy + view.height : false;

  return (
    <div
      className="sp-surface"
      data-closing={closing}
      data-hide-cursor={onPage && !!frameId}
      onPointerMove={(e) => {
        const on = onSurface(e);
        setOnPage(on);
        if (on) setPos(toPixel(e.clientX, e.clientY));
      }}
      onPointerLeave={() => setOnPage(false)}
      onPointerDown={(e) => {
        if (!onSurface(e) || e.button !== 0) return;
        e.preventDefault();
        const p = toPixel(e.clientX, e.clientY);
        setPos(p);
        pick(p);
      }}
      onWheel={(e) => {
        if (!onSurface(e as unknown as React.PointerEvent)) return;
        pass.wheel(e);
        setStale(true);
        clearTimeout(refreshTimer.current);
        refreshTimer.current = window.setTimeout(() => void send({ type: 'studio.refresh' }), 140);
      }}
    >
      {onPage && pos && (
        <div className="sp-loupe-wrap" style={{ transform: `translate(${loupeX}px, ${loupeY}px)` }} aria-hidden>
          <Loupe frame={f} frameId={frameId} px={pos.px} py={pos.py} stale={stale} />
          <div className="sp-chip mono" data-flip={nearBottom}>
            <span className="sp-dot" style={{ background: hover ? toHex(hover) : 'transparent' }} />
            {hover ? toHex(hover) : 'Reading pixels'}
          </div>
        </div>
      )}
      <Card s={s} side={side} setSide={setSide} picked={picked} hover={hover} ox={ox} oy={oy} />
      <span className="visually-hidden" aria-live="polite">{said}</span>
    </div>
  );
}

function Loupe({ frame, frameId, px, py, stale }: { frame: Loaded | null; frameId: number; px: number; py: number; stale: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const c = ref.current;
    if (!c) return;
    const d = window.devicePixelRatio || 1;
    const size = Math.round(LOUPE * d);
    if (c.width !== size) {
      c.width = size;
      c.height = size;
    }
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = token('--raised');
    ctx.fillRect(0, 0, size, size);
    if (frame) ctx.drawImage(frame.canvas, px - MID, py - MID, CELLS, CELLS, 0, 0, size, size);
    // 1-device-pixel grid between magnified pixels: a mid grey at low alpha reads on both
    // white and black pixels, whatever the theme.
    ctx.fillStyle = token('--ink-3');
    ctx.globalAlpha = 0.28;
    for (let i = 1; i < CELLS; i++) {
      const at = Math.round(i * CELL * d);
      ctx.fillRect(at, 0, 1, size);
      ctx.fillRect(0, at, size, 1);
    }
    ctx.globalAlpha = 1;
    // The centre pixel: an ink ring inside a raised ring, readable on any colour.
    const a = Math.round(MID * CELL * d);
    const b = Math.round((MID + 1) * CELL * d);
    ctx.fillStyle = token('--raised');
    ctx.fillRect(a - 1, a - 1, b - a + 3, 1);
    ctx.fillRect(a - 1, b + 1, b - a + 3, 1);
    ctx.fillRect(a - 1, a - 1, 1, b - a + 3);
    ctx.fillRect(b + 1, a - 1, 1, b - a + 3);
    ctx.fillStyle = token('--ink');
    ctx.fillRect(a, a, b - a + 1, 1);
    ctx.fillRect(a, b, b - a + 1, 1);
    ctx.fillRect(a, a, 1, b - a + 1);
    ctx.fillRect(b, a, 1, b - a + 1);
  }, [frame, frameId, px, py]);
  return <canvas ref={ref} className="sp-loupe" data-stale={stale} style={{ width: LOUPE, height: LOUPE }} />;
}

function Card({
  s,
  side,
  setSide,
  picked,
  hover,
  ox,
  oy,
}: {
  s: WindowSnapshot;
  side: 'left' | 'right';
  setSide: (s: 'left' | 'right') => void;
  picked: { rgb: Rgb; px: number; py: number; n: number } | null;
  hover: Rgb | null;
  ox: number;
  oy: number;
}) {
  const view = s.studio.view!;
  const palette = s.studio.palette;
  const space = s.spaces.find((x) => x.id === s.activeSpaceId);
  const color = picked?.rgb ?? hover;
  const hex = color ? toHex(color) : null;
  const saved = !!hex && palette.includes(hex);
  const [copied, setCopied] = useState<ColorFormat | null>(null);
  const copiedTimer = useRef(0);
  useEffect(() => () => clearTimeout(copiedTimer.current), []);

  const doCopy = (f: ColorFormat) => {
    if (!color) return;
    const v = formatColor(color, f);
    copy(v, v);
    setCopied(f);
    clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => setCopied(null), 1200);
  };

  const width = 304;
  const left = side === 'right' ? ox + view.width - width - 12 : ox + 12;

  return (
    <aside
      className="sp-card st-panel"
      aria-label="Colour picker"
      style={{ left, top: oy + 12, width, maxHeight: view.height - 24 }}
      data-side={side}
    >
      <header className="sp-head">
        <span className="sp-swatch" key={picked?.n ?? 0} data-picked={!!picked} style={{ background: hex ?? 'transparent' }} />
        <div className="sp-head-text">
          <span className="sp-hex mono">{hex ?? '—'}</span>
          <span className="sp-sub">
            {picked ? `Picked at ${Math.round(picked.px)}, ${Math.round(picked.py)}` : 'Click a pixel, or press Enter'}
          </span>
        </div>
        <button
          className="icon-btn"
          aria-label={side === 'right' ? 'Move this panel left' : 'Move this panel right'}
          title={side === 'right' ? 'Move panel left' : 'Move panel right'}
          onClick={() => setSide(side === 'right' ? 'left' : 'right')}
        >
          <SIcon name="dock" style={side === 'right' ? undefined : { transform: 'scaleX(-1)' }} />
        </button>
      </header>

      <div className="sp-formats" role="list" aria-label="Colour values">
        {COLOR_FORMATS.map((f) => (
          <button key={f} role="listitem" className="sp-format" disabled={!color} onClick={() => doCopy(f)} aria-label={color ? `Copy ${LABEL[f]} ${formatColor(color, f)}` : LABEL[f]}>
            <span className="sp-format-k">{LABEL[f]}</span>
            <span className="sp-format-v mono">{color ? formatColor(color, f) : ''}</span>
            <span className="sp-format-i" data-done={copied === f}>
              <Icon name="copy" className="i-copy" />
              <Icon name="check" className="i-check" />
            </span>
          </button>
        ))}
      </div>

      <div className="sp-actions">
        <button
          className="btn btn-secondary sp-save"
          disabled={!picked || saved}
          onClick={() => picked && void send({ type: 'studio.palette.add', hex: toHex(picked.rgb) })}
        >
          <Icon name={saved ? 'check' : 'plus'} />
          {saved ? 'In palette' : 'Save to palette'}
        </button>
      </div>

      <PaletteSection palette={palette} spaceName={s.privateMode ? 'Private' : (space?.name ?? 'Palette')} priv={s.privateMode} />
    </aside>
  );
}

function PaletteSection({ palette, spaceName, priv }: { palette: string[]; spaceName: string; priv: boolean }) {
  const [pair, setPair] = useState<[string | null, string | null]>([null, null]);
  const [slot, setSlot] = useState<0 | 1>(0);
  const [format, setFormat] = useState<'css' | 'tokens'>('css');

  // Defaults: the two newest colours; a removed colour leaves its slot.
  const fg = pair[0] && palette.includes(pair[0]) ? pair[0] : (palette.at(-1) ?? null);
  const bg = pair[1] && palette.includes(pair[1]) ? pair[1] : (palette.filter((x) => x !== fg).at(-1) ?? null);
  const verdict = useMemo(() => {
    const a = fg && parseHex(fg);
    const b = bg && parseHex(bg);
    return a && b ? contrast(a, b) : null;
  }, [fg, bg]);

  const assign = (hex: string) => {
    setPair((p) => (slot === 0 ? [hex, p[1] ?? bg] : [p[0] ?? fg, hex]));
    setSlot(slot === 0 ? 1 : 0);
  };

  return (
    <section className="sp-palette" aria-label={`Palette for ${spaceName}`}>
      <div className="sp-sec-head">
        <span className="sp-sec-title">{spaceName}</span>
        <span className="sp-sec-meta mono">{palette.length}</span>
      </div>
      {palette.length === 0 ? (
        <p className="sp-note">{priv ? 'Saved colours stay until this private window closes.' : 'Saved colours stay with this space.'}</p>
      ) : (
        <div className="sp-chips" role="list">
          {palette.map((hex) => (
            <span key={hex} role="listitem" className="sp-chip-wrap">
              <button
                className="sp-color"
                style={{ background: hex }}
                data-role={hex === fg ? 'fg' : hex === bg ? 'bg' : undefined}
                aria-label={`${hex}, use for contrast`}
                title={`${hex} · click to compare`}
                onClick={() => assign(hex)}
              />
              <button className="sp-color-x" aria-label={`Remove ${hex}`} title="Remove" onClick={() => void send({ type: 'studio.palette.remove', hex })}>
                <Icon name="close" size={10} />
              </button>
            </span>
          ))}
        </div>
      )}

      {verdict && fg && bg ? (
        <div className="sp-contrast">
          <div className="sp-sample" style={{ color: fg, background: bg }} aria-hidden>
            Aa
          </div>
          <div className="sp-contrast-body">
            <div className="sp-ratio">
              <span className="mono">{formatRatio(verdict.ratio)}</span>
              <span className="sp-ratio-unit">: 1</span>
              <button
                className="icon-btn sp-swap"
                aria-label="Swap text and background"
                title="Swap"
                onClick={() => setPair([bg, fg])}
              >
                <SIcon name="swap" />
              </button>
            </div>
            <div className="sp-pair mono">
              <span><i style={{ background: fg }} />{fg}</span>
              <span className="sp-on">on</span>
              <span><i style={{ background: bg }} />{bg}</span>
            </div>
          </div>
          <ul className="sp-checks" aria-label="WCAG 2 results">
            <Check ok={verdict.aaNormal} label="AA" detail="text 4.5" />
            <Check ok={verdict.aaLarge} label="AA Large" detail="3" />
            <Check ok={verdict.aaaNormal} label="AAA" detail="7" />
            <Check ok={verdict.aaaLarge} label="AAA Large" detail="4.5" />
            <Check ok={verdict.nonText} label="UI" detail="3" />
          </ul>
        </div>
      ) : (
        palette.length === 1 && <p className="sp-note">Save one more colour to check contrast.</p>
      )}

      {palette.length > 0 && (
        <div className="sp-export">
          <div className="st-seg" role="radiogroup" aria-label="Export format">
            {(['css', 'tokens'] as const).map((f) => (
              <button key={f} role="radio" aria-checked={format === f} className="st-seg-btn" onClick={() => setFormat(f)}>
                {f === 'css' ? 'CSS variables' : 'Design tokens'}
              </button>
            ))}
          </div>
          <div className="sp-export-btns">
            <button className="btn btn-quiet" onClick={() => void send({ type: 'studio.palette.export', format, target: 'copy' })}>
              <Icon name="copy" /> Copy
            </button>
            <button className="btn btn-quiet" onClick={() => void send({ type: 'studio.palette.export', format, target: 'save' })}>
              <Icon name="download" /> Save
            </button>
          </div>
        </div>
      )}
      <footer className="st-keys" aria-hidden>
        <span><kbd>↵</kbd> Pick</span>
        <span><kbd>←</kbd><kbd>→</kbd> Nudge</span>
        <span><kbd>Esc</kbd> Done</span>
      </footer>
    </section>
  );
}

function Check({ ok, label, detail }: { ok: boolean; label: string; detail: string }) {
  return (
    <li className="sp-check" data-ok={ok} title={`${label}: needs ${detail}:1`}>
      <Icon name={ok ? 'check' : 'close'} size={12} />
      <span>{label}</span>
      <span className="visually-hidden">{ok ? 'passes' : 'fails'}</span>
    </li>
  );
}
