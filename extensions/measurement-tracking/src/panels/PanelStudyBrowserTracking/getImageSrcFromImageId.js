/**
 * @param {*} utilities exports of the cornerstone extension's utilityModule.common
 * @param {*} imageId
 */
async function getImageSrcFromImageId(utilities, imageId) {
  const previewSrc = await utilities.getClipPreviewSrc?.(imageId);
  if (previewSrc) {
    return previewSrc;
  }

  const { cornerstone } = utilities.getCornerstoneLibraries();
  const canvas = document.createElement('canvas');
  await cornerstone.utilities.loadImageToCanvas({ canvas, imageId, thumbnail: true });
  return canvas.toDataURL();
}

export default getImageSrcFromImageId;
