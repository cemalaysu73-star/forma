// The compose sheet: the capture on a presentation background with padding, radius,
// shadow and an optional FORMA frame; box, arrow and redaction marks; export as PNG,
// JPEG or WebP to Downloads, or copy to the clipboard.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { WindowSnapshot } from '../../../shared/types';
import type { ShotFormat, StudioImage, StudioShot } from '../../../shared/features/studio';
import { isHex, parseHex, toHex } from '../../../shared/features/studio-color';
import { query, send, useUiEvent } from '../../lib/bridge';
import { Icon, Pivot } from '../../icons/Icon';
import { SIcon, type StudioIconName } from './icons';
import { hitShape, layout, render, type ComposeOpts, type FrameKind, type ShadowKind, type Shape, type ShapeKind } from './compose';
import { clamp, token, useOrigin } from './lib';
import { Range } from './ui';

type Tool = 'select' | ShapeKind;
const TOOLS: { id: Tool; label: string; icon: StudioIconName | 'select'; key: string }[] = [
  { id: 'select', label: 'Select', icon: 'select', key: 'V' },
  { id: 'box', label: 'Box', icon: 'box', key: 'B' },
  { id: 'arrow', label: 'Arrow', icon: 'arrow', key: 'A' },
  { id: 'redact', label: 'Redact', icon: 'redact', key: 'R' },
];
const INK = '#151616'; // dark --chrome
const PAPER = '#F7F7F4'; // light --canvas
const MARK_COLORS = ['--danger', '--caution', '--accent', '--ink'] as const;

