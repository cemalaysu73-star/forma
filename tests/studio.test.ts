import { describe, expect, it } from 'vitest';
import { isCommand, isQuery } from '../src/shared/commands';
import { cleanText, cssProps, sanitizeInspect, sides, toCss } from '../src/shared/features/studio-inspect';
import { hitShape, layout, type ComposeOpts } from '../src/renderer/features/studio/compose';

describe('studio command validation', () => {
  it('accepts the shapes the UI sends', () => {
    expect(isCommand({ type: 'studio.tool', tool: 'pick' })).toBe(true);
    expect(isCommand({ type: 'studio.tool', tool: null })).toBe(true);
    expect(isCommand({ type: 'studio.capture', mode: 'region', rect: { x: 10, y: 10, width: 100, height: 50 } })).toBe(true);
    expect(isCommand({ type: 'studio.capture', mode: 'full' })).toBe(true);
    expect(isCommand({ type: 'studio.palette.add', hex: '#1F2937' })).toBe(true);
    expect(isCommand({ type: 'studio.design.set', patch: { opacity: 0.4, locked: true } })).toBe(true);
    expect(isCommand({ type: 'studio.pointer', kind: 'wheel', x: 4, y: 5, dx: 0, dy: 120, mods: ['shift'] })).toBe(true);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(isCommand({ type: 'studio.shot.export', format: 'png', target: 'save', data: png })).toBe(true);
  });

  it('rejects unknown tools, bad colours, extra keys and out-of-range numbers', () => {
    expect(isCommand({ type: 'studio.tool', tool: 'eval' })).toBe(false);
    expect(isCommand({ type: 'studio.tool' })).toBe(false);
    expect(isCommand({ type: 'studio.palette.add', hex: '#1f2937' })).toBe(false); // canonical uppercase only
    expect(isCommand({ type: 'studio.palette.add', hex: 'red' })).toBe(false);
    expect(isCommand({ type: 'studio.palette.add', hex: '#1F2937', extra: 1 })).toBe(false);
    expect(isCommand({ type: 'studio.capture', mode: 'region', rect: { x: 0, y: 0, width: 0, height: 5 } })).toBe(false);
    expect(isCommand({ type: 'studio.capture', mode: 'region', rect: { x: 0, y: 0, width: 5, height: 5, z: 1 } })).toBe(false);
    expect(isCommand({ type: 'studio.design.set', patch: { opacity: 2 } })).toBe(false);
    expect(isCommand({ type: 'studio.design.set', patch: { dataUrl: 'x' } })).toBe(false);
    expect(isCommand({ type: 'studio.pointer', kind: 'key', x: 1, y: 1 })).toBe(false);
    expect(isCommand({ type: 'studio.pointer', kind: 'move', x: Number.NaN, y: 1 })).toBe(false);
    expect(isCommand({ type: 'studio.copy', text: 'x'.repeat(8001) })).toBe(false);
    expect(isCommand({ type: 'studio.shot.export', format: 'gif', target: 'save', data: new Uint8Array(20) })).toBe(false);
    expect(isCommand({ type: 'studio.shot.export', format: 'png', target: 'save', data: [1, 2, 3] })).toBe(false);
    expect(isCommand({ type: 'studio.shot.export', format: 'png', target: 'print', data: new Uint8Array(20) })).toBe(false);
  });

  it('validates queries', () => {
    expect(isQuery({ type: 'studio.inspect', x: 10, y: 20, lock: false })).toBe(true);
    expect(isQuery({ type: 'studio.inspect', x: 10, y: 20 })).toBe(false);
    expect(isQuery({ type: 'studio.inspect.step', dir: 'parent' })).toBe(true);
    expect(isQuery({ type: 'studio.inspect.step', dir: 'eval' })).toBe(false);
    expect(isQuery({ type: 'studio.frame' })).toBe(true);
    expect(isQuery({ type: 'studio.frame', all: true })).toBe(false);
  });
});

