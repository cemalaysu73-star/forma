// One registry of keyboard shortcuts. Main matches key input against it; the UI
// reads it to show hints. "Mod" is Ctrl on Windows/Linux and ⌘ on macOS.

export type ShortcutAction =
  | 'palette.newTab'
  | 'palette.current'
  | 'palette.command'
  | 'deck.toggle'
  | 'tab.close'
  | 'tab.reopen'
  | 'tab.next'
  | 'tab.prev'
  | 'tab.index'
  | 'tab.last'
  | 'nav.back'
  | 'nav.forward'
  | 'nav.reload'
  | 'nav.hardReload'
  | 'nav.source'
  | 'page.print'
  | 'favorite.toggle'
  | 'window.new'
  | 'window.private'
  | 'sidebar.toggle'
  | 'devtools'
  | 'settings'
  | 'history'
  | 'downloads'
  | 'find'
  | 'copy.url'
  | 'zoom.in'
  | 'zoom.out'
  | 'zoom.reset'
  | 'fullscreen'
  | 'pane.next'
  | 'pane.prev'
  | 'focus.toggle'
  | 'library.save'
  | 'qr.show'
  | 'studio.pick'
  | 'studio.inspect'
  | 'studio.capture'
  | 'studio.overlay';

export interface Shortcut {
  action: ShortcutAction;
  /** Accelerator-ish: "Mod+T", "Mod+Shift+T", "Alt+Left", "F5". */
  keys: string;
  label: string;
  group: 'Tabs' | 'Navigation' | 'Window' | 'Tools' | 'Split';
}

export const SHORTCUTS: Shortcut[] = [
  { action: 'palette.newTab', keys: 'Mod+T', label: 'New tab', group: 'Tabs' },
  { action: 'palette.current', keys: 'Mod+L', label: 'Edit address', group: 'Navigation' },
  { action: 'palette.command', keys: 'Mod+K', label: 'Command center', group: 'Tools' },
  // Chromium's own Ctrl+Shift+A opens its tab search; here it opens the deck of tabs (same job).
  // Ctrl+E would clash with Chromium's "search from the address bar".
  { action: 'deck.toggle', keys: 'Mod+Shift+A', label: 'Tabs and spaces (the deck)', group: 'Tabs' },
  { action: 'tab.close', keys: 'Mod+W', label: 'Close tab', group: 'Tabs' },
  { action: 'tab.reopen', keys: 'Mod+Shift+T', label: 'Reopen closed tab', group: 'Tabs' },
  { action: 'tab.next', keys: 'Mod+Tab', label: 'Next tab', group: 'Tabs' },
  { action: 'tab.prev', keys: 'Mod+Shift+Tab', label: 'Previous tab', group: 'Tabs' },
  { action: 'tab.index', keys: 'Mod+1…8', label: 'Go to tab', group: 'Tabs' },
  { action: 'tab.last', keys: 'Mod+9', label: 'Last tab', group: 'Tabs' },
  { action: 'nav.back', keys: 'Alt+Left', label: 'Back', group: 'Navigation' },
  { action: 'nav.forward', keys: 'Alt+Right', label: 'Forward', group: 'Navigation' },
  { action: 'nav.reload', keys: 'Mod+R', label: 'Reload', group: 'Navigation' },
  { action: 'nav.hardReload', keys: 'Mod+Shift+R', label: 'Reload without cache', group: 'Navigation' },
  { action: 'nav.source', keys: 'Mod+U', label: 'View page source', group: 'Tools' },
  { action: 'page.print', keys: 'Mod+P', label: 'Print', group: 'Tools' },
  { action: 'favorite.toggle', keys: 'Mod+D', label: 'Add to favorites', group: 'Tabs' },
  { action: 'window.new', keys: 'Mod+N', label: 'New window', group: 'Window' },
  { action: 'window.private', keys: 'Mod+Shift+N', label: 'New private window', group: 'Window' },
  { action: 'sidebar.toggle', keys: 'Mod+\\', label: 'Hide or show the band (focus mode)', group: 'Window' },
  { action: 'devtools', keys: 'F12', label: 'Developer tools', group: 'Tools' },
  { action: 'settings', keys: 'Mod+,', label: 'Settings', group: 'Tools' },
  { action: 'history', keys: 'Mod+H', label: 'History', group: 'Tools' },
  { action: 'downloads', keys: 'Mod+J', label: 'Downloads', group: 'Tools' },
  { action: 'find', keys: 'Mod+F', label: 'Find in page', group: 'Tools' },
  { action: 'copy.url', keys: 'Mod+Shift+C', label: 'Copy page address', group: 'Tools' },
  { action: 'zoom.in', keys: 'Mod+=', label: 'Zoom in', group: 'Window' },
  { action: 'zoom.out', keys: 'Mod+-', label: 'Zoom out', group: 'Window' },
  { action: 'zoom.reset', keys: 'Mod+0', label: 'Actual size', group: 'Window' },
  { action: 'fullscreen', keys: 'F11', label: 'Full screen', group: 'Window' },
  { action: 'focus.toggle', keys: 'Mod+Shift+F', label: 'Focus mode', group: 'Window' },
  { action: 'library.save', keys: 'Mod+Shift+D', label: 'Save page to Library', group: 'Tools' },
  { action: 'qr.show', keys: 'Mod+Shift+Q', label: 'QR code for this page', group: 'Tools' },
  { action: 'studio.pick', keys: 'Mod+Shift+X', label: 'Pick a colour', group: 'Tools' },
  { action: 'studio.inspect', keys: 'Mod+Shift+E', label: 'Inspect element', group: 'Tools' },
  { action: 'studio.capture', keys: 'Mod+Shift+S', label: 'Screenshot', group: 'Tools' },
  { action: 'studio.overlay', keys: 'Mod+Shift+O', label: 'Design overlay', group: 'Tools' },
  { action: 'pane.next', keys: 'Mod+Alt+Right', label: 'Next pane', group: 'Split' },
  { action: 'pane.prev', keys: 'Mod+Alt+Left', label: 'Previous pane', group: 'Split' },
];

