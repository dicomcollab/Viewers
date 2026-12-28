import { metaData } from '@cornerstonejs/core';
import { getFilePrefix } from '../dataSetCacheBudget';

/**
 * Which images of a cloud study come in bundles (imageBundleStore.ts): the single images of a data
 * source with `imageBundles: true`.
 * - Original pixels when they are stored uncompressed: the PACS packs them without loss for the
 *   way. Compressed images are small already and come as their file (instanceTransferSyntax.js).
 * - JPEG previews (Quick Preview) of any image.
 * Clips never: their frames come out of one file.
 */

export type BundledImage = {
  /** Address of the image without its frame number. */
  key: string;
  /** Where the PACS gives bundles of its study. */
  bundleUrl: string;
  /** Its JPEG preview, not the original pixels. */
  isPreview: boolean;
  seriesInstanceUid: string;
  sopInstanceUid: string;
  rows: number;
  columns: number;
  samplesPerPixel: number;
  bitsAllocated: number;
};

type SourceConfig = { imageBundles?: boolean; wadoRoot?: string; wadoUriRoot?: string };

/** Implicit and explicit VR, both little endian. */
const UNCOMPRESSED = ['1.2.840.10008.1.2', '1.2.840.10008.1.2.1'];
const JPEG_CONTENT_TYPE = /contentType=image(\/|%2F)jpeg/i;

let isEnabled = false;
let getSourceConfig: () => SourceConfig = () => ({});
const images = new Map<string, BundledImage | null>();
/** Images and series that are loaded one by one, by their key or UID. */
const excluded = new Set<string>();
/** PACS addresses that give no bundles (switched off, or an older PACS). */
const serversWithoutBundles = new Set<string>();

function configureBundledImages(options: {
  enabled: boolean;
  getSourceConfig: () => SourceConfig;
}): void {
  isEnabled = options.enabled;
  getSourceConfig = options.getSourceConfig;
}

/** Address of the bundles of a study, or null when this data source does not use them. */
function getBundleUrl(sourceConfig: SourceConfig, studyInstanceUid: string): string | null {
  if (!isEnabled || !sourceConfig?.imageBundles || !sourceConfig.wadoRoot) {
    return null;
  }
  const bundleUrl = `${sourceConfig.wadoRoot}/image-bundles/${studyInstanceUid}`;
  return serversWithoutBundles.has(getServer(bundleUrl)) ? null : bundleUrl;
}

const firstValue = (value: unknown) => (Array.isArray(value) ? value[0] : value);

/** The viewer shows these the same way whether they arrive packed or not. */
function canBePacked(instance: Record<string, unknown>): boolean {
  const number = (name: string) => Number(firstValue(instance[name]));
  const transferSyntaxUid = String(
    firstValue(instance.TransferSyntaxUID ?? instance.AvailableTransferSyntaxUID) ?? ''
  ).trim();
  const photometric = String(firstValue(instance.PhotometricInterpretation) ?? '').trim();

  const isGray = number('SamplesPerPixel') === 1 && /^MONOCHROME[12]$/.test(photometric);
  const isColor =
    number('SamplesPerPixel') === 3 &&
    photometric === 'RGB' &&
    !number('PlanarConfiguration') &&
    number('BitsAllocated') === 8;
  const isSigned = number('PixelRepresentation') === 1;
  const hasUsualPixels =
    number('BitsAllocated') === 16 || (number('BitsAllocated') === 8 && !isSigned);

  return (
    UNCOMPRESSED.includes(transferSyntaxUid) &&
    (isGray || isColor) &&
    hasUsualPixels &&
    number('Rows') > 0 &&
    number('Columns') > 0
  );
}

/** Undefined while the image list of its series is not there yet. */
function describeImage(imageId: string): BundledImage | null | undefined {
  const sourceConfig = getSourceConfig() ?? {};
  const key = getFilePrefix(imageId);
  const isFromSource = [sourceConfig.wadoRoot, sourceConfig.wadoUriRoot].some(
    root => root && key.startsWith(root)
  );
  if (!sourceConfig.imageBundles || !isFromSource) {
    return null;
  }

  const instance = metaData.get('instance', imageId);
  if (!instance?.SOPInstanceUID) {
    return undefined;
  }
  const isPreview = JPEG_CONTENT_TYPE.test(key);
  const bundleUrl = getBundleUrl(sourceConfig, instance.StudyInstanceUID);
  if (
    !bundleUrl ||
    Number(firstValue(instance.NumberOfFrames)) > 1 ||
    !(isPreview || canBePacked(instance))
  ) {
    return null;
  }

  return {
    key,
    bundleUrl,
    isPreview,
    seriesInstanceUid: instance.SeriesInstanceUID,
    sopInstanceUid: instance.SOPInstanceUID,
    rows: Number(firstValue(instance.Rows)) || 0,
    columns: Number(firstValue(instance.Columns)) || 0,
    samplesPerPixel: Number(firstValue(instance.SamplesPerPixel)) || 1,
    bitsAllocated: Number(firstValue(instance.BitsAllocated)) || 8,
  };
}

/** Null: this image is loaded on its own. Called for every image of a study, so it remembers. */
function getBundledImage(imageId: string): BundledImage | null {
  if (!isEnabled || !imageId) {
    return null;
  }
  let image = images.get(imageId);
  if (image === undefined) {
    image = describeImage(imageId);
    if (image === undefined) {
      return null;
    }
    images.set(imageId, image);
  }
  return image && !isExcluded(image) ? image : null;
}

const getServer = (bundleUrl: string) => bundleUrl.slice(0, bundleUrl.lastIndexOf('/'));

function isExcluded({ key, seriesInstanceUid, bundleUrl }: BundledImage): boolean {
  return (
    excluded.has(key) ||
    excluded.has(seriesInstanceUid) ||
    serversWithoutBundles.has(getServer(bundleUrl))
  );
}

/** From now on this image (its key) or series (its UID) is loaded one by one. */
function excludeFromBundles(id: string): void {
  excluded.add(id);
}

/** The PACS at this address gives no bundles, for any study. */
function excludeBundleServer(bundleUrl: string): void {
  serversWithoutBundles.add(getServer(bundleUrl));
}

/** Another study opens. */
function resetBundledImages(): void {
  images.clear();
  excluded.clear();
}

export {
  configureBundledImages,
  excludeBundleServer,
  excludeFromBundles,
  getBundledImage,
  getBundleUrl,
  resetBundledImages,
};
