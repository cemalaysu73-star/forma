import { describe, expect, it } from 'vitest';
import { isCommand, isQuery, migrateSettings, sanitizeSettings, SETTINGS_REV } from '../src/shared/commands';
import { DEFAULT_SETTINGS } from '../src/shared/types';

describe('isCommand: accepts valid commands', () => {
  const valid: unknown[] = [
    { type: 'tab.new' },
    { type: 'tab.new', url: 'https://example.com', background: true },
    { type: 'tab.new', page: 'settings' },
    { type: 'tab.close', id: 'abc' },
    { type: 'tab.navigate', id: 'abc', input: 'example.com' },
    { type: 'tab.reload', id: 'abc', hard: true },
    { type: 'tab.move', id: 'abc', toIndex: 3 },
    { type: 'tab.reopenClosed' },
    { type: 'layout.canvas', x: 264, y: 6, width: 1000, height: 800, radius: 10 },
    { type: 'palette.open', mode: 'command' },
    { type: 'palette.open', mode: 'current', initial: 'https://example.com' },
    { type: 'palette.close', refocus: true },
    { type: 'permission.respond', id: 'p1', allow: true, remember: false },
    { type: 'data.clear', what: 'cache' },
    { type: 'zoom', delta: -1 },
    { type: 'zoom', delta: 0 },
    { type: 'window.new', privateMode: true },
    { type: 'settings.set', patch: {} },
    { type: 'settings.set', patch: { theme: 'dark', sidebarWidth: 300, canvasInset: 10, httpsFirst: false } },
  ];
  for (const cmd of valid) {
    it(JSON.stringify(cmd), () => expect(isCommand(cmd)).toBe(true));
  }
});

describe('isCommand: rejects invalid input', () => {
  it('rejects non-objects', () => {
    for (const v of [null, undefined, 0, 'tab.close', [], [{ type: 'tab.close', id: 'a' }], true]) {
      expect(isCommand(v)).toBe(false);
    }
  });

  it('rejects an unknown or missing type', () => {
    expect(isCommand({ type: 'tab.explode', id: 'a' })).toBe(false);
    expect(isCommand({ id: 'a' })).toBe(false);
    expect(isCommand({ type: 5 })).toBe(false);
  });

  it('rejects type names that exist only on Object.prototype', () => {
    for (const type of ['constructor', 'toString', 'hasOwnProperty', '__proto__', 'valueOf']) {
      expect(isCommand({ type })).toBe(false);
    }
  });

  it('rejects extra keys', () => {
    expect(isCommand({ type: 'tab.close', id: 'a', extra: 1 })).toBe(false);
    expect(isCommand({ type: 'tab.reopenClosed', id: 'a' })).toBe(false);
  });

  it('rejects missing required fields', () => {
    expect(isCommand({ type: 'tab.close' })).toBe(false);
    expect(isCommand({ type: 'tab.navigate', id: 'a' })).toBe(false);
    expect(isCommand({ type: 'layout.canvas', x: 0, y: 0, width: 1, height: 1 })).toBe(false);
  });

  it('rejects wrong types', () => {
    expect(isCommand({ type: 'tab.close', id: 42 })).toBe(false);
    expect(isCommand({ type: 'tab.pin', id: 'a', pinned: 'yes' })).toBe(false);
    expect(isCommand({ type: 'tab.move', id: 'a', toIndex: '1' })).toBe(false);
    expect(isCommand({ type: 'tab.move', id: 'a', toIndex: Number.NaN })).toBe(false);
    expect(isCommand({ type: 'tab.move', id: 'a', toIndex: Infinity })).toBe(false);
    expect(isCommand({ type: 'tab.move', id: 'a', toIndex: -1 })).toBe(false);
    expect(isCommand({ type: 'zoom', delta: 2 })).toBe(false);
    expect(isCommand({ type: 'palette.open', mode: 'other' })).toBe(false);
    expect(isCommand({ type: 'tab.new', page: 'secret' })).toBe(false);
    expect(isCommand({ type: 'data.clear', what: 'everything' })).toBe(false);
  });

  it('rejects oversize strings', () => {
    expect(isCommand({ type: 'tab.close', id: 'a'.repeat(64) })).toBe(true);
    expect(isCommand({ type: 'tab.close', id: 'a'.repeat(65) })).toBe(false);
    expect(isCommand({ type: 'tab.new', url: 'x'.repeat(2049) })).toBe(false);
    expect(isCommand({ type: 'tab.navigate', id: 'a', input: 'x'.repeat(8193) })).toBe(false);
    expect(isCommand({ type: 'find.query', query: 'x'.repeat(513), forward: true })).toBe(false);
    expect(isCommand({ type: 'note.set', spaceId: 's', text: 'x'.repeat(501) })).toBe(false);
    expect(isCommand({ type: 'space.create', name: 'x'.repeat(49) })).toBe(false);
  });

  it('rejects out-of-range layout numbers', () => {
    expect(isCommand({ type: 'layout.canvas', x: -1, y: 0, width: 1, height: 1, radius: 0 })).toBe(false);
    expect(isCommand({ type: 'layout.canvas', x: 0, y: 0, width: 1, height: 1, radius: 33 })).toBe(false);
  });

  it('rejects objects with a non-plain prototype', () => {
    expect(isCommand(Object.create({ type: 'tab.close', id: 'a' }))).toBe(false);

    const withProto = Object.create({ injected: true });
    withProto.type = 'tab.close';
    withProto.id = 'a';
    expect(isCommand(withProto)).toBe(false);

    class Cmd {
      type = 'tab.close';
      id = 'a';
    }
    expect(isCommand(new Cmd())).toBe(false);
  });

  // Same `in` bug: an own __proto__ key counts as a known key of the shape.
  it('rejects an own __proto__ key (JSON.parse style pollution attempt)', () => {
    const parsed = JSON.parse('{"type":"tab.close","id":"a","__proto__":{"admin":true}}');
    expect(isCommand(parsed)).toBe(false);
  });

  // Real bug: the extra-key check uses `key in shape`, which also matches
  // inherited Object.prototype names, so these extra keys slip through.
  it('rejects the extra key "constructor" (`in` matches the prototype chain)', () => {
    expect(isCommand({ type: 'tab.close', id: 'a', constructor: 'x' })).toBe(false);
  });
  it('rejects the extra key "toString"', () => {
    expect(isCommand({ type: 'tab.close', id: 'a', toString: 'x' })).toBe(false);
  });
});

