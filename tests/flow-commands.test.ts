import { describe, expect, it } from 'vitest';
import { isCommand, isQuery } from '../src/shared/commands';

const ok = (c: unknown) => expect(isCommand(c)).toBe(true);
const no = (c: unknown) => expect(isCommand(c)).toBe(false);

describe('flow commands are validated', () => {
  it('accepts well-formed commands', () => {
    ok({ type: 'flow.library.savePage' });
    ok({ type: 'flow.library.saveSelection' });
    ok({ type: 'flow.library.saveImage', url: 'https://a.com/x.png' });
    ok({ type: 'flow.library.saveImage', url: 'https://a.com/x.png', source: 'https://a.com/', title: 'x' });
    ok({ type: 'flow.library.update', id: 'abc', patch: { title: 'T', note: 'n', tags: ['a', 'b'], collectionId: null } });
    ok({ type: 'flow.library.update', id: 'abc', patch: { collectionId: 'c1' } });
    ok({ type: 'flow.library.update', id: 'abc', patch: {} });
    ok({ type: 'flow.library.remove', id: 'abc' });
    ok({ type: 'flow.library.attachThumb', id: 'a', thumb: 'data:image/jpeg;base64,AAAA', w: 10, h: 10, palette: [{ hex: '#ffffff', weight: 0.5 }] });
    ok({ type: 'flow.library.export', collectionId: null });
    ok({ type: 'flow.collection.create', name: 'Type' });
    ok({ type: 'flow.env.set', rules: [{ id: '1', pattern: 'a.com', env: 'staging' }] });
    ok({ type: 'flow.endpoints.set', endpoints: [{ id: '1', name: 'API', url: 'http://localhost:4000' }] });
    ok({ type: 'flow.qr.show' });
    ok({ type: 'flow.qr.show', url: 'http://192.168.1.2:3000/' });
    ok({ type: 'flow.session.restore', id: 'a', into: 'new' });
    ok({ type: 'flow.tabs.closeIdle', days: 7 });
    ok({ type: 'flow.tabs.sleep' });
    ok({ type: 'flow.space.import' });
  });

  it('rejects extra keys, wrong types and out-of-range values', () => {
    no({ type: 'flow.library.savePage', extra: 1 });
    no({ type: 'flow.library.saveImage' });
    no({ type: 'flow.library.saveImage', url: 5 });
    no({ type: 'flow.library.saveImage', url: 'x'.repeat(3000) });
    no({ type: 'flow.library.update', id: 'abc', patch: { evil: 1 } });
    no({ type: 'flow.library.update', id: 'abc', patch: { tags: Array.from({ length: 30 }, () => 'x') } });
    no({ type: 'flow.library.update', id: 'abc', patch: { note: 'x'.repeat(2001) } });
    no({ type: 'flow.library.update', id: 'abc', patch: { collectionId: 5 } });
    no({ type: 'flow.library.update', id: 'abc' });
    no({ type: 'flow.library.attachThumb', id: 'a', thumb: 'x', w: 0, h: 10, palette: [] });
    no({ type: 'flow.library.attachThumb', id: 'a', thumb: 'x', w: 10, h: 10, palette: Array.from({ length: 9 }, () => ({ hex: '#000000', weight: 1 })) });
    no({ type: 'flow.library.attachThumb', id: 'a', thumb: 'x', w: 10, h: 10, palette: [{ hex: '#000000', weight: 2 }] });
    no({ type: 'flow.library.export' });
    no({ type: 'flow.env.set', rules: [{ id: '1', pattern: 'a', env: 'prod' }] });
    no({ type: 'flow.env.set', rules: Array.from({ length: 49 }, (_, i) => ({ id: String(i), pattern: 'a.com', env: 'local' })) });
    no({ type: 'flow.endpoints.set', endpoints: [{ id: '1', name: 'x'.repeat(41), url: 'http://a' }] });
    no({ type: 'flow.session.restore', id: 'a', into: 'somewhere' });
    no({ type: 'flow.tabs.closeIdle', days: 3 });
    no({ type: 'flow.tabs.closeIdle', days: '7' });
    no({ type: 'flow.unknown' });
    no({ type: 'toString' });
    no({ type: '__proto__' });
  });

  it('validates queries', () => {
    expect(isQuery({ type: 'flow.library.list' })).toBe(true);
    expect(isQuery({ type: 'flow.library.thumbs', ids: ['a', 'b'] })).toBe(true);
    expect(isQuery({ type: 'flow.library.thumbs', ids: Array.from({ length: 25 }, () => 'a') })).toBe(false);
    expect(isQuery({ type: 'flow.library.thumbs', ids: [1] })).toBe(false);
    expect(isQuery({ type: 'flow.library.list', x: 1 })).toBe(false);
  });
});
