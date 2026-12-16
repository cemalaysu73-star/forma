// Guard rows for the command center. Owned by the guard workstream.
import type { FeatureCommand, FeatureCommands } from '../types';
import { hostCovered, normalizeHost } from '../../../shared/features/guard';

function activeHost(url: string): string {
  try {
    return /^https?:$/.test(new URL(url).protocol) ? normalizeHost(new URL(url).hostname) : '';
  } catch {
    return '';
  }
}

export const guardCommands: FeatureCommands = (s) => {
  const p = s.guard.prefs;
  const tab = s.tabs.find((t) => t.id === s.activeTabId);
  const host = tab?.kind === 'web' ? activeHost(tab.url) : '';
  const rows: FeatureCommand[] = [];

  if (host) {
    const off = hostCovered(host, p.siteExceptions.trackers);
    rows.push({
      key: 'guard.site-trackers',
      title: off ? `Turn tracking protection on for ${host}` : `Turn tracking protection off for ${host}`,
      keywords: 'tracking protection trackers ads block site exception privacy',
      icon: 'lock',
      command: { type: 'guard.site', host, what: 'trackers', allow: !off },
    });
    if (p.fingerprinting !== 'off') {
      const fpOff = hostCovered(host, p.siteExceptions.fingerprint);
      rows.push({
        key: 'guard.site-fingerprint',
        title: fpOff ? `Turn fingerprinting protection on for ${host}` : `Turn fingerprinting protection off for ${host}`,
        keywords: 'fingerprint fingerprinting canvas webgl audio farbling noise site exception privacy',
        icon: 'lock',
        command: { type: 'guard.site', host, what: 'fingerprint', allow: !fpOff },
      });
    }
    if (tab) {
      rows.push({
        key: 'guard.clear-site',
        title: `Clear cookies and data for ${host}`,
        keywords: 'clear cookies site data storage sign out forget this site',
        icon: 'trash',
        command: { type: 'guard.clearSite', tabId: tab.id },
      });
    }
  }
  rows.push(
    {
      key: 'guard.https-only',
      title: p.httpsOnly ? 'Turn HTTPS-Only mode off' : 'Turn HTTPS-Only mode on',
      keywords: 'https only secure upgrade http encrypted connection',
      icon: 'lock',
      command: { type: 'guard.set', patch: { httpsOnly: !p.httpsOnly } },
    },
    {
      key: 'guard.third-party-cookies',
      title: p.thirdPartyCookies === 'block' ? 'Allow third-party cookies' : 'Block third-party cookies',
      keywords: 'third party cookies block allow privacy',
      icon: 'lock',
      command: { type: 'guard.set', patch: { thirdPartyCookies: p.thirdPartyCookies === 'block' ? 'allow' : 'block' } },
    },
    {
      key: 'guard.fingerprinting',
      title: p.fingerprinting === 'strict' ? 'Fingerprinting protection: back to Standard' : 'Fingerprinting protection: Strict',
      keywords: 'fingerprint fingerprinting strict standard canvas webgl audio privacy',
      icon: 'lock',
      command: { type: 'guard.set', patch: { fingerprinting: p.fingerprinting === 'strict' ? 'standard' : 'strict' } },
    },
    {
      key: 'guard.update-lists',
      title: 'Update tracker lists',
      keywords: 'update refresh tracker lists filters easylist blocklist',
      icon: 'reload',
      hint: 'Connects once',
      command: { type: 'guard.updateLists' },
    },
    {
      key: 'guard.settings',
      title: 'Open privacy and security settings',
      keywords: 'privacy security encryption cookies tracking dns https settings',
      icon: 'settings',
      command: { type: 'tab.new', page: 'settings' },
    },
  );
  return rows;
};
