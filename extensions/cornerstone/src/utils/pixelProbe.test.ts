import { cache, metaData } from '@cornerstonejs/core';
import { formatPixelReading, interpretPixel, readPixelAtCanvasPoint } from './pixelProbe';

jest.mock('@cornerstonejs/core', () => ({
  cache: { getImage: jest.fn(), getVolume: jest.fn() },
  metaData: { get: jest.fn() },
  Enums: {
    ViewportType: { STACK: 'stack', ORTHOGRAPHIC: 'orthographic', VOLUME_3D: 'volume3d' },
  },
}));

let modules: Record<string, any>;

beforeEach(() => {
  modules = {
    instance: { Modality: 'CT' },
    generalSeriesModule: { modality: 'CT' },
    imagePixelModule: { bitsAllocated: 16, samplesPerPixel: 1, pixelRepresentation: 0 },
  };
  (metaData.get as jest.Mock).mockImplementation(type => modules[type]);
});

// 3 columns x 2 rows, stored values of a CT with intercept -1024.
const image = (overrides = {}) => {
  const data = new Int16Array([24, 1024, 1064, 2024, 0, 3000]);
  return {
    imageId: 'wadors:slice',
    columns: 3,
    rows: 2,
    slope: 1,
    intercept: -1024,
    voxelManager: { getScalarData: () => data },
    ...overrides,
  };
};

describe('interpretPixel', () => {
  it('applies the rescale to stored values', () => {
    expect(interpretPixel(1064, image())).toMatchObject({ value: 40, unit: 'HU' });
    expect(interpretPixel(24, image())).toMatchObject({ value: -1000, unit: 'HU' });
  });

  it('does not rescale a buffer the decoder already rescaled', () => {
    expect(interpretPixel(40, image({ preScale: { scaled: true } }))).toMatchObject({
      value: 40,
      unit: 'HU',
    });
  });

  it.each([
    ['preview JPEG', {}, { imageId: 'dicomweb-jpeg:https://pacs/wado' }, /preview/],
    ['8-bit data', { imagePixelModule: { bitsAllocated: 8 } }, {}, /8-bit/],
    [
      'secondary capture',
      { instance: { SOPClassUID: '1.2.840.10008.5.1.4.1.1.7' } },
      {},
      /capture/,
    ],
    [
      'localizer',
      { instance: { ImageType: ['ORIGINAL', 'PRIMARY', 'LOCALIZER'] } },
      {},
      /localizer/,
    ],
  ])('shows no number for %s', (_name, metadata, overrides, reason) => {
    Object.assign(modules, metadata);
    const reading = interpretPixel(1064, image(overrides)) as { message: string };
    expect(reading.message).toMatch(reason);
    expect(reading).not.toHaveProperty('value');
  });

  it('recognises padding outside the scan field, also in an already rescaled buffer', () => {
    modules.instance = { PixelPaddingValue: 0 };
    expect(interpretPixel(0, image())).toEqual({ message: 'Outside the scanned field' });
    expect(interpretPixel(-1024, image({ preScale: { scaled: true } }))).toEqual({
      message: 'Outside the scanned field',
    });
  });

  it('says when the pixels are lossy compressed', () => {
    modules.instance = { LossyImageCompression: '01' };
    expect(formatPixelReading(interpretPixel(1064, image()))).toBe(
      '40 HU (lossy compressed, approximate)'
    );
  });

  it('does not call an unspecified rescale type HU', () => {
    modules.instance = { RescaleType: 'US' };
    expect(interpretPixel(1064, image())).toMatchObject({ value: 40, unit: '' });
  });

  it('ignores modalities without calibrated values', () => {
    modules.generalSeriesModule = { modality: 'MR' };
    expect(interpretPixel(100, image())).toBeNull();
  });
});

describe('readPixelAtCanvasPoint', () => {
  // canvas point = voxel index for these fakes
  const canvasToWorld = ([x, y]) => [x, y, 0];

  it('reads the voxel under the mouse in a stack viewport', () => {
    const viewport = {
      type: 'stack',
      canvasToWorld,
      csImage: image(),
      getImageData: () => ({ imageData: { worldToIndex: world => world } }),
    };
    // column 2, row 0
    expect(readPixelAtCanvasPoint(viewport, [2.2, 0.4])).toMatchObject({ value: 40 });
    // column 0, row 1
    expect(readPixelAtCanvasPoint(viewport, [0, 1])).toMatchObject({ value: 1000 });
    expect(readPixelAtCanvasPoint(viewport, [3, 0])).toBeNull();
  });

  const volumeViewport = (slice: number, extra = {}) => ({
    type: 'orthographic',
    canvasToWorld: ([x, y]) => [x, y, slice],
    getVolumeId: () => 'volume',
    ...extra,
  });

  beforeEach(() => {
    (cache.getVolume as jest.Mock).mockReturnValue({
      imageIds: ['slice0', 'slice1'],
      imageData: { worldToIndex: world => world },
    });
    (cache.getImage as jest.Mock).mockImplementation(id => (id === 'slice0' ? image() : null));
  });

  it('reads an MPR voxel from the slice that holds it', () => {
    expect(readPixelAtCanvasPoint(volumeViewport(0), [1, 0])).toMatchObject({ value: 0 });
    expect(cache.getImage).toHaveBeenLastCalledWith('slice0');
  });

  it('never shows a number for a slice that has not arrived', () => {
    expect(readPixelAtCanvasPoint(volumeViewport(1), [1, 0])).toEqual({
      message: 'Slice still loading',
    });
  });

  it('shows no number on a MIP slab, or on 3D', () => {
    const mip = volumeViewport(0, {
      getDefaultActor: () => ({ actor: { getMapper: () => ({ getBlendMode: () => 1 }) } }),
      getSlabThickness: () => 10,
    });
    expect(readPixelAtCanvasPoint(mip, [1, 0])).toHaveProperty('message');
    expect(readPixelAtCanvasPoint({ type: 'volume3d' }, [1, 0])).toBeNull();
  });
});
