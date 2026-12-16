import { describe, expect, it } from 'vitest';
import { SHORTCUTS, keyParts, matchShortcut, shortcutFor, type KeyInput } from '../src/shared/shortcuts';

const key = (k: string, mods: Partial<Omit<KeyInput, 'key'>> = {}): KeyInput => ({
  key: k,
  control: false,
  meta: false,
  shift: false,
  alt: false,
  ...mods,
});

const win = (input: KeyInput) => matchShortcut(input, false);
const mac = (input: KeyInput) => matchShortcut(input, true);

describe('matchShortcut on Windows/Linux', () => {
  it('Ctrl+T opens a new tab', () => {
    expect(win(key('t', { control: true }))).toEqual({ action: 'palette.newTab' });
  });

  it('Ctrl+Shift+T reopens a closed tab (shifted key arrives upper-case)', () => {
    expect(win(key('T', { control: true, shift: true }))).toEqual({ action: 'tab.reopen' });
  });

  it('Alt+Left and Alt+Right navigate', () => {
    expect(win(key('ArrowLeft', { alt: true }))).toEqual({ action: 'nav.back' });
    expect(win(key('ArrowRight', { alt: true }))).toEqual({ action: 'nav.forward' });
  });

  it('Ctrl+1..8 go to a tab by zero-based index, Ctrl+9 to the last', () => {
    expect(win(key('1', { control: true }))).toEqual({ action: 'tab.index', index: 0 });
    expect(win(key('8', { control: true }))).toEqual({ action: 'tab.index', index: 7 });
    expect(win(key('9', { control: true }))).toEqual({ action: 'tab.last' });
  });

  it('F12 toggles developer tools, F11 full screen', () => {
    expect(win(key('F12'))).toEqual({ action: 'devtools' });
    expect(win(key('F11'))).toEqual({ action: 'fullscreen' });
  });

  it('F5 reloads, Shift+F5 reloads without cache', () => {
    expect(win(key('F5'))).toEqual({ action: 'nav.reload' });
    expect(win(key('F5', { shift: true }))).toEqual({ action: 'nav.hardReload' });
  });

  it('Ctrl+Tab and Ctrl+Shift+Tab cycle tabs', () => {
    expect(win(key('Tab', { control: true }))).toEqual({ action: 'tab.next' });
    expect(win(key('Tab', { control: true, shift: true }))).toEqual({ action: 'tab.prev' });
  });

  it('maps the core Ctrl shortcuts', () => {
    const cases: [string, string][] = [
      ['l', 'palette.current'], ['k', 'palette.command'], ['w', 'tab.close'], ['r', 'nav.reload'],
      ['d', 'favorite.toggle'], ['n', 'window.new'], ['\\', 'sidebar.toggle'], [',', 'settings'],
      ['h', 'history'], ['j', 'downloads'], ['f', 'find'], ['=', 'zoom.in'], ['-', 'zoom.out'], ['0', 'zoom.reset'],
    ];
    for (const [k, action] of cases) expect(win(key(k, { control: true }))).toEqual({ action });
  });

  it('maps the Ctrl+Shift shortcuts', () => {
    expect(win(key('N', { control: true, shift: true }))).toEqual({ action: 'window.private' });
    expect(win(key('R', { control: true, shift: true }))).toEqual({ action: 'nav.hardReload' });
    expect(win(key('C', { control: true, shift: true }))).toEqual({ action: 'copy.url' });
    expect(win(key('I', { control: true, shift: true }))).toEqual({ action: 'devtools' });
  });

  it('ignores Meta (the Windows key) alone', () => {
    expect(win(key('t', { meta: true }))).toBeNull();
  });

  it('ignores Ctrl+Meta combinations', () => {
    expect(win(key('t', { control: true, meta: true }))).toBeNull();
  });

  it('ignores plain keys and unknown combinations', () => {
    expect(win(key('t'))).toBeNull();
    expect(win(key('a', { control: true }))).toBeNull();
    expect(win(key('ArrowLeft'))).toBeNull();
    expect(win(key('ArrowLeft', { alt: true, shift: true }))).toBeNull();
    expect(win(key('t', { control: true, alt: true }))).toBeNull();
  });

  it('is case-insensitive for letters (Caps Lock)', () => {
    expect(win(key('T', { control: true }))).toEqual({ action: 'palette.newTab' });
  });

  // Real bug: on most layouts "+" needs Shift, so Ctrl+Shift+= arrives as key
  // "+" with shift=true, which falls into the shift branch and matches nothing.
  // Only the numpad "+" (no shift) reaches `case '+'`.
  it('Ctrl+Shift+= (key "+") zooms in', () => {
    expect(win(key('+', { control: true, shift: true }))).toEqual({ action: 'zoom.in' });
  });
});

