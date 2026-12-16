// The capsule's face: the site mark and the host label, shared by the chrome capsule and every
// overlay surface that grows out of it, so frame 0 of a surface is the capsule by construction
// (same component, same classes in island.css, same snapshot). r5, Ada.

import { useState } from 'react';
import type { TabSnapshot } from '../../shared/types';
import { hostOf } from '../../shared/url';

const PAGE_LABEL: Record<string, string> = { settings: 'settings', history: 'history', downloads: 'downloads', library: 'library' };

/** What the capsule shows for a tab: the bare host (no www.), an internal page name, or "new tab". */
export function capsuleLabel(tab: Pick<TabSnapshot, 'kind' | 'page' | 'url'> | null): string {
  if (!tab) return 'new tab';
  if (tab.kind === 'internal') return PAGE_LABEL[tab.page ?? ''] ?? 'forma';
  if (!tab.url || tab.url === 'about:blank') return 'new tab';
  if (tab.url.startsWith('file:')) return decodeURIComponent(tab.url.split('/').pop() || 'file');
  return hostOf(tab.url) || tab.url;
}

/** The site's mark: its favicon on a small light plate, or the host's first letter. */
export function SiteMark({ favicon, url, label, size = 16 }: { favicon: string | null; url: string; label?: string; size?: number }) {
  const [broken, setBroken] = useState<string | null>(null);
  if (favicon && broken !== favicon) {
    return (
      <span className="isl-mark" style={{ width: size, height: size }}>
        <img src={favicon} alt="" draggable={false} onError={() => setBroken(favicon)} />
      </span>
    );
  }
  const letter = (label || hostOf(url) || '·').charAt(0).toUpperCase();
  return (
    <span className="isl-mark isl-mark-letter" style={{ width: size, height: size }} aria-hidden="true">
      {letter}
    </span>
  );
}
