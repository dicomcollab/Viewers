import { Enums, Types } from '@cornerstonejs/core';
import dicomImageLoader from '@cornerstonejs/dicom-image-loader';
import { getImageRequestGeneration } from '../imageRequestSession';
import { isOutOfMemoryError } from '../memoryPressure';
import {
  BundledImage,
  excludeBundleServer,
  excludeFromBundles,
  getBundledImage,
} from './bundledImages';
import { requestBundledImage } from './imageBundleStore';

/** Turns the images of the bundles into Cornerstone images. */

type LoadOptions = { requestType?: string; loader?: unknown };
type DecodeOptions = Parameters<typeof dicomImageLoader.createImage>[3];
type ImageLoader = (imageId: string, options: LoadOptions) => Types.IImageLoadObject;

const JPEG_LS_LOSSLESS = '1.2.840.10008.1.2.4.80';
/** A browser that cannot unpack the first images gets no more bundles. */
const MAX_DECODE_FAILURES = 3;

let hasDecoded = false;
let decodeFailures = 0;

/** A tile waits for this image; Cornerstone names other reasons to load one. */
function isForScreen(options?: LoadOptions): boolean {
  const { Interaction } = Enums.RequestType;
  return (options?.requestType ?? Interaction) === Interaction;
}

/** Decodes a frame that is in memory, with the same result as dicomImageLoader's own loaders. */
async function decodeFrame(
  imageId: string,
  bytes: Uint8Array,
  transferSyntaxUID: string,
  options: LoadOptions,
  startedAt: number
): Promise<Types.IImage> {
  const arrivedAt = Date.now();
  // The bytes stay in memory for the next time: the decode worker must not take them over.
  const decodeOptions = { ...options, transferPixelData: false };
  delete decodeOptions.loader;

  const image = (await dicomImageLoader.createImage(
    imageId,
    bytes,
    transferSyntaxUID,
    decodeOptions as DecodeOptions
  )) as Types.IImage;
  return Object.assign(image, {
    loadTimeInMS: arrivedAt - startedAt,
    totalTimeInMS: Date.now() - startedAt,
    imageQualityStatus: Enums.ImageQualityStatus.FULL_RESOLUTION,
  });
}

async function unpack(
  { key, bundleUrl }: BundledImage,
  imageId: string,
  bytes: Uint8Array,
  options: LoadOptions,
  startedAt: number
): Promise<Types.IImage> {
  try {
    const image = await decodeFrame(imageId, bytes, JPEG_LS_LOSSLESS, options, startedAt);
    hasDecoded = true;
    return image;
  } catch (error) {
    if (!isOutOfMemoryError(error)) {
      excludeFromBundles(key);
      decodeFailures += 1;
      if (!hasDecoded && decodeFailures >= MAX_DECODE_FAILURES) {
        excludeBundleServer(bundleUrl);
      }
      console.warn('[bundledImageLoader] Could not unpack an image:', error);
    }
    throw error;
  }
}

/**
 * Loads an image that comes in a bundle; null for every other image. When that does not work it is
 * loaded with `fallbackLoader`, on its own.
 */
function loadBundledImage(
  imageId: string,
  options: LoadOptions,
  fallbackLoader: ImageLoader
): Types.IImageLoadObject | null {
  const bundled = getBundledImage(imageId);
  if (!bundled || bundled.isPreview) {
    return null;
  }

  const generation = getImageRequestGeneration();
  const startedAt = Date.now();
  const load = async () => {
    try {
      const bytes = await requestBundledImage(bundled, {
        onScreen: isForScreen(options),
        tileImageId: imageId,
      });
      return await unpack(bundled, imageId, bytes, options, startedAt);
    } catch (error) {
      // Study switched, or no memory: this request fails, the next one tries again.
      if (
        generation !== getImageRequestGeneration() ||
        error?.kind === 'released' ||
        isOutOfMemoryError(error)
      ) {
        throw error;
      }
      return fallbackLoader(imageId, options).promise;
    }
  };
  return { promise: load(), cancelFn: undefined };
}

/** The JPEG preview of an image out of a bundle; null when it has to be loaded on its own. */
async function loadBundledPreview(imageId: string, options?: LoadOptions): Promise<Blob | null> {
  const bundled = getBundledImage(imageId);
  if (!bundled?.isPreview) {
    return null;
  }
  try {
    const bytes = await requestBundledImage(bundled, { onScreen: isForScreen(options) });
    return new Blob([bytes], { type: 'image/jpeg' });
  } catch (error) {
    if (error?.kind === 'released' || isOutOfMemoryError(error)) {
      throw error;
    }
    return null;
  }
}

export { decodeFrame, isForScreen, loadBundledImage, loadBundledPreview };
