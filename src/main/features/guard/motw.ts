// Mark-of-the-Web: on Windows, files from the internet carry a "Zone.Identifier" alternate
// data stream (ZoneId=3). Explorer, SmartScreen and Office use it to warn before running
// the file or to open documents in Protected View. Chromium writes it when its own download
// pipeline quarantines a file; this adds it when that did not happen, and never replaces one.

import fs from 'node:fs';

/** The source is recorded without query or fragment: signed download links often carry secrets there. */
export const zoneContents = (sourceUrl: string): string => {
  let host = '';
  try {
    const u = new URL(sourceUrl);
    if (u.protocol === 'http:' || u.protocol === 'https:') host = `HostUrl=${u.origin}${u.pathname}\r\n`;
  } catch {
    /* no usable source: the mark alone is what matters */
  }
  return `[ZoneTransfer]\r\nZoneId=3\r\n${host}`;
};

/** Returns 'present' if a mark already existed, 'written' if added, 'skipped' off Windows or on failure. */
export function markFromInternet(file: string, sourceUrl: string): 'present' | 'written' | 'skipped' {
  if (process.platform !== 'win32') return 'skipped';
  const stream = `${file}:Zone.Identifier`;
  try {
    fs.readFileSync(stream);
    return 'present';
  } catch {
    /* absent: write it */
  }
  try {
    fs.writeFileSync(stream, zoneContents(sourceUrl));
    return 'written';
  } catch {
    return 'skipped'; // for example a filesystem without alternate data streams (FAT, exFAT)
  }
}
