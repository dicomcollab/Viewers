/** @jest-environment node */
import type { Types } from '@cornerstonejs/core';
import { excludeBundleServer, excludeFromBundles } from './bundledImages';
import { CloudFileError } from './cloudErrors';
import {
  decodeFrame,
  isForScreen,
  loadBundledImage,
  loadBundledPreview,
} from './bundledImageLoader';

const mockCreateImage = jest.fn();
const mockRequest = jest.fn();
let mockBundled: { key: string; bundleUrl: string; isPreview: boolean } | null;
let mockGeneration = 1;

jest.mock('@cornerstonejs/core', () => ({
  Enums: {
    RequestType: { Interaction: 'interaction', Prefetch: 'prefetch' },
    ImageQualityStatus: { FULL_RESOLUTION: 8 },
  },
}));
jest.mock('@cornerstonejs/dicom-image-loader', () => ({
  __esModule: true,
  default: { createImage: (...args: unknown[]) => mockCreateImage(...args) },
}));
jest.mock('../imageRequestSession', () => ({ getImageRequestGeneration: () => mockGeneration }));
jest.mock('../memoryPressure', () => ({
  isOutOfMemoryError: (error: Error) => /allocation failed/.test(error?.message),
}));
jest.mock('./bundledImages', () => ({
  getBundledImage: () => mockBundled,
  excludeFromBundles: jest.fn(),
  excludeBundleServer: jest.fn(),
}));
jest.mock('./imageBundleStore', () => ({
  requestBundledImage: (...args: unknown[]) => mockRequest(...args),
}));

const ID = 'wadors:https://pacs.test/studies/1/series/2/instances/3/frames/1';
const BYTES = new Uint8Array([1, 2, 3]);
const OPTIONS = { requestType: 'interaction', preScale: { enabled: true }, loader: () => {} };
const alone = jest.fn((_imageId: string, _options: unknown) => ({
  promise: Promise.resolve({ imageId: 'loaded on its own' } as Types.IImage),
}));

const load = (options: object = OPTIONS) => loadBundledImage(ID, options, alone)?.promise;

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockGeneration = 1;
  mockBundled = { key: 'image', bundleUrl: 'https://pacs.test/bundles', isPreview: false };
  mockRequest.mockImplementation(async () => BYTES);
  mockCreateImage.mockImplementation(async (imageId: string) => ({ imageId }));
});

// The first tests need a browser that has not unpacked an image yet.
describe('images that cannot be unpacked', () => {
  test('are loaded on their own; after three of them and no good one all others too', async () => {
    mockCreateImage.mockRejectedValue(new Error('no decoder'));
    for (let i = 1; i <= 3; i++) {
      expect(excludeBundleServer).not.toHaveBeenCalled();
      await expect(load()).resolves.toEqual({ imageId: 'loaded on its own' });
      expect(excludeFromBundles).toHaveBeenCalledTimes(i);
      expect(excludeFromBundles).toHaveBeenLastCalledWith('image');
    }
    expect(excludeBundleServer).toHaveBeenCalledWith('https://pacs.test/bundles');
    expect(alone).toHaveBeenLastCalledWith(ID, OPTIONS);
  });

  test('when others could be unpacked, only the damaged ones are loaded on their own', async () => {
    await load();
    mockCreateImage.mockRejectedValue(new Error('damaged'));
    for (let i = 0; i < 5; i++) {
      await load();
    }
    expect(alone).toHaveBeenCalledTimes(5);
    expect(excludeBundleServer).not.toHaveBeenCalled();
  });
});

