// Window rows for the command center: the deck, viewport widths, spaces, split view, focus.
import type { FeatureCommands } from './types';
import { BREAKPOINTS } from '../chrome/Desk';
import { keyParts, shortcutFor } from '../../shared/shortcuts';
import { isMac } from '../lib/bridge';

export const deskCommands: FeatureCommands = (s) => {
  const tab = s.tabs.find((t) => t.id === s.activeTabId);
  const rows: ReturnType<FeatureCommands> = [];
  // r5: tabs and spaces live in the deck (the capsule unrolls into numbered cards).
  const deckKeys = shortcutFor('deck.toggle');
  rows.push({
    key: 'desk:deck', title: 'Show tabs and spaces', icon: 'spaces', refocus: false,
    hint: deckKeys ? keyParts(deckKeys, isMac).join(isMac ? '' : '+') : undefined,
    keywords: 'deck tabs overview cards spaces switch all open pages expose',
    command: { type: 'island.open', surface: 'deck' },
  });
  if (tab?.kind === 'web') {
    for (const w of BREAKPOINTS) {
      if (tab.frameWidth === w) continue;
      rows.push({
        key: `desk:w${w}`, title: `Viewport ${w} px`, icon: 'window',
        keywords: `responsive width breakpoint resize ${w < 600 ? 'mobile phone' : w < 1100 ? 'tablet' : 'desktop laptop'}`,
        command: { type: 'tab.frame', id: tab.id, width: w },
      });
    }
    if (tab.frameWidth !== null) {
      rows.push({
        key: 'desk:fill', title: 'Viewport: fill the table', icon: 'maximize', keywords: 'responsive width reset full',
        command: { type: 'tab.frame', id: tab.id, width: null },
      });
    }
  }
  // ── isolated spaces: a space with its own cookie jar ──
  const space = s.spaces.find((x) => x.id === s.activeSpaceId);
  if (space && !s.privateMode) {
    rows.push(
      space.isolated
        ? {
            key: 'desk:space-share', title: `Space “${space.name}”: share sign-ins with other spaces`, icon: 'spaces',
            hint: 'Ends isolation', keywords: 'isolate container cookies storage identity account separate',
            command: { type: 'space.isolate', id: space.id, on: false },
          }
        : {
            key: 'desk:space-isolate', title: `Isolate space “${space.name}”`, icon: 'lock',
            hint: 'Own cookies, storage, cache', keywords: 'container cookies storage identity account separate private opsec',
            command: { type: 'space.isolate', id: space.id, on: true },
          },
    );
  }
  // ── split view ──
  const split = s.split && tab && s.split.ids.includes(tab.id) ? s.split : null;
  const others = s.tabs.filter(
    (t) => t.kind === 'web' && t.spaceId === s.activeSpaceId && t.id !== tab?.id && !(split?.ids.includes(t.id) ?? false),
  );
  const name = (t: { title: string; url: string }) => t.title || t.url;
  if (tab?.kind === 'web' && !split && tab.url) {
    // Sheet sets: this page at several widths, side by side, drawn at one scale.
    const sets: [string, number[]][] = [
      ['phone, tablet, desktop', [390, 768, 1440]],
      ['phone and desktop', [390, 1440]],
      ['all four breakpoints', [390, 768, 1024, 1440]],
    ];
    for (const [label, widths] of sets) {
      rows.push({
        key: `desk:set:${widths.join('-')}`, title: `Sheet set: ${widths.join(' · ')}`, icon: 'grid', hint: label,
        keywords: 'compare responsive breakpoints side by side mobile tablet desktop sheets polypane multi viewport',
        command: { type: 'split.compare', id: tab.id, widths },
      });
    }
  }
  if (tab?.kind === 'web' && !split) {
    for (const o of others.slice(0, 8)) {
      rows.push({
        key: `desk:split:${o.id}`, title: `Split with ${name(o)}`, icon: 'sidebar',
        keywords: 'split view side by side compare pane two', command: { type: 'split.open', ids: [tab.id, o.id] },
      });
    }
  }
  if (split) {
    if (split.ids.length < 4) {
      for (const o of others.slice(0, 6)) {
        rows.push({
          key: `desk:add:${o.id}`, title: `Add ${name(o)} to the split`, icon: 'plus', keywords: 'split pane add',
          command: { type: 'split.open', ids: [...split.ids, o.id], dir: split.dir },
        });
      }
    }
    rows.push(
      {
        key: 'desk:split-dir', title: split.dir === 'row' ? 'Split: stack panes' : 'Split: side by side', icon: 'sidebar',
        keywords: 'split vertical horizontal rotate orientation',
        command: { type: 'split.dir', dir: split.dir === 'row' ? 'column' : 'row' },
      },
      { key: 'desk:split-swap', title: 'Split: swap panes', icon: 'sidebar', keywords: 'split reverse order', command: { type: 'split.swap' } },
      {
        key: 'desk:split-even', title: 'Split: even out panes', icon: 'sidebar', keywords: 'split equal reset sizes',
        command: { type: 'split.resize', sizes: split.ids.map(() => 1) },
      },
      { key: 'desk:split-close', title: 'Close split view', icon: 'close', keywords: 'split exit single unsplit', command: { type: 'split.close' } },
    );
  }
  rows.push({
    key: 'desk:focus', title: s.ui.focus ? 'Leave focus mode' : 'Focus mode', icon: 'sidebar',
    keywords: 'zen distraction free hide chrome band capsule fullscreen', command: { type: 'ui.focus', on: !s.ui.focus },
  });
  return rows;
};