export function shortcutFor(action: ShortcutAction): string | undefined {
  return SHORTCUTS.find((s) => s.action === action)?.keys;
}

/** Splits "Mod+Shift+T" into display keys for the current platform. */
export function keyParts(keys: string, mac: boolean): string[] {
  return keys.split('+').map((k) => {
    if (k === 'Mod') return mac ? '⌘' : 'Ctrl';
    if (k === 'Alt') return mac ? '⌥' : 'Alt';
    if (k === 'Shift') return mac ? '⇧' : 'Shift';
    if (k === 'Left') return '←';
    if (k === 'Right') return '→';
    return k;
  });
}

export interface KeyInput {
  key: string;
  control: boolean;
  meta: boolean;
  shift: boolean;
  alt: boolean;
}

/** Maps a key event to an action (and tab index for Mod+1…8). */
export function matchShortcut(input: KeyInput, mac: boolean): { action: ShortcutAction; index?: number } | null {
  const mod = mac ? input.meta : input.control;
  const other = mac ? input.control : input.meta;
  if (other) return null;
  const k = input.key.length === 1 ? input.key.toLowerCase() : input.key;

  if (!mod && !input.shift && input.alt) {
    if (k === 'ArrowLeft') return { action: 'nav.back' };
    if (k === 'ArrowRight') return { action: 'nav.forward' };
    if (k === 'd') return { action: 'palette.current' }; // Alt+D: the address, as in Chrome and Edge
    return null;
  }
  if (!mod && !input.alt) {
    if (k === 'F12') return { action: 'devtools' };
    if (k === 'F11') return { action: 'fullscreen' };
    if (k === 'F6' && !input.shift) return { action: 'palette.current' };
    if (k === 'F5') return { action: input.shift ? 'nav.hardReload' : 'nav.reload' };
    return null;
  }
  if (mod && input.alt && !input.shift) {
    if (k === 'ArrowRight') return { action: 'pane.next' };
    if (k === 'ArrowLeft') return { action: 'pane.prev' };
    return null;
  }
  if (!mod || input.alt) return null;

  if (input.shift) {
    switch (k) {
      case 't': return { action: 'tab.reopen' };
      case 'a': return { action: 'deck.toggle' };
      case 'n': return { action: 'window.private' };
      case 'r': return { action: 'nav.hardReload' };
      case 'c': return { action: 'copy.url' };
      case 'i': return { action: 'devtools' };
      case 'Tab': return { action: 'tab.prev' };
      case '+': return { action: 'zoom.in' }; // Shift+= on most layouts
      case 'f': return { action: 'focus.toggle' };
      case 'd': return { action: 'library.save' };
      case 'q': return { action: 'qr.show' };
      case 'x': return { action: 'studio.pick' };
      case 'e': return { action: 'studio.inspect' };
      case 's': return { action: 'studio.capture' };
      case 'o': return { action: 'studio.overlay' };
      default: return null;
    }
  }
  if (/^[1-8]$/.test(k)) return { action: 'tab.index', index: Number(k) - 1 };
  switch (k) {
    case 't': return { action: 'palette.newTab' };
    case 'l': return { action: 'palette.current' };
    case 'k': return { action: 'palette.command' };
    case 'w': return { action: 'tab.close' };
    case 'Tab': case 'PageDown': return { action: 'tab.next' };
    case 'PageUp': return { action: 'tab.prev' };
    case 'F4': return { action: 'tab.close' };
    case 'u': return { action: 'nav.source' };
    case 'p': return { action: 'page.print' };
    case '9': return { action: 'tab.last' };
    case 'r': return { action: 'nav.reload' };
    case 'd': return { action: 'favorite.toggle' };
    case 'n': return { action: 'window.new' };
    case '\\': return { action: 'sidebar.toggle' };
    case ',': return { action: 'settings' };
    case 'h': return { action: 'history' };
    case 'j': return { action: 'downloads' };
    case 'f': return { action: 'find' };
    case '=': case '+': return { action: 'zoom.in' };
    case '-': return { action: 'zoom.out' };
    case '0': return { action: 'zoom.reset' };
    default: return null;
  }
}
