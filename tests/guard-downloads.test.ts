import { describe, expect, it } from 'vitest';
import {
  classifyDownload, extensionOf, looksDoubleExtended, sanitizeFilename,
} from '../src/main/features/guard/dangerous';
import { zoneContents } from '../src/main/features/guard/motw';

describe('classifyDownload', () => {
  it.each([
    ['setup.exe', 'program'], ['SETUP.EXE', 'program'], ['run.bat', 'script'], ['x.ps1', 'script'], ['a.js', 'script'],
    ['app.msi', 'installer'], ['tool.dmg', 'installer'], ['link.lnk', 'shortcut'], ['budget.xlsm', 'macro'],
    ['disk.iso', 'package'], ['evil.exe.', 'program'], ['evil.exe  ', 'program'], ['a.tar.gz.sh', 'script'],
  ])('%s is %s', (name, kind) => expect(classifyDownload(name)).toBe(kind));

  it.each(['photo.jpg', 'doc.pdf', 'notes.txt', 'archive.zip', 'font.woff2', 'noext', '.hidden', 'a.json', 'sheet.xlsx', 'deck.pptx'])(
    '%s is ordinary',
    (name) => expect(classifyDownload(name)).toBeNull(),
  );

  it('extensionOf ignores trailing dots and spaces like Windows does', () => {
    expect(extensionOf('a.EXE. .')).toBe('exe');
    expect(extensionOf('noext')).toBe('');
  });

  it('flags disguised double extensions', () => {
    expect(looksDoubleExtended('invoice.pdf.exe')).toBe(true);
    expect(looksDoubleExtended('photo.jpg.scr')).toBe(true);
    expect(looksDoubleExtended('setup.exe')).toBe(false);
    expect(looksDoubleExtended('archive.tar.gz')).toBe(false);
  });
});

describe('sanitizeFilename', () => {
  it('cannot escape the downloads folder', () => {
    for (const evil of ['../../x', '..\\..\\x', 'C:\\x', '/etc/passwd', 'a/b\\c', 'x\u0000y']) {
      const n = sanitizeFilename(evil);
      expect(n).not.toMatch(/[\\/:\u0000]/);
      expect(n.startsWith('.')).toBe(false);
    }
  });
  it('strips bidirectional overrides that make exe look like a picture', () => {
    const n = sanitizeFilename('photo\u202Egpj.exe');
    expect(n).toBe('photogpj.exe');
    expect(extensionOf(n)).toBe('exe');
    expect(sanitizeFilename('a\u200Bb\uFEFFc.txt')).toBe('abc.txt');
  });
  it('avoids Windows device names and trailing dots or spaces', () => {
    expect(sanitizeFilename('CON')).toBe('_CON');
    expect(sanitizeFilename('nul.txt')).toBe('_nul.txt');
    expect(sanitizeFilename('com1')).toBe('_com1');
    expect(sanitizeFilename('report.txt. . ')).toBe('report.txt');
    expect(sanitizeFilename('console.log')).toBe('console.log');
  });
  it('bounds length and never returns an empty name', () => {
    expect(sanitizeFilename('a'.repeat(500)).length).toBe(180);
    expect(sanitizeFilename('')).toBe('download');
    expect(sanitizeFilename('...')).toBe('download');
  });
});

describe('mark of the web', () => {
  it('writes ZoneId=3 and the source without query or fragment', () => {
    const z = zoneContents('https://example.com/dl/file.zip?token=SECRET#frag');
    expect(z).toBe('[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://example.com/dl/file.zip\r\n');
    expect(z).not.toContain('SECRET');
  });
  it('still marks files whose source is not a web URL', () => {
    expect(zoneContents('blob:https://example.com/abc')).toBe('[ZoneTransfer]\r\nZoneId=3\r\n');
    expect(zoneContents('nonsense')).toBe('[ZoneTransfer]\r\nZoneId=3\r\n');
  });
});