export function Composer({ s, shot, closing }: { s: WindowSnapshot; shot: StudioShot; closing: boolean }) {
  const view = s.studio.view;
  const { ox, oy } = useOrigin(view);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [opts, setOpts] = useState<ComposeOpts>({ bg: INK, padding: 48, radius: 10, shadow: 'soft', frame: 'none', host: shot.host });
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [tool, setTool] = useState<Tool>('select');
  const [selected, setSelected] = useState(-1);
  const [draft, setDraft] = useState<Shape | null>(null);
  const [markColor, setMarkColor] = useState<string>(() => toHexToken('--danger'));
  const [format, setFormat] = useState<ShotFormat>('png');
  const [working, setWorking] = useState<null | 'save' | 'copy'>(null);
  const [said, setSaid] = useState('');
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [stageSize, setStageSize] = useState({ w: 600, h: 400 });

  // ── image ──
  useEffect(() => {
    let live = true;
    void query<StudioImage | null>({ type: 'studio.shot.image' }).then(async (r) => {
      if (!r || !live) return;
      const im = new Image();
      im.src = r.dataUrl;
      await im.decode().catch(() => undefined);
      if (live) setImg(im);
    });
    return () => {
      live = false;
    };
  }, [shot.id]);
  useEffect(() => () => img?.removeAttribute('src'), [img]);

  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setStageSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ── preview ──
  const L = useMemo(() => layout(shot, opts), [shot, opts]);
  // Never upscale past the shot's own pixels. A long page would shrink to a sliver when
  // fitted whole, so it fits the width instead and the stage scrolls.
  const dpr = window.devicePixelRatio || 1;
  const fitAll = Math.min((stageSize.w - 48) / L.W, (stageSize.h - 48) / L.H, 1 / dpr);
  const fitWidth = Math.min((stageSize.w - 48) / L.W, 1 / dpr, 30000 / (L.H * dpr));
  const tall = fitAll * L.W < 0.4 * (stageSize.w - 48) && fitWidth > fitAll * 1.5;
  const fit = Math.max(0.01, tall ? fitWidth : fitAll);
  const cssW = Math.max(1, Math.floor(L.W * fit));
  const cssH = Math.max(1, Math.floor(L.H * fit));

  useLayoutEffect(() => {
    const c = canvas.current;
    if (!c || !img) return;
    const d = window.devicePixelRatio || 1;
    const w = Math.round(cssW * d);
    const h = Math.round(cssH * d);
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    const ctx = c.getContext('2d')!;
    render(ctx, img, shot, opts, shapes, w / L.W, {
      draft,
      selected,
      checker: [token('--raised'), token('--hover')],
      ring: token('--accent'),
    });
  }, [img, shot, opts, shapes, draft, selected, cssW, cssH, L.W]);

  // ── drawing on the preview ──
  const toImage = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    const k = L.W / r.width;
    return {
      x: clamp((e.clientX - r.left) * k - L.ix, 0, shot.width),
      y: clamp((e.clientY - r.top) * k - L.iy, 0, shot.height),
      tol: 8 * k,
    };
  };
  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || !img) return;
    const p = toImage(e);
    if (tool === 'select') {
      setSelected(hitShape(shapes, p.x, p.y, p.tol));
      return;
    }
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setSelected(-1);
    setDraft({ kind: tool, x0: p.x, y0: p.y, x1: p.x, y1: p.y, color: markColor });
  };
  const onMove = (e: React.PointerEvent) => {
    if (!draft) return;
    const p = toImage(e);
    setDraft({ ...draft, x1: p.x, y1: p.y });
  };
  const onUp = () => {
    if (!draft) return;
    const big = Math.hypot(draft.x1 - draft.x0, draft.y1 - draft.y0) > 4 * shot.scale;
    if (big) {
      setShapes((xs) => [...xs, draft]);
      setSaid(draft.kind === 'redact' ? 'Redaction added' : draft.kind === 'arrow' ? 'Arrow added' : 'Box added');
    }
    setDraft(null);
  };

  const undo = useCallback(() => {
    setShapes((xs) => xs.slice(0, -1));
    setSelected(-1);
  }, []);
  const removeSelected = useCallback(() => {
    if (selected < 0) return;
    setShapes((xs) => xs.filter((_, i) => i !== selected));
    setSelected(-1);
  }, [selected]);

  // ── export ──
  const encode = useCallback(
    async (fmt: ShotFormat): Promise<Uint8Array | null> => {
      if (!img) return null;
      const c = document.createElement('canvas');
      c.width = L.W;
      c.height = L.H;
      const ctx = c.getContext('2d')!;
      // JPEG has no transparency: a transparent background becomes Paper, never black.
      const o = fmt === 'jpeg' && !opts.bg ? { ...opts, bg: PAPER } : opts;
      render(ctx, img, shot, o, shapes, 1);
      const type = fmt === 'png' ? 'image/png' : fmt === 'jpeg' ? 'image/jpeg' : 'image/webp';
      const blob = await new Promise<Blob | null>((res) => c.toBlob(res, type, 0.92));
      c.width = 0;
      c.height = 0;
      return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
    },
    [img, L, opts, shot, shapes],
  );

  const run = useCallback(
    async (target: 'save' | 'copy') => {
      if (working) return;
      setWorking(target);
      const fmt = target === 'copy' ? 'png' : format;
      const data = await encode(fmt);
      if (data) await send({ type: 'studio.shot.export', format: fmt, target, data });
      setWorking(null);
    },
    [encode, format, working],
  );

  useUiEvent(useCallback((e) => (e.type === 'studio:done' || e.type === 'studio:error') && setSaid(e.text), []));

  // ── keyboard ──
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = t?.tagName === 'INPUT' && (t as HTMLInputElement).type === 'text';
      const mod = e.ctrlKey || e.metaKey;
      if (e.key === 'Escape') {
        e.preventDefault();
        if (draft) setDraft(null);
        else if (selected >= 0) setSelected(-1);
        else void send({ type: 'studio.shot.close' });
        return;
      }
      if (typing) return;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undo();
      } else if (mod && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        void run('copy');
      } else if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void run('save');
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selected >= 0) {
        e.preventDefault();
        removeSelected();
      } else if (!mod && !e.altKey) {
        const t2 = TOOLS.find((x) => x.key.toLowerCase() === e.key.toLowerCase());
        if (t2) {
          e.preventDefault();
          setTool(t2.id);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [draft, selected, undo, run, removeSelected]);

  const set = <K extends keyof ComposeOpts>(k: K, v: ComposeOpts[K]) => setOpts((o) => ({ ...o, [k]: v }));
  const W = view?.width ?? window.innerWidth;
  const H = view?.height ?? window.innerHeight;

  return (
    <div className="sx-root" data-closing={closing} style={{ left: ox, top: oy, width: W, height: H }}>
      <div className="sx-scrim" aria-hidden />
      <div className="sx-sheet st-panel" role="dialog" aria-modal="true" aria-label="Screenshot">
        <header className="sx-top">
          <div className="sx-title">
            <span>Screenshot</span>
            <span className="sx-meta mono">
              {Math.round(shot.width / shot.scale)} × {Math.round(shot.height / shot.scale)}
              {shot.truncated ? ' · cut at capture limit' : ''}
            </span>
            <span className="sx-host">{shot.host}</span>
          </div>
          <div className="sx-tools" role="toolbar" aria-label="Annotate">
            {TOOLS.map((t) => (
              <button
                key={t.id}
                className="icon-btn"
                aria-pressed={tool === t.id}
                aria-label={`${t.label} (${t.key})`}
                title={`${t.label} (${t.key})`}
                onClick={() => setTool(t.id)}
              >
                {t.icon === 'select' ? <SelectIcon /> : <SIcon name={t.icon} />}
              </button>
            ))}
            <span className="sx-sep" aria-hidden />
            <div className="sx-marks" role="radiogroup" aria-label="Mark colour">
              {MARK_COLORS.map((name) => {
                const hex = toHexToken(name);
                return (
                  <button
                    key={name}
                    role="radio"
                    aria-checked={markColor === hex}
                    aria-label={`Mark colour ${hex}`}
                    className="sx-mark"
                    style={{ ['--c' as string]: hex }}
                    onClick={() => setMarkColor(hex)}
                  />
                );
              })}
            </div>
            <span className="sx-sep" aria-hidden />
            <button className="icon-btn" aria-label="Undo (Ctrl+Z)" title="Undo (Ctrl+Z)" disabled={!shapes.length} onClick={undo}>
              <SIcon name="undo" />
            </button>
            <button className="icon-btn" aria-label="Remove selected mark (Delete)" title="Remove mark (Delete)" disabled={selected < 0} onClick={removeSelected}>
              <Icon name="trash" />
            </button>
          </div>
          <button className="icon-btn" aria-label="Close screenshot (Esc)" title="Close (Esc)" onClick={() => void send({ type: 'studio.shot.close' })}>
            <Icon name="close" />
          </button>
        </header>

        <div className="sx-stage scroll" ref={stage} data-tall={tall}>
          {img ? (
            <canvas
              ref={canvas}
              className="sx-canvas"
              data-tool={tool}
              style={{ width: cssW, height: cssH }}
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={() => setDraft(null)}
              role="img"
              aria-label={`Preview, ${shapes.length} ${shapes.length === 1 ? 'mark' : 'marks'}`}
            />
          ) : (
            <span className="sx-loading">
              <Pivot /> Preparing
            </span>
          )}
        </div>

        <aside className="sx-panel scroll" aria-label="Presentation">
          <Field label="Background">
            <Backgrounds value={opts.bg} onChange={(v) => set('bg', v)} palette={s.studio.palette} />
          </Field>
          <Slider label="Padding" value={opts.padding} min={0} max={160} step={4} unit="px" onChange={(v) => set('padding', v)} />
          <Slider label="Radius" value={opts.radius} min={0} max={40} step={1} unit="px" onChange={(v) => set('radius', v)} />
          <Field label="Shadow">
            <Seg<ShadowKind> value={opts.shadow} onChange={(v) => set('shadow', v)} items={[['none', 'None'], ['soft', 'Soft'], ['deep', 'Deep']]} label="Shadow" />
          </Field>
          <Field label="Frame">
            <Seg<FrameKind> value={opts.frame} onChange={(v) => set('frame', v)} items={[['none', 'None'], ['dark', 'Dark'], ['light', 'Light']]} label="Frame" />
          </Field>
          <div className="sx-export">
            <Field label="Format">
              <Seg<ShotFormat> value={format} onChange={setFormat} items={[['png', 'PNG'], ['jpeg', 'JPEG'], ['webp', 'WebP']]} label="Format" />
            </Field>
            <p className="sx-out mono" aria-live="polite">
              {L.W} × {L.H} px{format === 'jpeg' && !opts.bg ? ' · on Paper' : ''}
            </p>
            <div className="sx-btns">
              <button className="btn btn-secondary" onClick={() => void run('copy')} disabled={!img || !!working} title="Copy as PNG (Ctrl+C)">
                {working === 'copy' ? <Pivot /> : <Icon name="copy" />} Copy
              </button>
              <button className="btn btn-primary" onClick={() => void run('save')} disabled={!img || !!working} title="Save to Downloads (Ctrl+S)">
                {working === 'save' ? <Pivot /> : <Icon name="download" />} Save
              </button>
            </div>
          </div>
        </aside>
        <span className="visually-hidden" aria-live="polite">{said}</span>
      </div>
    </div>
  );
}

