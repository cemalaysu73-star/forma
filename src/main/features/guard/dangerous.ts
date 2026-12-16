// What FORMA does before handing a downloaded file to the operating system, and how it names
// files. Pure: no Electron, no fs. The judgement is by file extension only, which is a
// heuristic (see THREAT_MODEL): it catches the types that run code when opened, not malware
// disguised as a document.

import type { DownloadDanger } from '../../../shared/types';

export type Danger = DownloadDanger;

const BY_EXT: Record<string, Danger> = {};
const add = (kind: Danger, exts: string) => {
  for (const e of exts.split(' ')) BY_EXT[e] = kind;
};
add('program', 'exe com scr pif msc cpl gadget dll sys bin elf run appimage app');
add('script', 'bat cmd ps1 psm1 vbs vbe js jse wsf wsh hta sh bash zsh command csh ksh py pyw rb pl jar jnlp reg inf');
add('installer', 'msi msix msixbundle appx appxbundle msp mst dmg pkg deb rpm apk ipa xpi crx');
add('shortcut', 'lnk url scf webloc desktop');
add('macro', 'docm xlsm pptm dotm xltm potm ppam xlam xll');
add('package', 'iso img vhd vhdx');

const REASON: Record<Danger, string> = {
  program: 'a program',
  script: 'a script',
  installer: 'an installer',
  shortcut: 'a shortcut that can start a program',
  macro: 'a document that can contain macros',
  package: 'a disk image whose contents can start programs',
};

/** Extension after the last dot, lowercased; trailing dots and spaces ignored as Windows does. */
export function extensionOf(filename: string): string {
  const name = filename.replace(/[. ]+$/, '');
  const i = name.lastIndexOf('.');
  return i < 0 ? '' : name.slice(i + 1).toLowerCase();
}

/** The kind of danger opening this file carries, or null for ordinary documents and media. */
export function classifyDownload(filename: string): Danger | null {
  return BY_EXT[extensionOf(filename)] ?? null;
}

export function dangerReason(d: Danger): string {
  return REASON[d];
}

/** A name that shows its real extension: `invoice.pdf.exe` keeps `.exe` visible, never hidden. */
export function looksDoubleExtended(filename: string): boolean {
  const parts = filename.toLowerCase().split('.');
  if (parts.length < 3) return false;
  const doc = /^(pdf|docx?|xlsx?|pptx?|txt|rtf|jpe?g|png|gif|mp[34]|zip|csv)$/;
  return doc.test(parts[parts.length - 2] ?? '') && classifyDownload(filename) !== null;
}

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
// Bidirectional controls that reorder text so "gpj.exe" displays as "exe.jpg", plus zero-width and BOM.
const BIDI = /[​-‏‪-‮⁠-⁩﻿]/g;

/**
 * A safe single path segment from a server-suggested name: no separators or drive syntax, no
 * control or bidi-override characters, no Windows device names, no trailing dots or spaces.
 */
export function sanitizeFilename(name: string): string {
  let n = name
    .replace(BIDI, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
    .replace(/^[.\s]+/, '')
    .replace(/[. ]+$/, '')
    .trim();
  if (RESERVED.test(n)) n = `_${n}`;
  return n.slice(0, 180) || 'download';
}