describe('isCommand: settings.set', () => {
  const set = (patch: unknown) => isCommand({ type: 'settings.set', patch });

  it('accepts every valid setting', () => {
    expect(
      set({
        theme: 'light',
        searchEngine: 'brave',
        sidebarSide: 'right',
        sidebarWidth: 200,
        canvasInset: 0,
        density: 'compact',
        motion: 'reduced',
        startup: 'start',
        httpsFirst: true,
        showClock: false,
      }),
    ).toBe(true);
  });

  it('rejects an unknown key', () => {
    expect(set({ telemetry: true })).toBe(false);
    expect(set({ theme: 'dark', other: 1 })).toBe(false);
  });

  it('enforces the sidebarWidth range 200..420', () => {
    expect(set({ sidebarWidth: 199 })).toBe(false);
    expect(set({ sidebarWidth: 200 })).toBe(true);
    expect(set({ sidebarWidth: 420 })).toBe(true);
    expect(set({ sidebarWidth: 421 })).toBe(false);
    expect(set({ sidebarWidth: Number.NaN })).toBe(false);
    expect(set({ sidebarWidth: '264' })).toBe(false);
  });

  it('rejects values outside an enum', () => {
    expect(set({ theme: 'sepia' })).toBe(false);
    expect(set({ canvasInset: 7 })).toBe(false);
    expect(set({ searchEngine: 'altavista' })).toBe(false);
    expect(set({ httpsFirst: 'true' })).toBe(false);
  });

  it('rejects a non-object patch', () => {
    expect(set(null)).toBe(false);
    expect(set([])).toBe(false);
    expect(set('theme')).toBe(false);
    expect(isCommand({ type: 'settings.set' })).toBe(false);
  });

  it('rejects a patch with a non-plain prototype', () => {
    expect(set(Object.create({ theme: 'dark' }))).toBe(false);
  });

  // Real bugs: `k in checks` also matches Object.prototype names, so
  // "constructor" and "toString" count as known settings (their "check" is a
  // built-in function with a truthy result), and an own "__proto__" key makes
  // the validator throw instead of returning false.
  it('rejects a patch with the key "constructor"', () => {
    expect(set({ constructor: 1 })).toBe(false);
  });
  it('rejects a patch with the key "toString"', () => {
    expect(set({ toString: 1 })).toBe(false);
  });
  it('returns false (does not throw) for an own __proto__ key in the patch', () => {
    const patch = JSON.parse('{"__proto__":{"theme":"dark"}}');
    expect(set(patch)).toBe(false);
  });
});

describe('isQuery', () => {
  it('accepts valid queries', () => {
    expect(isQuery({ type: 'history.search', q: 'abc', limit: 10 })).toBe(true);
    expect(isQuery({ type: 'history.recent', limit: 200 })).toBe(true);
    expect(isQuery({ type: 'permissions.list' })).toBe(true);
  });

  it('rejects invalid queries', () => {
    expect(isQuery({ type: 'history.recent', limit: 201 })).toBe(false);
    expect(isQuery({ type: 'history.recent', limit: 0 })).toBe(false);
    expect(isQuery({ type: 'history.search', q: 'x'.repeat(513), limit: 5 })).toBe(false);
    expect(isQuery({ type: 'permissions.list', extra: 1 })).toBe(false);
    expect(isQuery({ type: 'history.clear', since: 0 })).toBe(false); // a command, not a query
  });

  it('keeps commands and queries separate', () => {
    expect(isCommand({ type: 'history.recent', limit: 5 })).toBe(false);
  });
});