describe('loadBundledImage', () => {
  test('gives the image as the usual loaders do, and leaves the options as they were', async () => {
    const image = await load();
    expect(image).toMatchObject({ imageId: ID, imageQualityStatus: 8 });
    expect(image.loadTimeInMS).toBeGreaterThanOrEqual(0);
    expect(image.totalTimeInMS).toBeGreaterThanOrEqual(image.loadTimeInMS);

    const [imageId, bytes, transferSyntaxUID, options] = mockCreateImage.mock.calls[0];
    expect([imageId, bytes, transferSyntaxUID]).toEqual([ID, BYTES, '1.2.840.10008.1.2.4.80']);
    // The worker must not take the bytes away: they stay in the store.
    expect(options).toEqual({
      requestType: 'interaction',
      preScale: { enabled: true },
      transferPixelData: false,
    });
    expect(OPTIONS.loader).toBeDefined();
    expect(alone).not.toHaveBeenCalled();
  });

  test('says for which images a tile waits', async () => {
    await load({ requestType: 'prefetch' });
    await load();
    await load({});
    expect(mockRequest.mock.calls.map(([, { onScreen }]) => onScreen)).toEqual([false, true, true]);
    expect(mockRequest.mock.calls[1]).toEqual([mockBundled, { onScreen: true, tileImageId: ID }]);
    expect(isForScreen(undefined)).toBe(true);
  });

  test('is not for images that do not come in bundles, or as a preview', () => {
    mockBundled.isPreview = true;
    expect(load()).toBeUndefined();
    mockBundled = null;
    expect(load()).toBeUndefined();
    expect(mockRequest).not.toHaveBeenCalled();
  });

  test('loads the image on its own when the bundle does not bring it', async () => {
    mockRequest.mockRejectedValue(new CloudFileError('network', 'line is down'));
    await expect(load()).resolves.toEqual({ imageId: 'loaded on its own' });
    mockRequest.mockRejectedValue(new CloudFileError('refused', 'not given'));
    await expect(load()).resolves.toEqual({ imageId: 'loaded on its own' });
    expect(excludeFromBundles).not.toHaveBeenCalled();
  });

  test('loads nothing more when nobody needs the image, or there is no memory', async () => {
    mockRequest.mockRejectedValue(new CloudFileError('released', 'study closed'));
    await expect(load()).rejects.toThrow('study closed');

    mockRequest.mockRejectedValue(new RangeError('Array buffer allocation failed'));
    await expect(load()).rejects.toThrow('allocation failed');

    mockRequest.mockResolvedValue(BYTES);
    mockCreateImage.mockRejectedValue(new RangeError('Array buffer allocation failed'));
    await expect(load()).rejects.toThrow('allocation failed');
    expect(excludeFromBundles).not.toHaveBeenCalled();

    mockRequest.mockImplementation(async () => {
      mockGeneration += 1;
      throw new CloudFileError('network', 'line is down');
    });
    await expect(load()).rejects.toThrow('line is down');
    expect(alone).not.toHaveBeenCalled();
  });
});

describe('loadBundledPreview', () => {
  beforeEach(() => {
    mockBundled.isPreview = true;
  });

  test('gives the JPEG', async () => {
    const blob = await loadBundledPreview(ID, { requestType: 'thumbnail' });
    expect(blob.type).toBe('image/jpeg');
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(BYTES);
    expect(mockRequest).toHaveBeenCalledWith(mockBundled, { onScreen: false });
  });

  test('gives nothing when the preview has to be loaded on its own', async () => {
    mockRequest.mockRejectedValue(new CloudFileError('refused', 'not given'));
    await expect(loadBundledPreview(ID)).resolves.toBeNull();
    mockBundled.isPreview = false;
    await expect(loadBundledPreview(ID)).resolves.toBeNull();
    mockBundled = null;
    await expect(loadBundledPreview(ID)).resolves.toBeNull();
  });

  test('fails when nobody needs it any more', async () => {
    mockRequest.mockRejectedValue(new CloudFileError('released', 'study closed'));
    await expect(loadBundledPreview(ID)).rejects.toThrow('study closed');
  });
});

test('decodeFrame counts the time since the request started', async () => {
  const image = await decodeFrame(ID, BYTES, '1.2.840.10008.1.2.5', {}, Date.now() - 500);
  expect(image.loadTimeInMS).toBeGreaterThanOrEqual(500);
  expect(mockCreateImage.mock.calls[0][2]).toBe('1.2.840.10008.1.2.5');
});
