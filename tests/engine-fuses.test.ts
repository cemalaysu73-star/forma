import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { FUSE_ORDER, FUSE_SENTINEL, FORMA_FUSES, parseFuseWire } from '../src/main/engine/fuses';
import { readFuseWireFromFile } from '../src/main/features/guard/cookiecrypt';

describe('fuse wire parser', () => {
  it('reads each fuse in FuseV1Options order', () => {
    const wire = Buffer.concat([Buffer.from('junk'), Buffer.from(FUSE_SENTINEL, 'latin1'), Buffer.from([1, 4]), Buffer.from('01r0', 'latin1'), Buffer.from('tail')]);
    expect(parseFuseWire(wire)).toEqual({ RunAsNode: 'off', EnableCookieEncryption: 'on', EnableNodeOptionsEnvironmentVariable: 'removed', EnableNodeCliInspectArguments: 'off' });
  });
  it('refuses a missing sentinel, an unknown version or a truncated wire', () => {
    expect(parseFuseWire(Buffer.from('nothing here'))).toBeNull();
    expect(parseFuseWire(Buffer.concat([Buffer.from(FUSE_SENTINEL, 'latin1'), Buffer.from([2, 1]), Buffer.from('1')]))).toBeNull();
    expect(parseFuseWire(Buffer.concat([Buffer.from(FUSE_SENTINEL, 'latin1'), Buffer.from([1, 9]), Buffer.from('1')]))).toBeNull();
  });
  it('knows every fuse FORMA configures for packaging', () => {
    for (const k of Object.keys(FORMA_FUSES)) expect(FUSE_ORDER).toContain(k);
  });
  it('reads the development Electron binary: cookie encryption is OFF there (why docs say dev cookies are unencrypted)', async () => {
    const exe = createRequire(import.meta.url)('electron') as string;
    const w = await readFuseWireFromFile(exe);
    expect(w).not.toBeNull();
    expect(w!.EnableCookieEncryption).toBe('off');
  }, 30_000);
});

describe('scripts/fuses.mjs', () => {
  it('wants exactly FORMA_FUSES', async () => {
    const src = (await import('node:fs')).readFileSync('scripts/fuses.mjs', 'utf8');
    const want = JSON.parse(src.match(/export const WANT = (\{[^}]*\})/)![1]!.replace(/(\w+):/g, '"$1":'));
    expect(want).toEqual(FORMA_FUSES);
  });
});
