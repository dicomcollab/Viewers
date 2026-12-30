import { cache, imageLoader, metaData } from '@cornerstonejs/core';
import { isJpegRenderedImageId } from '../jpegRenderedImageId';
import { buildSliceStack, SliceInput, SliceStack, Vec3 } from './sliceStack';

export type LoadedSeries = {
  stack: SliceStack;
  modality: 'CT' | 'MR';
  unit: string;
  /** Window from the DICOM header of the middle slice, when it has one. */
  window?: { center: number; width: number };
  invert: boolean;
  lossy: boolean;
};

const CONCURRENT_LOADS = 6;
const LOSSY_TRANSFER_SYNTAXES = new Set([
  '1.2.840.10008.1.2.4.50',
  '1.2.840.10008.1.2.4.51',
  '1.2.840.10008.1.2.4.81',
]);

const first = value => (Array.isArray(value) ? value[0] : value);

function toSlice(image): SliceInput {
  const { imageId } = image;
  const plane = metaData.get('imagePlaneModule', imageId);
  const instance = metaData.get('instance', imageId) || {};
  const pixel = metaData.get('imagePixelModule', imageId) || {};

  if (image.color || Number(pixel.samplesPerPixel) > 1) {
    throw new Error('Colour images cannot be reformatted.');
  }
  if (
    !plane?.imagePositionPatient ||
    !plane.rowCosines ||
    !plane.columnCosines ||
    !(plane.rowPixelSpacing > 0) ||
    !(plane.columnPixelSpacing > 0)
  ) {
    throw new Error('This series has no patient position or pixel spacing on every image.');
  }

  const data = image.voxelManager?.getScalarData?.() ?? image.getPixelData?.();
  // Decoded buffers are usually rescaled already; applying the rescale twice would be wrong.
  const scaled = Boolean(image.preScale?.scaled);
  const rescaleSlope = Number.isFinite(image.slope) ? image.slope : 1;
  const rescaleIntercept = Number.isFinite(image.intercept) ? image.intercept : 0;
  const slope = scaled ? 1 : rescaleSlope;
  const intercept = scaled ? 0 : rescaleIntercept;

  let padding: [number, number] | undefined;
  if (first(instance.PixelPaddingValue) !== undefined) {
    const signed = Number(pixel.pixelRepresentation) === 1;
    // The tag is US or SS; a negative value of signed data may arrive as unsigned.
    const toBuffer = value => {
      const number = Number(first(value));
      const stored = signed && number > 32767 ? number - 65536 : number;
      return scaled ? stored * rescaleSlope + rescaleIntercept : stored;
    };
    const value = toBuffer(instance.PixelPaddingValue);
    const limit =
      first(instance.PixelPaddingRangeLimit) === undefined
        ? value
        : toBuffer(instance.PixelPaddingRangeLimit);
    padding = [Math.min(value, limit), Math.max(value, limit)];
  }

  return {
    imagePositionPatient: Array.from(plane.imagePositionPatient, Number) as Vec3,
    rowCosines: Array.from(plane.rowCosines, Number) as Vec3,
    columnCosines: Array.from(plane.columnCosines, Number) as Vec3,
    rowSpacing: Number(plane.rowPixelSpacing),
    columnSpacing: Number(plane.columnPixelSpacing),
    rows: image.rows,
    columns: image.columns,
    data,
    slope,
    intercept,
    padding,
  };
}

/** Loads every slice of a series (from the cache when the viewer already has it). */
export async function loadSliceStack(
  imageIds: string[],
  onProgress: (loaded: number, total: number) => void,
  isCancelled: () => boolean
): Promise<LoadedSeries | null> {
  if (imageIds.some(isJpegRenderedImageId)) {
    throw new Error(
      'This data source gives preview (JPEG) images. Open the study with full DICOM data.'
    );
  }

  const images = new Array(imageIds.length);
  let next = 0;
  let loaded = 0;
  const worker = async () => {
    while (next < imageIds.length && !isCancelled()) {
      const index = next++;
      const imageId = imageIds[index];
      images[index] = cache.getImage(imageId) ?? (await imageLoader.loadAndCacheImage(imageId));
      onProgress(++loaded, imageIds.length);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENT_LOADS }, worker));
  if (isCancelled()) {
    return null;
  }

  const middleId = imageIds[Math.floor(imageIds.length / 2)];
  const instance = metaData.get('instance', middleId) || {};
  const modality = metaData.get('generalSeriesModule', middleId)?.modality ?? instance.Modality;
  if (modality !== 'CT' && modality !== 'MR') {
    throw new Error('Only CT and MR series can be reformatted.');
  }

  const stack = buildSliceStack(images.map(toSlice));
  const voi = metaData.get('voiLutModule', middleId);
  const center = Number(first(voi?.windowCenter));
  const width = Number(first(voi?.windowWidth));
  const rescaleType = first(instance.RescaleType);

  return {
    stack,
    modality,
    unit: modality === 'CT' && (!rescaleType || rescaleType === 'HU') ? 'HU' : '',
    window: Number.isFinite(center) && width > 0 ? { center, width } : undefined,
    invert: metaData.get('imagePixelModule', middleId)?.photometricInterpretation === 'MONOCHROME1',
    lossy: imageIds.some(
      imageId =>
        first(metaData.get('instance', imageId)?.LossyImageCompression) === '01' ||
        LOSSY_TRANSFER_SYNTAXES.has(metaData.get('transferSyntax', imageId)?.transferSyntaxUID)
    ),
  };
}