function toHexToken(name: string): string {
  const v = token(name);
  if (isHex(v)) return toHex(parseHex(v)!);
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(v);
  return m ? toHex({ r: +m[1]!, g: +m[2]!, b: +m[3]! }) : '#E8A698';
}

function SelectIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 3l8 4.25-3.4.95L7.25 12.5 4 3Z" />
    </svg>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="sx-field">
      <span className="sx-label">{label}</span>
      {children}
    </div>
  );
}

function Seg<T extends string>({ value, onChange, items, label }: { value: T; onChange: (v: T) => void; items: [T, string][]; label: string }) {
  return (
    <div className="st-seg" role="radiogroup" aria-label={label}>
      {items.map(([v, l]) => (
        <button key={v} role="radio" aria-checked={value === v} className="st-seg-btn" onClick={() => onChange(v)}>
          {l}
        </button>
      ))}
    </div>
  );
}

function Slider({ label, value, min, max, step, unit, onChange }: { label: string; value: number; min: number; max: number; step: number; unit: string; onChange: (v: number) => void }) {
  return (
    <div className="sx-field sx-slider">
      <span className="sx-label">
        {label}
        <span className="mono sx-val">
          {value}
          <span className="sx-unit">{unit}</span>
        </span>
      </span>
      <Range value={value} min={min} max={max} step={step} label={label} onChange={onChange} />
    </div>
  );
}

