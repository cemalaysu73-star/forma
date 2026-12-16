// Flow rows for the command center. Owned by the flow workstream.
// Rows are built from the window snapshot, so they appear only when they can do something:
// "Close 3 duplicate tabs" exists only while there are duplicates. Icons use names from
// icons/Icon.tsx; Flow's own drawn icons are listed in notes/r2-flow.md for the shared set.

import type { FeatureCommand, FeatureCommands } from '../types';
import { hostOfUrl } from './format';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const flowCommands: FeatureCommands = (s) => {
  const rows: FeatureCommand[] = [];
  const tab = s.tabs.find((t) => t.id === s.activeTabId) ?? null;
  const web = tab?.kind === 'web' && /^https?:/i.test(tab.url);
  const priv = s.privateMode;
  const f = s.flow;
  const add = (r: FeatureCommand) => rows.push(r);

  // ── library ──
  if (web && !priv) {
    add({
      key: 'flow.library.save', title: 'Save page to Library', icon: 'collection', hint: 'Thumbnail and palette',
      keywords: 'inspiration reference moodboard collect bookmark screenshot thumbnail palette colours save site',
      command: { type: 'flow.library.savePage' },
    });
    add({
      key: 'flow.library.selection', title: 'Save selection to Library', icon: 'quote', hint: 'Selected text',
      keywords: 'quote text clip highlight copy excerpt snippet inspiration save',
      command: { type: 'flow.library.saveSelection' },
    });
  }
  add({
    key: 'flow.library.open', title: 'Open Library', icon: 'grid', hint: f.library.count ? plural(f.library.count, 'item', 'items') : undefined,
    keywords: 'inspiration references moodboard collections saved palette images', command: { type: 'tab.new', page: 'library' },
  });

  // ── share ──
  if (web) {
    add({
      key: 'flow.qr', title: 'Show QR code for this page', icon: 'qr', hint: 'Open it on your phone', refocus: false,
      keywords: 'qr code phone mobile scan share device address url link',
      command: { type: 'flow.qr.show' },
    });
  }

  // ── tab hygiene ──
  const h = f.hygiene;
  if (h.duplicates > 0) {
    add({
      key: 'flow.tabs.dupes', title: `Close ${plural(h.duplicates, 'duplicate tab', 'duplicate tabs')}`, icon: 'copy', hint: 'Same page, keep one',
      keywords: 'dedupe duplicates same repeated tabs clean tidy hygiene close',
      command: { type: 'flow.tabs.closeDuplicates' },
    });
  }
  for (const [days, n, label] of [[1, h.idle1d, 'a day'], [7, h.idle7d, 'a week'], [30, h.idle30d, 'a month']] as const) {
    if (n > 0) {
      add({
        key: `flow.tabs.idle${days}`, title: `Close ${plural(n, 'tab', 'tabs')} not used for ${label}`, icon: 'history', hint: 'Pinned and playing tabs stay',
        keywords: 'old stale unused idle abandoned close tabs clean tidy hygiene older than',
        command: { type: 'flow.tabs.closeIdle', days },
      });
    }
  }
  if (h.awake > 0) {
    add({
      key: 'flow.tabs.sleep', title: `Sleep ${plural(h.awake, 'background tab', 'background tabs')}`, icon: 'sleep', hint: 'Free memory',
      keywords: 'sleep discard suspend memory ram free performance background tabs hibernate',
      command: { type: 'flow.tabs.sleep' },
    });
  }

  // ── sessions and spaces ──
  if (!priv) {
    if (s.tabs.some((t) => t.spaceId === s.activeSpaceId && t.kind === 'web')) {
      add({
        key: 'flow.session.save', title: 'Save tabs as a session', icon: 'session', hint: 'This space',
        keywords: 'session snapshot save workspace tabs project restore later remember', command: { type: 'flow.session.save' },
      });
    }
    f.sessions.slice(0, 6).forEach((x, i) => {
      add({
        key: `flow.session.restore.${x.id}`, title: `Restore session “${x.name}”`, icon: 'history', hint: plural(x.tabs, 'tab', 'tabs'),
        keywords: `session restore open tabs ${x.space} ${x.hosts.join(' ')}`, command: { type: 'flow.session.restore', id: x.id, into: 'current' },
      });
      if (i < 4) {
        add({
          key: `flow.session.restoreNew.${x.id}`, title: `Restore “${x.name}” in a new space`, icon: 'spaces', hint: plural(x.tabs, 'tab', 'tabs'),
          keywords: `session restore open tabs new space ${x.space} ${x.hosts.join(' ')}`, command: { type: 'flow.session.restore', id: x.id, into: 'new' },
        });
      }
    });
    add({
      key: 'flow.space.export', title: 'Export this space', icon: 'download', hint: 'JSON in Downloads',
      keywords: 'space export configuration backup share json favorites pinned notes', command: { type: 'flow.space.export' },
    });
    add({
      key: 'flow.space.import', title: 'Import a space…', icon: 'import', hint: 'From a JSON file',
      keywords: 'space import configuration restore load json file', command: { type: 'flow.space.import' },
    });
  }

  // ── dev endpoints (configured, plus localhost addresses already in history) ──
  const endpointOrigins = new Set<string>();
  for (const e of f.endpoints) {
    try {
      endpointOrigins.add(new URL(e.url).origin);
    } catch {
      /* skipped below by the empty host */
    }
    add({
      key: `flow.endpoint.${e.id}`, title: `Open ${e.name}`, icon: 'endpoint', hint: hostOfUrl(e.url),
      keywords: `dev development endpoint local server localhost api staging ${e.name} ${e.url}`, command: { type: 'tab.new', url: e.url },
    });
  }
  for (const r of f.recentLocal) {
    let origin = '';
    try {
      origin = new URL(r.url).origin;
    } catch {
      continue;
    }
    if (endpointOrigins.has(origin)) continue;
    add({
      key: `flow.recent.${origin}`, title: `Open ${hostOfUrl(r.url)}`, icon: 'external', hint: r.title ? r.title.slice(0, 32) : 'Recent',
      keywords: `local localhost dev server recent ${r.title} ${r.url}`, command: { type: 'tab.new', url: r.url },
    });
  }
  return rows;
};