describe('r5 island contracts', () => {
  it('accepts island.open / island.close and tabs.thumbs', () => {
    expect(isCommand({ type: 'island.open', surface: 'deck' })).toBe(true);
    expect(isCommand({ type: 'island.open', surface: 'shield' })).toBe(true);
    expect(isCommand({ type: 'island.close', refocus: false })).toBe(true);
    expect(isQuery({ type: 'tabs.thumbs' })).toBe(true);
  });
  it('rejects malformed island commands', () => {
    expect(isCommand({ type: 'island.open', surface: 'palette' })).toBe(false);
    expect(isCommand({ type: 'island.open' })).toBe(false);
    expect(isCommand({ type: 'island.close' })).toBe(false);
    expect(isCommand({ type: 'island.close', refocus: 'yes' })).toBe(false);
    expect(isCommand({ type: 'island.open', surface: 'deck', extra: 1 })).toBe(false);
    expect(isQuery({ type: 'tabs.thumbs', id: 'x' })).toBe(false);
  });
});

describe('settings: round 6 try-out keys', () => {
  const set = (patch: unknown) => isCommand({ type: 'settings.set', patch });
  it('accepts every capsuleStyle and motionSet', () => {
    for (const capsuleStyle of ['graphite', 'lit', 'glass', 'ada']) expect(set({ capsuleStyle })).toBe(true);
    for (const motionSet of ['r5', 'r6']) expect(set({ motionSet })).toBe(true);
  });
  it('rejects other values', () => {
    expect(set({ capsuleStyle: 'neon' })).toBe(false);
    expect(set({ motionSet: 'r7' })).toBe(false);
    expect(set({ motionSet: 6 })).toBe(false);
  });
  it('defaults are the graphite capsule and r6 motion', () => {
    expect(DEFAULT_SETTINGS.capsuleStyle).toBe('graphite');
    expect(DEFAULT_SETTINGS.motionSet).toBe('r6');
  });
});

describe('sanitizeSettings (settings read back from disk)', () => {
  it('fills missing keys from the defaults', () => {
    expect(sanitizeSettings({ theme: 'dark' })).toEqual({ ...DEFAULT_SETTINGS, theme: 'dark' });
  });
  it('drops invalid values and unknown keys', () => {
    const s = sanitizeSettings({ capsuleStyle: 'neon', motionSet: 'r6', telemetry: true, sidebarWidth: 9999 });
    expect(s.capsuleStyle).toBe('graphite');
    expect(s.motionSet).toBe('r6');
    expect(s.sidebarWidth).toBe(DEFAULT_SETTINGS.sidebarWidth);
    expect('telemetry' in s).toBe(false);
  });
  it('survives junk and prototype keys', () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings('x')).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings(JSON.parse('{"__proto__":{"theme":"dark"},"constructor":1}'))).toEqual(DEFAULT_SETTINGS);
  });
});

describe('migrateSettings (settingsRev 1: graphite + r6)', () => {
  const old = { ...DEFAULT_SETTINGS, capsuleStyle: 'ada' as const, motionSet: 'r5' as const, theme: 'light' as const };
  it('moves a profile without settingsRev from ada / r5 to graphite / r6 and keeps other keys', () => {
    const m = migrateSettings(old, 0);
    expect(m.changed).toBe(true);
    expect(m.rev).toBe(SETTINGS_REV);
    expect(m.settings).toEqual({ ...old, capsuleStyle: 'graphite', motionSet: 'r6' });
  });
  it('moves a profile that chose lit before the migration existed (rev 0) too', () => {
    expect(migrateSettings({ ...old, capsuleStyle: 'lit' }, 0).settings.capsuleStyle).toBe('graphite');
  });
  it('leaves a migrated profile alone, so a later choice stays', () => {
    const chosen = { ...DEFAULT_SETTINGS, capsuleStyle: 'lit' as const, motionSet: 'r5' as const };
    const m = migrateSettings(chosen, SETTINGS_REV);
    expect(m.changed).toBe(false);
    expect(m.settings).toBe(chosen);
  });
  it('is idempotent', () => {
    const once = migrateSettings(old, 0);
    expect(migrateSettings(once.settings, once.rev).changed).toBe(false);
  });
});

describe('r6 daily-driver commands', () => {
  it('accepts tab.print, download.retry and download.remove with an id', () => {
    for (const type of ['tab.print', 'download.retry', 'download.remove']) {
      expect(isCommand({ type, id: 'abc-123' })).toBe(true);
      expect(isCommand({ type })).toBe(false);
      expect(isCommand({ type, id: 42 })).toBe(false);
      expect(isCommand({ type, id: 'a', extra: 1 })).toBe(false);
    }
  });
});
