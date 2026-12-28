import { normalizeJpegImageId } from '../DicomWebDataSource/utils/getImageId';

/**
 * @param {*} utilities exports of the cornerstone extension's utilityModule.common
 * @param {*} imageId
 */
async function getImageSrcFromImageId(utilities, imageId) {
  const resolvedImageId = normalizeJpegImageId(imageId);
  const previewSrc = await utilities.getClipPreviewSrc?.(resolvedImageId);
  if (previewSrc) {
    return previewSrc;
  }

  const { cornerstone } = utilities.getCornerstoneLibraries();
  const canvas = document.createElement('canvas');
  await cornerstone.utilities.loadImageToCanvas({
    canvas,
    imageId: resolvedImageId,
    thumbnail: true,
  });
  return canvas.toDataURL();
}
export default getImageSrcFromImageId;
