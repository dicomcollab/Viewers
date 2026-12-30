/** Server rendered 8-bit JPEG (window already applied), not the DICOM pixel data. */
export function isJpegRenderedImageId(imageId: string): boolean {
  return (
    typeof imageId === 'string' &&
    (imageId.startsWith('dicomweb-jpeg:') || /contentType=image(\/|%2F)jpeg/i.test(imageId))
  );
}