describe('matchShortcut on macOS', () => {
  it('uses Cmd as the modifier', () => {
    expect(mac(key('t', { meta: true }))).toEqual({ action: 'palette.newTab' });
    expect(mac(key('T', { meta: true, shift: true }))).toEqual({ action: 'tab.reopen' });
    expect(mac(key('1', { meta: true }))).toEqual({ action: 'tab.index', index: 0 });
    expect(mac(key('9', { meta: true }))).toEqual({ action: 'tab.last' });
  });

  it('ignores Ctrl', () => {
    expect(mac(key('t', { control: true }))).toBeNull();
    expect(mac(key('t', { control: true, meta: true }))).toBeNull();
  });

  it('keeps Alt+Arrow and function keys', () => {
    expect(mac(key('ArrowLeft', { alt: true }))).toEqual({ action: 'nav.back' });
    expect(mac(key('F12'))).toEqual({ action: 'devtools' });
  });
});

describe('registry', () => {
  it('has unique actions and key strings', () => {
    const actions = SHORTCUTS.map((s) => s.action);
    expect(new Set(actions).size).toBe(actions.length);
    const keys = SHORTCUTS.map((s) => s.keys);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('looks up a shortcut by action', () => {
    expect(shortcutFor('palette.newTab')).toBe('Mod+T');
    expect(shortcutFor('devtools')).toBe('F12');
  });

  it('formats key parts per platform', () => {
    expect(keyParts('Mod+Shift+T', false)).toEqual(['Ctrl', 'Shift', 'T']);
    expect(keyParts('Mod+Shift+T', true)).toEqual(['⌘', '⇧', 'T']);
    expect(keyParts('Alt+Left', false)).toEqual(['Alt', '←']);
    expect(keyParts('Alt+Left', true)).toEqual(['⌥', '←']);
  });

  it('every plain Mod+letter registry entry resolves to its action', () => {
    const letters = SHORTCUTS.filter((s) => /^Mod\+[A-Z]$/.test(s.keys));
    expect(letters.length).toBeGreaterThan(5);
    for (const s of letters) {
      const k = s.keys.slice(-1).toLowerCase();
      expect(win(key(k, { control: true }))?.action).toBe(s.action);
    }
  });
});

describe('r6 daily-driver keys', () => {
  it('Ctrl+P prints, Ctrl+U shows the source', () => {
    expect(win(key('p', { control: true }))).toEqual({ action: 'page.print' });
    expect(win(key('u', { control: true }))).toEqual({ action: 'nav.source' });
    expect(mac(key('p', { meta: true }))).toEqual({ action: 'page.print' });
  });
  it('Ctrl+PageDown/PageUp cycle tabs, Ctrl+F4 closes one', () => {
    expect(win(key('PageDown', { control: true }))).toEqual({ action: 'tab.next' });
    expect(win(key('PageUp', { control: true }))).toEqual({ action: 'tab.prev' });
    expect(win(key('F4', { control: true }))).toEqual({ action: 'tab.close' });
  });
  it('Alt+D and F6 go to the address', () => {
    expect(win(key('d', { alt: true }))).toEqual({ action: 'palette.current' });
    expect(win(key('F6'))).toEqual({ action: 'palette.current' });
    expect(win(key('F6', { shift: true }))).toBeNull();
  });
  it('every action in the matcher is listed in the registry', () => {
    for (const a of ['page.print', 'nav.source']) expect(SHORTCUTS.some((s) => s.action === a)).toBe(true);
  });
});