describe('inspector sanitising', () => {
  const raw = {
    tag: 'H1',
    id: 'title',
    classes: 'hero big',
    path: 'body › main › h1',
    x: 10, y: 20, width: 640, height: 48,
    margin: [0, 0, 24, 0], padding: [8, 16, 8, 16], border: [0, 0, 0, 0],
    radius: '8px', background: 'rgba(0, 0, 0, 0)', backgroundImage: 'none', color: 'rgb(31, 41, 55)',
    opacity: '1', shadow: 'none', display: 'flex', position: 'static', boxSizing: 'border-box',
    flex: { direction: 'row', wrap: 'nowrap', justify: 'center', align: 'normal', gap: '12px' },
    grid: null,
    font: { family: 'Inter, sans-serif', rendered: 'Inter', size: '40px', weight: '600', lineHeight: '48px', letterSpacing: '-0.8px', style: 'normal', transform: 'none', align: 'start' },
    hasText: true, canParent: true, canChild: false,
  };

  it('keeps known keys and drops everything else', () => {
    const r = sanitizeInspect({ ...raw, evil: '<img onerror=1>', __proto__: { polluted: true } })!;
    expect(r.tag).toBe('h1');
    expect(Object.keys(r)).not.toContain('evil');
    expect((r as unknown as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('caps strings, strips control and bidi characters, bounds numbers', () => {
    const r = sanitizeInspect({ ...raw, id: 'a‮b\u0000c', classes: 'x'.repeat(500), width: Infinity, x: 1e12, margin: ['a', 5] })!;
    expect(r.id).toBe('a b c');
    expect(r.classes.length).toBe(120);
    expect(r.width).toBe(0);
    expect(r.x).toBe(1e6);
    expect(r.margin).toEqual([0, 5, 0, 0]);
    expect(cleanText(42)).toBe('');
  });

  it('rejects results without a tag', () => {
    expect(sanitizeInspect(null)).toBeNull();
    expect(sanitizeInspect({ tag: '' })).toBeNull();
    expect(sanitizeInspect('h1')).toBeNull();
  });

  it('builds the CSS a designer would copy', () => {
    const r = sanitizeInspect(raw)!;
    const css = toCss(cssProps(r));
    expect(css).toBe(
      [
        'width: 640px;',
        'height: 48px;',
        'padding: 8px 16px;',
        'margin: 0px 0px 24px;',
        'border-radius: 8px;',
        'display: flex;',
        'justify-content: center;',
        'gap: 12px;',
        'font-family: Inter, sans-serif;',
        'font-size: 40px;',
        'font-weight: 600;',
        'line-height: 48px;',
        'letter-spacing: -0.8px;',
        'color: rgb(31, 41, 55);',
      ].join('\n'),
    );
  });

  it('writes shortest side shorthands', () => {
    expect(sides([0, 0, 0, 0])).toBe('0');
    expect(sides([4, 4, 4, 4])).toBe('4px');
    expect(sides([4, 8, 4, 8])).toBe('4px 8px');
    expect(sides([1, 2, 3, 2])).toBe('1px 2px 3px');
    expect(sides([1, 2, 3, 4])).toBe('1px 2px 3px 4px');
    expect(sides([0.333, 0, 0, 0])).toBe('0.33px 0px 0px');
  });
});

describe('screenshot composition layout', () => {
  const shot = { width: 1800, height: 1000, scale: 1.25 };
  const base: ComposeOpts = { bg: '#151616', padding: 48, radius: 10, shadow: 'soft', frame: 'none', host: 'example.com' };
  it('adds padding in CSS px times the shot scale', () => {
    const L = layout(shot, base);
    expect(L.ix).toBe(60);
    expect(L.W).toBe(1800 + 120);
    expect(L.H).toBe(1000 + 120);
  });
  it('makes room for the frame bar and inset', () => {
    const L = layout(shot, { ...base, padding: 0, frame: 'dark' });
    expect(L.frame).toEqual({ x: 0, y: 0, w: 1800 + 16, h: 1000 + 45 + 8, bar: 45, inset: 8 });
    expect([L.ix, L.iy]).toEqual([8, 45]);
  });
  it('hit-tests marks from the top down', () => {
    const shapes = [
      { kind: 'box' as const, x0: 10, y0: 10, x1: 100, y1: 100, color: '#000' },
      { kind: 'arrow' as const, x0: 0, y0: 0, x1: 200, y1: 200, color: '#000' },
    ];
    expect(hitShape(shapes, 50, 50, 4)).toBe(1); // on the arrow, which is on top
    expect(hitShape(shapes, 90, 20, 4)).toBe(0);
    expect(hitShape(shapes, 300, 20, 4)).toBe(-1);
  });
});
