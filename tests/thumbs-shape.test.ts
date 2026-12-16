// r6: a deck thumbnail is kept only if the captured frame has the shape of the tab's view.
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({}));
const { shapeMatches } = await import('../src/main/thumbs');

describe('shapeMatches', () => {
  it('accepts a capture at device scale of the same view', () => {
    expect(shapeMatches({ width: 2200, height: 1296 }, { width: 1760, height: 1037 })).toBe(true);
    expect(shapeMatches({ width: 2880, height: 1688 }, { width: 1440, height: 844 })).toBe(true);
  });
  it('rejects a frame from a surface of another shape (mid-resize, stale)', () => {
    expect(shapeMatches({ width: 800, height: 600 }, { width: 1440, height: 844 })).toBe(false);
    expect(shapeMatches({ width: 1440, height: 1200 }, { width: 1440, height: 844 })).toBe(false);
  });
  it('accepts anything when the view size is unknown', () => {
    expect(shapeMatches({ width: 10, height: 999 })).toBe(true);
    expect(shapeMatches({ width: 10, height: 999 }, { width: 0, height: 0 })).toBe(true);
  });
});