function Backgrounds({ value, onChange, palette }: { value: string | null; onChange: (v: string | null) => void; palette: string[] }) {
  const tints = [0, 1, 2, 3, 4, 5].map((i) => toHexToken(`--tint-${i}`));
  const [custom, setCustom] = useState(value && ![INK, PAPER, ...tints, ...palette].includes(value) ? value : '');
  const sw = (hex: string | null, label: string) => (
    <button
      key={label}
      role="radio"
      aria-checked={value === hex}
      aria-label={label}
      title={label}
      className="sx-swatch"
      data-none={hex === null}
      style={hex ? { ['--c' as string]: hex } : undefined}
      onClick={() => onChange(hex)}
    />
  );
  return (
    <div className="sx-bgs">
      <div className="sx-swatches" role="radiogroup" aria-label="Background">
        {sw(null, 'None (transparent)')}
        {sw(INK, 'Ink')}
        {sw(PAPER, 'Paper')}
        {tints.map((t, i) => sw(t, `Space tint ${i + 1}`))}
      </div>
      {palette.length > 0 && (
        <div className="sx-swatches" role="radiogroup" aria-label="From your palette">
          {palette.slice(-9).map((h) => sw(h, `Palette ${h}`))}
        </div>
      )}
      <label className="sx-custom">
        <span className="sx-custom-sw" style={{ background: isHex(custom) ? custom : 'transparent' }} aria-hidden />
        <input
          className="mono"
          value={custom}
          placeholder="#RRGGBB"
          spellCheck={false}
          maxLength={7}
          aria-label="Custom background colour"
          onChange={(e) => {
            const v = e.target.value.trim();
            setCustom(v);
            if (isHex(v)) onChange(toHex(parseHex(v)!));
          }}
        />
      </label>
    </div>
  );
}
