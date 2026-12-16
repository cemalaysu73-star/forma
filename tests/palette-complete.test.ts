import { describe, expect, it } from 'vitest';
import { inlineCompletion, type PaletteItem } from '../src/renderer/overlay/ranking';

const tab = (title: string, url: string): PaletteItem => ({
  key: `tab:${url}`, group: 'top', title, subtitle: '', hits: [], url, favicon: null, action: { kind: 'switchTab', id: '1' }, score: 0,
});

describe('inline completion', () => {
  it('completes the best match host first', () => {
    expect(inlineCompletion('git', [tab('Electron repository', 'https://github.com/electron')])).toBe('hub.com');
  });
  it('falls back to the title', () => {
    expect(inlineCompletion('Bau', [tab('Bauhaus — Wikipedia', 'https://en.wikipedia.org/wiki/Bauhaus')])).toBe('haus — Wikipedia');
  });
  it('keeps the typed case and never completes a command or after a space', () => {
    expect(inlineCompletion('GIT', [tab('x', 'https://github.com')])).toBe('hub.com');
    expect(inlineCompletion('git ', [tab('x', 'https://github.com')])).toBe('');
    expect(inlineCompletion('se', [{ ...tab('Settings', ''), url: undefined, action: { kind: 'command', id: 'settings' } }])).toBe('');
  });
});
