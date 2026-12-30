import { cache, metaData, Enums } from '@cornerstonejs/core';
import { isJpegRenderedImageId } from './jpegRenderedImageId';

/**
 * The value of the voxel under the mouse (HU for CT, SUVbw or stored units for PET).
 *
 * The rule throughout: show the exact value of one stored voxel, or say why there is none.
 * Nothing is interpolated or estimated, and a number is never shown for pixels that cannot
 * carry one (preview JPEG, secondary capture, localizer, slice not loaded yet).
 */

export type PixelReading = { value: number; unit: string; note?: string } | { message: string };

const SECONDARY_CAPTURE_PREFIX = '1.2.840.10008.5.1.4.1.1.7';
/** JPEG baseline / extended and JPEG-LS near lossless. */
const LOSSY_TRANSFER_SYNTAXES = new Set([
  '1.2.840.10008.1.2.4.50',
  '1.2.840.10008.1.2.4.51',
  '1.2.840.10008.1.2.4.81',
]);

const first = value => (Array.isArray(value) ? value[0] : value);

function isPaddingValue(stored: number, instance, signed: boolean): boolean {
  // The tag is US or SS; a negative value of signed data may arrive as unsigned.
  const toStored = value => {
    const number = Number(first(value));
    return signed && number > 32767 ? number - 65536 : number;
  };
  if (first(instance?.PixelPaddingValue) === undefined) {
    return false;
  }
  const padding = toStored(instance.PixelPaddingValue);
  const limit =
    first(instance.PixelPaddingRangeLimit) === undefined
      ? padding
      : toStored(instance.PixelPaddingRangeLimit);
  return stored >= Math.min(padding, limit) && stored <= Math.max(padding, limit);
}

/**
 * Turns the number held in the image's pixel buffer into the value to show.
 * Returns null for modalities that have no calibrated value.
 */
export function interpretPixel(rawValue: number, image): PixelReading | null {
  const { imageId } = image;
  const instance = metaData.get('instance', imageId) || {};
  const modality = metaData.get('generalSeriesModule', imageId)?.modality ?? instance.Modality;
  if (modality !== 'CT' && modality !== 'PT') {
    return null;
  }
  const label = modality === 'CT' ? 'HU' : 'Value';

  if (isJpegRenderedImageId(imageId)) {
    return { message: `${label} not available: preview (JPEG) image` };
  }
  const pixel = metaData.get('imagePixelModule', imageId) || {};
  if (image.color || Number(pixel.samplesPerPixel) > 1) {
    return null;
  }

  const slope = Number.isFinite(image.slope) ? image.slope : 1;
  const intercept = Number.isFinite(image.intercept) ? image.intercept : 0;
  // Decoded buffers are usually rescaled already; applying the rescale twice would be wrong.
  const scaled = Boolean(image.preScale?.scaled);
  const value = scaled ? rawValue : rawValue * slope + intercept;
  if (!Number.isFinite(value)) {
    return null;
  }

  const transferSyntax = metaData.get('transferSyntax', imageId)?.transferSyntaxUID;
  const lossy =
    first(instance.LossyImageCompression) === '01' || LOSSY_TRANSFER_SYNTAXES.has(transferSyntax);
  const note = lossy ? 'lossy compressed, approximate' : undefined;

  if (modality === 'PT') {
    const suv = scaled && typeof image.preScale?.scalingParameters?.suvbw === 'number';
    return { value, unit: suv ? 'SUVbw' : (first(instance.Units) ?? 'raw'), note };
  }

  if (Number(pixel.bitsAllocated) < 16) {
    return { message: 'HU not available: 8-bit image' };
  }
  if (String(instance.SOPClassUID || '').startsWith(SECONDARY_CAPTURE_PREFIX)) {
    return { message: 'HU not available: secondary capture' };
  }
  if ([].concat(instance.ImageType ?? []).includes('LOCALIZER')) {
    return { message: 'HU not available: localizer image' };
  }

  const stored = scaled ? (value - intercept) / slope : rawValue;
  if (isPaddingValue(Math.round(stored), instance, Number(pixel.pixelRepresentation) === 1)) {
    return { message: 'Outside the scanned field' };
  }

  const rescaleType = first(instance.RescaleType);
  if (rescaleType && rescaleType !== 'HU') {
    return { value, unit: '', note: `rescale type ${rescaleType}, not HU` };
  }
  return { value, unit: 'HU', note };
}

function readSliceValue(image, i: number, j: number): PixelReading | null {
  if (i < 0 || j < 0 || i >= image.columns || j >= image.rows) {
    return null;
  }
  const data = image.voxelManager?.getScalarData?.() ?? image.getPixelData?.();
  if (!data) {
    return null;
  }
  return interpretPixel(data[j * image.columns + i], image);
}

/** Reads the voxel at a canvas position (CSS pixels) of a stack or MPR viewport. */
export function readPixelAtCanvasPoint(viewport, canvasPos: [number, number]): PixelReading | null {
  if (!viewport || viewport.type === Enums.ViewportType.VOLUME_3D) {
    return null;
  }
  const world = viewport.canvasToWorld?.(canvasPos);
  if (!world) {
    return null;
  }

  if (viewport.type === Enums.ViewportType.STACK) {
    // The image on screen, which can lag behind the slice the user has scrolled to.
    const image = viewport.csImage;
    const imageData = viewport.getImageData?.()?.imageData;
    if (!image || !imageData) {
      return null;
    }
    const [i, j] = imageData.worldToIndex(world).map(Math.round);
    return readSliceValue(image, i, j);
  }

  if (viewport.type !== Enums.ViewportType.ORTHOGRAPHIC) {
    return null;
  }

  const volumeId = viewport.getVolumeId?.();
  const volume = volumeId && (cache.getVolume(volumeId) as any);
  if (!volume?.imageData || volume.isDynamicVolume?.()) {
    return null;
  }

  // A projection shows the max / min / mean of many voxels, not the one on this plane.
  const blendMode = viewport.getDefaultActor?.()?.actor?.getMapper?.()?.getBlendMode?.();
  if (blendMode && viewport.getSlabThickness?.() > 1) {
    return { message: 'No value on a MIP / slab view' };
  }

  const [i, j, k] = volume.imageData.worldToIndex(world).map(Math.round);
  if (k < 0 || k >= volume.imageIds.length) {
    return null;
  }
  const image = cache.getImage(volume.imageIds[k]);
  if (!image) {
    return { message: 'Slice still loading' };
  }
  return readSliceValue(image, i, j);
}

export function formatPixelReading(reading: PixelReading): string {
  if ('message' in reading) {
    return reading.message;
  }
  const { value, unit, note } = reading;
  const digits = unit === 'SUVbw' ? 2 : Number.isInteger(value) ? 0 : 1;
  const text = [value.toFixed(digits), unit].filter(Boolean).join(' ');
  return note ? `${text} (${note})` : text;
}
