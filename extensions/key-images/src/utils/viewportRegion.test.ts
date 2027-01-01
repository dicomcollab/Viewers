import {
  getRegionOutputSize,
  getSelectionRect,
  isSelectionLargeEnough,
  MIN_OUTPUT_SIZE,
} from './viewportRegion';

const bounds = { width: 800, height: 600 };

describe('getSelectionRect', () => {
  it('gives the same rectangle whichever way the user drags', () => {
    const expected = { x: 10, y: 20, width: 90, height: 60 };

    expect(getSelectionRect({ x: 10, y: 20 }, { x: 100, y: 80 }, bounds)).toEqual(expected);
    expect(getSelectionRect({ x: 100, y: 80 }, { x: 10, y: 20 }, bounds)).toEqual(expected);
    expect(getSelectionRect({ x: 100, y: 20 }, { x: 10, y: 80 }, bounds)).toEqual(expected);
  });

  it('limits a drag that leaves the viewport', () => {
    expect(getSelectionRect({ x: 700, y: 500 }, { x: 900, y: -50 }, bounds)).toEqual({
      x: 700,
      y: 0,
      width: 100,
      height: 500,
    });
  });
});

describe('isSelectionLargeEnough', () => {
  it('ignores a click or a sliver', () => {
    expect(isSelectionLargeEnough({ x: 0, y: 0, width: 0, height: 0 })).toBe(false);
    expect(isSelectionLargeEnough({ x: 0, y: 0, width: 200, height: 3 })).toBe(false);
    expect(isSelectionLargeEnough({ x: 0, y: 0, width: 20, height: 20 })).toBe(true);
  });
});

describe('getRegionOutputSize', () => {
  it('enlarges a small crop and keeps its shape', () => {
    expect(getRegionOutputSize(128, 64)).toEqual({ width: MIN_OUTPUT_SIZE, height: 256 });
  });

  it('leaves a large crop at its own size', () => {
    expect(getRegionOutputSize(900, 700)).toEqual({ width: 900, height: 700 });
  });
});
