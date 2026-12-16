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

// Second-level labels that sit under a country code (example.co.uk): the registrable domain is
// then the last three labels. A short list, not the public suffix list: it only decides which part
// of the host is drawn strong; the whole host is always shown.
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'ac', 'gov', 'edu', 'ne', 'or', 'go', 'gob', 'nic', 'ltd', 'plc']);

/** Split a host into the quiet subdomain and the strong registrable domain. */
export function splitHost(host: string): { sub: string; domain: string } {
  if (!host || /^[\d.]+$/.test(host) || host.startsWith('[') || !host.includes('.')) return { sub: '', domain: host };
  const [name, port] = host.split(/(?=:\d+$)/) as [string, string?];
  const parts = name.split('.');
  const tld = parts.at(-1) ?? '';
  const n = parts.length >= 3 && tld.length === 2 && SECOND_LEVEL.has(parts.at(-2) ?? '') ? 3 : 2;
  const domain = parts.slice(-n).join('.') + (port ?? '');
  const sub = parts.length > n ? parts.slice(0, -n).join('.') + '.' : '';
  return { sub, domain };
}

/**
 * The capsule's address: subdomain quiet, registrable domain strong, path quiet (`.isl-host` with
 * `.sub`, `.dom`, `.path`). The overlay draws the same component at a surface's frame 0. Under the
 * `ada` style the parts carry one ink, as in r5.
 */
export function HostLabel({ host, path = '' }: { host: string; path?: string }) {
  const { sub, domain } = splitHost(host);
  return (
    <span className="isl-host">
      {sub && <span className="sub">{sub}</span>}
      <span className="dom">{domain}</span>
      {path && <span className="path" key={path}>{path}</span>}
    </span>
  );
}
