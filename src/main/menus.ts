// Native context menus: accessible, keyboard-navigable and themed by the OS.

import { cleanUrl } from '../shared/cleanurl';
import { Menu, clipboard, type ContextMenuParams, type MenuItemConstructorOptions } from 'electron';
import type { Tab } from './tab';
import type { WindowController } from './window';
import { browser } from './browser';
import { SEARCH_ENGINES, searchUrl } from '../shared/url';

const short = (s: string, n = 32) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function showPageContextMenu(win: WindowController, tab: Tab, p: ContextMenuParams): void {
  const wc = tab.webContents;
  if (!wc) return;
  const items: MenuItemConstructorOptions[] = [];
  const sep = () => items.length && items[items.length - 1]?.type !== 'separator' && items.push({ type: 'separator' });
  const isWebUrl = (u: string) => /^https?:/i.test(u);

  if (p.linkURL && isWebUrl(p.linkURL)) {
    items.push(
      { label: 'Peek at link', click: () => win.openPeek(p.linkURL) },
      { label: 'Open link in new tab', click: () => win.openTab({ url: p.linkURL, background: true }) },
      { label: 'Open link in new window', click: () => browser.createWindow({ url: p.linkURL }) },
      { label: 'Copy link address', click: () => clipboard.writeText(p.linkURL) },
      ...(cleanUrl(p.linkURL).removed.length
        ? [{ label: 'Copy clean link', click: () => clipboard.writeText(cleanUrl(p.linkURL).url) }]
        : []),
    );
    sep();
  }
  if (p.mediaType === 'image' && p.srcURL) {
    items.push(
      { label: 'Open image in new tab', enabled: isWebUrl(p.srcURL), click: () => win.openTab({ url: p.srcURL, background: true }) },
      { label: 'Copy image', click: () => wc.copyImageAt(p.x, p.y) },
      { label: 'Copy image address', click: () => clipboard.writeText(p.srcURL) },
      { label: 'Save image as…', click: () => wc.downloadURL(p.srcURL) },
    );
    if (!win.privateMode && (isWebUrl(p.srcURL) || p.srcURL.startsWith('data:image/'))) {
      items.push({
        label: 'Save image to Library',
        click: () => void win.run({ type: 'flow.library.saveImage', url: p.srcURL, source: tab.url }),
      });
    }
    sep();
  }
  if (p.isEditable) {
    for (const s of p.dictionarySuggestions.slice(0, 4)) {
      items.push({ label: s, click: () => wc.replaceMisspelling(s) });
    }
    if (p.misspelledWord) {
      items.push({
        label: 'Add to dictionary',
        click: () => wc.session.addWordToSpellCheckerDictionary(p.misspelledWord),
      });
      sep();
    }
    items.push(
      { label: 'Undo', role: 'undo', enabled: p.editFlags.canUndo },
      { label: 'Redo', role: 'redo', enabled: p.editFlags.canRedo },
      { type: 'separator' },
      { label: 'Cut', role: 'cut', enabled: p.editFlags.canCut },
      { label: 'Copy', role: 'copy', enabled: p.editFlags.canCopy },
      { label: 'Paste', role: 'paste', enabled: p.editFlags.canPaste },
      { label: 'Select all', role: 'selectAll' },
    );
    sep();
  } else if (p.selectionText.trim()) {
    const text = p.selectionText.trim();
    const engine = SEARCH_ENGINES[browser.settings.searchEngine].name;
    items.push(
      { label: 'Copy', role: 'copy' },
      {
        label: `Search ${engine} for “${short(text)}”`,
        click: () => win.openTab({ url: searchUrl(browser.settings.searchEngine, text) }),
      },
    );
    if (!win.privateMode) items.push({ label: 'Save selection to Library', click: () => void win.run({ type: 'flow.library.saveSelection' }) });
    sep();
  }
  if (!p.linkURL && !p.isEditable && !p.selectionText.trim() && p.mediaType === 'none') {
    items.push(
      { label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
      { label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
      { label: 'Reload', click: () => wc.reload() },
    );
    sep();
    items.push({ label: 'Print…', click: () => tab.print() });
    items.push({ label: 'View page source', click: () => win.openTab({ url: `view-source:${tab.url}` }) });
  }
  items.push({ label: 'Inspect', click: () => wc.inspectElement(p.x, p.y) });

  Menu.buildFromTemplate(items).popup({ window: win.window, frame: p.frame ?? undefined });
}

export function showTabMenu(win: WindowController, tab: Tab): void {
  const otherSpaces = browser.spaces.filter((s) => s.id !== tab.spaceId);
  const isFav = browser.favorites.some((f) => f.spaceId === tab.spaceId && f.url === tab.url);
  const template: MenuItemConstructorOptions[] = [
    { label: tab.pinned ? 'Unpin tab' : 'Pin tab', click: () => win.setPinned(tab, !tab.pinned) },
    { label: 'Duplicate tab', enabled: tab.kind === 'web', click: () => win.duplicate(tab) },
    { label: tab.muted ? 'Unmute site' : 'Mute site', enabled: tab.kind === 'web', click: () => tab.setMuted(!tab.muted) },
    {
      label: isFav ? 'Remove from favorites' : 'Add to favorites',
      enabled: tab.kind === 'web' && !!tab.url,
      click: () => browser.toggleFavorite(tab),
    },
  ];
  if (otherSpaces.length) {
    template.push({
      label: 'Move to space',
      submenu: otherSpaces.map((s) => ({ label: s.name, click: () => win.moveToSpace(tab, s.id) })),
    });
  }
  template.push(
    { type: 'separator' },
    { label: 'Copy address', enabled: !!tab.url, click: () => clipboard.writeText(tab.url) },
    { type: 'separator' },
    { label: 'Close tab', click: () => tab.requestClose() },
    { label: 'Close other tabs', click: () => win.closeOthers(tab) },
  );
  Menu.buildFromTemplate(template).popup({ window: win.window });
}
