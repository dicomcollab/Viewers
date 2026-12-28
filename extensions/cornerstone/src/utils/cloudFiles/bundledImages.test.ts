/** @jest-environment node */
import {
  configureBundledImages,
  excludeBundleServer,
  excludeFromBundles,
  getBundledImage,
  getBundleUrl,
  resetBundledImages,
} from './bundledImages';

let mockInstance: Record<string, unknown> | undefined;
const mockGet = jest.fn((_type: string, _imageId: string) => mockInstance);

jest.mock('@cornerstonejs/core', () => ({
  metaData: { get: (type: string, imageId: string) => mockGet(type, imageId) },
}));
jest.mock('../dataSetCacheBudget', () => ({
  getFilePrefix: (imageId: string) => imageId.replace(/^[a-z-]+:|\/frames\/1$/g, ''),
}));

const CT = {
  StudyInstanceUID: '1.2',
  SeriesInstanceUID: '1.2.3',
  SOPInstanceUID: '1.2.3.4',
  AvailableTransferSyntaxUID: '1.2.840.10008.1.2.1',
  PhotometricInterpretation: 'MONOCHROME2',
  SamplesPerPixel: 1,
  BitsAllocated: 16,
  PixelRepresentation: 1,
  Rows: 512,
  Columns: 512,
};
const COLOR = {
  ...CT,
  PhotometricInterpretation: 'RGB',
  SamplesPerPixel: 3,
  BitsAllocated: 8,
  PixelRepresentation: 0,
  PlanarConfiguration: 0,
};

let pacsNumber = 0;
let source: { imageBundles?: boolean; wadoRoot?: string; wadoUriRoot?: string };
let original: string;
let preview: string;

beforeEach(() => {
  pacsNumber += 1;
  const pacs = `https://pacs${pacsNumber}.test`;
  source = { imageBundles: true, wadoRoot: `${pacs}/api`, wadoUriRoot: `${pacs}/wado` };
  original = `wadors:${pacs}/api/studies/1.2/series/1.2.3/instances/1.2.3.4/frames/1`;
  preview = `dicomweb-jpeg:${pacs}/wado?requestType=WADO&objectUID=1.2.3.4&contentType=image/jpeg`;
  mockInstance = CT;
  mockGet.mockClear();
  resetBundledImages();
  configureBundledImages({ enabled: true, getSourceConfig: () => source });
});

/** An image with these DICOM values comes in a bundle. */
const isBundled = (instance: Record<string, unknown>, imageId = original) => {
  resetBundledImages();
  mockInstance = instance;
  return getBundledImage(imageId) !== null;
};

test('describes an image for the PACS, and remembers it', () => {
  expect(getBundledImage(original)).toEqual({
    key: original.slice(7, -9),
    bundleUrl: `${source.wadoRoot}/image-bundles/1.2`,
    isPreview: false,
    seriesInstanceUid: '1.2.3',
    sopInstanceUid: '1.2.3.4',
    rows: 512,
    columns: 512,
    samplesPerPixel: 1,
    bitsAllocated: 16,
  });
  expect(getBundledImage(original)).toBe(getBundledImage(original));
  expect(mockGet).toHaveBeenCalledTimes(1);
});

test('uncompressed images that look the same whether they were packed or not', () => {
  expect(isBundled(CT)).toBe(true);
  expect(isBundled({ ...CT, AvailableTransferSyntaxUID: '1.2.840.10008.1.2' })).toBe(true);
  expect(isBundled({ ...CT, PixelRepresentation: 0 })).toBe(true);
  expect(isBundled({ ...CT, BitsAllocated: 8, PixelRepresentation: 0 })).toBe(true);
  expect(isBundled({ ...CT, PhotometricInterpretation: 'MONOCHROME1 ' })).toBe(true);
  expect(isBundled(COLOR)).toBe(true);
  expect(isBundled({ ...CT, NumberOfFrames: 1 })).toBe(true);
  // Lists of one value, as some servers send them.
  expect(isBundled({ ...CT, Rows: [512], NumberOfFrames: ['1'] })).toBe(true);

  expect(isBundled({ ...CT, AvailableTransferSyntaxUID: '1.2.840.10008.1.2.4.90' })).toBe(false);
  expect(isBundled({ ...CT, AvailableTransferSyntaxUID: '1.2.840.10008.1.2.2' })).toBe(false);
  expect(isBundled({ ...CT, AvailableTransferSyntaxUID: undefined })).toBe(false);
  expect(isBundled({ ...CT, BitsAllocated: 32 })).toBe(false);
  expect(isBundled({ ...CT, BitsAllocated: 8 })).toBe(false);
  expect(isBundled({ ...CT, PhotometricInterpretation: 'PALETTE COLOR' })).toBe(false);
  expect(isBundled({ ...COLOR, PhotometricInterpretation: 'YBR_FULL' })).toBe(false);
  expect(isBundled({ ...COLOR, PlanarConfiguration: 1 })).toBe(false);
  expect(isBundled({ ...CT, Rows: undefined })).toBe(false);
});

test('clips never, previews of any other image', () => {
  expect(isBundled({ ...CT, NumberOfFrames: 60 })).toBe(false);
  expect(isBundled({ ...CT, NumberOfFrames: 60 }, preview)).toBe(false);
  const compressed = { ...CT, AvailableTransferSyntaxUID: '1.2.840.10008.1.2.4.90' };
  expect(isBundled(compressed, preview)).toBe(true);
  expect(getBundledImage(preview)).toMatchObject({ isPreview: true, key: preview.slice(14) });
  expect(isBundled(CT, preview)).toBe(true);
});

test('only for a data source that asks for it, and only its own images', () => {
  expect(getBundledImage('')).toBeNull();
  expect(getBundledImage(undefined)).toBeNull();
  expect(getBundledImage('wadors:https://other.test/api/studies/1/series/2/frames/1')).toBeNull();
  resetBundledImages();
  source.imageBundles = false;
  expect(getBundledImage(original)).toBeNull();
  expect(getBundleUrl(source, '1.2')).toBeNull();
  expect(getBundleUrl(undefined, '1.2')).toBeNull();
  resetBundledImages();
  source.imageBundles = true;
  configureBundledImages({ enabled: false, getSourceConfig: () => source });
  expect(getBundledImage(original)).toBeNull();
});

test('waits for the image list of the series', () => {
  mockInstance = undefined;
  expect(getBundledImage(original)).toBeNull();
  mockInstance = CT;
  expect(getBundledImage(original)).not.toBeNull();
});

test('images, series and servers can be left out', () => {
  const { key, bundleUrl } = getBundledImage(original);
  excludeFromBundles(key);
  expect(getBundledImage(original)).toBeNull();
  expect(getBundledImage(preview)).not.toBeNull();
  excludeFromBundles('1.2.3');
  expect(getBundledImage(preview)).toBeNull();

  // The next study starts again, but a PACS without bundles has none for any study.
  resetBundledImages();
  expect(getBundledImage(original)).not.toBeNull();
  excludeBundleServer(bundleUrl);
  expect(getBundledImage(original)).toBeNull();
  expect(getBundledImage(preview)).toBeNull();
  resetBundledImages();
  expect(getBundledImage(original)).toBeNull();
  expect(getBundleUrl(source, '9.9')).toBeNull();
});
